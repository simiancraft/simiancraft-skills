/**
 * The Proving lane's seat: one agent turn, on a fresh context, that proves a commit a coder pushed
 * and hands it to review as a ready pull request. It changes no code and pushes nothing to the
 * branch. When the change cannot be proved, its answer says what is missing, which the driver
 * hands back to a coder. The driver moves the card; this module runs the seat and decides whether
 * its answer is believable.
 */

import { join } from 'node:path';
import {
  agentCapMs,
  logTail,
  readResult,
  renderPrompt,
  runAgent,
} from '../../fix-github-issue/lib/agent.ts';
import type { ProjectConfig } from '../../fix-github-issue/lib/config.ts';
import { type Context, pipelineSeat } from '../../fix-github-issue/lib/context.ts';
import { PROOF_FILE } from '../../fix-github-issue/lib/control-files.ts';
import { sh } from '../../fix-github-issue/lib/shell.ts';
import type { Touch } from '../../fix-github-issue/lib/work-markers.ts';

const PROMPTS = join(import.meta.dir, '..', 'prompts');

export type ProveVerdict = 'proved' | 'unprovable' | 'needs-decision' | 'needs-human' | 'failed';

export type ProveResult = {
  issue: number;
  /** `not-run` is never the prover's word: it is the driver's, for a seat a dry run did not run. */
  verdict: ProveVerdict | 'not-run';
  reason: string;
  pr?: number;
  branch?: string;
  /** The head the proof is pinned to. For `proved`, the lane's head. */
  sha?: string;
  /** The deciding command run at the lane head, passed through as the prover reports it. */
  gateRun?: { command: string; sha: string; exitCode: number };
  /** For `unprovable`: what the coder must fix. */
  brief?: string;
  /** For `proved` on a proof-only issue: the proof to post on the issue before it is closed. */
  closeComment?: string;
  touches?: Touch[];
};

/**
 * Why this turn exists. `handoff` is the coder's, from its announcement on the issue; `proof-only`
 * is the coder's too, for an issue it found asks for no change, so there is no branch and no pull
 * request; the other kinds carry the words that asked for proof again.
 */
export type ProveBrief =
  | { kind: 'handoff'; text: string }
  | { kind: 'proof-only'; text: string }
  | { kind: 'more-evidence'; text: string }
  | { kind: 'reproof'; text: string };

const KNOWN: ProveVerdict[] = ['proved', 'unprovable', 'needs-decision', 'needs-human', 'failed'];
const TOUCHES: Touch[] = ['code', 'data', 'migration', 'stored-string', 'ci'];

/** The command this proof owes, or null when the coder's gate still stands. */
export function decidingCommand(
  project: ProjectConfig,
  head: string,
  gated: string,
): string | null {
  return project.ciCommand ?? (!gated || head !== gated ? project.checkCommand : null);
}

/** Render commands directly: inserted template values are not expanded a second time. */
export function gateText(project: ProjectConfig, head: string, gated: string): string {
  const command = decidingCommand(project, head, gated);
  if (command === null) {
    return `The coder ran \`${project.checkCommand}\` on \`${gated}\`, the head you are proving. Its gate stands and CI is the second opinion; do not run it again.`;
  }
  const prerequisite =
    (!gated || head !== gated) && command !== project.checkCommand
      ? ` Then run \`${project.checkCommand}\` first; the coder's gate no longer stands on this head.`
      : '';
  return `At the lane head \`${head}\`, run \`${project.installCommand}\`.${prerequisite} Then run the deciding command \`${command}\` on this head. If any run fails, return \`unprovable\` with what failed. Record only the deciding command in \`gateRun\`: command exactly as given, the full SHA it ran at, and the numeric exitCode.`;
}

function ciCoverageText(project: ProjectConfig): string {
  return project.ciCommand !== undefined
    ? `The configured CI command is \`${project.ciCommand}\`, named in the gate above; you need not search the workflows to find it.`
    : 'Read `.github/workflows/`, and make one receipt exercise the command the pipeline uses to decide, not only a focused invocation you chose.';
}

function briefText(brief: ProveBrief): string {
  switch (brief.kind) {
    case 'handoff':
      return `This is the first proof of this change. The coder's hand-off:\n\n${brief.text}`;
    case 'proof-only':
      return `A coder read this issue and found it asks for no change, only proof. Its hand-off, which is a claim to check and not a ruling:\n\n${brief.text}`;
    case 'more-evidence':
      return `A reviewer read the existing proof on this pull request and asked for more. Acquire what the points below ask for, update the proof on the same pull request, and mark it ready again.\n\n${brief.text}`;
    case 'reproof':
      return `Nobody rejected this work. The base moved beneath its proof, and the branch has been caught up for you. Confirm the change still holds on this head, reacquire the receipts the movement reached, update the proof on the same pull request, and mark it ready again.\n\n${brief.text}`;
  }
}

const fail = (issue: number, reason: string): ProveResult => ({ issue, verdict: 'failed', reason });

/**
 * Runs the prover on the lane's current head and returns its answer, or `failed` when the answer
 * cannot be believed: a crash, a kill at the cap, a verdict the driver does not know, a `proved`
 * pinned to a head that is not the lane's, or an `unprovable` that tells the coder nothing. On a
 * `proof-only` brief there is no branch to pin to: `proved` is believed when it carries the proof.
 */
export async function runProve(
  ctx: Context,
  issue: { number: number; title: string },
  cwd: string,
  coded: { branch: string; gated: string },
  brief: ProveBrief,
): Promise<ProveResult> {
  const head = ctx.dryRun ? coded.gated : sh(ctx, ['git', 'rev-parse', 'HEAD'], cwd);
  // A proof-only issue has no change to gate and no pull request to open: its own prompt, same seat.
  const proofOnly = brief.kind === 'proof-only';
  const prompts = { ...ctx, promptsDirs: [...ctx.promptsDirs, PROMPTS] };
  const prompt = proofOnly
    ? renderPrompt(prompts, 'prove-only.md', {
        ISSUE: String(issue.number),
        TITLE: issue.title,
        HEAD: head,
        BRIEF: briefText(brief),
      })
    : renderPrompt(prompts, 'prove.md', {
        ISSUE: String(issue.number),
        TITLE: issue.title,
        BRANCH: coded.branch,
        HEAD: head,
        GATED: coded.gated,
        BRIEF: briefText(brief),
        GATE: gateText(ctx.project, head, coded.gated),
        CI_COVERAGE: ciCoverageText(ctx.project),
      });
  const { logPath, exitCode, notRun, timedOut } = await runAgent(
    ctx,
    'prover',
    issue.number,
    cwd,
    pipelineSeat(ctx, 'worker'),
    prompt,
  );
  if (notRun)
    return { issue: issue.number, verdict: 'not-run', reason: 'dry run: the prover was not run' };
  if (exitCode !== 0) {
    const coded = 'the coded commit stands, and the next attempt proves it again';
    const stands = proofOnly
      ? 'nothing was coded, so the next attempt starts the issue again'
      : timedOut
        ? `${coded} rather than coding again`
        : coded;
    return fail(
      issue.number,
      timedOut
        ? `prover timed out at ${agentCapMs(ctx, 'prover') / 60000} minutes and was killed, so nothing it left is trusted; ${stands}; log ends: ${logTail(logPath)}`
        : `prover exited ${exitCode}, so its verdict is not trusted; ${stands}; log ends: ${logTail(logPath)}`,
    );
  }

  const result = readResult<ProveResult>(cwd, PROOF_FILE);
  if (!result || !KNOWN.includes(result.verdict as ProveVerdict)) {
    return fail(
      issue.number,
      result
        ? `prover verdict '${result.verdict}' is not one the driver knows; log ends: ${logTail(logPath)}`
        : `no verdict from the prover; log ends: ${logTail(logPath)}`,
    );
  }
  if (Number(result.issue) !== issue.number || typeof result.reason !== 'string') {
    return fail(
      issue.number,
      `prover verdict names issue ${JSON.stringify(result.issue)} or has no reason; log ends: ${logTail(logPath)}`,
    );
  }
  result.touches = Array.isArray(result.touches)
    ? result.touches.filter((t) => TOUCHES.includes(t))
    : undefined;
  if (result.verdict === 'proved' && proofOnly) {
    // There is no pull request to carry the proof, so the proof itself is the answer.
    if (typeof result.closeComment !== 'string' || result.closeComment.trim() === '')
      return fail(
        issue.number,
        `proved a proof-only issue without the proof to post; log ends: ${logTail(logPath)}`,
      );
    result.pr = undefined;
    result.branch = undefined;
  } else if (result.verdict === 'proved') {
    if (!Number.isInteger(Number(result.pr)) || Number(result.pr) <= 0)
      return fail(
        issue.number,
        `proved without naming the pull request; log ends: ${logTail(logPath)}`,
      );
    result.pr = Number(result.pr);
    // The prover pushes nothing, so the head it proved is the head it was given, and the remote
    // must hold it: a proof pinned anywhere else describes a tree that will not be reviewed.
    if (!ctx.dryRun) {
      const now = sh(ctx, ['git', 'rev-parse', 'HEAD'], cwd);
      if (result.sha !== head || now !== head)
        return fail(
          issue.number,
          `proved ${String(result.sha).slice(0, 12)} on a lane now at ${now.slice(0, 12)}, but it was given ${head.slice(0, 12)}, and pushes nothing; log ends: ${logTail(logPath)}`,
        );
      const remote = Bun.spawnSync(
        ['git', 'ls-remote', '--heads', ctx.project.remote, `refs/heads/${coded.branch}`],
        { cwd, stdout: 'pipe', stderr: 'pipe' },
      );
      const onRemote = remote.stdout.toString().trim().split(/\s+/)[0] ?? '';
      if (onRemote !== head)
        return fail(
          issue.number,
          `proved ${head.slice(0, 12)}, but ${ctx.project.remote}/${coded.branch} is ${onRemote ? onRemote.slice(0, 12) : 'not there'}; log ends: ${logTail(logPath)}`,
        );
    }
    result.branch = coded.branch;
  }
  if (
    result.verdict === 'unprovable' &&
    (typeof result.brief !== 'string' || result.brief.trim() === '')
  ) {
    return fail(
      issue.number,
      `unprovable without saying what the coder must fix; log ends: ${logTail(logPath)}`,
    );
  }
  return result;
}
