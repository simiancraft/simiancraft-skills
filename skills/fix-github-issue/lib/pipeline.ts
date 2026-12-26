/**
 * The fix pipeline: one issue in, one terminal outcome out.
 *
 * A worker in its own lane produces a draft pull request; a reviewer with no shared context judges
 * it; a serial pull master decides whether that judgement still describes what would land and
 * merges it. Revision repeats until the issue's review budget is spent.
 *
 * Everything here takes the context as its first parameter, so two pipelines can run in one process
 * against two configurations without sharing a queue, a seat, or a run directory.
 */

import { existsSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { confirmClose, validateConfirmation } from '../../appraise-github-issues/lib/appraise.ts';
import {
  claim,
  keepClaimed,
  LeaseLostError,
  leaseLost,
  liveGate,
  trackerIo,
} from '../../carve-github-issue/lib/claims.ts';
import { type CodeBrief, runCode } from '../../code-github-issue/lib/code.ts';
import { movedFromBase, type ProveBrief, runProve } from '../../prove-github-issue/lib/prove.ts';
import {
  children,
  freshScratch,
  killAgent,
  killAgentsOn,
  readResult,
  renderPrompt,
  runAgent,
  SETSID,
} from './agent.ts';
import type { Blocker } from './blockers.ts';
import {
  ciEnvironmentChecks,
  ciEnvironmentNames,
  DEFAULT_STUCK_CHECK_MINUTES,
  type ProjectConfig,
} from './config.ts';
import { type Context, pipelineSeat } from './context.ts';
import { CONFIRMATION_FILE } from './control-files.ts';
import { assertDistinctMakers, type Seat, seatLabel, seatMaker } from './engines.ts';
import { followBase } from './follow-base.ts';
import {
  attemptCount,
  ceilingFor,
  closeIssue,
  type DlqPhase,
  ensureLabel,
  parkIssue,
  recordAttempt,
  recordCodedBy,
  recordReview,
  reviewCount,
  sendToDlq,
} from './labels.ts';
import { type Approval, approvedComment, boundaryWaived, standingApproval } from './land.ts';
import {
  dirtyPaths,
  inFlight,
  keepDetachedTip,
  keepsOut,
  keepUnfetchedTip,
  lockLane,
  probeGit,
  releaseBranch,
  removePrimaryLane,
  removeWorktree,
  resetLane,
  unlockLane,
  updateFromBase,
  worktreeAtPullRequest,
  worktreeFor,
} from './lane.ts';
import { loopNote } from './note.ts';
import { clearSizeLabels, weighHold } from './panel.ts';
import {
  finishDespiteStop,
  isFinishing,
  isStopping,
  mutate,
  RunStopping,
  readThroughOutage,
  sh,
  stoppableSleep,
  TransportFailure,
  yieldToStop,
} from './shell.ts';
import {
  behindBase,
  behindBeyondNoise,
  fetchBase,
  MAX_BASE_REFRESHES,
  matchesPath,
  staleAgainstBase,
} from './staleness.ts';
import {
  codedComment,
  latestStep,
  provenanceRefusal,
  type Touch,
  unprovedComment,
} from './work-markers.ts';

/**
 * How the pipeline finished with an issue, and why.
 *
 * `closed` is a verdict that ended the issue without code (already fixed, obsolete); `handed-off`
 * is one that needs a person (a product decision, access an agent lacks, work outside the band);
 * `parked` means a pull request exists and a human owns the next call.
 */
export type FixOutcome = {
  /** `not-run` is a dry run that reached a seat it does not run: nothing was tried, so nothing failed. */
  /**
   * `lease-lost` is not `busy`: `busy` says another run's claim was seen, and the driver places the
   * card for it; here this run's own lease ran out, who holds the issue now is not known, and the
   * card is no longer this run's to place.
   */
  /** `stopped` is a lane the operator's stop unwound: nothing about it was settled, and the next run takes it up. */
  outcome:
    | 'merged'
    | 'parked'
    | 'handed-off'
    | 'closed'
    | 'dlq'
    | 'failed'
    | 'left-alone'
    | 'busy'
    | 'not-run'
    | 'stopped'
    | 'lease-lost';
  reason: string;
};

/** The largest `size: N` on an issue, or null when it carries none. */
function labelPoints(labels: Array<{ name: string }>): number | null {
  const sizes = labels
    .map((l) => /^size:\s*(\d+)$/.exec(l.name))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => Number(m[1]));
  return sizes.length ? Math.max(...sizes) : null;
}

/** What the worker prompt asks for when the caller states no ceiling of its own. */
const DEFAULT_MAX_POINTS = 2;

export type Verdict =
  | 'already-fixed'
  | 'obsolete'
  | 'needs-decision'
  | 'needs-human'
  | 'out-of-band'
  | 'fixed'
  | 'answered'
  /** A proof-only issue's verification, shown with receipts: no change, no pull request, a confirmed close. */
  | 'proved'
  | 'failed';

export type WorkerResult = {
  issue: number;
  /** `not-run` is never the worker's own word: it is the driver's, for a worker a dry run did not run. */
  verdict: Verdict | 'not-run';
  points?: number;
  reason: string;
  /** For already-fixed, obsolete, and proved: the comment to post before closing, receipt included. */
  closeComment?: string;
  /** For answered: the spike's answers with their evidence, Markdown. */
  answer?: string;
  pr?: number;
  branch?: string;
  /** What the change touches, which decides whether autoMerge: 'code-only' will merge it. */
  touches?: Array<'code' | 'data' | 'migration' | 'stored-string' | 'ci'>;
  /**
   * The driver's, never an agent's: the head the prover was given and was verified to have proved.
   * A lane resumed after a crash carries the head its proof file records instead, which is believed
   * only as far as `caughtUpSinceProof` can corroborate it.
   */
  provedSha?: string;
};

export type ReviewResult = {
  pr: number;
  decision: 'merge' | 'gather-more' | 'block';
  adequacy: string;
  confidence: string;
  blocking: string[];
  /** The reviewer's own classification of the diff, unioned with the worker's before merging. */
  touches?: WorkerResult['touches'];
};

export type Issue = {
  number: number;
  title: string;
  createdAt: string;
  labels: Array<{ name: string }>;
  /** The tree fields; optional until every listing requests them. */
  parent?: { number: number } | null;
  subIssuesSummary?: { total: number; completed: number };
  blockedBy?: { nodes: Blocker[] };
};

/**
 * The lane each issue was last moved to in this process: where a throw happened, which names its
 * queue. Keyed by repository and issue, since one process can drive more than one repository and
 * issue numbers repeat across them.
 */
const lastLane = new Map<string, string>();
const laneKeyOf = (ctx: Context, issue: number) => `${ctx.project?.repo ?? ''}#${issue}`;

/** The dead-letter queue that owns a failure in `lane`: the queue of the lane's phase, Work's for a lane with none. */
export function phaseOfLane(lane: string | undefined): DlqPhase {
  const phases: Record<string, DlqPhase> = {
    A: 'appraisal',
    C: 'carve',
    E: 'review',
    F: 'landing',
  };
  return phases[lane?.[0] ?? ''] ?? 'work';
}

/**
 * A lane settles nothing about an issue whose lease it has lost: another run may hold it, so a
 * count, a dead letter, a park, or a return to draft would be written over that run's work. Asked
 * after every seat returns, since a lost lease kills the seat's agent and the agent's exit is then
 * no verdict, and again inside each settlement as the backstop.
 */
function holdLease(ctx: Context, issue: number, before: string): void {
  // The same question has a second half: a stopping run acts on nothing either, save the record of
  // a merge already confirmed. Git's merges and pushes do not pass through mutate, so this is
  // where they are refused.
  if (isStopping() && !isFinishing())
    throw new RunStopping(`the run is stopping; not begun: ${before}`);
  if (leaseLost(ctx, issue))
    throw new LeaseLostError(`this run lost its lease on #${issue} before: ${before}`);
}

/**
 * Moves the issue's card on the driver's board, when there is one. A board write must never fail
 * a lane: the lane's facts are on the tracker, and the card is a projection of them.
 */
export function move(ctx: Context, issue: Issue, lane: string, note?: string): void {
  // A card is a projection of an issue this run holds. Without the lease the card is another
  // run's to place, and the lane this one remembers stays the last it placed with the lease.
  if (leaseLost(ctx, issue.number)) return;
  lastLane.set(laneKeyOf(ctx, issue.number), lane);
  if (!ctx.onLane) return;
  try {
    ctx.onLane({ issue: issue.number, title: issue.title, lane, note });
  } catch (error) {
    ctx.log(`#${issue.number}  board: ${(error as Error).message}`);
  }
}

/**
 * The Work phase for one issue, as two seats on two fresh contexts: the coder (`code-github-issue`)
 * makes, gates, and pushes the change; the prover (`prove-github-issue`) proves the pushed head and
 * hands it to review as a ready pull request. Each seat ends at a fact on the remote, the driver
 * moves the card between them, and the push is announced on the issue before anything else
 * happens, so a kill costs the lane it happened in: a prover that dies leaves a coded commit the
 * next attempt proves again, not one it codes again.
 *
 * Where the turn starts follows from why it exists. A first attempt places itself from the issue's
 * standing `loop-step` marker; a reproof, a resumed pull request, and a reviewer's request for more
 * evidence are the prover's alone; an objection to the code, and a person's redrive, are the
 * coder's, then the prover's. The answer is the one `WorkerResult` the rest of the pipeline reads.
 */
async function runWorker(
  ctx: Context,
  issue: Issue,
  cwd: string,
  maxPoints: number,
  feedback?: ReviewResult,
  /** True when nothing was rejected: the base moved beneath the proof and only the proof is owed. */
  reproof = false,
): Promise<WorkerResult> {
  const say = (message: string) => ctx.log(`#${issue.number}  ${message}`);
  const fromThread = feedback ? JSON.stringify(feedback, null, 2) : '';
  // A redrive arrives as gather-more too, but a person asking for the work to be continued is
  // asking the coder; only the reviewer's own request for evidence, a reproof, and a resume are the prover's.
  const proveOnly =
    reproof ||
    (feedback !== undefined &&
      feedback.decision === 'gather-more' &&
      feedback.confidence !== 'redrive');

  let code: CodeBrief | null = null;
  let proof: ProveBrief | null = null;
  // `maker` is who coded the work being proved, when known: this run's worker once it codes.
  let coded: { branch: string; gated: string; touches: Touch[]; maker?: string } | null = null;
  let note: string | undefined;
  if (proveOnly && feedback) {
    // Nothing is known about which commit was gated, so the prover gates the head it proves.
    coded = { branch: laneBranch(ctx, cwd), gated: '', touches: [] };
    // A catch-up and a lost driver owe the same thing, current proof; a reviewer's request owes more of it.
    proof =
      reproof || feedback.confidence === 'resume'
        ? { kind: 'reproof', text: fromThread }
        : { kind: 'more-evidence', text: fromThread };
    note = reproof
      ? 'reacquiring proof after the base moved'
      : feedback.confidence === 'resume'
        ? 'continuing the existing pull request: it lost its driver'
        : 'more evidence after a review';
  } else if (feedback) {
    code = { kind: 'revision', branch: laneBranch(ctx, cwd), text: fromThread };
    // The note says where the brief came from. A person lifting a park or a dead letter is not a
    // review; a card that says otherwise sends its reader to look for one that never happened.
    note =
      feedback.confidence === 'redrive'
        ? 'continuing the existing pull request: a person asked for it to be continued'
        : 'revision after a review';
  } else {
    const placed = placeWork(ctx, issue, cwd, say);
    if (placed.kind === 'prove') {
      coded = placed.coded;
      proof = { kind: 'handoff', text: placed.handoff };
      note = `resuming at Proving: ${placed.coded.branch} was coded at ${placed.sha.slice(0, 12)} by an earlier attempt`;
    } else code = placed.brief;
  }

  // Every turn on the worker seat can leave a commit, a prover's too: its verdict is then refused,
  // but recovery can still publish the commit. So the seat's maker is recorded before its first
  // turn of this run, coding or proving, and work never announced still names its maker.
  let recorded = false;
  const recordTurn = () => {
    if (!recorded) recordCodedBy(ctx, issue.number, seatMaker(pipelineSeat(ctx, 'worker')));
    recorded = true;
  };

  // At most the attempts the issue has left: every refused proof spends one and codes again.
  for (;;) {
    if (code) {
      const revision = code.kind === 'revision';
      move(
        ctx,
        issue,
        revision ? 'D4' : 'D1',
        code.kind === 'unproved'
          ? 'the proof was refused; coding again with what it could not show'
          : note,
      );
      recordTurn();
      // A first attempt may answer proof-only, which is believed only on the commit the lane held
      // before the turn, so that commit is pinned here. A retry resets the lane to the base as the
      // remote then holds it, which is the pin from there on; a reset that failed leaves the lane
      // somewhere else, and the pin then refuses it.
      const first = code.kind === 'first' && !ctx.dryRun;
      let base = first ? sh(ctx, ['git', 'rev-parse', 'HEAD'], cwd) : '';
      // Only a first attempt may be reset on a retry: every other kind holds a branch someone already read.
      const c = await runCode(
        ctx,
        issue,
        cwd,
        maxPoints,
        code,
        code.kind === 'first'
          ? () => {
              resetLane(ctx, issue.number, cwd);
              if (first)
                base = sh(
                  ctx,
                  ['git', 'rev-parse', `${ctx.project.remote}/${ctx.project.baseBranch}`],
                  cwd,
                );
            }
          : undefined,
      );
      holdLease(ctx, issue.number, 'settle the coder');
      if (c.verdict === 'not-run')
        return { issue: issue.number, verdict: 'not-run', reason: c.reason };
      if (c.verdict === 'proof-only')
        return proveWithoutChange(ctx, issue, cwd, c.handoff ?? '', base);
      if (c.verdict !== 'coded') {
        // The escapes are the same words either seat may say, with the pull request a revision holds.
        return {
          issue: issue.number,
          verdict: c.verdict,
          reason: c.reason,
          points: c.points,
          closeComment: c.closeComment,
          answer: c.answer,
          pr: feedback?.pr,
          branch: c.branch,
          touches: c.touches,
        };
      }
      coded = {
        branch: c.branch ?? '',
        gated: c.gated ?? '',
        touches: c.touches ?? [],
        maker: seatMaker(pipelineSeat(ctx, 'worker')),
      };
      // The push is the fact; the announcement is what the next run, on any machine, reads.
      if (!ctx.dryRun) {
        mutate(ctx, `announce #${issue.number} coded at ${String(c.sha).slice(0, 12)}`, [
          'gh',
          'issue',
          'comment',
          String(issue.number),
          '--body',
          codedComment(
            ctx.runId,
            {
              branch: coded.branch,
              sha: c.sha ?? '',
              gated: coded.gated,
              touches: coded.touches,
              maker: coded.maker,
            },
            c.handoff ?? '',
          ),
        ]);
      }
      proof = { kind: 'handoff', text: c.handoff ?? '' };
      note = `coded at ${String(c.sha).slice(0, 12)}; proving on a fresh seat`;
      code = null;
    }
    if (!coded || !proof)
      throw new Error(`#${issue.number}: the Work phase reached Proving with nothing coded`);

    // No seat begins on a stale lane: the base is merged in at the seam, never inside a turn.
    const seam = ctx.dryRun ? 'current' : await seamCatchUp(ctx, issue, cwd, say, 'before proving');
    if (seam === 'conflict') {
      return {
        issue: issue.number,
        verdict: 'failed',
        reason: `the branch conflicts with ${ctx.project.baseBranch} at the seam before proving`,
        pr: feedback?.pr,
        branch: coded.branch,
      };
    }
    // The catch-up pushed a merge, so the announcement must name the new head: placement proves only
    // an announced head, and a prover killed after this seam must be proved again, not coded again.
    // A merge is no coding turn, so the announcement keeps the maker of whoever coded the work.
    if (seam === 'caught-up' && proof.kind === 'handoff') {
      const head = sh(ctx, ['git', 'rev-parse', 'HEAD'], cwd);
      mutate(ctx, `announce #${issue.number} coded at ${head.slice(0, 12)} after catching up`, [
        'gh',
        'issue',
        'comment',
        String(issue.number),
        '--body',
        codedComment(
          ctx.runId,
          {
            branch: coded.branch,
            sha: head,
            gated: coded.gated,
            touches: coded.touches,
            maker: coded.maker,
          },
          proof.text,
        ),
      ]);
    }
    move(ctx, issue, 'D2', note);
    recordTurn();
    const p = await runProve(ctx, issue, cwd, coded, proof);
    holdLease(ctx, issue.number, 'settle the prover');
    if (p.verdict === 'not-run')
      return { issue: issue.number, verdict: 'not-run', reason: p.reason };
    if (p.verdict === 'proved') {
      const touches = [...new Set([...coded.touches, ...(p.touches ?? [])])];
      return {
        issue: issue.number,
        verdict: 'fixed',
        reason: p.reason,
        pr: p.pr,
        branch: coded.branch,
        touches: touches.length > 0 ? touches : undefined,
        provedSha: p.sha,
      };
    }
    if (p.verdict !== 'unprovable')
      return {
        issue: issue.number,
        verdict: p.verdict,
        reason: p.reason,
        pr: p.pr ?? feedback?.pr,
        branch: coded.branch,
      };

    // Proof that cannot be produced is a fault in the code: back a step, spending an attempt. The
    // last attempt is the caller's to count, so a refusal at the cap is never counted twice.
    const spent = attemptCount(issue.labels);
    if (spent + 1 >= ctx.knobs.maxWorkerAttempts) {
      return {
        issue: issue.number,
        verdict: 'failed',
        reason: `the change could not be proved: ${p.brief}`,
        pr: p.pr ?? feedback?.pr,
        branch: coded.branch,
      };
    }
    const used = recordAttempt(ctx, issue.number, spent);
    issue.labels = [
      ...issue.labels.filter((label) => !/^loop\/attempts:/.test(label.name)),
      { name: `loop/attempts: ${used}` },
    ];
    say(`proof refused (attempt ${used} of ${ctx.knobs.maxWorkerAttempts}); back to coding`);
    const head = ctx.dryRun ? '' : sh(ctx, ['git', 'rev-parse', 'HEAD'], cwd);
    if (!ctx.dryRun)
      mutate(ctx, `announce #${issue.number} not proved at ${head.slice(0, 12)}`, [
        'gh',
        'issue',
        'comment',
        String(issue.number),
        '--body',
        unprovedComment(ctx.runId, coded.branch, head, p.brief ?? ''),
      ]);
    code = { kind: 'unproved', branch: coded.branch, text: p.brief ?? '' };
    proof = null;
  }
}

/**
 * The Work phase of a proof-only issue: one whose whole scope is verifying what the base already
 * holds, so the coder had nothing to change and said so. The mark is believed only on a lane that
 * is still what the coder was handed: detached at `base`, the commit pinned before its turn, with
 * no tracked file changed. The prover then runs the verification in that lane, with no branch, no
 * seam, and no pull request, and its proof is the answer. `proved` is then a close another maker's
 * model confirms, like every worker's close. A verification that ran and failed has no coder to go
 * back to, so a person holds it.
 */
async function proveWithoutChange(
  ctx: Context,
  issue: Issue,
  cwd: string,
  handoff: string,
  base: string,
): Promise<WorkerResult> {
  // A coder that changed its lane and then said nothing needs changing contradicts itself, and the
  // prover is not started on the result: it would verify, and the close would record, another tree.
  const moved = ctx.dryRun ? null : movedFromBase(ctx, cwd, base);
  if (moved)
    return {
      issue: issue.number,
      verdict: 'failed',
      reason: `the coder answered proof-only, which says nothing was changed, but its lane is no longer the base it was handed: ${moved}`,
    };
  move(ctx, issue, 'D2', 'proof-only: nothing to code; proving on a fresh seat');
  const p = await runProve(
    ctx,
    issue,
    cwd,
    { branch: '', gated: '' },
    { kind: 'proof-only', text: handoff, base },
  );
  holdLease(ctx, issue.number, 'settle the prover');
  if (p.verdict === 'not-run') return { issue: issue.number, verdict: 'not-run', reason: p.reason };
  if (p.verdict === 'proved')
    return {
      issue: issue.number,
      verdict: 'proved',
      reason: p.reason,
      closeComment: p.closeComment,
    };
  if (p.verdict === 'unprovable')
    return {
      issue: issue.number,
      verdict: 'needs-human',
      reason: `The verification this proof-only issue asks for ran and did not show what the issue says: ${p.brief}`,
    };
  return { issue: issue.number, verdict: p.verdict, reason: p.reason };
}

/** The branch a lane holds; a detached lane has none to name, which no seat may then continue. */
function laneBranch(ctx: Context, cwd: string): string {
  if (ctx.dryRun) return 'dry-run';
  const branch = sh(ctx, ['git', 'rev-parse', '--abbrev-ref', 'HEAD'], cwd);
  if (branch === 'HEAD')
    throw new Error(`the lane at ${cwd} is detached, so there is no branch to continue`);
  return branch;
}

export type Placement =
  | { kind: 'code'; brief: CodeBrief }
  | {
      kind: 'prove';
      sha: string;
      handoff: string;
      coded: { branch: string; gated: string; touches: Touch[]; maker?: string };
    };

/**
 * Where a first attempt starts, read from facts on the remote and the tracker, never from a dead
 * process's memory. A `coded` announcement whose commit is still the head of its branch on the
 * remote is proved, not coded again. An `unproved` one is coded again on its branch with what the
 * prover could not show. A branch that moved past its announcement, or one of this issue's branches
 * that was pushed and never announced, holds work nobody declared finished, so a coder continues it.
 * An announcement whose commit the base already holds is history, not work. Anything else starts
 * from the base. The lane is switched onto the branch it continues.
 */
export function placeWork(
  ctx: Context,
  issue: Issue,
  cwd: string,
  say: (message: string) => void,
): Placement {
  const first: Placement = { kind: 'code', brief: { kind: 'first' } };
  if (ctx.dryRun) return first;
  const node = trackerIo(ctx).view(issue.number);
  const step = node ? latestStep(node.comments, ctx.botLogin) : null;
  if (!step) {
    const pushed = unannouncedBranch(ctx, cwd, issue.number);
    if (!pushed) return first;
    say(
      `${pushed} holds pushed work for this issue that was never announced; a coder continues it`,
    );
    switchLane(ctx, cwd, issue.number, pushed);
    return {
      kind: 'code',
      brief: {
        kind: 'continue',
        branch: pushed,
        text: 'Nothing was announced for it: the coder that pushed it stopped before it said the change was finished.',
      },
    };
  }
  const remoteHead = remoteBranchHead(ctx, cwd, step.branch);
  if (!remoteHead) {
    say(
      `the announced branch ${step.branch} is gone from ${ctx.project.remote}; starting from the base`,
    );
    return first;
  }
  const baseSha = fetchBase(ctx, cwd);
  if (
    Bun.spawnSync(['git', 'merge-base', '--is-ancestor', step.sha, baseSha], {
      cwd,
      stdout: 'pipe',
      stderr: 'pipe',
    }).exitCode === 0
  ) {
    say(
      `the announced commit ${step.sha.slice(0, 12)} is already in ${ctx.project.baseBranch}; starting from the base`,
    );
    return first;
  }
  switchLane(ctx, cwd, issue.number, step.branch);
  if (step.kind === 'unproved')
    return { kind: 'code', brief: { kind: 'unproved', branch: step.branch, text: step.brief } };
  if (remoteHead !== step.sha) {
    return {
      kind: 'code',
      brief: {
        kind: 'continue',
        branch: step.branch,
        text: `It was announced coded at ${step.sha}, and has moved to ${remoteHead} since.`,
      },
    };
  }
  return {
    kind: 'prove',
    sha: step.sha,
    handoff: step.handoff,
    coded: { branch: step.branch, gated: step.gated, touches: step.touches, maker: step.maker },
  };
}

/** Checks the lane out on a branch at its remote head. */
function switchLane(ctx: Context, cwd: string, issue: number, branch: string): void {
  const target = `${ctx.project.remote}/${branch}`;
  sh(
    ctx,
    ['git', 'fetch', ctx.project.remote, `+refs/heads/${branch}:refs/remotes/${target}`],
    cwd,
  );
  keepUnfetchedTip(ctx, issue, branch, target);
  releaseBranch(ctx, issue, branch, cwd);
  sh(ctx, ['git', 'checkout', '-B', branch, target], cwd);
}

/**
 * The one branch on the remote that names this issue the way a coder is told to (`fix/<words>-<n>`)
 * and is not yet in the base, or null. Two such branches are a person's to sort out, so neither is taken.
 */
function unannouncedBranch(ctx: Context, cwd: string, issue: number): string | null {
  const out = sh(ctx, ['git', 'ls-remote', '--heads', ctx.project.remote, 'refs/heads/fix/*'], cwd);
  const branches = out
    .split('\n')
    .map((line) => line.trim().split(/\s+/)[1] ?? '')
    .filter((ref) => ref.endsWith(`-${issue}`))
    .map((ref) => ref.replace(/^refs\/heads\//, ''));
  return branches.length === 1 ? branches[0] : null;
}

/** The commit a branch names on the remote, or null when the remote has no such branch. Throws when the remote cannot be read. */
function remoteBranchHead(ctx: Context, cwd: string, branch: string): string | null {
  const out = sh(
    ctx,
    ['git', 'ls-remote', '--heads', ctx.project.remote, `refs/heads/${branch}`],
    cwd,
  );
  return out.trim().split(/\s+/)[0] || null;
}

/**
 * The catch-up at the seam between two Work seats: the base merged in and pushed when the lane is
 * behind, with no card move, since the card is between lanes the driver already owns. A conflict is
 * never resolved here.
 */
async function seamCatchUp(
  ctx: Context,
  issue: Issue,
  cwd: string,
  say: (message: string) => void,
  why: string,
): Promise<'conflict' | 'current' | 'caught-up'> {
  await yieldToStop(`catch up ${why}`);
  holdLease(ctx, issue.number, `catch up ${why}`);
  const baseSha = fetchBase(ctx, cwd);
  const behind = behindBase(ctx, cwd, baseSha);
  if (behind.length === 0) return 'current';
  say(
    `the base moved (${behind.slice(0, 3).join(', ')}${behind.length > 3 ? `, and ${behind.length - 3} more` : ''}); catching up ${why}`,
  );
  await yieldToStop(`catch up ${why}`);
  if (updateFromBase(ctx, cwd, baseSha)) return 'caught-up';
  await yieldToStop(`settle catch-up conflict ${why}`);
  return 'conflict';
}

/** Another maker's model on a worker's close: the appraiser's confirmer for a close, its own prompt for a spike's answer or a proof-only issue's proof. */
export async function confirmWorkerClose(
  ctx: Context,
  issue: Issue,
  result: WorkerResult,
  say: (message: string) => void,
): Promise<{ agree: boolean; reason: string } | null> {
  const confirmer = ctx.seats.confirmer ?? pipelineSeat(ctx, 'reviewer');
  move(ctx, issue, 'A3', `another maker's model re-checks the worker's ${result.verdict}`);
  if (result.verdict !== 'answered' && result.verdict !== 'proved') {
    return confirmClose(
      ctx,
      issue,
      {
        verdict: result.verdict as 'already-fixed' | 'obsolete',
        reason: result.reason,
        closeComment: result.closeComment,
      },
      confirmer,
      say,
    );
  }
  const cwd = freshScratch(ctx, `confirm-${issue.number}`);
  const about = { ISSUE: String(issue.number), TITLE: issue.title, WORKER_REASON: result.reason };
  const prompt =
    result.verdict === 'proved'
      ? renderPrompt(ctx, 'confirm-proof.md', { ...about, PROOF: result.closeComment ?? '' })
      : renderPrompt(ctx, 'confirm-answer.md', { ...about, ANSWER: result.answer ?? '' });
  const run = await runAgent(ctx, 'confirmer', issue.number, cwd, confirmer, prompt);
  holdLease(ctx, issue.number, 'settle the confirmer');
  if (run.exitCode !== 0) return null;
  const checked = validateConfirmation(readResult<unknown>(cwd, CONFIRMATION_FILE), issue.number);
  if (!checked.ok) {
    say(`confirmer's answer is unusable (${checked.why}); kept at ${cwd}`);
    return null;
  }
  rmSync(cwd, { recursive: true, force: true });
  return checked.result;
}

/** Hands a leaf to a person with both opinions on the thread. */
function parkWithBothOpinions(
  ctx: Context,
  issue: Issue,
  result: WorkerResult,
  confirmation: { reason: string },
  say: (m: string) => void,
): FixOutcome {
  holdLease(ctx, issue.number, 'hand the issue to a person');
  const body = `The worker judged this \`${result.verdict}\` (${result.reason}); another maker's model disagreed: ${confirmation.reason}. A person decides.`;
  mutate(ctx, `comment on #${issue.number}`, [
    'gh',
    'issue',
    'comment',
    String(issue.number),
    '--body',
    loopNote(body),
  ]);
  mutate(ctx, `label #${issue.number} needs-human`, [
    'gh',
    'issue',
    'edit',
    String(issue.number),
    '--add-label',
    'needs-human',
  ]);
  say("another maker's model disputed the close; handed to a person");
  move(ctx, issue, 'H2', `close disputed: ${confirmation.reason}`.slice(0, 120));
  return { outcome: 'handed-off', reason: `close disputed: ${confirmation.reason}` };
}

/** A clean catch-up made just before a review: the head the author proved, and the merge the driver made on top of it. */
export type ProvedBeneath = { provedAt: string; head: string };

/**
 * The proved head a review may judge receipts against, or undefined when the current head is the
 * only one it may. Only a catch-up that reached nothing the proof covers, and left the change's own
 * patch id as it was, keeps the proof; and only when the head it started from is the one this run
 * watched a prover finish on, or the one a resumed lane's proof records with every commit since
 * judged a clean catch-up. A lane moved past what was proved has no such head, so its reviewer
 * judges the current head as before.
 */
export function provedBeneath(
  current: CaughtUp | null,
  provedAt: string | undefined,
): ProvedBeneath | undefined {
  if (!current || !provedAt) return undefined;
  if (current.overlap.length > 0 || !current.netChangeIntact) return undefined;
  if (current.before !== provedAt) return undefined;
  return { provedAt: current.before, head: current.after };
}

/**
 * What freshness means for the reviewer. Proof is true as of the commit it was captured at, and the
 * driver merges the base in before every review; when that merge reached nothing the proof covers
 * and left the change's own diff identical, the receipts at the proved head stand at the merged one.
 * A reviewer told only "the current head" asks for them again at every merge, and on a busy base a
 * recapture never catches the head it chases.
 */
export function reviewFreshness(beneath?: ProvedBeneath): string {
  if (!beneath)
    return "freshness, for you, means the proof was captured at the pull request's current head.";
  return [
    `freshness, for you, means the proof was captured at \`${beneath.provedAt}\`, the head the author proved.`,
    `The driver then merged the base forward to the current head \`${beneath.head}\`. That merge brought in`,
    "nothing inside the change's import closure, on either side of the merge, and no global invalidator",
    '(release artifacts and a version-only package.json bump count only where the change imports them),',
    "and the change's own diff has the same `git patch-id --stable` across it, so receipts captured at the",
    'proved head are fresh at the current one. Do not ask for them to be recaptured at the merged head;',
    'judge them against the proved head, and run the checks yourself on the current head as below.',
  ].join('\n');
}

/**
 * Which environment the reviewer's own run of the check command is in, and how its review says so:
 * a reader has to be able to tell a pass in the lane's environment from one in the CI job's.
 */
export function reviewGateEnvironment(project: Pick<ProjectConfig, 'ciEnvironment'>): string {
  const names = ciEnvironmentNames(project);
  if (names.length === 0)
    return "That run is in this checkout's own environment, with nothing of the CI job's set for it. In your review, say it was a local run; the pull request's own checks are the run in CI's environment.";
  const listed = names.map((name) => `\`${name}\``).join(', ');
  const checks = ciEnvironmentChecks(project)
    .map((check) => `\`${check}\``)
    .join(', ');
  return `The driver has set the CI job's environment for this turn, so that run sees what CI's will; the variables are ${listed}. Check first that each reached your shell, one command a variable, each of which prints nothing and exits 0 only when its variable arrived: ${checks}. Leave the variables as they are. Only if every one arrived, say in your review that the check command ran with those CI variables set, by name and never by value. If one did not, the run was not in CI's environment: name each missing variable in \`confidence\`, say there that the check command ran in an incomplete CI environment, and nowhere say it ran with the CI variables set.`;
}

async function runReviewer(
  ctx: Context,
  issue: number,
  pr: number,
  cwd: string,
  round: number,
  beneath?: ProvedBeneath,
): Promise<ReviewResult | null> {
  const prompt = renderPrompt(ctx, 'review.md', {
    PR: String(pr),
    ISSUE: String(issue),
    ROUND: String(round),
    MAX_ROUNDS: String(ctx.knobs.maxReviewRounds),
    FRESHNESS: reviewFreshness(beneath),
    GATE_ENVIRONMENT: reviewGateEnvironment(ctx.project),
  });
  const { exitCode } = await runAgent(
    ctx,
    'reviewer',
    issue,
    cwd,
    pipelineSeat(ctx, 'reviewer'),
    prompt,
    undefined,
    ctx.project.ciEnvironment,
  );
  holdLease(ctx, issue, 'settle the reviewer');
  // A verdict from a process that failed is not a verdict; treating it as one is how a crashed
  // reviewer's parting words could approve a merge.
  if (exitCode !== 0) return null;
  const result = readResult<ReviewResult>(cwd, 'loop-review.json');
  if (!result) return null;
  // A verdict the driver acts on is validated, not trusted: an unknown decision must read as no
  // verdict at all, because anything that is not an explicit rejection would otherwise fall
  // through land() to the merge path. The PR number must also be the one under review.
  if (!['merge', 'gather-more', 'block'].includes(result.decision) || Number(result.pr) !== pr) {
    return null;
  }
  if (!Array.isArray(result.blocking) || result.blocking.some((b) => typeof b !== 'string'))
    return null;
  result.touches = validTouches(result.touches);
  return result;
}

const TOUCH_KINDS = ['code', 'data', 'migration', 'stored-string', 'ci'] as const;

/** The classification as written, or undefined when it is not a non-empty array of known kinds. */
function validTouches(raw: unknown): WorkerResult['touches'] {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  if (raw.some((t) => !TOUCH_KINDS.includes(t))) return undefined;
  return raw as WorkerResult['touches'];
}

/**
 * What the diff mechanically touches, computed from its paths against `project.touchPaths`.
 *
 * A classification that gates a merge must not rest on the author's self-report; a worker that
 * writes `["code"]` over a migration would otherwise sail through `code-only` on its own word.
 * Only `migration` and `ci` are path-shaped; `data` and `stored-string` name runtime effects a
 * path cannot reveal, so those remain self-reported by worker and reviewer.
 */
function computedTouches(ctx: Context, cwd: string): Array<'migration' | 'ci'> {
  const files = sh(
    ctx,
    ['git', 'diff', '--name-only', `${ctx.project.remote}/${ctx.project.baseBranch}...HEAD`],
    cwd,
  )
    .split('\n')
    .filter(Boolean);
  const found: Array<'migration' | 'ci'> = [];
  for (const [kind, patterns] of Object.entries(ctx.project.touchPaths) as Array<
    ['migration' | 'ci', string[]]
  >) {
    if (files.some((file) => patterns.some((pattern) => matchesPath(file, pattern))))
      found.push(kind);
  }
  return found;
}

/**
 * The classification the merge decision actually uses: worker report, reviewer report, and the
 * computed paths, unioned, so an omission on any side can never widen what the loop may merge.
 *
 * Null when either agent did not classify at all, which fails closed downstream. An absent field
 * is not evidence of a code-only change (treating it as `[]` would let a migration through), and
 * the requirement is symmetric: for `data` and `stored-string` the path scan sees nothing, so the
 * reviewer's classification is the only independent check on the worker's, and a merge without it
 * would rest on one self-report.
 */
function effectiveTouches(
  ctx: Context,
  reported: WorkerResult['touches'],
  reviewed: WorkerResult['touches'],
  cwd: string,
): WorkerResult['touches'] | null {
  if (!reported || reported.length === 0) return null;
  if (!reviewed || reviewed.length === 0) return null;
  return [...new Set([...reported, ...reviewed, ...computedTouches(ctx, cwd)])];
}

/** Whether the loop may merge this itself. Fails closed on a missing classification. */
function mergeAllowed(ctx: Context, touches: WorkerResult['touches'] | null): boolean {
  if (ctx.knobs.autoMerge === 'never') return false;
  if (ctx.knobs.autoMerge === 'always') return true;
  if (!touches || touches.length === 0) return false;
  const risky = ['data', 'migration', 'stored-string', 'ci'];
  return !touches.some((t) => risky.includes(t));
}

/**
 * Confirms the pull request the driver is about to merge is the one that was reviewed.
 *
 * The worker reports its own PR number, and `gh pr merge` acts on whatever that PR's head is at the
 * moment it runs. Without this, a number pointing at an unrelated pull request, or a push landing
 * after the review, merges something no reviewer ever read.
 */
async function pullRequestMatchesReview(
  ctx: Context,
  pr: number,
  issue: number,
  cwd: string,
  reviewedSha: string,
): Promise<string | null> {
  type View = { headRefOid: string; baseRefName: string; headRefName: string; state: string };
  const read = (): View =>
    JSON.parse(
      sh(ctx, [
        'gh',
        'pr',
        'view',
        String(pr),
        '--json',
        'headRefOid,baseRefName,headRefName,state',
      ]),
    );
  const say = (message: string) => ctx.log(`#${issue}  ${message}`);
  const localHead = sh(ctx, ['git', 'rev-parse', 'HEAD'], cwd);
  let view = await readThroughOutage(read, say);
  // A catch-up has just pushed this head, and the pull request's head can trail the push by a few
  // seconds. When the worktree already holds the expected commit, wait for GitHub to agree before
  // calling it a mismatch; a wrong head stays wrong after the wait.
  // Awaited, not slept through: other lanes' output, timeouts, and lease renewals run meanwhile.
  for (
    let tries = 0;
    view.headRefOid !== reviewedSha && localHead === reviewedSha && tries < 6;
    tries++
  ) {
    await Bun.sleep(5_000);
    view = await readThroughOutage(read, say);
  }

  if (view.state !== 'OPEN') return `pull request is ${view.state}`;
  if (view.baseRefName !== ctx.project.baseBranch)
    return `targets ${view.baseRefName}, not ${ctx.project.baseBranch}`;
  if (!new RegExp(`(?:^|[^0-9])${issue}(?:[^0-9]|$)`).test(view.headRefName)) {
    return `branch ${view.headRefName} does not name issue ${issue}`;
  }
  if (view.headRefOid !== reviewedSha)
    return `head ${view.headRefOid.slice(0, 9)} is not the reviewed commit`;
  if (view.headRefOid !== localHead) return 'remote head and worktree head disagree';
  if (dirtyPaths(ctx, cwd).length > 0) return 'worktree has uncommitted changes';
  return null;
}

/** Whether a pull request is still a draft, which is the worker saying the work is unfinished. */
function isDraft(ctx: Context, pr: number): boolean {
  return (
    sh(ctx, ['gh', 'pr', 'view', String(pr), '--json', 'isDraft', '--jq', '.isDraft']) === 'true'
  );
}

/**
 * The build gate: block until the pull request's checks are green, or say why they never will be.
 * Returns null when every check passed (or the repository runs none), otherwise a refusal reason.
 * Unknown states fail closed; a merge with a failing, unfinished, or never-run build is never allowed:
 * a required check that was only skipped or cancelled has reached no verdict, and is waited on.
 */
/**
 * Waits for the checks of `expect.sha`, the head that would land. Checks register one at a time
 * after a push, so an observation of the list is never proof of the whole list: neither an empty
 * list, nor a short green one, nor one that has stopped changing. What "all of them" means has to
 * come from somewhere that is not this moment's view. The rules, all of which fail closed:
 *
 * - The expected checks are named: by `requiredChecks` in the config, or else by the checks the
 *   reviewed head carried, which had the length of a review to register. With neither, nothing
 *   says what complete looks like and the landing is refused by name. Only `checks: 'none'` says
 *   the repository runs no checks on a pull request.
 * - Every expected check must be present and green on the landing head, every other check present
 *   must be green too, and no check suite GitHub has opened on the head may be incomplete. Suite
 *   data that cannot be read is waited on, never assumed complete.
 */
/**
 * The names of the checks and statuses a commit carries. For the reviewed head this is the
 * expected set of a landing: it had the length of a review to register all of them.
 */
function checksOn(ctx: Context, sha: string): { names: string[]; passed: string[] } {
  // One object to a line, since a head can carry more check runs than one page holds and a page
  // apiece of JSON arrays is not one JSON document.
  const lines = (argv: string[]) =>
    sh(ctx, argv)
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as { name: string; verdict: string | null });
  const runs = lines([
    'gh',
    'api',
    `repos/${ctx.project.repo}/commits/${sha}/check-runs?per_page=100`,
    '--paginate',
    '--jq',
    '.check_runs[] | {name, verdict: .conclusion}',
  ]);
  const statuses = lines([
    'gh',
    'api',
    `repos/${ctx.project.repo}/commits/${sha}/statuses?per_page=100`,
    '--paginate',
    '--jq',
    '.[] | {name: .context, verdict: .state}',
  ]);
  return reviewedChecks([...runs, ...statuses]);
}

/**
 * What a landing expects from the checks the reviewed head carried. A name is expected to register
 * on the landing head only if a node under it ran at review: a name that was only ever skipped (a job
 * skipped by design, or the jobs of a run made while the pull request was a draft, whose matrix
 * names are not even expanded, as `Tests (${{ matrix.shard }}/3)`) may never register again, and
 * waiting for it holds the landing to the timeout. Which names had passed is kept too: a check that
 * passed for the reviewer and is only skipped on the head that would land has stopped running.
 */
export function reviewedChecks(all: Array<{ name: string; verdict: string | null }>): {
  names: string[];
  passed: string[];
} {
  const ran = all.filter((c) => c.verdict !== 'skipped').map((c) => c.name);
  const passed = all
    .filter((c) => c.verdict === 'success' || c.verdict === 'neutral')
    .map((c) => c.name);
  return { names: [...new Set(ran)], passed: [...new Set(passed)] };
}

/**
 * Whether the base requires a branch to be up to date before it merges, by classic protection or by
 * a ruleset. When it does, a landing catches up on every base movement, release noise included, or
 * GitHub refuses it. Only a base known to require neither skips that: a denied or failed read is not
 * knowledge, so it answers true and the landing catches up as before.
 */
function requiresUpToDate(ctx: Context): boolean {
  let classic: boolean;
  try {
    classic =
      sh(
        ctx,
        [
          'gh',
          'api',
          `repos/${ctx.project.repo}/branches/${ctx.project.baseBranch}/protection/required_status_checks`,
          '--jq',
          '.strict',
        ],
        ctx.repoRoot,
        1,
      ) === 'true';
  } catch (error) {
    // Only GitHub's explicit answer that the branch has no such protection lets the ruleset check decide.
    if (!/Branch not protected|Required status checks not enabled/i.test((error as Error).message))
      return true;
    classic = false;
  }
  if (classic) return true;
  try {
    // The rules in force on the branch, rulesets included; readable with ordinary repository access.
    return (
      sh(
        ctx,
        [
          'gh',
          'api',
          `repos/${ctx.project.repo}/rules/branches/${ctx.project.baseBranch}`,
          '--jq',
          '[.[] | select(.type == "required_status_checks") | .parameters.strict_required_status_checks_policy] | any',
        ],
        ctx.repoRoot,
        1,
      ) === 'true'
    );
  } catch {
    return true;
  }
}

/** The status checks the base branch's protection requires; none when the branch has no such rule. */
export function requiredStatusChecks(
  ctx: Context,
  read: (argv: string[]) => string = (argv) => sh(ctx, argv, ctx.repoRoot, 1),
): string[] {
  try {
    return JSON.parse(
      read([
        'gh',
        'api',
        `repos/${ctx.project.repo}/branches/${ctx.project.baseBranch}/protection/required_status_checks`,
        '--jq',
        '[.contexts[]?, .checks[]?.context] | unique',
      ]),
    ) as string[];
  } catch {
    return []; // no protection, or no right to read it: either way nothing here names a check
  }
}

export async function awaitGreenChecks(
  ctx: Context,
  pr: number,
  say: (message: string) => void,
  expect?: {
    sha: string;
    names?: string[];
    passedAtReview?: string[];
    required?: string[];
    /** A person's `--land`: a check stands on its best completed run on this head, not its newest. */
    bestRun?: boolean;
    /**
     * The first look of a standing approval (`approvedAtHead`): answer on the checks the head
     * carries, and leave the suites GitHub still has open on it to the landing's own wait.
     */
    skipSuites?: boolean;
  },
  /** The tracker read and the wait, replaceable so a test neither shells out nor sleeps. */
  io: {
    read: (argv: string[]) => string;
    sleep: (ms: number) => Promise<void>;
    now: () => number;
  } = { read: (argv) => sh(ctx, argv), sleep: (ms) => Bun.sleep(ms), now: () => Date.now() },
): Promise<string | null> {
  type CheckNode = {
    name?: string;
    context?: string;
    status?: string;
    conclusion?: string;
    state?: string;
    detailsUrl?: string;
    startedAt?: string;
  };
  // A check that ran and was satisfied. SKIPPED and CANCELLED are neither this nor a failure: no
  // verdict was reached, and a name whose every node is one of those has not been checked at all.
  const PASSED = new Set(['SUCCESS', 'NEUTRAL']);
  const RUNNING = new Set(['PENDING', 'EXPECTED', 'IN_PROGRESS', 'QUEUED', 'WAITING', 'REQUESTED']);
  // GitHub renders an unfinished CheckRun with conclusion "" (empty string, not null), so a
  // nullish coalesce would read "" as a verdict and fail-close a merely-running check.
  const classify = (c: CheckNode): 'passed' | 'skipped' | 'cancelled' | 'pending' | 'failed' => {
    const verdict = c.conclusion || c.state || c.status || null;
    if (verdict === null || RUNNING.has(verdict)) return 'pending';
    if (PASSED.has(verdict)) return 'passed';
    if (verdict === 'SKIPPED') return 'skipped';
    // A cancelled run was superseded or stopped, often by the repository's own concurrency rule when
    // a draft is marked ready; it says nothing about the change, so it is waited out, not refused.
    if (verdict === 'CANCELLED') return 'cancelled';
    return 'failed';
  };
  const nameOf = (c: CheckNode) => c.name ?? c.context ?? 'unnamed check';

  const deadline = io.now() + ctx.knobs.checksTimeoutMinutes * 60_000;
  // A check run its provider queued and never started is stuck, not slow, once it has sat that way
  // for `stuckCheckMinutes`: a third-party check can stay queued on GitHub long after its provider's
  // job ended, and waiting out the checks timeout on it only delays the same dead letter. When this
  // wait first saw each check run queued is kept from poll to poll, so how long one has sat there
  // is a fact the wait knows; a run that started, or left the head, is forgotten. Only a check run
  // says queued: a commit status's `PENDING` cannot tell a queued job from a running one, and a run
  // that is `WAITING` or `PENDING` is held by a person's approval or a concurrency rule, not by a
  // provider that never picked it up.
  const stuckAfterMs = (ctx.knobs.stuckCheckMinutes ?? DEFAULT_STUCK_CHECK_MINUTES) * 60_000;
  let queuedSince = new Map<string, number>();
  /** How many nodes each name carried at the last poll that was judged. */
  let listed = new Map<string, number>();
  // A check run's start time, as milliseconds, or nothing when the rollup gives none it can use:
  // `gh` prints year 1 for a run that has none. A GitHub Actions run already has one while it is
  // still queued, and a rerun has its own, so it tells a replacement from the run it replaced.
  const startOf = (c: CheckNode): string => {
    const at = c.startedAt ? Date.parse(c.startedAt) : Number.NaN;
    return Number.isFinite(at) && at > 0 ? String(at) : '';
  };
  /** The check runs queued for `stuckCheckMinutes` of this wait, each by name with how long. */
  const stuckInQueue = (rollup: CheckNode[]): string[] => {
    const now = io.now();
    const seen = new Map<string, number>();
    const count = new Map<string, number>();
    for (const c of rollup) count.set(nameOf(c), (count.get(nameOf(c)) ?? 0) + 1);
    const nth = new Map<string, number>();
    const stuck: string[] = [];
    for (const c of rollup) {
      const name = nameOf(c);
      const place = nth.get(name) ?? 0;
      nth.set(name, place + 1);
      if (c.status !== 'QUEUED' || c.conclusion) continue;
      // The same run from poll to poll by three things: its name; its details link, which is
      // usually the run's own page, or its place among the nodes of its name when it has none; and
      // its start time. A replacement that changes any of them is counted from this poll.
      const started = startOf(c);
      const key = `${name}\u0000${c.detailsUrl || `#${place}`}\u0000${started}`;
      // A name that carries fewer nodes than at the last poll has lost one, and neither a place
      // nor a link two runs share says which: a run with no start time is then counted afresh,
      // not handed the time of the run whose key it now holds. What is left cannot be told apart:
      // a replacement that keeps all three, in a list no shorter, keeps the first sighting.
      const lostOne = (count.get(name) ?? 0) < (listed.get(name) ?? 0);
      const since = lostOne && !started ? now : (queuedSince.get(key) ?? now);
      seen.set(key, since);
      const sat = now - since;
      if (sat >= stuckAfterMs) {
        // Whole minutes; whole seconds under a minute, so a threshold set below one minute does
        // not report a check that sat thirty seconds as queued for 0 minutes.
        const howLong =
          sat < 60_000
            ? `${Math.floor(sat / 1000)} seconds`
            : `${Math.floor(sat / 60_000)} minutes`;
        stuck.push(`${name} (${howLong})`);
      }
    }
    queuedSince = seen;
    listed = count;
    return stuck;
  };
  const wait = async (why: string, ms: number): Promise<string | null> => {
    const left = deadline - io.now();
    if (left <= 0) return `${why}, after ${ctx.knobs.checksTimeoutMinutes} minutes`;
    say(`${why}; waiting`);
    // Slept a second at a time: a stop must unwind this lane, and release its claim, well inside
    // the time the signal handler waits, not at the end of a thirty second nap or a checks timeout.
    await stoppableSleep(Math.min(ms, left), io.sleep);
    return null;
  };
  type Suite = { app: string; runs: number };
  /**
   * Suites GitHub has opened on the head that are not complete; null when they cannot be read. A
   * tracker that could not be reached is not that: the read is made again like the rollup's, and
   * one that outlasts the retries is thrown as the transport failure it is.
   */
  const openSuites = async (sha: string): Promise<Suite[] | null> => {
    try {
      // Every page, whole, in one array. No `--jq`: under it gh runs a gateway's HTML error page
      // through the JSON parser and prints the parse error with no status, and an outage has to
      // arrive as one. A head can carry more suites than one page holds, and a read that stops
      // short must not look like a head with nothing open, so the suites seen have to add up to
      // the total GitHub reports.
      const raw = await readThroughOutage(
        () =>
          io.read([
            'gh',
            'api',
            '--paginate',
            '--slurp',
            `repos/${ctx.project.repo}/commits/${sha}/check-suites?per_page=100`,
          ]),
        say,
        io,
        deadline,
      );
      // A page as GitHub documents it. The answer is held to it below: anything else throws or
      // fails the count, and is suites that cannot be read.
      type Page = {
        total_count: number;
        check_suites: {
          status: string;
          app: { slug: string } | null;
          latest_check_runs_count: number;
        }[];
      };
      const pages = JSON.parse(raw) as Page[];
      const whole =
        pages.length > 0 &&
        pages.every((page) => page.total_count === pages[0].total_count) &&
        pages.reduce((sum, page) => sum + page.check_suites.length, 0) === pages[0].total_count;
      if (!whole) return null;
      const open = pages
        .flatMap((page) => page.check_suites)
        .filter((suite) => suite.status !== 'completed')
        .map((suite) => ({
          app: suite.app?.slug ?? 'unknown app',
          runs: suite.latest_check_runs_count,
        }));
      return open.every((s) => typeof s.app === 'string' && Number.isFinite(s.runs)) ? open : null;
    } catch (error) {
      if (error instanceof TransportFailure || error instanceof RunStopping) throw error;
      return null;
    }
  };
  // GitHub opens a suite for every installed app on every push, and an app that runs nothing here
  // leaves its suite queued with no run in it for ever. Which apps those are is written down, like
  // the checks: no age says a first run is not still on its way. The list is a person's word that
  // the app runs nothing here, not a detection; a first run that registers after the landing has
  // passed is not seen. While the gate still waits, a listed app's suite holds once it has a run.
  const idleApps = new Set(ctx.knobs.idleCheckSuiteApps ?? []);
  const holds = (suite: Suite) => suite.runs > 0 || !idleApps.has(suite.app);
  const passedOver = new Set<string>();
  // The authority on what complete looks like is a list somebody wrote down: the config's, or the
  // base branch's required status checks. What the reviewed head happened to carry is added to it
  // but cannot stand in for it, since a fast review sees a partly registered list too.
  const authoritative = [
    ...new Set([...(ctx.knobs.requiredChecks ?? []), ...(expect?.required ?? [])]),
  ];
  if (expect && ctx.knobs.checks !== 'none' && authoritative.length === 0) {
    return `nothing names the checks this landing must pass: the config lists no requiredChecks and ${ctx.project.baseBranch} requires no status checks (a repository that runs no checks says so with checks: 'none')`;
  }
  const expected = [...new Set([...authoritative, ...(expect?.names ?? [])])];
  for (;;) {
    // A read the tracker could not answer says nothing about the checks: it is made again with
    // backoff, inside the checks deadline. One that outlasts the retries is thrown as a transport
    // failure, which no queue takes (`recordThrow`).
    const raw = await readThroughOutage(
      () => io.read(['gh', 'pr', 'view', String(pr), '--json', 'statusCheckRollup,headRefOid']),
      say,
      io,
      deadline,
    );
    const view = JSON.parse(raw) as { statusCheckRollup: CheckNode[] | null; headRefOid: string };
    const rollup: CheckNode[] = view.statusCheckRollup ?? [];
    if (expect && view.headRefOid !== expect.sha) {
      const gaveUp = await wait('the pull request does not show the landing head yet', 15_000);
      if (gaveUp) return gaveUp;
      continue;
    }
    if (rollup.length === 0 && (ctx.knobs.checks === 'none' || !expect)) return null;

    // A person's `--land` judges each check by its best completed run on this head: a name a run
    // passed under has passed, whatever a newer run under it did or is still doing. A second run on
    // an unchanged head that lost its runner is then no verdict on a change the first one passed.
    const passedNames = new Set(rollup.filter((c) => classify(c) === 'passed').map(nameOf));
    const judged = expect?.bestRun ? rollup.filter((c) => !passedNames.has(nameOf(c))) : rollup;
    const failed = judged.filter((c) => classify(c) === 'failed');
    if (failed.length > 0) {
      return `checks failed: ${failed.map((c) => `${nameOf(c)} (${c.conclusion || c.state || c.status})`).join(', ')}`;
    }

    const pending = judged.filter((c) => classify(c) === 'pending');
    // Judged, not the whole rollup: under a person's `--land` a rerun queued under a name a run
    // already passed is neither waited on nor stuck.
    const stuck = stuckInQueue(judged);
    if (stuck.length > 0) {
      return `check(s) stuck in queued, never started while this landing watched: ${stuck.join(', ')}; a check queued for stuckCheckMinutes (${stuckAfterMs / 60_000}) is not waited on to the checks timeout`;
    }
    if (pending.length > 0) {
      const gaveUp = await wait(
        `checks still unfinished: ${pending.map(nameOf).join(', ')}`,
        30_000,
      );
      if (gaveUp) return gaveUp;
      continue;
    }

    // A head can carry several nodes under one name: a run the repository cancelled, the skipped
    // jobs of a run made while the pull request was a draft, and the run that counts. Judged by
    // name, then: a name passes on a node that passed. A name somebody expects is not satisfied by
    // being skipped, or a landing could merge with no check having run; a cancelled node with no
    // passing sibling has no verdict either. Which names must have run: the written list, the
    // config's and the base branch's, and every check that had passed on the head the reviewer read.
    // Not every name that head carried: a repository can have jobs skipped on every pull request by
    // design (a release, a deploy on push), those were skipped at review too, and waiting for them
    // to pass would hold every landing to the timeout. A check that passed at review and is only
    // skipped now is the other case: it stopped running, and the approval counted on it.
    const mustRun = new Set([...authoritative, ...(expect?.passedAtReview ?? [])]);
    const byName = new Map<string, Array<ReturnType<typeof classify>>>();
    for (const c of rollup) byName.set(nameOf(c), [...(byName.get(nameOf(c)) ?? []), classify(c)]);
    const unjudged = [...byName.entries()]
      .filter(
        ([name, kinds]) =>
          !kinds.includes('passed') && (kinds.includes('cancelled') || mustRun.has(name)),
      )
      .map(([name, kinds]) => `${name} (${[...new Set(kinds)].join(' and ')})`);
    if (unjudged.length > 0) {
      const gaveUp = await wait(
        `no check has reached a verdict under: ${unjudged.join(', ')}`,
        30_000,
      );
      if (gaveUp) return gaveUp;
      continue;
    }

    // Everything visible has passed. It is the whole list only when every expected check is in it
    // and nothing GitHub has opened on this head is still running or still to register.
    if (!expect) return null;
    const present = new Set(rollup.map(nameOf));
    const missing = expected.filter((name) => !present.has(name));
    if (missing.length > 0) {
      const gaveUp = await wait(
        `expected check(s) have not registered on the landing head: ${missing.join(', ')}`,
        15_000,
      );
      if (gaveUp) return gaveUp;
      continue;
    }
    // Asked ahead of a landing, with no time to wait: nothing the head carries is failed or
    // unfinished, and every expected check is there. A suite still open is then a later run under
    // names that already passed, or a check still to register, and both are the landing's to wait
    // on and to judge.
    if (expect.skipSuites) return null;
    const open = await openSuites(expect.sha);
    const holding = open?.filter(holds) ?? [];
    for (const suite of open ?? []) {
      if (holds(suite) || passedOver.has(suite.app)) continue;
      passedOver.add(suite.app);
      say(
        `the ${suite.app} check suite is open with no run in it, and the config lists ${suite.app} in idleCheckSuiteApps; not waiting on it`,
      );
    }
    if (open !== null && holding.length === 0) return null;
    const gaveUp = await wait(
      open === null
        ? 'the check suites of the landing head cannot be read'
        : `check suite(s) on the landing head have not finished: ${holding.map((suite) => (suite.runs > 0 ? suite.app : `${suite.app} (no run in it; an app that runs nothing here belongs in idleCheckSuiteApps)`)).join(', ')}`,
      15_000,
    );
    if (gaveUp) return gaveUp;
  }
}

/**
 * The base commit a merge landed on, when it is not the one this lane last fetched; null when the
 * merge landed on the base the lane held, or when it cannot be told (which is logged, not guessed).
 */
function landedOnUnseenBase(
  ctx: Context,
  pr: number,
  seen: string,
  say: (message: string) => void,
): string | null {
  try {
    const mergeCommit = sh(ctx, [
      'gh',
      'pr',
      'view',
      String(pr),
      '--json',
      'mergeCommit',
      '--jq',
      '.mergeCommit.oid',
    ]);
    const landedOn = sh(ctx, [
      'gh',
      'api',
      `repos/${ctx.project.repo}/commits/${mergeCommit}`,
      '--jq',
      '.parents[0].sha',
    ]);
    if (!landedOn || landedOn === seen) return null;
    say(
      `merged onto ${landedOn.slice(0, 10)}, but this lane last saw ${ctx.project.baseBranch} at ${seen.slice(0, 10)}: something else landed in between, and the combination is unverified`,
    );
    return landedOn;
  } catch (error) {
    say(
      `could not tell which base commit the merge landed on: ${(error as Error).message.split('\n')[0]}`,
    );
    return null;
  }
}

/**
 * The integration queue: the pull master.
 *
 * Coding is the concurrent part of this loop. Everything downstream of "I think this is done" is
 * sequential, one branch at a time, because the base branch is shared and a review is only good for
 * the commit it read. Bringing a branch up to date, reviewing it, and merging it all happen inside
 * this queue, so nothing can move the branch or the base between the read and the merge.
 */

export function serializePullMaster<T>(
  ctx: Context,
  issue: Issue,
  say: (message: string) => void,
  action: () => Promise<T>,
): Promise<T> {
  // A landing can wait on checks for as long as the timeout, and the lanes behind it are silent
  // meanwhile; each says once whom it is waiting behind, on the console and on its card.
  // A place in the line is taken at once, not when the turn comes, so two lanes that join in the
  // same tick still see each other.
  ctx.landingLine ??= [];
  const line = ctx.landingLine;
  const holder = line[0];
  line.push(issue.number);
  if (holder !== undefined) {
    say(`waiting for the landing line behind #${holder}`);
    // The note goes on the card where it already is: a rejected review queues here too, and it
    // is not Approved. A card this pipeline never placed is left to the driver.
    const lane = lastLane.get(laneKeyOf(ctx, issue.number));
    if (lane) move(ctx, issue, lane, `waiting for the landing line behind #${holder}`);
  }
  const held = async () => {
    try {
      // The wait for the line can outlast a lease; what was true when the lane joined is asked again.
      holdLease(ctx, issue.number, 'take its turn in the landing line');
      return await action();
    } finally {
      line.splice(line.indexOf(issue.number), 1);
    }
  };
  const next = ctx.integrationQueue.then(held, held);
  ctx.integrationQueue = next.catch(() => undefined);
  return next;
}

/**
 * Upstream is more correct until this work is merged. No seat begins on a lane that lacks the
 * current base: not a revision, not a review, not a merge. A lane that is behind at all merges the
 * base in (never a rebase) and pushes; what that costs is decided separately, by whether the
 * movement reached the paths the proof or the approval covers.
 *
 * `since` is the commit the standing proof or verdict was pinned to. Returns null when the lane
 * already holds the base; `conflict` when the merge could not apply, which the pipeline never
 * resolves itself; otherwise the head before and after, and the overlap: the incoming files
 * inside the import closure of this work on either side of the merge, or a global invalidator. An empty overlap means the
 * world did not move beneath the proof; a non-empty one means it did.
 */
export type CaughtUp = {
  before: string;
  after: string;
  overlap: string[];
  netChangeIntact: boolean;
};

function netChangeId(cwd: string, baseSha: string, head: string): string {
  // The branch's own change against the base it contains, as a patch id: stable across a merge
  // that brought in only files this work does not touch. Two argument-array processes, no shell:
  // a configured ref is data and must never be read as syntax.
  const diff = Bun.spawnSync(['git', 'diff', `${baseSha}...${head}`], {
    cwd,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (diff.exitCode !== 0) return '';
  const id = Bun.spawnSync(['git', 'patch-id', '--stable'], {
    cwd,
    stdin: diff.stdout,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return id.stdout.toString().trim().split(/\s+/)[0] ?? '';
}

/** Pull requests whose boundary waiver is already on the thread: a reproof re-enters the landing, and the note says it once. */
const waiverNoted = new Set<number>();

export async function catchUp(
  ctx: Context,
  issue: Issue,
  cwd: string,
  since: string,
  say: (message: string) => void,
  why: string,
  options: { skipNoise?: boolean } = {},
): Promise<CaughtUp | 'conflict' | null> {
  // A catch-up merges the base in and pushes the lane's branch; every wait in a landing can
  // outlast the lease, so every catch-up asks for it first.
  await yieldToStop(`catch up ${why}`);
  holdLease(ctx, issue.number, `catch up ${why}`);
  if (ctx.dryRun) return null;
  // One fetch, one commit: the behind check, the overlap, the contribution comparison, and the
  // merge all use this base. A base that moves again meanwhile is the next catch-up's business.
  const baseSha = fetchBase(ctx, cwd);
  const behind = behindBase(ctx, cwd, baseSha);
  if (behind.length === 0) return null;
  if (options.skipNoise && behindBeyondNoise(ctx, cwd, baseSha).length === 0) {
    say(
      `the base moved only by release noise (${behind.slice(0, 3).join(', ')}); the merge brings it in, so no catch-up`,
    );
    return null;
  }
  // The net change is judged before the merge: afterwards the merge base is the base's own tip.
  // The overlap is judged on both trees, since the merged one can resolve an import differently.
  const overlapBefore = staleAgainstBase(ctx, cwd, since, baseSha);
  const before = sh(ctx, ['git', 'rev-parse', 'HEAD'], cwd);
  const idBefore = netChangeId(cwd, baseSha, before);
  say(
    `the base moved (${behind.slice(0, 3).join(', ')}${behind.length > 3 ? `, and ${behind.length - 3} more` : ''}); catching up ${why}`,
  );
  await yieldToStop(`catch up ${why}`);
  move(ctx, issue, 'F2', `catching up ${why}`);
  if (!updateFromBase(ctx, cwd, baseSha)) {
    await yieldToStop(`settle catch-up conflict ${why}`);
    return 'conflict';
  }
  const after = sh(ctx, ['git', 'rev-parse', 'HEAD'], cwd);
  const idAfter = netChangeId(cwd, baseSha, after);
  const overlap = [...new Set([...overlapBefore, ...staleAgainstBase(ctx, cwd, since, baseSha)])];
  return { before, after, overlap, netChangeIntact: idBefore !== '' && idBefore === idAfter };
}

/**
 * The one commit of the base a lane head holds: its best common ancestor with the base's tip. Or
 * the reason there is no such one.
 *
 * The base only moves forward, so each tip `updateFromBase` merges contains the one before, and the
 * lane holds one. A lane that merged in two commits of the base apart, neither containing the
 * other, has two best common ancestors with it. A three-dot diff measures from one of them, git
 * picks which, and what the other brought in is then no part of the movement it shows.
 */
function heldBase(
  ctx: Context,
  cwd: string,
  at: string,
  baseTip: string,
): string | { reprove: string } {
  const [held, ...others] = (probeGit(cwd, ['merge-base', '--all', at, baseTip]) ?? '')
    .split('\n')
    .filter(Boolean);
  if (!held)
    return {
      reprove: `the lane at ${at.slice(0, 12)} shares no history with ${ctx.project.baseBranch}`,
    };
  if (others.length > 0)
    return {
      reprove: `the lane at ${at.slice(0, 12)} holds ${others.length + 1} commits of ${ctx.project.baseBranch} with none containing another (${[
        held,
        ...others,
      ]
        .map((sha) => sha.slice(0, 12))
        .sort()
        .slice(0, 3)
        .join(', ')}), so no one base says what was merged in beneath the proof`,
    };
  return held;
}

/**
 * The lane heads each catch-up since the proved head started from, oldest first, or the reason the
 * commits between the two are not catch-ups alone.
 *
 * A catch-up is what `updateFromBase` leaves: one merge, whose first parent is the lane, whose
 * second is a commit of the base, and whose tree is exactly what git makes of the two by itself.
 * Reachability and a patch id cannot say that. An ordinary commit sits above the proved head as a
 * merge does, a merge can carry an edit of its own, and a patch id does not see spacing, so each
 * step down the lane's first-parent line is held to all three, and then to the patch id a live
 * catch-up compares across its merge.
 *
 * Each head a catch-up started from also has to hold one commit of the base (see `heldBase`): the
 * patch id here and the movement `caughtUpSinceProof` judges are both measured from it.
 */
function catchUpsSince(
  ctx: Context,
  cwd: string,
  provedSha: string,
  head: string,
  baseTip: string,
): string[] | { reprove: string } {
  const starts: string[] = [];
  for (let at = head; at !== provedSha; ) {
    const name = at.slice(0, 12);
    const [first, second, ...more] = (probeGit(cwd, ['rev-list', '--parents', '-n', '1', at]) ?? '')
      .split(' ')
      .slice(1);
    if (!first || !second || more.length > 0)
      return {
        reprove: `${name}, a commit on the lane since the proved head (${provedSha.slice(0, 12)}), is not a merge of ${ctx.project.baseBranch} into it`,
      };
    if (probeGit(cwd, ['merge-base', '--is-ancestor', provedSha, first]) === null)
      return {
        reprove: `the proved head (${provedSha.slice(0, 12)}) is not on the lane's own line of commits: ${name} merged it in from the side`,
      };
    if (probeGit(cwd, ['merge-base', '--is-ancestor', second, baseTip]) === null)
      return {
        reprove: `${name} merged in ${second.slice(0, 12)}, which ${ctx.project.remote}/${ctx.project.baseBranch} does not contain`,
      };
    const startedFrom = heldBase(ctx, cwd, first, baseTip);
    if (typeof startedFrom !== 'string') return startedFrom;
    // Git merges the two parents again, into a tree and nothing else: no index, no working tree.
    // A conflict exits non-zero, and a hand's resolution of one is an edit nobody proved.
    const merged = probeGit(cwd, ['merge-tree', '--write-tree', '--no-messages', first, second]);
    if (merged === null || merged !== probeGit(cwd, ['rev-parse', `${at}^{tree}`]))
      return {
        reprove: `${name} is not what merging ${second.slice(0, 12)} into ${first.slice(0, 12)} makes by itself: the merge conflicted, or it carries edits of its own`,
      };
    const contributed = netChangeId(cwd, second, first);
    if (contributed === '' || contributed !== netChangeId(cwd, second, at))
      return { reprove: `the catch-up ${name} changed what the branch contributes` };
    starts.unshift(first);
    at = first;
  }
  return starts;
}

/**
 * What a resumed lane's recorded proof is worth at the head the lane now holds. A dead run may have
 * merged the base in on top of the head its prover proved, and the judgement it made of that merge
 * died with it, so it is made again here from what git holds.
 *
 * Null when the lane still sits at the proved head. A `CaughtUp`, always a clean one, when every
 * commit since is a catch-up (see `catchUpsSince`) and none of them reached what the proof covers.
 * Otherwise the reason the proof has to be reacquired before any review: no head was recorded, git
 * cannot place it beneath this one, a commit since is not a merge of the base that git made by
 * itself, a lane head since holds no one commit of the base, or a catch-up reached the work.
 *
 * Each catch-up is judged, not the net movement across them: a base change to a covered path that a
 * later catch-up put back was still merged beneath the proof, and the net movement does not show
 * it. For each, the movement from the base its lane head held to the base the lane holds now is
 * judged; whichever catch-up last touched a path names it there. That holds only while each of
 * those is one commit (see `heldBase`), so the head and every head a catch-up started from are held
 * to that first.
 *
 * A live catch-up intersects the incoming change with the closure of the tree before the merge as
 * well as the merged one. Only the last merged tree is on disk here, and it cannot place a path the
 * base removed, so a removal in any catch-up since the proved head is never judged clean.
 */
export function caughtUpSinceProof(
  ctx: Context,
  cwd: string,
  provedSha: string | undefined,
): CaughtUp | { reprove: string } | null {
  // The recorded head is an agent's word until git vouches for it, and it is data: only a full
  // object name ever reaches git's arguments.
  if (typeof provedSha !== 'string' || !/^[0-9a-f]{40,64}$/.test(provedSha))
    return { reprove: 'its lane records no head the proof was captured at' };
  const head = sh(ctx, ['git', 'rev-parse', 'HEAD'], cwd);
  if (provedSha === head) return null;
  if (probeGit(cwd, ['merge-base', '--is-ancestor', provedSha, head]) === null)
    return {
      reprove: `the head its proof records (${provedSha.slice(0, 12)}) is not beneath the head the lane holds (${head.slice(0, 12)})`,
    };
  // The base this lane already holds, however far the base has moved since: what is still to come
  // is the next catch-up's to judge.
  const baseTip = fetchBase(ctx, cwd);
  const held = heldBase(ctx, cwd, head, baseTip);
  if (typeof held !== 'string') return held;
  const starts = catchUpsSince(ctx, cwd, provedSha, head, baseTip);
  if (!Array.isArray(starts)) return starts;
  for (const start of starts) {
    const removed = sh(
      ctx,
      ['git', 'diff', '--no-renames', '--diff-filter=D', '--name-only', `${start}...${held}`],
      cwd,
    );
    if (removed)
      return {
        reprove: `the base merged in since the proved head removed files (${removed.split('\n').slice(0, 3).join(', ')}), and only the tree the proof was captured on could say whether it covered them`,
      };
    const overlap = staleAgainstBase(ctx, cwd, start, held);
    if (overlap.length > 0)
      return {
        reprove: `the base merged in since the proved head reached what the proof covers (${overlap.slice(0, 3).join(', ')})`,
      };
  }
  return { before: provedSha, after: head, overlap: [], netChangeIntact: true };
}

export type Reviewed = { review: ReviewResult; reviewedSha: string };
/** A review that produced no trusted verdict says which dead-letter queue owns the reason. */
export type DeadLetter = { dlq: DlqPhase; reason: string };
/**
 * `park` hands the landing to a person (the merge boundary, or the issue changed under the review),
 * and carries the approval the boundary parked, when it is the boundary's and the change was classified;
 * `dlq` is a landing the machine could not complete (a conflict, red checks, a failed smoke, a
 * refused line, an unreported merge), which the landing queue's triage may retry.
 */
export type Landing =
  | 'merged'
  | 'revise'
  | 'stale'
  | { reproof: CaughtUp }
  | { park: string; approved?: Approval }
  | { dlq: string };

/** How long the smoke command may run before the landing is a dead letter as unbootable. */

/**
 * Judge one branch. Runs outside the queue, so reviews overlap.
 *
 * This performs no git writes and no merge. It reads the tree as it stands, records the commit it
 * read, and returns the verdict; whether that verdict still applies at merge time is the pull
 * master's question, not this one's. Keeping review out of the serial section is what stops one
 * long review from holding up every other lane behind it.
 */
async function review(
  ctx: Context,
  issue: Issue,
  pr: number,
  cwd: string,
  say: (message: string) => void,
  round: number,
  /** The clean catch-up made just before this review, if one was. */
  beneath?: ProvedBeneath,
  /** An approval already standing on this head (`approvedAtHead`): it is the verdict, and no reviewer runs. */
  standing?: Reviewed,
): Promise<Reviewed | DeadLetter> {
  if (standing) return standing;
  // A draft is the worker's own statement that the work is not finished. Reviewing one wastes the
  // review and, worse, can approve a branch the worker still intends to push to.
  if (isDraft(ctx, pr)) {
    say('worker left the pull request in draft; treating it as incomplete');
    move(ctx, issue, 'D3', `PR #${pr} left in draft`);
    return {
      dlq: 'work',
      reason: `The worker reported a fix but left pull request #${pr} in draft, which is its own statement that the work is not finished.`,
    };
  }

  // A dirty tree means checks run against files that are not in the pull request: a worker's
  // uncommitted edit could make the reviewer's re-run pass while the clean remote commit fails.
  const dirty = dirtyPaths(ctx, cwd);
  if (dirty.length > 0) {
    say(
      'worktree has uncommitted changes; a review here would judge code that is not in the pull request',
    );
    return {
      dlq: 'work',
      reason: `The worker left uncommitted changes in its worktree (${dirty.slice(0, 5).join(', ')}), so a review would judge code that is not in pull request #${pr}.`,
    };
  }

  // The startup check holds the reviewer to this run's worker, but the pull request may hold work an
  // earlier run coded on a roster since changed; the markers on its head branch, named as GitHub
  // names it, record every maker that coded it.
  if (!ctx.dryRun) {
    const reviewer = pipelineSeat(ctx, 'reviewer');
    const { headRefName } = JSON.parse(
      sh(ctx, ['gh', 'pr', 'view', String(pr), '--json', 'headRefName']),
    ) as { headRefName: string };
    const refusal = provenanceRefusal(
      trackerIo(ctx).view(issue.number),
      ctx.botLogin,
      headRefName,
      seatMaker(reviewer),
    );
    if (refusal) {
      say(`not reviewed by ${seatLabel(reviewer)}: ${refusal}`);
      return {
        dlq: 'review',
        reason: `Pull request #${pr} is not reviewed by ${seatLabel(reviewer)} (${seatMaker(reviewer)}): ${refusal}. A review needs a model of another maker than every coder's; redrive it with such a reviewer.`,
      };
    }
  }

  const reviewedSha = sh(ctx, ['git', 'rev-parse', 'HEAD'], cwd);
  move(ctx, issue, 'E2', `round ${round}, PR #${pr} at ${reviewedSha.slice(0, 10)}`);
  // The note vouches for one merge; a lane that moved since the catch-up is judged at its own head.
  const verdict = await runReviewer(
    ctx,
    issue.number,
    pr,
    cwd,
    round,
    beneath?.head === reviewedSha ? beneath : undefined,
  );
  if (!verdict) {
    say('reviewer wrote no verdict');
    return {
      dlq: 'review',
      reason: `The reviewer produced no trusted verdict on pull request #${pr} at ${reviewedSha.slice(0, 10)}.`,
    };
  }
  // A verdict that is not merge is explained by what blocks it, not by how good the evidence was.
  const why =
    verdict.decision !== 'merge' && verdict.blocking.length > 0
      ? verdict.blocking.join(' | ')
      : verdict.adequacy;
  say(`review: ${verdict.decision}; ${why}`);
  if (verdict.decision === 'merge')
    move(ctx, issue, 'F1', `approved at ${reviewedSha.slice(0, 10)}`);
  return { review: verdict, reviewedSha };
}

/**
 * The pull master's turn: decide whether a finished review still applies, and if it does, merge.
 *
 * Exactly one of these runs at a time, because the base branch is shared. It holds no agent and
 * spawns none, so the serial section is short by construction.
 *
 * Freshness is judged against the reviewed commit rather than the current head. A branch that is
 * merely behind is left alone; per the freshness rule a receipt is true as of the commit it was
 * captured at, so upstream movement that does not reach this work leaves it standing. Movement that
 * does reach it invalidates the proof, so the branch catches up and is judged again.
 */
async function land(
  ctx: Context,
  issue: Issue,
  pr: number,
  touches: WorkerResult['touches'],
  reviewed: Reviewed,
  cwd: string,
  say: (message: string) => void,
  ceiling: number = DEFAULT_MAX_POINTS,
  /** False when a rejection here would spend the issue's last review round. */
  revisionFollows = true,
): Promise<Landing> {
  const { review: verdict, reviewedSha } = reviewed;
  // The reads that led here are synchronous, so a signal that arrived during them has not been
  // heard yet. Heard now, before the draft flip below and before any read of this landing's own.
  await yieldToStop(`land PR #${pr}`);

  // Rejections are judged before freshness, because staleness invalidates an approval and not a
  // rejection. A proof is pinned to the commit it was captured at, so movement into that commit can
  // make an approval describe something other than what would land; a rejection names a gap in the
  // work, and the base moving does not fill it. Re-reviewing one just re-derives it: the branch blocks,
  // catches up, and blocks again for the same reason.
  //
  // `gather-more` says the evidence is short; `block` says the change is. Both spend a round, both
  // go back to the author, and the per-issue budget bounds the retries with the DLQ underneath.
  if (verdict.decision === 'block' || verdict.decision === 'gather-more') {
    // The rejection that spends the last round is followed by no revision: the pull request stays
    // ready for the person who reads the dead letter, and nothing is caught up for nobody.
    if (!revisionFollows) return 'revise';
    // Back to draft before anything is pushed: the catch-up below and the revision pushes that
    // follow must not each spend a CI run on a pull request still marked ready.
    mutate(ctx, `return PR #${pr} to draft for revision`, [
      'gh',
      'pr',
      'ready',
      String(pr),
      '--undo',
    ]);
    // A revision never begins on a stale lane: whatever the base changed, the author revises
    // against current code rather than against the base as it stood when this branch started.
    if ((await catchUp(ctx, issue, cwd, reviewedSha, say, 'before the revision')) === 'conflict') {
      // A dead letter must not sit in draft: the person reading it would find a branch the CI
      // guard is configured to skip, and nothing else would ever flip it back.
      mutate(ctx, `mark PR #${pr} ready again before the dead letter`, [
        'gh',
        'pr',
        'ready',
        String(pr),
      ]);
      say(`conflicts with ${ctx.project.baseBranch}; a human has to resolve it`);
      return { dlq: `the branch conflicts with ${ctx.project.baseBranch}` };
    }
    return 'revise';
  }

  // From here the verdict is `merge`. Nothing lands that lacks the current base: a lane behind at
  // all merges the base in first, and what lands is a head that contains everything upstream has.
  // Whether the approval survives that is the freshness question. Movement inside the work's
  // import closure, or a global invalidator, means the approval no longer describes what would
  // land, and the head is judged again. Movement outside it leaves the approval standing, provided
  // the branch's own change is byte-identical across the merge; the landing head is then the
  // caught-up one, and the checks below are waited on for that head, not the reviewed one.
  // The boundary is a fact about the change itself, so it is asked once, before anything waits.
  const effective = effectiveTouches(ctx, touches, verdict.touches, cwd);
  // That read diffs the lane, synchronously: a signal that arrived during it is heard before the
  // waiver note or the park below.
  await yieldToStop(`settle the merge boundary on PR #${pr}`);
  const touched = effective?.join(', ') ?? 'unstated';
  if (
    !mergeAllowed(ctx, effective) &&
    boundaryWaived(ctx.landPastBoundary, issue.number, effective)
  ) {
    // A person cleared this landing past the boundary; every gate below still holds, and a missing
    // classification is not waived (boundaryWaived fails closed on it).
    say(
      `the merge boundary would park this (autoMerge: ${ctx.knobs.autoMerge}, touches ${touched}); a person cleared it with --land`,
    );
    if (!waiverNoted.has(pr)) {
      waiverNoted.add(pr);
      mutate(ctx, `note the boundary waiver on PR #${pr}`, [
        'gh',
        'pr',
        'comment',
        String(pr),
        '--body',
        `Cleared by a person to land past the merge boundary (\`fix.ts --land\`): autoMerge is ${ctx.knobs.autoMerge} and this change touches ${touched}. It merges only if the freshness, check, smoke, and line gates all pass.`,
      ]);
    }
  } else if (!mergeAllowed(ctx, effective)) {
    mutate(
      ctx,
      `park PR #${pr} (autoMerge: ${ctx.knobs.autoMerge}, touches ${effective?.join(', ') ?? 'unstated'})`,
      ['gh', 'pr', 'edit', String(pr), '--add-label', 'loop/parked'],
    );
    return {
      park: `autoMerge is ${ctx.knobs.autoMerge} and the change touches ${effective?.join(', ') ?? 'categories nobody stated'}`,
      // The commit the approval was given at and the classification judged here, for the park's
      // record. A missing classification names none: `--land` never waives that park.
      approved:
        effective && effective.length > 0
          ? { pr, sha: reviewedSha, touches: effective }
          : undefined,
    };
  }

  // The approval is pinned to the commit the reviewer read. Anything pushed to the lane since then
  // was never judged, and a catch-up that started from it would carry it in under the approval.
  if (!ctx.dryRun && sh(ctx, ['git', 'rev-parse', 'HEAD'], cwd) !== reviewedSha) {
    say(
      'the lane moved past the reviewed commit; the approval no longer describes what would land',
    );
    return 'stale';
  }

  // Single file, and upstream is checked each time. Every pass catches up, runs the gates on the
  // head that would land, and then looks upstream once more: checks, smoke, and a paused line can
  // each take long enough for another merge to land, and a head that lacks it must not merge.
  let landingSha = reviewedSha;
  // What complete looks like, read before anything moves the head: the checks the reviewed head carried.
  const reviewedChecks =
    ctx.dryRun || ctx.knobs.checks === 'none'
      ? { names: [], passed: [] }
      : checksOn(ctx, reviewedSha);
  const requiredByBase = ctx.dryRun || ctx.knobs.checks === 'none' ? [] : requiredStatusChecks(ctx);
  // Release noise on the base is merged in by the merge itself, unless protection insists on an up-to-date branch.
  const skipNoise = !ctx.dryRun && !requiresUpToDate(ctx);
  /** The base commit this lane held at its last look upstream. */
  let baseSeen = '';
  for (let pass = 0; ; pass++) {
    const caught = await catchUp(ctx, issue, cwd, landingSha, say, 'before the merge', {
      skipNoise,
    });
    if (caught === 'conflict') {
      say(`conflicts with ${ctx.project.baseBranch}; a human has to resolve it`);
      return { dlq: `the branch conflicts with ${ctx.project.baseBranch}` };
    }
    if (caught) {
      // The catch-up is already merged and pushed, so the next pass's own catch-up finds nothing
      // behind; it is handed back whole, so the proof is reacquired rather than only re-reviewed.
      if (caught.overlap.length > 0) {
        say(
          `base moved into this work (${caught.overlap.join(', ')}); the approval no longer describes what would land`,
        );
        return { reproof: caught };
      }
      if (!caught.netChangeIntact) {
        say(
          'the catch-up changed what this branch contributes; the approval no longer describes what would land',
        );
        return { reproof: caught };
      }
      say(
        `base moved outside this work; the approval stands and the landing head is ${caught.after.slice(0, 10)}`,
      );
      landingSha = caught.after;
    }

    const mismatch = await pullRequestMatchesReview(ctx, pr, issue.number, cwd, landingSha);
    if (mismatch) {
      say(`refusing to merge PR #${pr}: ${mismatch}`);
      return { dlq: mismatch };
    }

    // A failing or unfinished build never merges, whatever the review said. The reviewer watched
    // checks too, but its answer ages: any catch-up since the verdict pushed a head whose CI run
    // started fresh, and this is the last moment anything looks. Waiting here blocks the serial
    // queue, which is honest; a merge may not outrun its own build.
    // Every gate below takes time, and anything that lands meanwhile leaves this head behind. So
    // upstream is looked at after each one, before the card enters the next lane: a card is never
    // in Smoke or Merging lacking the base, and a stale one goes straight back to the catch-up.
    const lookUpstream = (after: string): 'fresh' | 'again' | { dlq: string } => {
      if (ctx.dryRun) return 'fresh';
      // The commit fetched is the commit compared and the commit remembered. The remote-tracking
      // ref is shared with every other lane, so reading it again could name a commit never checked.
      const checked = fetchBase(ctx, cwd);
      if (
        (skipNoise ? behindBeyondNoise(ctx, cwd, checked) : behindBase(ctx, cwd, checked))
          .length === 0
      ) {
        baseSeen = checked;
        return 'fresh';
      }
      if (pass >= MAX_BASE_REFRESHES) {
        return {
          dlq: `the base moved ${pass + 1} times while this landing waited on its gates; it needs a quiet base or a person`,
        };
      }
      say(`the base moved ${after}; catching up again before anything else`);
      return 'again';
    };

    move(ctx, issue, 'F3', `PR #${pr} at ${landingSha.slice(0, 10)}`);
    const notGreen = await awaitGreenChecks(
      ctx,
      pr,
      say,
      ctx.dryRun
        ? undefined
        : {
            sha: landingSha,
            names: reviewedChecks.names,
            passedAtReview: reviewedChecks.passed,
            required: requiredByBase,
            bestRun: ctx.landPastBoundary === issue.number,
          },
    );
    holdLease(ctx, issue.number, 'act on the checks of the landing head');
    if (notGreen) {
      say(`refusing to merge PR #${pr}: ${notGreen}`);
      return { dlq: notGreen };
    }

    const afterChecks = lookUpstream('while the checks ran');
    if (afterChecks === 'again') continue;
    if (afterChecks !== 'fresh') return afterChecks;

    // A green build is not a booted result. A change can compile, type-check, and pass every test
    // and still fail the moment the result starts, because nothing above ever started it. The smoke
    // command is the repository's own "boot it and hit it once", run in the lane against the exact
    // head that would land. Optional; a repository with nothing to boot leaves it unset.
    if (ctx.project.smokeCommand) {
      say(`running the smoke command: ${ctx.project.smokeCommand}`);
      move(ctx, issue, 'F4');
      // The look upstream and the card move are synchronous; a signal that arrived during them is
      // heard before the command starts.
      await yieldToStop(`run the smoke command on PR #${pr}`);
      // Awaited, never spawnSync: a synchronous wait of minutes holds the event loop, so a signal
      // could not even begin the stop until the command ended. Registered with the agents, under
      // its own process group, so a stop takes it down with them.
      const running = Bun.spawn(
        [...(SETSID ? [SETSID] : []), 'sh', '-c', ctx.project.smokeCommand],
        { cwd, stdout: 'pipe', stderr: 'pipe' },
      );
      const registered = Object.assign(running, { issue: issue.number, repo: ctx.project.repo });
      children.add(registered);
      const overdue = setTimeout(() => killAgent(running), ctx.knobs.smokeTimeoutMinutes * 60_000);
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(running.stdout).text(),
        new Response(running.stderr).text(),
        running.exited,
      ]);
      clearTimeout(overdue);
      children.delete(registered);
      if (isStopping())
        throw new RunStopping(`the run is stopping; the smoke command on PR #${pr} was stopped`);
      const smoke = { exitCode: running.signalCode ? null : exitCode, stdout, stderr };
      if (smoke.exitCode !== 0) {
        const tail = `${smoke.stdout}\n${smoke.stderr}`.trim().split('\n').slice(-6).join(' | ');
        const reason = `the smoke command exited ${smoke.exitCode ?? 'by timeout'}: ${tail || 'no output'}`;
        say(`refusing to merge PR #${pr}: ${reason}`);
        return { dlq: reason };
      }
      say('smoke command passed');
      const afterSmoke = lookUpstream('while the smoke command ran');
      if (afterSmoke === 'again') continue;
      if (afterSmoke !== 'fresh') return afterSmoke;
    }

    // The driver's last word. A driver holding its line waits here rather than answering; one that
    // gives up answers with a reason, and the landing is a dead letter without a review round spent.
    // The card is in Merging for the whole wait: a paused line holds a card that is about to land.
    move(ctx, issue, 'F5', `PR #${pr} at ${landingSha.slice(0, 10)}`);
    if (ctx.mayMerge) {
      const permission = await ctx.mayMerge(issue);
      if (!permission.ok) {
        say(`refusing to merge PR #${pr}: ${permission.reason}`);
        return { dlq: permission.reason };
      }
    }

    // The last read before the merge: a hold, a pause, a child, or another run's claim that landed
    // during the review makes the merge someone else's call.
    if (!ctx.dryRun) {
      // A lost lease is not a changed issue, and it is not this run's to park.
      holdLease(ctx, issue.number, 'read the gate before an act on the issue');
      const gate = liveGate(ctx, trackerIo(ctx), issue.number, ceiling);
      if (!gate.ok) {
        say(`refusing to merge PR #${pr}: ${gate.why}`);
        return { park: `the issue changed under the review: ${gate.why}` };
      }
    }

    // The last look upstream. Pinning the head does not pin the base: if anything landed while
    // the line held this card, this head lacks it, and the pass runs again from the catch-up.
    const atTheMerge = lookUpstream('while this landing waited for the line');
    if (atTheMerge === 'fresh') break;
    if (atTheMerge !== 'again') return atTheMerge;
  }

  // `--match-head-commit` makes the merge itself refuse if the head moved between this check and
  // the call, so the commit that lands is the commit that was read.
  // The reads above are synchronous, so a signal that arrived during them has not been heard yet.
  await yieldToStop(`merge PR #${pr}`);
  // The yield lets a failed renewal be heard too: the lease is asked for once more, last of all.
  holdLease(ctx, issue.number, `merge PR #${pr}`);
  mutate(ctx, `merge PR #${pr}`, [
    'gh',
    'pr',
    'merge',
    String(pr),
    '--merge',
    '--match-head-commit',
    landingSha,
  ]);

  // Confirm it actually landed before closing anything. On a repository with a merge queue or
  // auto-merge, `gh pr merge` can enqueue rather than merge; a queued pull request would land
  // later while this driver has already parked it, so cancel whatever was scheduled first.
  // The merge report can trail the merge by a few seconds; wait for it before calling it missing.
  const readMerged = () =>
    sh(ctx, ['gh', 'pr', 'view', String(pr), '--json', 'mergedAt', '--jq', '.mergedAt']);
  let merged = await readThroughOutage(readMerged, say);
  for (let tries = 0; (!merged || merged === 'null') && tries < 6; tries++) {
    await Bun.sleep(5_000);
    merged = await readThroughOutage(readMerged, say);
  }
  if (!merged || merged === 'null') {
    try {
      sh(ctx, ['gh', 'pr', 'merge', String(pr), '--disable-auto']);
    } catch {
      // nothing was scheduled
    }
    say(
      `PR #${pr} did not report a merge; cancelled any queued merge and left the worktree and issue alone`,
    );
    return { dlq: 'the merge was requested but the pull request did not report a merge' };
  }

  // The merge is confirmed, so its record is finished even if the run is stopping meanwhile.
  return finishDespiteStop(async (): Promise<Landing> => {
    // The confirmation can outlast the lease. The merge stands either way, but its record is then
    // written on an issue another run may hold, so it is left to the next run start's reconcile.
    if (leaseLost(ctx, issue.number)) {
      say(
        `merged PR #${pr}, but this run lost its lease on the issue meanwhile; its record is left to the next run start`,
      );
      return 'merged';
    }
    // The paths that landed, read while the worktree still exists.
    const paths = sh(
      ctx,
      ['git', 'diff', '--name-only', `${ctx.project.remote}/${ctx.project.baseBranch}...HEAD`],
      cwd,
    )
      .split('\n')
      .filter(Boolean);
    // The merge pins the head it lands, never the base it lands on. One driver's queue is single
    // file, but a person or another operator's loop can merge in the seconds between the last look
    // upstream and this merge, and a repository that does not require up-to-date branches lets it.
    // That cannot be prevented from here, so it is detected and said plainly.
    const unseenBase = ctx.dryRun || !baseSeen ? null : landedOnUnseenBase(ctx, pr, baseSeen, say);
    if (unseenBase) {
      mutate(ctx, `note on PR #${pr} that it landed across an unseen commit`, [
        'gh',
        'pr',
        'comment',
        String(pr),
        '--body',
        `This merged onto ${unseenBase.slice(0, 10)}, which landed on \`${ctx.project.baseBranch}\` between the last look upstream and the merge. The checks and the review covered the branch without that commit; the combination is unverified until the base's own checks pass.`,
      ]);
    }
    move(ctx, issue, 'T1', `PR #${pr} merged ${merged}`);
    // Tell the driver while the worktree still exists, so the event carries the paths that landed.
    if (ctx.afterMerge) {
      ctx.afterMerge({
        issue: issue.number,
        title: issue.title,
        pr,
        sha: landingSha,
        mergedAt: merged,
        paths,
        unseenBase: unseenBase ?? undefined,
      });
    }
    // The person watching the main checkout sees the fix land, when the config asks for that.
    followBase(ctx, paths);

    // The change is merged, so the base holds every commit the lane had; the lane goes unless
    // something in it is kept (a lock, a nested checkout).
    removeWorktree(ctx, issue.number);
    // The base as it stands after the merge, so the merged commits read as published: a lane kept
    // above is then never taken for unpublished work and pushed back to the branch deleted below.
    // Fetched into its remote-tracking ref by an explicit refspec, since `git fetch <remote> <base>`
    // updates that ref only when the configured refspec maps it, and read to hold the commit that
    // merged. Without that read the merged branch stays on the remote, which loses nothing.
    const baseRef = `refs/remotes/${ctx.project.remote}/${ctx.project.baseBranch}`;
    let baseRead = true;
    try {
      sh(ctx, [
        'git',
        'fetch',
        ctx.project.remote,
        `+refs/heads/${ctx.project.baseBranch}:${baseRef}`,
      ]);
      sh(ctx, ['git', 'merge-base', '--is-ancestor', landingSha, baseRef]);
    } catch {
      baseRead = false;
      say(
        `could not read ${landingSha.slice(0, 10)} in ${ctx.project.baseBranch} after the merge; leaving the merged branch on the remote`,
      );
    }
    // The remote branch deleted is the pull request's own head, and only while it still holds the
    // commit that merged: never a name read from a checkout, and never work pushed after the merge.
    // A lane kept above keeps its local branch, so nothing is lost when the merged remote copy goes.
    // A fork's head lives in the fork: a same-named branch here is not it, so nothing is deleted.
    // Optional cleanup: a failed read leaves the merged branch where it is, and the issue still closes.
    let head = '';
    if (baseRead) {
      try {
        head = sh(ctx, [
          'gh',
          'pr',
          'view',
          String(pr),
          '--json',
          'headRefName,isCrossRepository',
          '--jq',
          'select(.isCrossRepository | not) | .headRefName',
        ]);
      } catch {
        say(
          `could not read PR #${pr}'s head after the merge; leaving the merged branch on the remote`,
        );
      }
    }
    if (head) {
      try {
        // Fully qualified, so a tag of the same name is never what goes.
        sh(ctx, [
          'git',
          'push',
          `--force-with-lease=refs/heads/${head}:${landingSha}`,
          ctx.project.remote,
          '--delete',
          `refs/heads/${head}`,
        ]);
      } catch {
        say(`merged branch ${head} was already deleted, or has moved since the merge`);
      }
    }
    // Read once more before the close. The merge has landed either way; a refusal here parks the
    // issue with the merge named, so a person sees a closed pull request against an open issue.
    if (!ctx.dryRun) {
      // A lost lease is not a changed issue, and it is not this run's to park.
      holdLease(ctx, issue.number, 'read the gate before an act on the issue');
      const gate = liveGate(ctx, trackerIo(ctx), issue.number, ceiling);
      if (!gate.ok) {
        say(`merged PR #${pr} but not closing the issue: ${gate.why}`);
        parkIssue(
          ctx,
          issue.number,
          `Pull request #${pr} merged at ${merged}, but the issue was not closed because ${gate.why}. A person closes it or carries on.`,
        );
        return 'merged';
      }
    }
    await closeIssue(ctx, issue.number, `Closed by #${pr}.`, {
      kind: 'merged',
      pr,
      mergeSha: reviewedSha,
      reason: `merged #${pr}`,
      by: 'worker',
    });
    return 'merged';
  });
}

async function settleTerminalVerdict(
  ctx: Context,
  issue: Issue,
  result: WorkerResult,
  ceiling: number,
  say: (message: string) => void,
  pr?: number,
): Promise<FixOutcome | null> {
  const closePullRequest = () => {
    if (pr)
      mutate(ctx, `close PR #${pr}`, [
        'gh',
        'pr',
        'close',
        String(pr),
        '--comment',
        'Superseded; see the issue.',
      ]);
  };
  // Every close re-reads the issue and its ancestors first: a hold, a pause, a child, or a claim
  // that landed since the worker started makes the close someone else's call.
  const gateBeforeClose = (): FixOutcome | null => {
    if (ctx.dryRun) return null;
    // A lost lease is not a changed issue, and it is not this run's to park.
    holdLease(ctx, issue.number, 'read the gate before an act on the issue');
    const gate = liveGate(ctx, trackerIo(ctx), issue.number, ceiling);
    if (gate.ok) return null;
    say(`refusing to close: ${gate.why}`);
    parkIssue(
      ctx,
      issue.number,
      `The loop reached a \`${result.verdict}\` verdict (${result.reason}) but did not close, because ${gate.why}.`,
    );
    closePullRequest();
    retireLane(ctx, issue.number, say);
    return { outcome: 'parked', reason: gate.why };
  };

  switch (result.verdict) {
    case 'already-fixed':
    case 'obsolete':
    // A proof-only issue's proof closes it the way a receipt does: confirmed, gated, then closed.
    case 'proved': {
      const confirmation = await confirmWorkerClose(ctx, issue, result, say);
      if (!confirmation)
        return { outcome: 'failed', reason: 'no usable confirmation of the close' };
      if (!confirmation.agree) {
        closePullRequest();
        retireLane(ctx, issue.number, say);
        return parkWithBothOpinions(ctx, issue, result, confirmation, say);
      }
      const refused = gateBeforeClose();
      if (refused) return refused;
      // The obsolete pull request goes first: a crash after it leaves retryable work, whereas a
      // crash after the close would leave an open pull request attached to a closed issue.
      closePullRequest();
      await closeIssue(
        ctx,
        issue.number,
        `${result.closeComment ?? result.reason}\n\nIndependently re-checked: ${confirmation.reason}`,
        { kind: 'closed', reason: result.verdict, by: 'worker' },
      );
      move(ctx, issue, 'T2', result.verdict);
      retireLane(ctx, issue.number, say);
      return { outcome: 'closed', reason: result.reason };
    }

    case 'answered': {
      const confirmation = await confirmWorkerClose(ctx, issue, result, say);
      if (!confirmation)
        return { outcome: 'failed', reason: 'no usable confirmation of the answer' };
      if (!confirmation.agree) {
        closePullRequest();
        retireLane(ctx, issue.number, say);
        return parkWithBothOpinions(ctx, issue, result, confirmation, say);
      }
      const refused = gateBeforeClose();
      if (refused) return refused;
      // The thread is read before anything closes: a read that throws then leaves the pull request
      // open and the answer recoverable, rather than closed with the answer only in a lane file.
      const marker = `<!-- carve-answer issue=${issue.number} -->`;
      const already = ctx.dryRun
        ? false
        : trackerIo(ctx)
            .view(issue.number)
            ?.comments.some((c) => c.author === ctx.botLogin && c.body.startsWith(marker));
      closePullRequest();
      if (!already)
        mutate(ctx, `post the answer on #${issue.number}`, [
          'gh',
          'issue',
          'comment',
          String(issue.number),
          '--body',
          `${marker}\n${result.answer ?? ''}`,
        ]);
      await closeIssue(
        ctx,
        issue.number,
        `Answered; see the answer above. Independently re-checked: ${confirmation.reason}`,
        { kind: 'answered', reason: 'answered', by: 'worker' },
      );
      move(ctx, issue, 'T2', 'answered');
      retireLane(ctx, issue.number, say);
      return { outcome: 'closed', reason: result.reason };
    }

    case 'needs-decision':
    case 'needs-human': {
      // Comment first, then the label that hides the issue from selection.
      mutate(ctx, `comment on #${issue.number}`, [
        'gh',
        'issue',
        'comment',
        String(issue.number),
        '--body',
        loopNote(result.reason),
      ]);
      // A question the worker raised is weighed by a decision panel first, when one can sit; one it
      // settles goes back to be appraised with the receipt as its ruling, and holds nobody up.
      if (result.verdict === 'needs-decision') {
        const weighed = await weighHold(ctx, {
          issue: issue.number,
          title: issue.title,
          question: result.reason,
          raiser: pipelineSeat(ctx, 'worker'),
        });
        if (weighed.kind === 'unavailable')
          say(`no decision panel (${weighed.why}); held for a person`);
        if (weighed.kind === 'proceed') {
          clearSizeLabels(ctx, issue.number);
          closePullRequest();
          move(ctx, issue, 'A1', 'decided by review; back to appraisal');
          retireLane(ctx, issue.number, say);
          return {
            outcome: 'handed-off',
            reason: 'the decision review settled the question; back to appraisal',
          };
        }
      }
      mutate(ctx, `label #${issue.number} ${result.verdict}`, [
        'gh',
        'issue',
        'edit',
        String(issue.number),
        '--add-label',
        result.verdict,
      ]);
      closePullRequest();
      move(
        ctx,
        issue,
        result.verdict === 'needs-decision' ? 'H1' : 'H2',
        result.reason.slice(0, 120),
      );
      retireLane(ctx, issue.number, say);
      return { outcome: 'handed-off', reason: result.reason };
    }

    case 'out-of-band': {
      if (result.points) {
        // The worker's own size can be one the repository has never carried a label for.
        ensureLabel(
          ctx,
          `size: ${result.points}`,
          'c5def5',
          `Sized at ${result.points} by a worker that found the work larger than appraised`,
        );
        mutate(ctx, `size #${issue.number} at ${result.points}`, [
          'gh',
          'issue',
          'edit',
          String(issue.number),
          '--add-label',
          `size: ${result.points}`,
        ]);
        // Two size labels would leave selection reading whichever it finds; add-then-remove plus
        // pointsFromLabels reading the max keeps the issue out of the band during the swap.
        const prior = issue.labels.find(
          (l) => /^size:\s*\d+$/.test(l.name) && l.name !== `size: ${result.points}`,
        );
        if (prior) {
          mutate(ctx, `clear ${prior.name} on #${issue.number}`, [
            'gh',
            'issue',
            'edit',
            String(issue.number),
            '--remove-label',
            prior.name,
          ]);
        }
      }
      closePullRequest();
      move(ctx, issue, 'C1', `out-of-band at ${result.points ?? 'unstated'} points`);
      retireLane(ctx, issue.number, say);
      return { outcome: 'handed-off', reason: result.reason };
    }

    default:
      return null;
  }
}

/**
 * One more worker or confirmer failure on the issue; at the cap the issue goes to the work
 * dead-letter queue with the log tail, so a leaf nobody can work stops costing attempts. The
 * count lives on the issue, like reviews.
 */
function countFailure(
  ctx: Context,
  issue: Issue,
  reason: string,
  say: (message: string) => void,
  pr?: number,
): FixOutcome {
  holdLease(ctx, issue.number, 'count the failed attempt');
  const attempts = recordAttempt(ctx, issue.number, attemptCount(issue.labels));
  say(`attempt ${attempts} of ${ctx.knobs.maxWorkerAttempts} failed`);
  // With a pull request open there is no Ready to go back to: a Ready card is one a worker starts
  // from nothing, and this work exists. It waits in the work queue for a redrive, at once.
  if (pr)
    return deadLetter(
      ctx,
      issue,
      'work',
      `The worker or its confirmer failed on pull request #${pr} (attempt ${attempts}): ${reason}`,
      say,
      pr,
    );
  if (attempts >= ctx.knobs.maxWorkerAttempts) {
    return deadLetter(
      ctx,
      issue,
      'work',
      `The worker failed ${attempts} times on this issue and the loop stops trying. Last failure: ${reason}`,
      say,
    );
  }
  move(ctx, issue, 'B1', `attempt ${attempts} failed; attempts remain`);
  return { outcome: 'failed', reason };
}

/** The lane each queue's card sits in. */
const DLQ_LANE: Record<DlqPhase, string> = {
  appraisal: 'Q1',
  carve: 'Q2',
  work: 'Q3',
  review: 'Q4',
  landing: 'Q5',
};

/**
 * Ejects the issue to one phase's dead-letter queue and says so on every projection. A pull
 * request, when there is one, carries the same label, so a person reading the branch sees the
 * state the issue carries rather than an unlabelled draft nobody claimed.
 */
function deadLetter(
  ctx: Context,
  issue: Issue,
  phase: DlqPhase,
  reason: string,
  say: (message: string) => void,
  pr?: number,
): FixOutcome {
  holdLease(ctx, issue.number, 'send the issue to a dead-letter queue');
  sendToDlq(ctx, issue.number, phase, reason);
  if (pr)
    mutate(ctx, `label PR #${pr} loop/dlq: ${phase}`, [
      'gh',
      'pr',
      'edit',
      String(pr),
      '--add-label',
      `loop/dlq: ${phase}`,
    ]);
  say(`to the ${phase} DLQ: ${reason.split('\n')[0]}`);
  move(ctx, issue, DLQ_LANE[phase], reason.slice(0, 120));
  return { outcome: 'dlq', reason: `${phase} dead letter: ${reason.split('\n')[0]}` };
}

async function workIssue(
  ctx: Context,
  issue: Issue,
  cwd: string,
  maxPoints: number,
  ceiling: number,
  say: (message: string) => void,
): Promise<FixOutcome> {
  const result = await runWorker(ctx, issue, cwd, maxPoints);
  say(`verdict: ${result.verdict}; ${result.reason}`);

  // The pull request this work has, resolved once for every settlement below. A worker that died
  // after opening one, or a verdict that closes the issue, names none, so the tracker is asked. A
  // list that cannot be read throws, and the throw keeps the lane: unknown is not "none".
  // A dry run stops at the first seat it does not run. Nothing was tried, so no failure is counted
  // and the card rests in the lane the rehearsal reached.
  if (result.verdict === 'not-run') return { outcome: 'not-run', reason: result.reason };
  const pr =
    result.verdict === 'fixed'
      ? result.pr
      : (result.pr ?? (ctx.dryRun ? undefined : openPullFor(ctx, issue.number)));
  if (result.verdict === 'failed') {
    say('worker failed; leaving it untouched');
    return countFailure(ctx, issue, result.reason, say, pr);
  }
  const settled = await settleTerminalVerdict(ctx, issue, result, ceiling, say, pr);
  if (settled)
    return settled.outcome === 'failed'
      ? countFailure(ctx, issue, settled.reason, say, pr)
      : settled;

  if (result.pr) move(ctx, issue, 'E1', `PR #${result.pr} ready for review`);
  return reviewAndLand(ctx, issue, cwd, result, maxPoints, say, ceiling, result.provedSha);
}

/**
 * The review pipeline for a pull request that exists: review, land, revise, until it merges,
 * parks, or exhausts its budget. Split from workIssue so a restart can re-enter it: a dead run's
 * worktree still holds the worker's verdict file, and resuming from that file is what un-strands
 * a pull request the crash left behind (see findStranded).
 *
 * From here the work is sequential. Coding is the concurrent part; integration is a pull master
 * working a queue, one branch at a time. The queue keeps this loop's own lanes from moving the
 * branch or the base between the read and the merge; GitHub itself still can, which is why the
 * merge pins the head with --match-head-commit and confirms mergedAt afterwards.
 *
 * The budget is a per-issue high-water mark, not a per-run allowance. An issue that spent two
 * rounds in an earlier run starts this one with one left, because the count lives on the issue
 * and the process does not. That is the whole point: it is what stops an issue cycling between
 * worker and reviewer forever, one restart at a time, with nothing accumulating against it.
 */
export async function reviewAndLand(
  ctx: Context,
  issue: Issue,
  cwd: string,
  first: WorkerResult,
  maxPoints: number,
  say: (message: string) => void,
  ceiling: number = maxPoints,
  /** The head the caller's prover turn was verified to have proved; for a resumed lane, the head its proof file records. */
  provedHead?: string,
  /** An approval standing on the head in hand (`approvedAtHead`), which is the first pass's review. */
  standing?: Reviewed,
  /** True for a lane resumed after a crash: nobody watched its proof, so the commits since `provedHead` are judged before any review. */
  resumed = false,
): Promise<FixOutcome> {
  let result = first;
  let provedAt = provedHead;
  let passes = 0;
  /** A resumed lane answers once, before its first review, for the commits a dead run left on its proof. */
  let unjudged = resumed;
  /** The proof a resumed lane could not carry was reacquired, so its card goes back to review. */
  let reacquired = false;
  let consumed = reviewCount(issue.labels);
  let refreshes = 0;
  // Why the work stopped, carried to the park comment so the reason lives on the issue rather
  // than only in this run's log. Only a person's call parks; a machine's failure is a dead letter.
  let parkReason = 'the loop worked this issue and could not finish the call';
  /** The approval the merge boundary parked, recorded with the park so a `--land` of this head can land on it. */
  let parkedApproval: Approval | undefined;
  // The reads that led here are synchronous, so a signal that arrived during them has not been
  // heard yet. Heard now, before either dead letter below settles anything on the issue.
  await yieldToStop(`review and land #${issue.number}`);
  // A budget already spent when the work arrives here (a resume, a redrive nobody reset) is the
  // review queue's, as it is when the last round is spent below: a machine's limit, not a person's call.
  if (consumed >= ctx.knobs.maxReviewRounds && !ctx.dryRun) {
    return deadLetter(
      ctx,
      issue,
      'review',
      `The review budget of ${consumed} rounds was already spent when this pull request came back for review.`,
      say,
      result.pr,
    );
  }
  /** A catch-up the merge gate already made, whose movement reached this work: the next pass reproves from it. */
  let caughtAtLanding: CaughtUp | null = null;
  while (consumed < ctx.knobs.maxReviewRounds) {
    if (!result.pr)
      return deadLetter(
        ctx,
        issue,
        'work',
        'The worker reported a fix but named no pull request.',
        say,
      );
    const pr = result.pr;
    const touches = result.touches;

    if (ctx.dryRun) break;

    // No review begins on a stale lane. The proof was captured at the current head; a base that
    // moved since is merged in first, so the reviewer judges what would actually land. Movement
    // that reached the paths the proof covers means the world moved beneath the proof: the work
    // goes back to its author to reacquire it, which is upstream churn and spends no round.
    const proofHead = sh(ctx, ['git', 'rev-parse', 'HEAD'], cwd);
    // A resumed lane's proof was watched by a run that died, and the head may already be a catch-up
    // that run made on top of it. The commits since the recorded head are judged first: clean ones
    // keep the proof at the head it was captured at, and anything else reacquires it below, before
    // a reviewer is asked and at no cost to the review budget.
    const since = unjudged ? caughtUpSinceProof(ctx, cwd, provedAt) : null;
    unjudged = false;
    const lost = since && 'reprove' in since ? since.reprove : null;
    const kept = since && !('reprove' in since) ? since : null;
    // An approval standing on this very head is the review: nothing was pushed since it was given,
    // and the catch-up it owes is the merge gate's own, which sends a base that reached the work
    // back here to be reproved. Proof that is going back anyway is caught up at the prover's seam,
    // on a draft.
    const landOn = passes++ === 0 ? standing : undefined;
    const fresh =
      landOn || lost !== null
        ? null
        : (caughtAtLanding ??
          (await catchUp(ctx, issue, cwd, proofHead, say, 'before the review')));
    caughtAtLanding = null;
    if (fresh === 'conflict')
      return deadLetter(
        ctx,
        issue,
        'landing',
        `The branch conflicts with ${ctx.project.baseBranch}.`,
        say,
        pr,
      );
    // The dead run's clean catch-ups and this one are one movement since the proved head.
    const current: CaughtUp | null =
      kept && fresh ? { ...fresh, before: kept.before } : (fresh ?? kept);
    const stale =
      current && (current.overlap.length > 0 || !current.netChangeIntact) ? current : null;
    if (lost !== null || stale) {
      // The head was read since the last gate, and a catch-up the merge gate made arrives here
      // without one: a signal is heard before the refresh is counted, dead-lettered, or sent back.
      await yieldToStop(
        stale ? `settle the moved base on PR #${pr}` : `settle the resumed proof on PR #${pr}`,
      );
      // Only the base moving into the work counts against the refresh cap.
      if (stale) refreshes += 1;
      if (refreshes > MAX_BASE_REFRESHES) {
        return deadLetter(
          ctx,
          issue,
          'landing',
          `The base moved into this work ${refreshes} times, past the refresh cap; the landing needs a quiet base or a person.`,
          say,
          pr,
        );
      }
      say(
        stale
          ? `base moved into what the proof covers (${stale.overlap.join(', ') || "the branch's own change"}); the proof is stale and goes back to be reacquired`
          : `resumed with proof that cannot be carried to this head (${lost}); it goes back to be reacquired before any review`,
      );
      mutate(ctx, `return PR #${pr} to draft for the reproof`, [
        'gh',
        'pr',
        'ready',
        String(pr),
        '--undo',
      ]);
      result = await runWorker(
        ctx,
        issue,
        cwd,
        maxPoints,
        stale
          ? {
              pr,
              decision: 'gather-more',
              adequacy:
                'The base branch moved into the paths this proof covers after it was captured, so the receipts describe a tree that no longer exists.',
              confidence: 'freshness',
              blocking: [
                `The branch has been caught up with ${ctx.project.baseBranch}. These incoming files are inside the import closure of your change, or invalidate everything: ${stale.overlap.join(', ') || 'the merge altered your own change'}. Re-run the checks on the current head, confirm the fix still holds, reacquire every receipt whose covered paths they reach, and update the proof. Change no code: if the head needs a change, answer \`unprovable\` and say what failed, so the work goes back to a coder.`,
              ],
            }
          : {
              pr,
              decision: 'gather-more',
              adequacy: `This pull request lost its driver before its review finished, and its proof cannot be shown to describe the head it now holds: ${lost}. Nobody has objected to the change; its proof has to be current before a review can start.`,
              confidence: 'resume',
              blocking: [
                `The branch has been caught up with ${ctx.project.baseBranch}. Re-run the checks on the current head, confirm the fix still holds, reacquire any receipt that no longer describes this head, and update the proof. Change no code: if the head needs a change, answer \`unprovable\` and say what failed, so the work goes back to a coder.`,
              ],
            },
        // A lost driver is the prover's turn by its brief; only the base's movement is a reproof by name.
        stale !== null,
      );
      say(`verdict: ${result.verdict}; ${result.reason}`);
      if (result.verdict === 'failed')
        return countFailure(
          ctx,
          issue,
          `while reacquiring ${stale ? 'stale proof' : "a resumed lane's proof"}: ${result.reason}`,
          say,
          pr,
        );
      provedAt = result.provedSha;
      if (lost !== null) reacquired = true;
      const resettled = await settleTerminalVerdict(ctx, issue, result, ceiling, say, pr);
      if (resettled)
        return resettled.outcome === 'failed'
          ? countFailure(ctx, issue, resettled.reason, say, pr)
          : resettled;
      continue;
    }

    // Reviewing happens here, outside the queue, so lanes review at the same time.
    if (!landOn && (consumed > 0 || refreshes > 0 || reacquired || current))
      move(ctx, issue, 'E1', `PR #${pr} back for review`);
    const reviewed = await review(
      ctx,
      issue,
      pr,
      cwd,
      say,
      consumed + 1,
      provedBeneath(current, provedAt),
      landOn,
    );
    // The review reads the pull request and the tree before it answers; a signal that arrived
    // during those reads is heard before its dead letter settles, and before the landing begins.
    await yieldToStop(`settle the review of PR #${pr}`);
    if ('dlq' in reviewed) return deadLetter(ctx, issue, reviewed.dlq, reviewed.reason, say, pr);

    // Merging happens there, one branch at a time, because the base branch is shared.
    const outcome = await serializePullMaster(ctx, issue, say, async () =>
      land(
        ctx,
        issue,
        pr,
        touches,
        reviewed,
        cwd,
        say,
        ceiling,
        consumed + 1 < ctx.knobs.maxReviewRounds,
      ),
    );
    if (outcome === 'merged') return { outcome: 'merged', reason: `merged pull request #${pr}` };
    // A landing that did not merge read on its way to its answer. One gate ahead of every
    // settlement below: a signal drops the dead letter or park the landing computed, with the
    // round count. A confirmed merge has already returned above, whatever the signal did.
    await yieldToStop(`settle the landing of PR #${pr}`);

    // The base reached this work while the review was running. That is upstream churn, not a defect
    // in the change, so it costs a fresh review but not a round of the issue's budget. Bounded:
    // a base that keeps landing into these files would otherwise re-review forever.
    if (outcome === 'stale') {
      refreshes += 1;
      if (refreshes > MAX_BASE_REFRESHES) {
        say(`base moved into this work ${refreshes} times`);
        return deadLetter(
          ctx,
          issue,
          'landing',
          `The base moved into this work ${refreshes} times, past the refresh cap; the landing needs a quiet base or a person.`,
          say,
          pr,
        );
      }
      continue;
    }
    // The merge gate's catch-up reached what the proof covers: back to the top, where the reproof
    // branch counts the refresh and sends the work to have its proof reacquired.
    if (typeof outcome === 'object' && 'reproof' in outcome) {
      caughtAtLanding = outcome.reproof;
      continue;
    }

    const { review: verdict } = reviewed;

    // A landing the machine could not complete is the landing queue's, and it spends no round:
    // the reviewer found nothing wrong with the work, and a conflict, a red check, a failed smoke,
    // or a refused line is not an objection a revision could answer. Charging the budget here
    // would let three red builds eject an issue nobody ever rejected.
    if (typeof outcome === 'object' && 'dlq' in outcome)
      return deadLetter(ctx, issue, 'landing', outcome.dlq, say, pr);

    // An approved change the merge boundary declined to land is a person's call, and it spends no
    // round for the same reason.
    if (typeof outcome === 'object' && verdict.decision === 'merge') {
      parkReason = outcome.park;
      parkedApproval = outcome.approved;
      break;
    }

    // A rejection was reached and the work goes back or stops, so the round is spent whether the
    // outcome is a revision or a park. Recorded before the revision starts rather than after it
    // finishes, so a run killed mid-revision still leaves the budget honest; the alternative
    // silently refunds a round every time a run dies. A merge ends the accounting instead: the
    // issue is closing, and label churn on a closed issue records nothing anyone reads.
    consumed = recordReview(ctx, issue.number, consumed);
    say(`review round ${consumed} of ${ctx.knobs.maxReviewRounds}`);

    if (typeof outcome === 'object') {
      // The gate that parked says why, and the rejected review adds the reviewer's own words.
      const reviewerWords =
        verdict.blocking.length > 0 ? verdict.blocking.join('\n') : verdict.adequacy;
      parkReason = `${outcome.park}\n\nReviewer: ${reviewerWords}`;
      break;
    }

    if (consumed >= ctx.knobs.maxReviewRounds) {
      const objection =
        verdict.blocking.length > 0 ? verdict.blocking.join('\n') : verdict.adequacy;
      return deadLetter(
        ctx,
        issue,
        'review',
        `The review budget of ${consumed} rounds is spent without a merge.\n\n${objection}`,
        say,
        pr,
      );
    }

    // Revision is programming, so it happens outside the queue; the branch rejoins it afterwards.
    // The pull request is already back in draft: land() flips it before any catch-up push.
    result = await runWorker(ctx, issue, cwd, maxPoints, verdict);
    say(`verdict: ${result.verdict}; ${result.reason}`);
    // The attempt counts, and a failed revision on an open pull request is the work queue's.
    if (result.verdict === 'failed')
      return countFailure(ctx, issue, `on a revision: ${result.reason}`, say, pr);
    provedAt = result.provedSha;
    const settled = await settleTerminalVerdict(ctx, issue, result, ceiling, say, pr);
    if (settled)
      return settled.outcome === 'failed'
        ? countFailure(ctx, issue, settled.reason, say, pr)
        : settled;
  }

  holdLease(ctx, issue.number, 'park the issue');
  // Written before the park's own note, so that note is still the newest comment at the label.
  if (parkedApproval) {
    mutate(
      ctx,
      `record the approval of PR #${parkedApproval.pr} at ${parkedApproval.sha.slice(0, 12)}`,
      ['gh', 'issue', 'comment', String(issue.number), '--body', approvedComment(parkedApproval)],
    );
  }
  parkIssue(ctx, issue.number, parkReason);
  // The pull request is parked too, so a human reading the branch sees the same state the issue
  // carries rather than an unlabelled draft nobody claimed.
  if (result.pr) {
    mutate(ctx, `park PR #${result.pr}`, [
      'gh',
      'pr',
      'edit',
      String(result.pr),
      '--add-label',
      'loop/parked',
    ]);
  }
  say('parked for a human');
  move(ctx, issue, 'H3', parkReason.slice(0, 120));
  return { outcome: 'parked', reason: parkReason };
}

/**
 * Fixes one issue end to end and says how it ended.
 *
 * The lane is created here and removed here, whatever the outcome, so no exit leaks a worktree.
 * A crash never runs the cleanup, which is exactly when the resume path should get its chance.
 */
export async function fixIssue(
  ctx: Context,
  issue: Issue,
  options: { maxPoints?: number; ceiling?: number; confirmer?: Seat } = {},
): Promise<FixOutcome> {
  // Lanes interleave, so every line an issue emits names the issue. Without this the console is a
  // shuffled deck of verdicts with no way to tell which belongs to which.
  const say = (message: string) => ctx.log(`#${issue.number}  ${message}`);
  ctx.step(`#${issue.number} ${issue.title}`);
  // An issue the knife judged one piece is worked at its own size: the worker is not asked to fit
  // it under a ceiling the knife already said it cannot be cut to.
  const maxPoints = ceilingFor(
    (issue.labels ?? []).map((l) => l.name),
    labelPoints(issue.labels ?? []),
    options.maxPoints ?? DEFAULT_MAX_POINTS,
  );
  const ceiling = options.ceiling ?? maxPoints;
  if (options.confirmer) ctx.seats.confirmer = options.confirmer;
  assertDistinctMakers(
    pipelineSeat(ctx, 'worker'),
    pipelineSeat(ctx, 'reviewer'),
    'worker and reviewer',
  );
  assertDistinctMakers(
    pipelineSeat(ctx, 'worker'),
    ctx.seats.confirmer ?? pipelineSeat(ctx, 'reviewer'),
    'worker and confirmer',
  );

  // The live gate, then the claim, then the lane: nothing is created for an issue this run may not work.
  const io = trackerIo(ctx);
  const gate = liveGate(ctx, io, issue.number, ceiling);
  if (!gate.ok) {
    say(`left alone: ${gate.why}`);
    return { outcome: gate.outcome, reason: gate.why };
  }
  const handle = await claim(ctx, io, issue.number, 'working');
  if (handle === 'busy') return { outcome: 'busy', reason: 'another run holds this issue' };
  const stopRenewing = keepClaimed(handle, () => {
    // The lease ran out unrenewed: another run may hold the issue now, so this one's agent stops.
    const killed = killAgentsOn(ctx.project.repo, issue.number);
    ctx.log(
      `#${issue.number}  lost its lease (renewals failed until the claim ran out); stopped ${killed} agent(s)`,
    );
  });

  // Everything after the claim is inside the try: a worktree that cannot be created must not
  // leave a claim behind that keeps renewing itself with nobody working under it.
  let keepLane = false;
  try {
    // Even in a dry run the path is the worktree's, never the main checkout, so nothing downstream
    // learns to treat the main checkout as a valid agent working directory.
    const cwd = ctx.dryRun
      ? resolve(ctx.repoRoot, ctx.project.worktreeRoot, `issue-${issue.number}`)
      : worktreeFor(ctx, issue.number);
    // Git's lock, under this run's name, from here until the lane is retired or let go below.
    if (!ctx.dryRun) lockLane(ctx, cwd);
    inFlight.set(issue.number, { dir: cwd, busy: false });
    // Awaited, not returned: a returned promise would run the cleanup below while the work it
    // guards is still going.
    return await workIssue(ctx, issue, cwd, maxPoints, ceiling, say);
  } catch (error) {
    // A read can throw under a signal nobody has heard yet. Hear it before the throw is judged, so
    // it settles as a stop; swallowed, because a throw out of here would skip keeping the lane.
    await yieldToStop('record a throw').catch(() => {});
    const recorded = recordThrow(ctx, issue, error as Error, say);
    keepLane = recorded.keepLane;
    return recorded.outcome;
  } finally {
    const lane = inFlight.get(issue.number)?.dir;
    try {
      stopRenewing();
      try {
        handle.release();
      } catch (error) {
        say(`could not release the claim: ${(error as Error).message}`);
      }
      inFlight.delete(issue.number);

      // Whatever the outcome, this lane is finished with the directory, so it goes here rather than
      // at each of the eight exits that used to leak one. Nothing in-process reads it again, and
      // the resume path resumes only a `fixed` verdict whose pull request is open at the same head on
      // an unlabelled issue; every outcome that reaches this line (failed, parked, DLQed, budget
      // exhausted, terminal verdict, merged) is one it already refuses. Removing the worktree also
      // sweeps the `issue-N-<scratch>` siblings agents make for evidence capture, which nothing else
      // reclaims. A crash never runs this block, which is exactly when resume should get its chance,
      // so reconcile still owns that case on the next start. A throw that could not be recorded on
      // the issue keeps its lane too: the worktree is then the only record of what happened.
      if (!ctx.dryRun && !keepLane) retireLane(ctx, issue.number, say);
    } finally {
      // A lane that is kept is a person's from here: the run's lock on it goes on every exit, a
      // retirement that threw included, since that lane survives too.
      if (lane && !ctx.dryRun) unlockLane(ctx, lane);
    }
  }
}

/** The open pull request whose branch names this issue, when there is one. Throws when the list cannot be read: "unknown" is not "none". */
function openPullFor(ctx: Context, issue: number): number | undefined {
  const raw = sh(ctx, [
    'gh',
    'pr',
    'list',
    '--state',
    'open',
    '--limit',
    '200',
    '--json',
    'number,headRefName,author,body',
  ]);
  const pulls = JSON.parse(raw) as Array<{
    number: number;
    headRefName: string;
    author?: { login?: string };
    body?: string;
  }>;
  // What is found here can be parked or closed, so a branch that merely ends in the number is not
  // enough: the pull request must be the loop's own (its login opened it) and must name the issue.
  const names = new RegExp(`#${issue}\\b`);
  return pulls.find(
    (pr) =>
      pr.headRefName.endsWith(`-${issue}`) &&
      pr.author?.login === ctx.botLogin &&
      names.test(pr.body ?? ''),
  )?.number;
}

/**
 * A step that threw (a push the retries could not save, a fetch that failed, a checks read that
 * errored) is a machine failure, and it is recorded like one rather than only logged. The queue is
 * the one that owns the lane the card was in: a throw while reviewing is a review dead letter, a
 * throw while landing a landing one. In the work phase a pull request decides it: with one open
 * the failure is a work dead letter carrying the error, and without one it is a counted attempt,
 * back to Ready until the cap. When the recording itself fails, or the pull request list cannot be
 * read, the lane is kept: the worktree is then the only record of what happened.
 */
/**
 * Before a finished lane is removed: work it committed and never pushed exists nowhere else, and a
 * failed attempt is exactly when there is some. Pushed, it survives for the next attempt to read
 * and for a person to look at. A lane that cannot be pushed is kept instead, since removing it
 * would be the only irreversible act here.
 */
/**
 * How many lanes were removed, the primary and its scratch siblings; none when the lane is kept.
 * Without siblings only the primary goes: reconcile takes as an issue's sibling only a lane named
 * `issue-<n>-...`, and judges each of those itself, so the wider rule cleanup uses (`laneOwner`, under
 * which `old-issue-<n>` is #n's) must not sweep the rest along with a retired primary.
 */
export function retireLane(
  ctx: Context,
  issue: number,
  say: (message: string) => void,
  siblings = true,
): number {
  if (!preserveLaneWork(ctx, issue, say)) return 0;
  if (siblings) return removeWorktree(ctx, issue);
  return removePrimaryLane(ctx, issue) ? 1 : 0;
}

export function preserveLaneWork(
  ctx: Context,
  issue: number,
  say: (message: string) => void,
): boolean {
  // The lane's own directory, by the same rule that made it; a lane already gone holds nothing.
  const cwd = resolve(ctx.repoRoot, ctx.project.worktreeRoot, `issue-${issue}`);
  if (!existsSync(cwd)) return true;
  // A lane git has locked, or one git cannot vouch is this repository's worktree, is neither
  // published from nor removed, whichever path reached here: a refused acquisition, or reconcile.
  if (keepsOut(ctx, cwd)) return false;
  // The run's lock, from before the lane is read until what it holds is settled: a lock a person
  // takes while the commits are counted or pushed would otherwise be honored only from the next
  // read. A lane the run cannot lock (a lock landed since the read above) is kept, and nothing is
  // published from it. A lock taken here is released here; one a fix, a redrive, or a resume
  // already holds is left to that span, and to the removal that follows.
  let taken: boolean;
  try {
    taken = lockLane(ctx, cwd);
  } catch (error) {
    say(
      `keeping the lane: it could not be locked for this run (${(error as Error).message.split('\n').slice(-1)[0]})`,
    );
    return false;
  }
  try {
    // Edits nobody committed live only in this directory, and a forced removal deletes them; a lane
    // a review refused for its dirty tree is exactly where they are. It is kept for a person.
    const dirty = dirtyPaths(ctx, cwd);
    if (dirty.length > 0) {
      say(
        `keeping the lane: it holds uncommitted changes (${dirty
          .slice(0, 3)
          .map((line) => line.slice(3))
          .join(', ')}${dirty.length > 3 ? ', ...' : ''})`,
      );
      return false;
    }
    // Nothing here that no remote has: the lane holds no work of its own, whatever it is on.
    if (Number(sh(ctx, ['git', 'rev-list', '--count', 'HEAD', '--not', '--remotes'], cwd)) === 0) {
      // Except that a remote-tracking ref can be stale: one for a branch since deleted upstream goes
      // with the next prune, and a detached HEAD it alone names would go with this lane. That commit
      // gets a ref of its own first, and a ref that cannot be written keeps the lane.
      try {
        keepDetachedTip(ctx, issue, cwd);
      } catch (error) {
        say(
          `keeping the lane: its detached HEAD is in no local ref and not in ${ctx.project.baseBranch}, and could not be saved under a ref (${(error as Error).message.split('\n').slice(-1)[0]})`,
        );
        return false;
      }
      return true;
    }
    const branch = sh(ctx, ['git', 'rev-parse', '--abbrev-ref', 'HEAD'], cwd);
    // A lane starts detached, so a worker that committed before it made its branch has its only
    // copy here, reachable by nothing but this worktree's HEAD. There is no branch to push it to;
    // the lane is kept, and a person reads it.
    if (branch === 'HEAD') {
      // A branch ref would survive the worktree; a detached head does not, and the next run's
      // reconcile removes a clean lane. The commits are given a ref of their own first, in the
      // repository all worktrees share, so removing this directory can never make them unreachable.
      // One ref per rescue, named for the commit it saves: a later attempt on the same issue must
      // not take the name of an earlier one and leave its history unreachable.
      const head = sh(ctx, ['git', 'rev-parse', 'HEAD'], cwd);
      const rescued = `refs/loop/rescued/issue-${issue}/${head.slice(0, 12)}`;
      sh(ctx, ['git', 'update-ref', rescued, head], cwd);
      say(
        `keeping the lane, and saved its detached commits as ${rescued}: no branch and no remote has them`,
      );
      return false;
    }
    // Only this issue's own branch is published, by the coder's naming rule. A lane that ended up on
    // some other branch, the base most of all, is kept for a person rather than pushed anywhere: a
    // cleanup step is no place to publish a change nobody reviewed.
    if (branch === ctx.project.baseBranch || !branch.endsWith(`-${issue}`)) {
      say(
        `keeping the lane: it holds commits that are on no remote, on ${branch}, which is not this issue's branch`,
      );
      return false;
    }
    sh(ctx, ['git', 'push', ctx.project.remote, `HEAD:refs/heads/${branch}`], cwd);
    say(
      `pushed ${branch}: this lane held commits that were on no remote, and the lane is about to go`,
    );
    return true;
  } catch (error) {
    say(
      `keeping the lane: it holds commits that are on no remote and could not be pushed (${(error as Error).message.split('\n')[0]})`,
    );
    return false;
  } finally {
    if (taken) unlockLane(ctx, cwd);
  }
}

export function recordThrow(
  ctx: Context,
  issue: Issue,
  error: Error,
  say: (message: string) => void,
  knownPr?: number,
): { outcome: FixOutcome; keepLane: boolean } {
  const lane = lastLane.get(laneKeyOf(ctx, issue.number));
  const reason = `The pipeline threw${lane ? ` in ${lane}` : ''}: ${error.message.split('\n').slice(0, 6).join(' | ')}`;
  // After the merge there is nothing to retry and nothing to queue: the change landed. The run
  // start reconciles a merged pull request against an open issue, so the card stays where it is.
  if (lane?.startsWith('T')) {
    say(
      `${reason}. The change had already landed; the next run start reconciles the issue with its merged pull request`,
    );
    return {
      outcome: { outcome: 'merged', reason: `${reason} (after the merge)` },
      keepLane: false,
    };
  }
  // A lost lease is not a failure of the work: another run may hold the issue, so nothing is
  // written on it, and the lane is kept for whoever reads what happened.
  if (error instanceof LeaseLostError || leaseLost(ctx, issue.number)) {
    say(
      `lost its lease; nothing is written on the issue, the lane is kept, and anything already pushed survives: ${error.message.split('\n')[0]}`,
    );
    return {
      outcome: { outcome: 'lease-lost', reason: 'this run lost its lease on the issue' },
      keepLane: true,
    };
  }
  // Nor is a stop, which is the operator's: nothing is counted or queued, and the lane is kept,
  // since a worker stopped mid-change leaves its only record there.
  if (error instanceof RunStopping || isStopping()) {
    say(
      'stopped with the run; nothing is written on the issue, the lane is kept, and anything already pushed survives',
    );
    return {
      outcome: { outcome: 'stopped', reason: error.message.split('\n')[0] },
      keepLane: true,
    };
  }
  // Nor is a tracker that could not be reached, which says nothing about the work: no attempt is
  // counted and no queue takes it, whichever lane the card was in. The record is the kept lane and
  // the log, as for a stop.
  if (error instanceof TransportFailure) {
    say(
      `${reason}. The tracker could not be reached, which is no failure of the work: nothing is counted or sent to a dead-letter queue, the lane is kept, and anything already pushed survives`,
    );
    return { outcome: { outcome: 'failed', reason }, keepLane: true };
  }
  say(reason);
  if (ctx.dryRun) return { outcome: { outcome: 'failed', reason }, keepLane: false };
  try {
    const pr = knownPr ?? openPullFor(ctx, issue.number);
    // With no lane remembered (the driver placed the card; this pipeline had not moved it yet), the
    // pull request says which phase the card was in: a draft is still Work's, a ready one is Review's.
    const owner = lane ? phaseOfLane(lane) : pr && !isDraft(ctx, pr) ? 'review' : 'work';
    // This pipeline visits Confirming close only for a worker's own close, so a throw there is
    // still the worker's failure; the appraisal and carve queues belong to their own drivers.
    const phase = owner === 'appraisal' || owner === 'carve' ? 'work' : owner;
    const outcome =
      pr || phase !== 'work'
        ? deadLetter(ctx, issue, phase, reason, say, pr)
        : countFailure(ctx, issue, reason, say);
    return { outcome, keepLane: false };
  } catch (second) {
    say(
      `could not record the failure on the issue (${(second as Error).message.split('\n')[0]}); keeping the lane for inspection`,
    );
    return { outcome: { outcome: 'failed', reason }, keepLane: true };
  }
}

/**
 * The approval a person's `--land` lands on without proving or reviewing again, or null when the
 * work owes either. All of these must hold: the merge boundary recorded the approval it parked
 * (`standingApproval`), at the commit the lane and the pull request both still hold; the pull
 * request is ready; and that head's checks are green as they stand, each judged by its best
 * completed run. A head that moved, a draft, or a check with no passing run keeps the usual path,
 * whose proof and ready flip are what start a new run. A check suite still open on the head does
 * not: the merge gate waits for it and judges whatever registers in it, on the approval. The base
 * is not asked about here either: the merge gate catches up, and sends a base that moved into the
 * work back to be reproved.
 */
async function approvedAtHead(
  ctx: Context,
  issue: number,
  pr: number,
  cwd: string,
  say: (message: string) => void,
): Promise<Reviewed | null> {
  const no = (why: string): null => {
    say(`${why}; proving and reviewing PR #${pr} again`);
    return null;
  };
  const approval = standingApproval(trackerIo(ctx).view(issue)?.comments ?? [], ctx.botLogin, pr);
  if (!approval) return no('no approval of this pull request stands on the issue');
  const { sha, touches } = approval;
  const at = sha.slice(0, 10);
  if (sh(ctx, ['git', 'rev-parse', 'HEAD'], cwd) !== sha)
    return no(`the lane moved past ${at}, the approved commit`);
  const view = JSON.parse(
    sh(ctx, ['gh', 'pr', 'view', String(pr), '--json', 'headRefOid,isDraft']),
  ) as { headRefOid: string; isDraft: boolean };
  if (view.headRefOid !== sha) return no(`the pull request moved past ${at}, the approved commit`);
  if (view.isDraft) return no('the pull request is a draft');
  // One look, no wait: with no time left the gate answers at once, and only a head whose checks
  // are green as they stand lands on the approval. The suites are not read: one still open would
  // answer "not finished" at once, and the landing waits for it with the whole checks timeout.
  const none = ctx.knobs.checks === 'none';
  const carried = none ? { names: [], passed: [] } : checksOn(ctx, sha);
  const notGreen = await awaitGreenChecks(
    { ...ctx, knobs: { ...ctx.knobs, checksTimeoutMinutes: 0 } },
    pr,
    say,
    {
      sha,
      names: carried.names,
      passedAtReview: carried.passed,
      required: none ? [] : requiredStatusChecks(ctx),
      bestRun: true,
      skipSuites: true,
    },
  );
  if (notGreen) return no(`the checks of ${at} are not green (${notGreen})`);
  say(
    `PR #${pr} was approved at ${at}, which it still holds, and that head's checks are green; landing on that approval`,
  );
  return {
    review: {
      pr,
      decision: 'merge',
      adequacy: `Approved at ${sha.slice(0, 12)}; the approval is recorded on the issue.`,
      confidence: 'standing approval',
      blocking: [],
      touches,
    },
    reviewedSha: sha,
  };
}

/**
 * Continues an existing pull request instead of opening a second one: the redrive a person makes
 * by lifting a park or a dead letter. The lane is checked out on the pull request's branch, the
 * worker runs in revision mode with the objection that stopped the work as its brief, and the
 * result goes through the same review and landing as a first attempt. A worker that reports a
 * fix without naming the pull request is taken to mean this one.
 */
export async function redriveIssue(
  ctx: Context,
  issue: Issue,
  pull: { number: number; branch: string },
  /**
   * What stopped the work, which is the revision's brief. Null when nothing did: the pull request
   * only lost its driver (a run that died elsewhere, a lane that is gone), so there is no objection
   * to answer and the card goes to the closest lane that can carry it on, Proving, not to a revision.
   */
  objection: string | null,
  /** `landing`: a person's --land; with no objection, the brief says the change was approved and parked by policy. */
  options: { maxPoints?: number; ceiling?: number; confirmer?: Seat; landing?: boolean } = {},
): Promise<FixOutcome> {
  const say = (message: string) => ctx.log(`#${issue.number}  ${message}`);
  ctx.step(
    `#${issue.number} ${issue.title} (${objection === null ? 'resuming' : 'redrive of'} PR #${pull.number})`,
  );
  // An issue the knife judged one piece is worked at its own size: the worker is not asked to fit
  // it under a ceiling the knife already said it cannot be cut to.
  const maxPoints = ceilingFor(
    (issue.labels ?? []).map((l) => l.name),
    labelPoints(issue.labels ?? []),
    options.maxPoints ?? DEFAULT_MAX_POINTS,
  );
  const ceiling = options.ceiling ?? maxPoints;
  if (options.confirmer) ctx.seats.confirmer = options.confirmer;
  assertDistinctMakers(
    pipelineSeat(ctx, 'worker'),
    pipelineSeat(ctx, 'reviewer'),
    'worker and reviewer',
  );
  assertDistinctMakers(
    pipelineSeat(ctx, 'worker'),
    ctx.seats.confirmer ?? pipelineSeat(ctx, 'reviewer'),
    'worker and confirmer',
  );

  const io = trackerIo(ctx);
  const gate = liveGate(ctx, io, issue.number, ceiling);
  if (!gate.ok) {
    say(`left alone: ${gate.why}`);
    return { outcome: gate.outcome, reason: gate.why };
  }
  const handle = await claim(ctx, io, issue.number, 'working');
  if (handle === 'busy') return { outcome: 'busy', reason: 'another run holds this issue' };
  const stopRenewing = keepClaimed(handle, () => {
    // The lease ran out unrenewed: another run may hold the issue now, so this one's agent stops.
    const killed = killAgentsOn(ctx.project.repo, issue.number);
    ctx.log(
      `#${issue.number}  lost its lease (renewals failed until the claim ran out); stopped ${killed} agent(s)`,
    );
  });

  let keepLane = false;
  try {
    const cwd = ctx.dryRun
      ? resolve(ctx.repoRoot, ctx.project.worktreeRoot, `issue-${issue.number}`)
      : worktreeAtPullRequest(ctx, issue.number, pull.branch);
    if (!ctx.dryRun) lockLane(ctx, cwd);
    inFlight.set(issue.number, { dir: cwd, busy: false });
    if (ctx.dryRun) {
      say(
        `DRY RUN  would ${objection === null ? 'reacquire the proof of' : 'revise'} PR #${pull.number} on ${pull.branch}, then review and land`,
      );
      return { outcome: 'not-run', reason: 'dry run: the redrive was not run' };
    }
    // A person's `--land` of a head whose approval still stands goes straight to the landing: a
    // draft, a proof, and a review would each only re-establish what the record already says, and
    // the ready flip after them starts another CI run on an unchanged head.
    if (options.landing && objection === null) {
      const standing = await approvedAtHead(ctx, issue.number, pull.number, cwd, say);
      if (standing) {
        move(ctx, issue, 'F1', `approved at ${standing.reviewedSha.slice(0, 10)}, and unchanged`);
        const approved: WorkerResult = {
          issue: issue.number,
          verdict: 'fixed',
          reason: 'approved earlier at this head',
          pr: pull.number,
          branch: pull.branch,
          touches: standing.review.touches,
        };
        return await reviewAndLand(
          ctx,
          issue,
          cwd,
          approved,
          maxPoints,
          say,
          ceiling,
          undefined,
          standing,
        );
      }
    }
    // The pull request goes back to draft first, so the catch-up and the revision's pushes spend
    // no CI run. Then the base: a redriven pull request has usually sat, and no revision begins on
    // a stale lane.
    if (!isDraft(ctx, pull.number)) {
      // The read above is synchronous: a signal that arrived during it is heard before the flip.
      await yieldToStop(`return PR #${pull.number} to draft for the redrive`);
      mutate(ctx, `return PR #${pull.number} to draft for the redrive`, [
        'gh',
        'pr',
        'ready',
        String(pull.number),
        '--undo',
      ]);
    }
    const head = sh(ctx, ['git', 'rev-parse', 'HEAD'], cwd);
    if ((await catchUp(ctx, issue, cwd, head, say, 'before the redrive')) === 'conflict') {
      return deadLetter(
        ctx,
        issue,
        'landing',
        `The branch conflicts with ${ctx.project.baseBranch}.`,
        say,
        pull.number,
      );
    }
    const feedback: ReviewResult =
      objection === null
        ? {
            pr: pull.number,
            decision: 'gather-more',
            adequacy: options.landing
              ? 'This pull request was reviewed and approved, then parked by the merge boundary, and a person has cleared it to land. Nobody has objected to the change; its proof has to be current before it is reviewed again and lands.'
              : 'This pull request lost its driver before it was reviewed. Nobody has objected to the change; its proof has to be current before a review can start.',
            confidence: 'resume',
            blocking: [
              `The branch has been caught up with ${ctx.project.baseBranch}. Re-run the checks on the current head, confirm the fix still holds, reacquire any receipt that no longer describes this head, and update the proof. Change no code: if the head needs a change, answer \`unprovable\` and say what failed, so the work goes back to a coder.`,
            ],
          }
        : {
            pr: pull.number,
            decision: 'gather-more',
            adequacy:
              'This pull request was stopped by the objection below; a person has asked for it to be continued.',
            confidence: 'redrive',
            blocking: [objection],
          };
    let result = await runWorker(ctx, issue, cwd, maxPoints, feedback, objection === null);
    say(`verdict: ${result.verdict}; ${result.reason}`);
    if (result.verdict === 'failed')
      return countFailure(
        ctx,
        issue,
        `on a ${objection === null ? 'resume' : 'redrive'}: ${result.reason}`,
        say,
        pull.number,
      );
    if (result.verdict === 'fixed' && !result.pr)
      result = { ...result, pr: pull.number, branch: pull.branch };
    const settled = await settleTerminalVerdict(ctx, issue, result, ceiling, say, pull.number);
    if (settled)
      return settled.outcome === 'failed'
        ? countFailure(ctx, issue, settled.reason, say, pull.number)
        : settled;
    if (result.pr) move(ctx, issue, 'E1', `PR #${result.pr} ready for review again`);
    // Awaited, not returned: returning the promise ran this cleanup the moment the reviewer
    // started, so two live redrives reviewed and merged with no claim and no lease.
    return await reviewAndLand(ctx, issue, cwd, result, maxPoints, say, ceiling, result.provedSha);
  } catch (error) {
    // As in fixIssue: hear a signal that arrived during the read that threw, without throwing.
    await yieldToStop('record a throw').catch(() => {});
    const recorded = recordThrow(ctx, issue, error as Error, say, pull.number);
    keepLane = recorded.keepLane;
    return recorded.outcome;
  } finally {
    const lane = inFlight.get(issue.number)?.dir;
    try {
      stopRenewing();
      try {
        handle.release();
      } catch (error) {
        say(`could not release the claim: ${(error as Error).message}`);
      }
      inFlight.delete(issue.number);
      if (!ctx.dryRun && !keepLane) retireLane(ctx, issue.number, say);
    } finally {
      // On every exit, a retirement that threw included: the lane it left standing is let go.
      if (lane && !ctx.dryRun) unlockLane(ctx, lane);
    }
  }
}
