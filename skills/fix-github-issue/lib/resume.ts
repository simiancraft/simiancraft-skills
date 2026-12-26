/**
 * Picking up after a run that died: clearing the worktrees it abandoned, finding the pull requests
 * it stranded, and putting those back through the review and landing path.
 *
 * Everything durable lives on the forge, so what a dead run leaves behind locally is a worktree
 * with no owner and, sometimes, a finished pull request with a verdict file nobody read.
 */

import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { issueRefs } from '../../burn-down-github-issues/lib/refs.ts';
import { claim, keepClaimed, liveGate, trackerIo } from '../../carve-github-issue/lib/claims.ts';
import { liveClaim, readTree, type Tree } from '../../carve-github-issue/lib/tree.ts';
import { gateRunFault } from '../../prove-github-issue/lib/prove.ts';
import { killAgentsOn, parseJsonFile, VERDICT_FILE } from './agent.ts';
import type { Context } from './context.ts';
import { PROOF_FILE } from './control-files.ts';
import { isHeldBy, reviewCount, sendToDlq } from './labels.ts';
import {
  canonicalPath,
  dirtyPaths,
  inFlight,
  keepsOut,
  lockLane,
  removeDirtyLane,
  removeLane,
  unlockLane,
  worktreeEntries,
} from './lane.ts';
import {
  type Issue,
  recordThrow,
  retireLane,
  reviewAndLand,
  type WorkerResult,
} from './pipeline.ts';
import { pool } from './pool.ts';
import { isStopping, RunStopping, sh, yieldToStop } from './shell.ts';
import { latestStep } from './work-markers.ts';

/** A pull request a dead run left behind, with the worktree and verdict to resume it from. */
export type Stranded = { issue: Issue; cwd: string; result: WorkerResult };

/**
 * Clears the wreckage of a run that died, so a crash costs the next run nothing.
 *
 * A loop process can die for reasons that are never established, so the answer is to make the
 * cause irrelevant rather than to guess at it. Everything durable lives on GitHub; what a dead run leaves
 * behind locally is a worktree with no owner and possibly a branch that never became a pull request.
 * Both are safe to reason about because no process holds them any more: this runs before any lane
 * starts, under the instance lock.
 */
export function reconcile(ctx: Context, claimed: Set<number>): void {
  const managed = canonicalPath(resolve(ctx.repoRoot, ctx.project.worktreeRoot));
  const holders = new Map<number, string | null>();
  let repaired = 0;

  const main = canonicalPath(ctx.repoRoot);
  const entries = worktreeEntries(ctx);
  for (const { dir } of entries) {
    // Under a worktree root of '..', or one reached through a link, the main checkout can sit among the lanes.
    if (dir === main || !dir.startsWith(`${managed}/`)) continue;

    // Agents make scratch siblings next to their own worktree (`issue-1234-evidence`) to capture a
    // before state or write to the evidence branch. A pattern anchored on the number alone could
    // not see them, so a crashed lane left them behind permanently: nothing else walks this root.
    // They belong to the parent issue, so the claimed and dirty rules below judge them by the
    // parent where it still exists, and a sibling's removal takes only the sibling: removing by
    // issue number would also take the parent worktree this same pass may have chosen to keep.
    // Named directly under the root and numbered as the issue is written: `old-issue-52` and
    // `issue-052` are not #52's, so retiring them can never reach the real `issue-52` lane.
    const parts = /^issue-(\d+)(-[^/]+)?$/.exec(dir.slice(managed.length + 1));
    const issue = parts?.[1];
    if (!issue || String(Number(issue)) !== issue) continue;

    // The issue's own state first, which reads nothing in the lane: a lane another run is working in
    // may lose a scratch directory while it is being inspected.
    // A pull request means the work reached GitHub and is not ours to throw away; selection already
    // treats the issue as claimed, so leave both alone and let a human or a later round finish it.
    if (claimed.has(Number(issue))) {
      ctx.log(`reconcile: #${issue} has an open pull request; leaving its worktree in place`);
      continue;
    }

    // `fix.ts` holds no instance lock, so a loop can start while a hand-run fix's worker is still in
    // this lane, before its pull request exists. A live claim by another run means the lane is not
    // abandoned; a claim that cannot be read is treated the same, since removing is the irreversible act.
    const holder = claimHolder(ctx, Number(issue), holders);
    if (holder) {
      ctx.log(`reconcile: #${issue} is claimed by ${holder}; leaving its worktree in place`);
      continue;
    }

    // Before anything is judged, pushed, or removed: a lane git has locked, or one git cannot vouch
    // is this repository's worktree, is not the loop's to touch, primary or sibling.
    if (keepsOut(ctx, dir, entries)) continue;
    const parent = resolve(managed, `issue-${issue}`);
    const isSibling = Boolean(parts?.[2]);
    const judged = isSibling && existsSync(parent) ? parent : dir;
    // A sibling is judged through its parent; a parent the loop may not touch is not read for it either.
    if (judged !== dir && keepsOut(ctx, judged, entries)) continue;

    const dirty = (() => {
      try {
        return dirtyPaths(ctx, judged).length > 0;
      } catch {
        return false;
      }
    })();
    if (dirty) {
      // A closed issue takes no dead letter (`parkForInspection`), so nothing would ever say its
      // lane is here, and every start would find it and keep it again. Its uncommitted work is kept
      // under a ref and the lane goes, said once. A sibling judged through a parent that still
      // stands is kept beside it, as below.
      if (judged === dir && isClosed(ctx, Number(issue))) {
        const ref = removeDirtyLane(ctx, Number(issue), dir);
        if (ref) {
          ctx.log(
            `reconcile: #${issue} is closed; kept the uncommitted work in its lane as ${ref} and removed ${dir}`,
          );
          repaired++;
        }
        continue;
      }
      ctx.log(
        `reconcile: #${issue} has uncommitted work and no pull request; leaving it for inspection`,
      );
      parkForInspection(
        ctx,
        Number(issue),
        `An earlier run left uncommitted work in its lane (${judged}) and no pull request. A person inspects or removes it; the loop will not hand this issue to a fresh worker until the lane is gone.`,
      );
      continue;
    }

    // Counted only when a lane actually went: git may refuse, and retirement may keep one.
    if (isSibling) {
      // By the rule every lane cleanup uses: a locked, foreign, unregistered, or unproven directory
      // is kept and logged, never deleted because git would not remove it.
      if (removeLane(ctx, Number(issue), dir, 'abandoned scratch worktree')) repaired++;
    } else {
      // Committed work is kept or pushed first; reconcile is a clean-up, not a place work is lost.
      // The primary alone: this pass judges each sibling it takes for the issue's by its own rules.
      ctx.log(`reconcile: retiring the abandoned worktree for #${issue}`);
      repaired += retireLane(ctx, Number(issue), (m) => ctx.log(`reconcile: ${m}`), false);
    }
  }

  if (repaired > 0)
    ctx.log(`reconcile: cleared ${repaired} abandoned worktree(s) from an earlier run`);
}

/** Whether the tracker says the issue is closed. A state that cannot be read is not closed: removing is the irreversible act. */
function isClosed(ctx: Context, issue: number): boolean {
  try {
    return trackerIo(ctx).view(issue)?.state === 'CLOSED';
  } catch (error) {
    if (error instanceof RunStopping || isStopping()) throw error;
    return false;
  }
}

/** Who else holds a live claim on an issue, if anyone; read once per issue, and fail closed. */
export function claimHolder(
  ctx: Context,
  issue: number,
  cache: Map<number, string | null>,
): string | null {
  if (!cache.has(issue)) {
    let holder: string | null;
    try {
      holder =
        liveClaim(readTree(ctx, issue, trackerIo(ctx)), new Date().toISOString(), ctx.runId)
          ?.runId ?? null;
    } catch (error) {
      if (error instanceof RunStopping || isStopping()) throw error;
      holder = `an unreadable claim (${(error as Error).message.split('\n')[0]})`;
    }
    cache.set(issue, holder);
  }
  return cache.get(issue) ?? null;
}

/**
 * Why a merged pull request is not a claimed issue's own merge for the run start to record, or null
 * when it is. The loop's pull requests carry no closing keyword, so what ties one to its issue is
 * the loop's own record: `branch`, the pull request's head, must be the branch the newest
 * `loop-step` marker on the thread names. A claim another run still holds is left to that run,
 * whose checks wait sees the merge and records it.
 */
export function claimedMergeRefusal(
  tree: Tree,
  branch: string,
  botLogin: string,
  ours: string,
  now: string = new Date().toISOString(),
): string | null {
  if (latestStep(tree.issue.comments, botLogin)?.branch !== branch)
    return `its thread records no work by the loop on ${branch}`;
  const standing = liveClaim(tree, now, ours);
  return standing ? `the ${standing.kind} claim by ${standing.runId} stands` : null;
}

export type LaneJudgement =
  | { kind: 'no-lane' | 'clean-at-head' }
  | { kind: 'dirty' | 'off-head'; reason: string }
  | { kind: 'unreadable'; reason: string };

/** Judge local work before asking the tracker, without publishing or changing the lane. */
export function judgeLane(ctx: Context, issue: number, readHead: () => string): LaneJudgement {
  const dir = resolve(ctx.repoRoot, ctx.project.worktreeRoot, `issue-${issue}`);
  if (!existsSync(dir)) return { kind: 'no-lane' };
  let head: string;
  let reading = 'git status --porcelain';
  try {
    const dirty = dirtyPaths(ctx, dir);
    if (dirty.length > 0)
      return { kind: 'dirty', reason: `Lane ${dir} holds uncommitted work: ${dirty.join(', ')}` };
    reading = 'git rev-parse HEAD';
    head = sh(ctx, ['git', 'rev-parse', 'HEAD'], dir);
  } catch (error) {
    if (error instanceof RunStopping || isStopping()) throw error;
    return {
      kind: 'dirty',
      reason: `Lane ${dir} could not be shown clean: ${reading} failed (${(error as Error).message})`,
    };
  }
  let remoteHead: string;
  try {
    remoteHead = readHead();
  } catch (error) {
    if (error instanceof RunStopping || isStopping()) throw error;
    return {
      kind: 'unreadable',
      reason: `Pull request head could not be read: ${(error as Error).message}`,
    };
  }
  if (head !== remoteHead)
    return {
      kind: 'off-head',
      reason: `Lane ${dir} HEAD ${head} differs from pull request head ${remoteHead}. A person inspects the lane before continuing.`,
    };
  return { kind: 'clean-at-head' };
}

/**
 * Pull requests a dead run left behind, paired with the worktree and verdict to resume them from.
 *
 * Selection refuses an issue an open pull request claims, and reconcile deliberately leaves that
 * worktree standing, so without a resume path a crash after PR creation stranded finished work
 * until a human noticed. The worker's verdict file survives in the worktree and carries everything
 * reviewAndLand needs. A stranded worktree without a usable verdict is only reported: that crash
 * window (after the PR, before the verdict) leaves nothing safe to resume from.
 */
export function findStranded(ctx: Context, all: Issue[], skipLabels: string[]): Stranded[] {
  const managed = canonicalPath(resolve(ctx.repoRoot, ctx.project.worktreeRoot));
  const main = canonicalPath(ctx.repoRoot);
  const found: Stranded[] = [];
  const holders = new Map<number, string | null>();
  type Pull = { body: string; title: string; headRefName: string; headRefOid: string };
  let pulls: Pull[] | undefined;
  let listFailed = false;
  let listError: unknown;
  const openPulls = (): Pull[] => {
    if (listFailed) throw listError;
    if (!pulls) {
      try {
        pulls = JSON.parse(
          sh(ctx, [
            'gh',
            'pr',
            'list',
            '--state',
            'open',
            '--limit',
            '5000',
            '--json',
            'body,title,headRefName,headRefOid',
          ]),
        ) as Pull[];
      } catch (error) {
        listFailed = true;
        listError = error;
        throw error;
      }
    }
    return pulls;
  };

  const entries = worktreeEntries(ctx);
  const seen = new Set<string>();
  for (const { dir } of entries) {
    if (dir === main || !dir.startsWith(`${managed}/`)) continue;
    // Two registrations can resolve to one directory; it is one lane, resumed once. A directory that
    // is gone holds no work to resume or park.
    if (seen.has(dir) || !existsSync(dir)) continue;
    seen.add(dir);
    // Only a primary lane, named as reconcile names one, is resumed; never one git has locked or cannot vouch for.
    const num = /^issue-(\d+)$/.exec(dir.slice(managed.length + 1))?.[1];
    if (!num || String(Number(num)) !== num) continue;
    if (inFlight.has(Number(num))) continue;
    if (keepsOut(ctx, dir, entries)) continue;

    const issue = all.find((candidate) => candidate.number === Number(num));
    if (!issue) continue; // closed or outside the window; reconcile owns the cleanup question

    // The safety labels that gate selection gate resumption too: a parked, skipped, DLQed, or
    // budget-exhausted issue belongs to a human even when a worktree still remembers it.
    if (isHeldBy(issue.labels, skipLabels)) continue;
    if (reviewCount(issue.labels) >= ctx.knobs.maxReviewRounds) continue;

    // A hand-run fix or redrive holds no instance lock, so it can be proving or under review in this
    // lane, its verdict not yet written, when a loop starts. Its live claim means the lane is not
    // stranded: reconcile honors the same claim, and resuming or parking it would race the holder.
    const holder = claimHolder(ctx, issue.number, holders);
    if (holder) {
      ctx.log(`#${num}  claimed by ${holder}; leaving its worktree to that run`);
      continue;
    }

    const verdict = strandedVerdict(ctx, issue.number, dir);
    if (verdict?.verdict !== 'fixed' || !verdict.pr) {
      let pull: Pull | undefined;
      const judgement = judgeLane(ctx, issue.number, () => {
        pull = openPulls().find((candidate) =>
          issueRefs([candidate], 'owning').includes(issue.number),
        );
        return pull?.headRefOid ?? '';
      });
      if (judgement.kind === 'unreadable') {
        ctx.log(`#${num}  ${judgement.reason}`);
        continue;
      }
      if (judgement.kind === 'dirty' || (judgement.kind === 'off-head' && pull)) {
        parkForInspection(ctx, issue.number, judgement.reason);
        continue;
      }
      ctx.log(`#${num}  stranded worktree has no usable verdict; leaving it for a human`);
      parkForInspection(
        ctx,
        issue.number,
        `An earlier run died with this issue's lane at ${dir} and left no usable verdict. A person inspects the lane and the pull request, if any.`,
      );
      continue;
    }
    // The verdict is trusted only as far as it can be corroborated: it must name this issue, and
    // the worktree must sit at the pull request's remote head, or the resume would review a tree
    // that is not what would merge.
    if (Number(verdict.issue) !== issue.number) {
      ctx.log(`#${num}  stranded verdict names issue ${verdict.issue}; leaving it for a human`);
      continue;
    }
    let view: { state: string; headRefOid: string } | undefined;
    const readHead = () => {
      view = JSON.parse(
        sh(ctx, ['gh', 'pr', 'view', String(verdict.pr), '--json', 'state,headRefOid']),
      ) as { state: string; headRefOid: string };
      return view.headRefOid;
    };
    const judgement = judgeLane(ctx, issue.number, readHead);
    if (judgement.kind === 'unreadable') {
      ctx.log(`#${num}  ${judgement.reason}`);
      continue;
    }
    if (judgement.kind === 'no-lane') continue;
    if (judgement.kind === 'dirty') {
      // Review refuses dirty work at the head, but catch-up must never publish an off-head lane.
      try {
        const remoteHead = readHead();
        if (view?.state !== 'OPEN') continue;
        const head = sh(ctx, ['git', 'rev-parse', 'HEAD'], dir);
        if (head !== remoteHead) {
          parkForInspection(
            ctx,
            issue.number,
            `Lane ${dir} HEAD ${head} differs from pull request head ${remoteHead}. A person inspects the lane before continuing.`,
          );
          continue;
        }
      } catch (error) {
        if (error instanceof RunStopping || isStopping()) throw error;
        ctx.log(`#${num}  stranded lane head could not be read: ${(error as Error).message}`);
        continue;
      }
    }
    if (view?.state !== 'OPEN') continue;
    if (judgement.kind === 'off-head') {
      parkForInspection(ctx, issue.number, judgement.reason);
      continue;
    }
    found.push({ issue, cwd: dir, result: verdict });
  }
  return found;
}
/**
 * The finished work a dead lane holds, as the pipeline reads it: the prover's ready pull request, or,
 * in a lane an older run left, the single worker's verdict. A coder's answer alone is not finished
 * work; the next attempt places itself from the issue's announcement instead.
 *
 * A `proved` is believed here on the terms `runProve` believes one, since this is the other way a
 * proof reaches review: it must carry a passing record of the deciding command at the lane's head.
 * The gated commit is the newest `coded` announcement's; with none, or with a read that fails, it
 * is unknown, which owes a record.
 */
export function strandedVerdict(ctx: Context, issue: number, dir: string): WorkerResult | null {
  const proof = parseJsonFile<{
    issue: number;
    verdict: string;
    reason: string;
    pr?: number;
    branch?: string;
    gateRun?: unknown;
    touches?: WorkerResult['touches'];
  }>(join(dir, PROOF_FILE));
  if (proof) {
    if (proof.verdict !== 'proved') return null;
    let head: string;
    try {
      head = sh(ctx, ['git', 'rev-parse', 'HEAD'], dir);
    } catch (error) {
      if (error instanceof RunStopping || isStopping()) throw error;
      ctx.log(
        `#${issue}  stranded proof is not believed: the lane's head could not be read (${(error as Error).message.split('\n')[0]})`,
      );
      return null;
    }
    let gated = '';
    try {
      const step = latestStep(trackerIo(ctx).view(issue)?.comments ?? [], ctx.botLogin);
      if (step?.kind === 'coded') gated = step.gated;
    } catch (error) {
      if (error instanceof RunStopping || isStopping()) throw error;
    }
    const fault = gateRunFault(ctx.project, head, gated, proof.gateRun);
    if (fault) {
      ctx.log(`#${issue}  stranded proof is not believed: ${fault}`);
      return null;
    }
    return {
      issue: proof.issue,
      verdict: 'fixed',
      reason: proof.reason,
      pr: proof.pr,
      branch: proof.branch,
      touches: proof.touches,
    };
  }
  return parseJsonFile<WorkerResult>(join(dir, VERDICT_FILE));
}

/**
 * Lands what a dead run left finished, before anything new is selected.
 *
 * A stranded pull request is finished work, and landing it first also moves the base before fresh
 * lanes cut their branches from it.
 */
/**
 * What a dead run left behind is a machine's failure, so it is a work dead letter (the machine's
 * "run died with undeclared work"), written once: an issue already held is not commented on again.
 */
export function parkForInspection(ctx: Context, issue: number, reason: string): void {
  if (ctx.dryRun) return;
  try {
    const labels = sh(ctx, [
      'gh',
      'issue',
      'view',
      String(issue),
      '--json',
      'state,labels',
      '--jq',
      '[.state, (.labels[].name)] | join(" ")',
    ]);
    if (!labels.startsWith('OPEN') || labels.includes('loop/parked') || labels.includes('loop/dlq'))
      return;
    sendToDlq(ctx, issue, 'work', reason);
  } catch (error) {
    if (error instanceof RunStopping || isStopping()) throw error;
    ctx.log(`#${issue}  could not record the dead letter: ${(error as Error).message}`);
  }
}

export async function resumeStranded(
  ctx: Context,
  stranded: Stranded[],
  concurrency: number,
  maxPoints: number,
  ceiling: number = maxPoints,
): Promise<void> {
  if (stranded.length === 0) return;
  ctx.step(`Resuming ${stranded.length} stranded pull request(s) from an earlier run`);
  ctx.log(stranded.map((s) => `#${s.issue.number} (PR #${s.result.pr})`).join(', '));
  await pool(
    stranded.map((s) => s.issue),
    concurrency,
    async (issue) => {
      const entry = stranded.find((s) => s.issue.number === issue.number);
      if (!entry) return;
      const say = (message: string) => ctx.log(`#${issue.number}  ${message}`);
      // Protection is read again here, not trusted from discovery: the lane may have waited behind others.
      if (!existsSync(entry.cwd) || keepsOut(ctx, entry.cwd)) {
        say("not resuming: its lane is gone, locked, or not verifiably this repository's worktree");
        return;
      }
      // A fresh claim, never the dead run's, and the live gate first: the issue may have been
      // held, paused, carved, or claimed elsewhere since the run died.
      const io = trackerIo(ctx);
      const gate = liveGate(ctx, io, issue.number, ceiling);
      if (!gate.ok) {
        say(`not resuming: ${gate.why}`);
        if (gate.outcome === 'left-alone')
          parkForInspection(
            ctx,
            issue.number,
            `A dead run's pull request #${entry.result.pr} was not resumed because ${gate.why}. A person decides.`,
          );
        return;
      }
      const handle = await claim(ctx, io, issue.number, 'working');
      if (handle === 'busy') {
        say('not resuming: another run holds it');
        return;
      }
      const stopRenewing = keepClaimed(handle, () => {
        // The lease ran out unrenewed: another run may hold the issue now, so this one's agent stops.
        const killed = killAgentsOn(ctx.project.repo, issue.number);
        ctx.log(
          `#${issue.number}  lost its lease (renewals failed until the claim ran out); stopped ${killed} agent(s)`,
        );
      });
      inFlight.set(issue.number, { dir: entry.cwd, busy: false });
      // The same settlement as a first attempt: a throw is recorded in the queue of the lane it
      // happened in, and the lane is removed whatever the outcome, unless nothing could be recorded.
      let keepLane = false;
      try {
        // The dead run's lock is reclaimed here; a lock a person took since discovery is a throw.
        if (!ctx.dryRun) lockLane(ctx, entry.cwd);
        await reviewAndLand(ctx, issue, entry.cwd, entry.result, maxPoints, say, ceiling);
      } catch (error) {
        // A read can throw under a signal nobody has heard yet. Hear it before the throw is
        // judged, so it settles as a stop; swallowed, because a throw out of here would skip
        // keeping the lane.
        await yieldToStop('record a throw').catch(() => {});
        keepLane = recordThrow(ctx, issue, error as Error, say, entry.result.pr).keepLane;
      } finally {
        try {
          stopRenewing();
          try {
            handle.release();
          } catch (error) {
            say(`could not release the claim: ${(error as Error).message}`);
          }
          inFlight.delete(issue.number);
          // The same rule as any other exit: a revision that committed and died before its push has
          // its only copy in this lane, and a resume must not be where that goes.
          if (!ctx.dryRun && !keepLane) retireLane(ctx, issue.number, say);
        } finally {
          // On every exit, a retirement that threw included: the lane it left standing is let go.
          if (!ctx.dryRun) unlockLane(ctx, entry.cwd);
        }
      }
    },
    (issue) => `#${issue.number}`,
  );
}
