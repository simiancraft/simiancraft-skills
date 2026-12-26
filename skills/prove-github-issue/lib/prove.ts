/**
 * The Proving lane's seat: one agent turn, on a fresh context, that proves a commit a coder pushed
 * and hands it to review as a ready pull request. It changes no code and pushes nothing to the
 * branch. When the change cannot be proved, its answer says what is missing, which the driver
 * hands back to a coder. The driver moves the card; this module runs the seat and decides whether
 * its answer is believable.
 */

import { rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  agentCapMs,
  freshScratch,
  logTail,
  readResult,
  renderPrompt,
  runAgent,
} from '../../fix-github-issue/lib/agent.ts';
import {
  ciEnvironmentChecks,
  ciEnvironmentNames,
  type ProjectConfig,
} from '../../fix-github-issue/lib/config.ts';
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
  /**
   * The deciding command run at the lane head, as the prover reports it; see `gateRunFault`.
   * `environment` names the CI variables the run had set (`project.ciEnvironment`); absent, the run
   * was in the lane's own environment.
   */
  gateRun?: { command: string; sha: string; exitCode: number; environment?: string[] };
  /** For `unprovable`: what the coder must fix. */
  brief?: string;
  /** For `proved` on a proof-only issue: the proof to post on the issue before it is closed. */
  closeComment?: string;
  touches?: Touch[];
};

/**
 * Why this turn exists. `handoff` is the coder's, from its announcement on the issue; `proof-only`
 * is the coder's too, for an issue it found asks for no change, so there is no branch and no pull
 * request, only `base`, the commit the lane held before the coder's turn; the other kinds carry the
 * words that asked for proof again.
 */
export type ProveBrief =
  | { kind: 'handoff'; text: string }
  | { kind: 'proof-only'; text: string; base: string }
  | { kind: 'more-evidence'; text: string }
  | { kind: 'reproof'; text: string };

const KNOWN: ProveVerdict[] = ['proved', 'unprovable', 'needs-decision', 'needs-human', 'failed'];
const TOUCHES: Touch[] = ['code', 'data', 'migration', 'stored-string', 'ci'];

/**
 * The command this proof owes, or null when the coder's gate still stands. It never stands where a
 * CI environment is configured: the coder ran it in the lane's own.
 */
export function decidingCommand(
  project: ProjectConfig,
  head: string,
  gated: string,
): string | null {
  const stands = gated && head === gated && project.ciEnvironment === undefined;
  return project.ciCommand ?? (stands ? null : project.checkCommand);
}

/**
 * Why a `proved` answer's record of the deciding command cannot be believed, or null when the proof
 * owes none or the record shows that command passing at `head`, in the CI environment where one is
 * configured. The record is the prover's statement: this checks its command, its pin, its exit
 * code, and the variables it names, and runs nothing.
 */
export function gateRunFault(
  project: ProjectConfig,
  head: string,
  gated: string,
  gateRun: unknown,
): string | null {
  const command = decidingCommand(project, head, gated);
  if (command === null) return null;
  const record =
    typeof gateRun === 'object' && gateRun !== null
      ? (gateRun as { command?: unknown; sha?: unknown; exitCode?: unknown; environment?: unknown })
      : null;
  // A record that names no environment, or another, is of a pass in the lane's own.
  const owed = ciEnvironmentNames(project);
  const named =
    owed.length === 0 ||
    (Array.isArray(record?.environment) &&
      JSON.stringify([...record.environment].sort()) === JSON.stringify(owed));
  if (record && record.command === command && record.sha === head && record.exitCode === 0 && named)
    return null;
  const said = gateRun === undefined ? 'absent' : JSON.stringify(gateRun).slice(0, 300);
  const where = owed.length > 0 ? ` in the CI environment (${owed.join(', ')})` : '';
  return `proved without a passing record of the deciding command \`${command}\` at ${head.slice(0, 12)}${where}: gateRun is ${said}`;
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
  return `At the lane head \`${head}\`, run \`${project.installCommand}\`.${prerequisite} Then run the deciding command \`${command}\` on this head. If any run fails, return \`unprovable\` with what failed. Record only the deciding command in \`gateRun\`: command exactly as given, the full SHA it ran at, and the numeric exitCode. ${gateEnvironmentText(project)}`;
}

/**
 * Which environment the owed runs are in, and how the receipt says so: a reader of the pull request
 * has to be able to tell a pass in the lane's environment from one in the CI job's.
 */
function gateEnvironmentText(project: ProjectConfig): string {
  const names = ciEnvironmentNames(project);
  if (names.length === 0)
    return "No CI environment is configured, so these runs are in this checkout's own environment. Where the pull request renders the deciding command's receipt, say it was a local run without the CI job's environment: a pass here is not shown to be a pass there.";
  const listed = names.map((name) => `\`${name}\``).join(', ');
  const checks = ciEnvironmentChecks(project)
    .map((check) => `\`${check}\``)
    .join(', ');
  return `The driver has set the CI job's environment for this turn, so these runs see what CI's will; the variables are ${listed}. Before the first run, check that each reached your shell, one command a variable, each of which prints nothing and exits 0 only when its variable arrived: ${checks}. Leave the variables as they are; if a check fails, return \`needs-human\` naming its variable, since a run without it is not in CI's environment. Add \`environment\` to \`gateRun\`: \`${JSON.stringify(names)}\`, the names and never the values. Where the pull request renders the deciding command's receipt, say it ran with those CI variables set, by name and never by value.`;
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
 * What a proof-only lane holds that the base does not, or null when it is still the lane the
 * driver handed out: detached at `base`, with every tracked file as that commit has it. Nothing is
 * coded on a proof-only issue, so anything else is a change nobody gated or reviewed, and a proof
 * captured on it describes a tree the base does not hold.
 */
export function movedFromBase(ctx: Context, cwd: string, base: string): string | null {
  const head = sh(ctx, ['git', 'rev-parse', 'HEAD'], cwd);
  if (head !== base) return `it is at ${head.slice(0, 12)}, not at ${base.slice(0, 12)}`;
  const branch = sh(ctx, ['git', 'rev-parse', '--abbrev-ref', 'HEAD'], cwd);
  if (branch !== 'HEAD') return `it is on the branch ${branch}, not detached`;
  // Staged or not, measured against the commit; files git does not track are the seats' own scratch.
  const changed = sh(ctx, ['git', 'diff', '--name-only', 'HEAD'], cwd).split('\n').filter(Boolean);
  if (changed.length > 0)
    return `it holds changes to tracked files (${changed.slice(0, 3).join(', ')}${changed.length > 3 ? ', ...' : ''})`;
  return null;
}

/**
 * Runs the prover on the lane's current head and returns its answer, or `failed` when the answer
 * cannot be believed: a crash, a kill at the cap, a verdict the driver does not know, a `proved`
 * pinned to a head that is not the lane's or carrying no passing record of the deciding command at
 * that head, or an `unprovable` that tells the coder nothing. A remote that cannot be read is
 * reported as unreadable, with git's error, never as a missing branch. The turn is given the configured CI
 * environment, so the runs the gate asks for are in it. On a
 * `proof-only` brief there is no branch to pin to, so the pin is the brief's `base`: `proved` is
 * believed when it carries the proof, names that commit, and the lane still holds nothing else.
 */
export async function runProve(
  ctx: Context,
  issue: { number: number; title: string },
  cwd: string,
  coded: { branch: string; gated: string },
  brief: ProveBrief,
): Promise<ProveResult> {
  // A proof-only issue has no change to gate and no pull request to open: its own prompt, same seat.
  const proofOnly = brief.kind === 'proof-only';
  const head = proofOnly
    ? brief.base
    : ctx.dryRun
      ? coded.gated
      : sh(ctx, ['git', 'rev-parse', 'HEAD'], cwd);
  const prompts = { ...ctx, promptsDirs: [...ctx.promptsDirs, PROMPTS] };
  // Where receipts wait on their way to the evidence branch: under the run directory, never in the
  // lane, where an untracked path reads as work nobody committed and dead-letters a proven card.
  // Made for this turn and gone with it, however the turn ends; what lasts is on the evidence branch.
  const staging = freshScratch(ctx, `prove-${issue.number}`);
  const prompt = proofOnly
    ? renderPrompt(prompts, 'prove-only.md', {
        ISSUE: String(issue.number),
        TITLE: issue.title,
        HEAD: head,
        STAGING: staging,
        BRIEF: briefText(brief),
      })
    : renderPrompt(prompts, 'prove.md', {
        ISSUE: String(issue.number),
        TITLE: issue.title,
        BRANCH: coded.branch,
        HEAD: head,
        GATED: coded.gated,
        STAGING: staging,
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
    undefined,
    // A proof-only turn runs no gate: it has the lane's environment, as the coder's turn did.
    proofOnly ? undefined : ctx.project.ciEnvironment,
  ).finally(() => rmSync(staging, { recursive: true, force: true }));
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
    // The prover changes nothing and commits nothing, so what it verified is the base it was given.
    if (!ctx.dryRun) {
      if (result.sha !== head)
        return fail(
          issue.number,
          `proved ${String(result.sha).slice(0, 12)}, but the base this proof-only issue was handed is ${head.slice(0, 12)}; log ends: ${logTail(logPath)}`,
        );
      const moved = movedFromBase(ctx, cwd, head);
      if (moved)
        return fail(
          issue.number,
          `proved a proof-only issue on a lane that is no longer the base it was handed: ${moved}; log ends: ${logTail(logPath)}`,
        );
    }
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
      // A read that failed says nothing about the branch: empty output is "not there" only at exit 0.
      if (remote.exitCode !== 0)
        return fail(
          issue.number,
          `proved ${head.slice(0, 12)}, but could not read ${ctx.project.remote}/${coded.branch}: ${remote.stderr.toString().trim()}; log ends: ${logTail(logPath)}`,
        );
      const onRemote = remote.stdout.toString().trim().split(/\s+/)[0] ?? '';
      if (onRemote !== head)
        return fail(
          issue.number,
          `proved ${head.slice(0, 12)}, but ${ctx.project.remote}/${coded.branch} is ${onRemote ? onRemote.slice(0, 12) : 'not there'}; log ends: ${logTail(logPath)}`,
        );
    }
    // The same head and gated commit the prompt's gate was rendered from, so the record owed is
    // the one the prover was asked for.
    const fault = gateRunFault(ctx.project, head, coded.gated, result.gateRun);
    if (fault) {
      // The resume of a dead lane reads this file too, and takes the gated commit from the issue's
      // announcement, which this turn may not have been given: a proof refused here does not stay
      // on disk to be believed there.
      rmSync(join(cwd, PROOF_FILE), { force: true });
      return fail(issue.number, `${fault}; log ends: ${logTail(logPath)}`);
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
