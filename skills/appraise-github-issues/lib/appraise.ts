/**
 * Appraisal: is an issue still real, and how big is it. One read-only agent turn per issue, no
 * worktree, no install, no writes to the repository. The answer lands on the issue as labels, a
 * comment, or a close, which is the only contract another skill (the burndown, a heartbeat, a
 * person) needs: they read the tracker, never this process.
 *
 * A close is the one verdict that is a write with consequences, so it gets a second opinion: a
 * confirmer running another maker's model re-checks the appraiser's receipt against the fetched base ref and
 * either agrees, in which case the issue closes, or disagrees, in which case the issue goes to a
 * human with both opinions on the thread. Sizing and hand-offs stay single-opinion; they are labels
 * a person can change.
 *
 * Fail-closed rules this file enforces itself, so no prompt drift can lose them: an agent's
 * answer is validated field by field and anything malformed reads as no answer; a close needs a
 * confirmation written by this run, for this issue; the prior size is read from the issue, never
 * from the agent; the issue's live state is re-read before anything is written; and every comment
 * lands before the label that would hide the issue from selection.
 */

import { existsSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { isTrunk, leaseLost, trackerIo } from '../../carve-github-issue/lib/claims.ts';
import { liveClaim, readTree, type Tree } from '../../carve-github-issue/lib/tree.ts';
import {
  freshScratch,
  logTail,
  readResult,
  renderPrompt,
  runAgent,
} from '../../fix-github-issue/lib/agent.ts';
import { enrichBlockers } from '../../fix-github-issue/lib/blockers.ts';
import type { Context } from '../../fix-github-issue/lib/context.ts';
import { APPRAISAL_FILE, CONFIRMATION_FILE } from '../../fix-github-issue/lib/control-files.ts';
import { assertDistinctMakers, type Seat } from '../../fix-github-issue/lib/engines.ts';
import {
  appraisalCount,
  clearAppraisals,
  closeIssue,
  ensureLabel,
  recordAppraisal,
  sendToDlq,
  WORK_WHOLE,
} from '../../fix-github-issue/lib/labels.ts';
import { loopNote } from '../../fix-github-issue/lib/note.ts';
import { clearSizeLabels, weighHold } from '../../fix-github-issue/lib/panel.ts';
import type { Issue } from '../../fix-github-issue/lib/pipeline.ts';
import { DEFAULT_SEAT } from '../../fix-github-issue/lib/roster.ts';
import { isStopping, mutate, RunStopping, sh } from '../../fix-github-issue/lib/shell.ts';
import { runSizeCallback, type SizeCallbackResult } from './callbacks.ts';
import {
  noteStampedHere,
  noteStampingSince,
  renderStamp,
  threadDigest,
  threadParts,
} from './stamp.ts';

export const APPRAISAL_VERDICTS = [
  'valid',
  'already-fixed',
  'obsolete',
  'needs-decision',
  'needs-human',
  'failed',
] as const;
export type AppraisalVerdict = (typeof APPRAISAL_VERDICTS)[number];

/** What the appraiser writes to `loop-appraisal.json`, after validation. */
export type AppraisalResult = {
  issue: number;
  verdict: AppraisalVerdict;
  points?: number;
  reason: string;
  closeComment?: string;
  /**
   * For `valid`: the repository paths the appraiser said the work changes. Empty when it said the
   * work changes none; null when it could not tell, or gave no usable list.
   */
  touches?: string[] | null;
};

/** What the confirmer writes to `loop-confirmation.json`, after validation. */
export type Confirmation = { issue: number; agree: boolean; reason: string };

/** What an appraisal did to the issue, for a caller that reports on it. */
export type AppraisalOutcome = {
  verdict: AppraisalVerdict;
  points?: number;
  reason: string;
  /** How the close was settled, when the verdict was a close. */
  /** `stood`: the first dispute of this close; the issue stands and is appraised again with the objection on its thread. */
  close?: 'confirmed' | 'disputed' | 'stood' | 'unconfirmed' | 'skipped';
  /** True when the verdict changed nothing on the issue and the next run should try again. */
  retry?: boolean;
  /** True when the appraisal stopped because the issue changed under it; the tracker, not this outcome, says where the card is. */
  changed?: boolean;
  /** What the size callback did, when a directory was given and a slot matched. */
  callback?: SizeCallbackResult;
  /** True when the failure cap was reached and the issue went to the appraisal dead-letter queue. */
  deadLetter?: boolean;
  /** How a decision panel settled a `needs-decision`, when one sat: `proceed` sends the issue back to be appraised. */
  panel?: 'proceed' | 'hold';
};

export type AppraiseKnobs = {
  /** Only issues opened this recently are appraised. */
  ageDays: number;
  /** Issues appraised per run. */
  appraiseLimit: number;
  /** Appraisers at once; no worktree, so they are cheap. */
  appraiserConcurrency: number;
  /** Whether a close verdict needs the confirmer's agreement before the issue closes. */
  confirmCloses: boolean;
  /** Labels that keep an issue out of appraisal until a human removes them. */
  skipLabels: string[];
  /**
   * Where size callbacks live, relative to the repository root. A producer writes `on-size-<N>`
   * files there; the appraiser only looks them up. See lib/callbacks.ts for the ladder.
   */
  callbacksDir: string;
  /** Failed appraisals an issue may absorb before it goes to a person; kept on the issue as `loop/appraisals: N`. */
  maxAppraiseAttempts: number;
  /** How long a size callback's executable may run; 0 means no timer, for a callback that runs agents. */
  sizeCallbackTimeoutMinutes: number;
  seats: { appraiser: string; confirmer: string; callback: string };
};

export const APPRAISE_DEFAULTS: AppraiseKnobs = {
  ageDays: 30,
  appraiseLimit: 12,
  appraiserConcurrency: 3,
  confirmCloses: true,
  maxAppraiseAttempts: 3,
  sizeCallbackTimeoutMinutes: 0,
  skipLabels: ['needs-decision', 'needs-human', 'loop/skip', 'loop/parked'],
  callbacksDir: '<worktreeRoot>/appraisal-callbacks',
  seats: {
    appraiser: DEFAULT_SEAT,
    confirmer: DEFAULT_SEAT,
    /** A callback prompt runs here; by default the same agent as the appraiser. */
    callback: DEFAULT_SEAT,
  },
};

/** `callbacksDir` resolved: `<worktreeRoot>` expands to the project's worktree root, else the path is relative to the repository root. */
export function resolveCallbacksDir(ctx: Context, configured: string): string {
  const expanded = configured.replace('<worktreeRoot>', ctx.project.worktreeRoot);
  return resolve(ctx.repoRoot, expanded);
}

/**
 * `confirmCloses` is the one boolean whose falsy misreadings all fail open, so it is validated
 * strictly rather than coerced. Call after `loadProjectConfig`, which validates only its own knobs.
 */
export function assertConfirmCloses(value: unknown, fileName: string): void {
  if (typeof value !== 'boolean') {
    console.error(
      `config ${fileName} is invalid:\n  - confirmCloses must be true or false, got ${JSON.stringify(value)}`,
    );
    process.exit(1);
  }
}

/** Opens the comment that records a disputed close, so a second dispute of the issue is known. */
export const CLOSE_DISPUTED_MARKER = '<!-- appraise-close-disputed -->';

const SIZE_LABEL = /^size:\s*(\d+)$/;

/** The largest size label the issue carries, or null when unsized. Max, because a relabel is add-then-remove. */
export function pointsFromLabels(labels: Array<{ name: string }>): number | null {
  let points: number | null = null;
  for (const label of labels) {
    const match = SIZE_LABEL.exec(label.name);
    if (match) points = Math.max(points ?? 0, Number(match[1]));
  }
  return points;
}

/** The size label names the issue carries, as they are spelled on the issue. */
function sizeLabels(labels: Array<{ name: string }>): string[] {
  return labels.map((l) => l.name).filter((name) => SIZE_LABEL.test(name));
}

export const ISSUE_LIST_FIELDS = 'number,title,createdAt,labels,parent,subIssuesSummary,blockedBy';

export function allOpenIssues(ctx: Context): Issue[] {
  return enrichBlockers(
    ctx,
    JSON.parse(
      sh(ctx, [
        'gh',
        'issue',
        'list',
        '--state',
        'open',
        '--limit',
        '5000',
        '--json',
        ISSUE_LIST_FIELDS,
      ]),
    ) as Issue[],
  );
}

/** The labels that mark a trunk or a claimed issue without reading its thread. */
const TRUNK_LABELS = ['loop/carved', 'loop/released', 'loop/carving', 'loop/working'];

/** True when the listing alone says the issue is a trunk or claimed: a trunk label, or an open child. */
export function looksLikeTrunk(issue: Issue): boolean {
  if (
    issue.labels.some((l) => TRUNK_LABELS.includes(l.name) || l.name.startsWith('loop/carve-gen'))
  )
    return true;
  const summary = issue.subIssuesSummary;
  return summary !== undefined && summary.total > summary.completed;
}

/**
 * The population an appraiser run works: open, inside the window unless `allAges` (an issue with a
 * parent is exempt from the window), not held by a skip label or the dead-letter queue, not a trunk
 * or a claimed issue, and unsized unless `includeSized`. Newest first.
 */
export function selectForAppraisal(
  all: Issue[],
  knobs: Pick<AppraiseKnobs, 'ageDays' | 'skipLabels'>,
  options: { allAges?: boolean; includeSized?: boolean } = {},
): Issue[] {
  const cutoff = Date.now() - knobs.ageDays * 24 * 60 * 60 * 1000;
  return all
    .filter((issue) => options.allAges || issue.parent || Date.parse(issue.createdAt) >= cutoff)
    .filter((issue) => !isHeld(issue.labels, knobs.skipLabels))
    .filter((issue) => !looksLikeTrunk(issue))
    .filter((issue) => options.includeSized || pointsFromLabels(issue.labels) === null)
    .sort((a, b) => b.number - a.number);
}

/** True when a person's label holds the issue out of the loop's reach. */
export function isHeld(labels: Array<{ name: string }>, skipLabels: string[]): boolean {
  return labels.some(
    (l) => skipLabels.includes(l.name) || l.name === 'loop/dlq' || l.name.startsWith('loop/dlq:'),
  );
}

/**
 * The base as the appraiser will find it, read once before the agent runs. It is the base the
 * stamp records, so a fetch made while the appraisal runs cannot put a commit on the stamp that
 * the appraiser never saw. If the ref moves during the turn, the stamp names an older base than
 * the one read, and a later freshness check errs toward stale. Null when it cannot be read.
 */
function readBase(ctx: Context, say: (message: string) => void): string | null {
  try {
    return (
      sh(
        ctx,
        ['git', 'rev-parse', `${ctx.project.remote}/${ctx.project.baseBranch}`],
        ctx.repoRoot,
        1,
      ).trim() || null
    );
  } catch (error) {
    say(
      `the base could not be read for the appraisal stamp (${(error as Error).message.split('\n')[0]}); it will be stamped without one`,
    );
    return null;
  }
}

/**
 * Records what this valid appraisal judged (the base it read, the paths it named, the thread as
 * people wrote it), so the knife's dispatch can tell whether the appraisal still describes the issue.
 * The thread is the one read before the appraiser ran, so an edit during its turn reads as a move. A base that could not be read is recorded as none, which a reader treats as unknowable.
 */
function postStamp(
  ctx: Context,
  node: Parameters<typeof threadDigest>[0],
  issue: number,
  base: string | null,
  points: number,
  touches: string[] | null,
): void {
  const at = new Date().toISOString();
  const stamp = {
    base,
    touches,
    thread: threadDigest(node, ctx.botLogin),
    parts: threadParts(node, ctx.botLogin),
    points,
    at,
  };
  mutate(ctx, `stamp the appraisal of #${issue}`, [
    'gh',
    'issue',
    'comment',
    String(issue),
    '--body',
    renderStamp(stamp),
  ]);
  if (ctx.dryRun) return;
  noteStampedHere(ctx.project.repo, issue, at);
  try {
    noteStampingSince(ctx.runDir, at);
  } catch {
    // Only the guard's account of a missing stamp reads this; it says so when it is absent.
  }
}

// ---------------------------------------------------------------------------
// Validation: an agent's answer is data, and malformed data is no answer.
// ---------------------------------------------------------------------------

const nonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== '';

export function validateAppraisal(
  raw: unknown,
  issue: number,
): { ok: true; result: AppraisalResult } | { ok: false; why: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, why: 'not an object' };
  const r = raw as Record<string, unknown>;
  if (r.issue !== issue)
    return { ok: false, why: `names issue ${JSON.stringify(r.issue)}, not #${issue}` };
  if (!APPRAISAL_VERDICTS.includes(r.verdict as AppraisalVerdict))
    return { ok: false, why: `unknown verdict ${JSON.stringify(r.verdict)}` };
  if (!nonEmptyString(r.reason)) return { ok: false, why: 'no reason' };
  // A size only means something for work to do. A verdict that closes or hands the issue off may
  // carry the scale's zero ("nothing to estimate"), which reads as no size rather than a bad answer.
  if (r.verdict !== 'valid' && r.points === 0) r.points = undefined;
  if (
    r.points !== undefined &&
    r.points !== null &&
    (!Number.isInteger(r.points) || (r.points as number) <= 0)
  ) {
    return { ok: false, why: `points must be a positive integer, got ${JSON.stringify(r.points)}` };
  }
  if (
    r.closeComment !== undefined &&
    r.closeComment !== null &&
    typeof r.closeComment !== 'string'
  ) {
    return { ok: false, why: 'closeComment must be a string' };
  }
  // `touches` is optional and advisory: a stamp without it is still a stamp, so a malformed list is
  // dropped rather than costing the appraisal. Dropped reads as not known (null), never as "changes
  // nothing" ([]): only the appraiser's own empty list says that.
  const touches = Array.isArray(r.touches)
    ? r.touches.filter(nonEmptyString).map((t) => t.trim())
    : null;
  return {
    ok: true,
    result: {
      issue,
      verdict: r.verdict as AppraisalVerdict,
      points: typeof r.points === 'number' ? r.points : undefined,
      reason: r.reason.trim(),
      closeComment: nonEmptyString(r.closeComment) ? r.closeComment.trim() : undefined,
      touches,
    },
  };
}

export function validateConfirmation(
  raw: unknown,
  issue: number,
): { ok: true; result: Confirmation } | { ok: false; why: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, why: 'not an object' };
  const r = raw as Record<string, unknown>;
  if (r.issue !== issue)
    return { ok: false, why: `names issue ${JSON.stringify(r.issue)}, not #${issue}` };
  if (typeof r.agree !== 'boolean')
    return { ok: false, why: `agree must be true or false, got ${JSON.stringify(r.agree)}` };
  if (!nonEmptyString(r.reason)) return { ok: false, why: 'no reason' };
  return { ok: true, result: { issue, agree: r.agree, reason: r.reason.trim() } };
}

// ---------------------------------------------------------------------------
// The two agent turns
// ---------------------------------------------------------------------------

/**
 * Asks another maker's model whether the appraiser's close holds. Returns the confirmation, or null when
 * the confirmer crashed, wrote nothing, or wrote something malformed; none of those is evidence.
 * The scratch directory is made fresh for this call (`freshScratch`), so two drivers cannot read
 * each other's answer and the cleanup deletes nothing this call did not create.
 */
export async function confirmClose(
  ctx: Context,
  issue: Issue,
  appraisal: Pick<AppraisalResult, 'verdict' | 'reason' | 'closeComment'>,
  confirmer: Seat,
  say: (message: string) => void,
): Promise<Confirmation | null> {
  const cwd = freshScratch(ctx, `confirm-${issue.number}`);
  const prompt = renderPrompt(ctx, 'confirm-close.md', {
    ISSUE: String(issue.number),
    TITLE: issue.title,
    VERDICT: appraisal.verdict,
    APPRAISER_REASON: appraisal.reason,
    CLOSE_COMMENT: appraisal.closeComment ?? appraisal.reason,
  });
  const run = await runAgent(ctx, 'confirmer', issue.number, cwd, confirmer, prompt);
  if (run.exitCode !== 0) {
    rmSync(cwd, { recursive: true, force: true });
    return null;
  }
  const checked = validateConfirmation(readResult<unknown>(cwd, CONFIRMATION_FILE), issue.number);
  if (!checked.ok) {
    say(`confirmer's answer is unusable (${checked.why}); kept at ${cwd}`);
    return null;
  }
  rmSync(cwd, { recursive: true, force: true });
  return checked.result;
}

const ANNOUNCEMENT_FRESH_MS = 30 * 60 * 1000;

/** True when this account announced the same hand-off on this open issue within the last thirty minutes. */
function recentAnnouncement(ctx: Context, issue: number, marker: string): boolean {
  if (ctx.dryRun) return false;
  const node = trackerIo(ctx).view(issue);
  if (node?.state !== 'OPEN') return false;
  return node.comments.some(
    (c) =>
      c.author === ctx.botLogin &&
      c.body.startsWith(marker) &&
      Date.now() - Date.parse(c.createdAt) < ANNOUNCEMENT_FRESH_MS,
  );
}

/** The hand-off intent: the announcement with its payload, then the hold label unless `announceOnly`. */
function handOff(
  ctx: Context,
  issue: number,
  verdict: 'needs-decision' | 'needs-human',
  reason: string,
  extra: Record<string, unknown> = {},
  announceOnly = false,
): void {
  const marker = `<!-- appraise-handoff verdict=${verdict} -->`;
  if (!recentAnnouncement(ctx, issue, marker)) {
    const body = [
      marker,
      '```json',
      JSON.stringify({ verdict, reason, ...extra }),
      '```',
      reason,
    ].join('\n');
    mutate(ctx, `comment on #${issue}`, ['gh', 'issue', 'comment', String(issue), '--body', body]);
  }
  if (announceOnly) return;
  mutate(ctx, `label #${issue} ${verdict}`, [
    'gh',
    'issue',
    'edit',
    String(issue),
    '--add-label',
    verdict,
  ]);
}

/**
 * A driver's appraisal lane threw (a fetch, a worktree, a tracker write). That is a failed
 * appraisal like any other: counted, and at the cap a dead letter, or the issue would be asked
 * again on every run with nothing accumulating against it.
 */
export function recordAppraisalThrow(
  ctx: Context,
  issue: Issue,
  cap: number | undefined,
  error: Error,
  say: (m: string) => void,
): AppraisalOutcome {
  return countFailedAppraisal(
    ctx,
    issue,
    cap ?? APPRAISE_DEFAULTS.maxAppraiseAttempts,
    `the appraisal threw: ${error.message.split('\n')[0]}`,
    null,
    say,
  );
}

/**
 * A trunk is not appraised, with one exception the burndown asks for: the released trunk whose
 * remainder it wants sized or closed. Every gate in an appraisal asks this, not `isTrunk`, or the
 * exception admitted at the start is refused at the end.
 */
export function refusedAsTrunk(tree: Tree, release: boolean | undefined): boolean {
  if (!isTrunk(tree)) return false;
  return !(release && tree.issue.labels.some((l) => l.name === 'loop/released'));
}

/** One more failed appraisal; at the cap the issue goes to the appraisal dead-letter queue with the log tail. */
function countFailedAppraisal(
  ctx: Context,
  issue: Issue,
  cap: number,
  reason: string,
  logPath: string | null,
  say: (m: string) => void,
): AppraisalOutcome {
  if (ctx.dryRun) return { verdict: 'failed', reason, retry: true };
  // A stop is the operator's, not the appraiser's: the turn is not a failed one, and nothing about
  // it is settled, the card included, so it unwinds the same way the agent's own stop does.
  if (isStopping()) throw new RunStopping(`the run is stopping; not counted: ${reason}`);
  // A release appraisal runs under a lease. Once that is lost the count is another run's to keep.
  if (leaseLost(ctx, issue.number)) {
    say(`not counted, since this run lost its lease on the issue: ${reason}`);
    return { verdict: 'failed', reason, retry: true, changed: true };
  }
  const attempts = recordAppraisal(ctx, issue.number, appraisalCount(issue.labels));
  say(`appraisal attempt ${attempts} of ${cap} failed: ${reason}`);
  if (attempts < cap) return { verdict: 'failed', reason, retry: true };
  const tail = logPath ? logTail(logPath) : 'no log';
  // A machine gave up, which is a dead letter and not a person's question: nothing about the
  // issue needs deciding, the appraiser needs another seat, a changed thread, or a cooling period.
  sendToDlq(
    ctx,
    issue.number,
    'appraisal',
    `The appraiser or its confirmer failed ${attempts} times on this issue and stops trying. Last failure: ${reason}. Log tail: ${tail}`,
  );
  return {
    verdict: 'failed',
    reason: `appraisal dead letter after ${attempts} failures: ${reason}`,
    retry: false,
    deadLetter: true,
  };
}

/**
 * Fetches the base branch into the main checkout's remote-tracking ref, which the appraise prompt
 * tells the appraiser and the confirmer to judge against. A merge that landed since the caller's
 * last fetch (a trunk's last child, just before its release appraisal) is otherwise invisible to
 * them. A failed fetch is logged, not thrown: the appraisal still runs, on the ref as it stands.
 */
export function refreshBase(ctx: Context, say: (message: string) => void): void {
  try {
    sh(ctx, ['git', 'fetch', ctx.project.remote, ctx.project.baseBranch]);
  } catch (error) {
    say(`fetch of the base failed; appraising against the base ref as last fetched: ${(error as Error).message.split('\n').join(' ')}`);
  }
}

/**
 * Appraises one issue and applies the verdict to the tracker. `onVerdict` fires once the
 * appraiser has answered and before anything is written, for a caller that keeps a board.
 */
export async function appraiseIssue(
  ctx: Context,
  issue: Issue,
  options: {
    /** The window the driver applied; null when it applied none. Rendered into the prompt. */
    ageDays: number | null;
    /** The confirmer is seated exactly when closes are confirmed. */
    seats: { appraiser: Seat; confirmer?: Seat };
    confirmCloses: boolean;
    skipLabels: string[];
    maxAppraiseAttempts?: number;
    sizeCallbackTimeoutMinutes?: number;
    /** Where a producer put its size callbacks, and the seat a callback prompt runs on. */
    callbacks?: { dir: string; seat: Seat };
    /** Accept the one trunk carrying `loop/released`, size its remainder, and fire no size callback. */
    release?: boolean;
    /** The runId whose claim is not foreign; the burndown's release appraisal runs under its own. */
    ownClaim?: string;
    onVerdict?: (outcome: AppraisalOutcome) => void;
  },
): Promise<AppraisalOutcome> {
  const say = (message: string) => ctx.log(`#${issue.number}  ${message}`);
  const cap = options.maxAppraiseAttempts ?? APPRAISE_DEFAULTS.maxAppraiseAttempts;
  // The confirmer is the second opinion on a close; with closes on the appraiser alone it never runs,
  // so it is set here exactly when closes are confirmed.
  const confirmer = options.confirmCloses ? options.seats.confirmer : undefined;
  if (options.confirmCloses) {
    if (!confirmer) throw new Error('closes are confirmed, but no confirmer is seated');
    assertDistinctMakers(options.seats.appraiser, confirmer, 'appraiser and confirmer');
  }

  // A trunk is worked by closing its children, never re-sized while they are open; the one
  // exception is a released trunk the burndown asks this to finish.
  const io = trackerIo(ctx);
  const before = readTree(ctx, issue.number, io);
  if (refusedAsTrunk(before, options.release)) {
    say('a trunk is not appraised; it is worked by closing its children');
    return { verdict: 'failed', reason: 'a trunk is not appraised', retry: false };
  }
  // Every caller gets a freshly fetched base, so the prompt's promise holds however it was reached.
  // The fetch comes first: the stamp records the base the appraiser will read, not the one before it.
  refreshBase(ctx, say);
  const base = readBase(ctx, say);

  const cwd = freshScratch(ctx, `appraise-${issue.number}`);
  try {
    return await appraiseIn(cwd, ctx, issue, options, {
      say,
      cap,
      confirmer,
      io,
      before,
      base,
    });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

/**
 * The appraiser's turn and everything applied from it, in the scratch directory `appraiseIssue`
 * made for this call. Some returns below still remove it themselves; the caller's `finally` removes
 * it however this ends, a throw and an unusable answer included.
 */
async function appraiseIn(
  cwd: string,
  ctx: Context,
  issue: Issue,
  options: Parameters<typeof appraiseIssue>[2],
  read: {
    say: (message: string) => void;
    cap: number;
    confirmer: Seat | undefined;
    io: ReturnType<typeof trackerIo>;
    before: Tree;
    base: string | null;
  },
): Promise<AppraisalOutcome> {
  const { say, cap, confirmer, io, before, base } = read;

  const prompt = renderPrompt(ctx, 'appraise.md', {
    ISSUE: String(issue.number),
    TITLE: issue.title,
    AGE_DAYS: options.ageDays === null ? 'any' : String(options.ageDays),
  });
  const run = await runAgent(ctx, 'appraiser', issue.number, cwd, options.seats.appraiser, prompt);
  if (run.exitCode !== 0) {
    say(`appraiser exited ${run.exitCode}; its verdict is not trusted`);
    rmSync(cwd, { recursive: true, force: true });
    return countFailedAppraisal(
      ctx,
      issue,
      cap,
      `appraiser exited ${run.exitCode}`,
      run.logPath,
      say,
    );
  }
  if (ctx.dryRun) {
    rmSync(cwd, { recursive: true, force: true });
    return { verdict: 'failed', reason: 'dry run; no appraiser ran', retry: true };
  }
  const checked = validateAppraisal(readResult<unknown>(cwd, APPRAISAL_FILE), issue.number);
  if (!checked.ok) {
    say(`appraiser's answer is unusable (${checked.why})`);
    return countFailedAppraisal(
      ctx,
      issue,
      cap,
      `no usable appraisal: ${checked.why}`,
      run.logPath,
      say,
    );
  }
  const result = checked.result;
  if (
    result.verdict === 'valid' &&
    result.points !== undefined &&
    !ctx.knobs.pointScale.includes(result.points)
  ) {
    say(
      `appraiser sized it ${result.points}, which is not on the scale ${ctx.knobs.pointScale.join(', ')}`,
    );
    return countFailedAppraisal(
      ctx,
      issue,
      cap,
      `size ${result.points} is not on the scale`,
      run.logPath,
      say,
    );
  }
  // A valid issue with no size is half a verdict, and half a verdict is a failed turn: counted,
  // or an appraiser that never sizes this issue would be asked again on every run, for ever.
  if (result.verdict === 'valid' && !result.points) {
    say('appraiser called it valid but gave no size');
    return countFailedAppraisal(ctx, issue, cap, 'valid, with no size', run.logPath, say);
  }
  say(
    `appraisal: ${result.verdict}${result.points ? ` at ${result.points} points` : ''}; ${result.reason}`,
  );
  const outcome: AppraisalOutcome = {
    verdict: result.verdict,
    points: result.points,
    reason: result.reason,
  };
  options.onVerdict?.(outcome);

  // The selection was a snapshot; a person, another driver, or a merge may have moved the issue
  // while the appraiser read it. Apply the verdict to the issue as it is now, or not at all.
  const now = readTree(ctx, issue.number, io);
  const live = { state: now.issue.state, labels: now.issue.labels };
  if (live.state !== 'OPEN') {
    say(`closed while being appraised; nothing applied`);
    rmSync(cwd, { recursive: true, force: true });
    return {
      ...outcome,
      verdict: 'failed',
      reason: 'issue closed while being appraised',
      changed: true,
    };
  }
  if (isHeld(live.labels, options.skipLabels)) {
    say(`a hold label landed while it was being appraised; nothing applied`);
    rmSync(cwd, { recursive: true, force: true });
    return {
      ...outcome,
      verdict: 'failed',
      reason: 'issue held while being appraised',
      changed: true,
    };
  }
  if (refusedAsTrunk(now, options.release)) {
    say('became a trunk while being appraised; nothing applied');
    rmSync(cwd, { recursive: true, force: true });
    return {
      ...outcome,
      verdict: 'failed',
      reason: 'issue became a trunk while being appraised',
      retry: false,
      changed: true,
    };
  }
  const foreign = liveClaim(now, new Date().toISOString(), options.ownClaim ?? ctx.runId);
  if (foreign) {
    say(`claimed by ${foreign.runId} while being appraised; nothing applied`);
    rmSync(cwd, { recursive: true, force: true });
    return {
      ...outcome,
      verdict: 'failed',
      reason: `issue claimed by ${foreign.runId} while being appraised`,
      retry: true,
      changed: true,
    };
  }
  // A lost lease may be another run's by now, whether or not its claim is visible yet.
  if (leaseLost(ctx, issue.number)) {
    say('this run lost its lease while it was being appraised; nothing applied');
    rmSync(cwd, { recursive: true, force: true });
    return {
      ...outcome,
      verdict: 'failed',
      reason: 'this run lost its lease on the issue while it was being appraised',
      retry: true,
      changed: true,
    };
  }
  const priorSizes = sizeLabels(live.labels);
  const priorPoints = pointsFromLabels(live.labels);
  // A verdict that lands clears the failure count; the next failure starts a fresh budget.
  if (result.verdict !== 'failed' && appraisalCount(live.labels) > 0)
    clearAppraisals(ctx, issue.number);

  switch (result.verdict) {
    case 'already-fixed':
    case 'obsolete': {
      const closeComment = result.closeComment ?? result.reason;
      if (!confirmer) {
        await closeIssue(ctx, issue.number, closeComment, {
          kind: 'closed',
          reason: result.verdict,
          by: 'appraiser',
        });
        outcome.close = 'skipped';
        break;
      }
      // The appraiser is the seat here, so it moves the card; a board write never fails an appraisal.
      try {
        ctx.onLane?.({
          issue: issue.number,
          title: issue.title,
          lane: 'A3',
          note: `another maker's model re-checks the ${result.verdict}`,
        });
      } catch (error) {
        say(`board: ${(error as Error).message}`);
      }
      const confirmation = await confirmClose(ctx, issue, result, confirmer, say);
      if (!confirmation) {
        say('no usable confirmation; the close is not made and the issue stays unsized');
        // Counted like any failed appraisal, or a confirmer that always fails would retry forever.
        const counted = countFailedAppraisal(
          ctx,
          issue,
          cap,
          'the close confirmer produced no usable answer',
          null,
          say,
        );
        outcome.close = 'unconfirmed';
        outcome.retry = counted.retry;
        outcome.deadLetter = counted.deadLetter;
        if (counted.deadLetter) outcome.reason = counted.reason;
        break;
      }
      // The confirmer's turn took minutes, and the lease can have run out under it.
      if (leaseLost(ctx, issue.number)) {
        say('this run lost its lease while the close was being confirmed; nothing applied');
        outcome.close = 'unconfirmed';
        outcome.retry = true;
        outcome.changed = true;
        break;
      }
      if (confirmation.agree) {
        // The confirmer's turn took minutes. A hold, a claim, a child, or a close can have landed
        // on the issue meanwhile, and a close is the one write here nobody can take back quietly.
        const late = readTree(ctx, issue.number, io);
        const lateClaim = liveClaim(late, new Date().toISOString(), options.ownClaim ?? ctx.runId);
        const lateWhy =
          late.issue.state !== 'OPEN'
            ? 'it was closed'
            : isHeld(late.issue.labels, options.skipLabels)
              ? 'a hold label landed'
              : refusedAsTrunk(late, options.release)
                ? 'it became a trunk'
                : lateClaim
                  ? `${lateClaim.runId} claimed it`
                  : null;
        if (lateWhy) {
          say(`${lateWhy} while the close was being confirmed; nothing applied`);
          outcome.close = 'unconfirmed';
          outcome.retry = true;
          outcome.changed = true;
          break;
        }
        say(`confirmer agrees: ${confirmation.reason}`);
        await closeIssue(
          ctx,
          issue.number,
          `${closeComment}\n\nIndependently re-checked: ${confirmation.reason}`,
          { kind: 'closed', reason: result.verdict, by: 'appraiser' },
        );
        outcome.close = 'confirmed';
      } else {
        say(`confirmer disagrees: ${confirmation.reason}`);
        // A disputed close means the issue is not provably dead, so the first dispute leaves it
        // standing: no hold, and the next appraisal reads the objection on the thread. A second
        // dispute of a close is a person's. The marker is how the second one is known.
        const disputedBefore = readTree(ctx, issue.number, io).issue.comments.some(
          (c) => c.author === ctx.botLogin && c.body.startsWith(CLOSE_DISPUTED_MARKER),
        );
        // Comment first, then the label that hides the issue from selection, so a crash between
        // the two leaves an issue that is still selectable rather than one held without a reason.
        mutate(ctx, `comment on #${issue.number}`, [
          'gh',
          'issue',
          'comment',
          String(issue.number),
          '--body',
          [
            CLOSE_DISPUTED_MARKER,
            disputedBefore
              ? `Appraisal proposed closing this as \`${result.verdict}\`, and an independent re-check disagreed again; a person needs to settle it.`
              : `Appraisal proposed closing this as \`${result.verdict}\`, and an independent re-check disagreed, so it is not provably done: it stands, and is appraised again with this objection in view.`,
            '',
            `**Proposed close:** ${closeComment}`,
            '',
            `**Re-check:** ${confirmation.reason}`,
          ].join('\n'),
        ]);
        if (disputedBefore) {
          mutate(ctx, `label #${issue.number} needs-human`, [
            'gh',
            'issue',
            'edit',
            String(issue.number),
            '--add-label',
            'needs-human',
          ]);
          outcome.close = 'disputed';
        } else {
          outcome.close = 'stood';
          outcome.retry = true;
        }
      }
      break;
    }

    case 'needs-decision': {
      // The question goes on the thread first; a decision panel, when one can sit, weighs it there
      // before the hold is applied, and an issue it settles goes back to be appraised instead.
      handOff(ctx, issue.number, result.verdict, result.reason, {}, true);
      const weighed = await weighHold(ctx, {
        issue: issue.number,
        title: issue.title,
        question: result.reason,
        raiser: options.seats.appraiser,
      });
      if (weighed.kind === 'unavailable')
        say(`no decision panel (${weighed.why}); held for a person`);
      else outcome.panel = weighed.kind;
      if (weighed.kind === 'proceed') {
        clearSizeLabels(ctx, issue.number);
        break;
      }
      // The panel's turns took minutes; a person may have closed or held the issue meanwhile.
      const late = readTree(ctx, issue.number, io);
      if (late.issue.state !== 'OPEN' || isHeld(late.issue.labels, options.skipLabels)) {
        say('closed or held while the question was weighed; no hold applied');
        outcome.changed = true;
        break;
      }
      mutate(ctx, `label #${issue.number} needs-decision`, [
        'gh',
        'issue',
        'edit',
        String(issue.number),
        '--add-label',
        'needs-decision',
      ]);
      break;
    }
    case 'needs-human':
      handOff(ctx, issue.number, result.verdict, result.reason);
      break;

    case 'valid':
      if (!result.points) break; // refused above; this narrows the type
      if (priorPoints === result.points) {
        say(`already sized at ${result.points}; nothing to change`);
      } else {
        // Add the new size and only then note the disagreement; the prior label is left in place
        // because a person put it there, and `pointsFromLabels` reads the larger of the two.
        // A repository that has never been appraised has no size labels, and a label the
        // repository lacks cannot be put on an issue.
        ensureLabel(
          ctx,
          `size: ${result.points}`,
          'c5def5',
          `Sized at ${result.points} by an appraisal`,
        );
        mutate(ctx, `size #${issue.number} at ${result.points}`, [
          'gh',
          'issue',
          'edit',
          String(issue.number),
          '--add-label',
          `size: ${result.points}`,
        ]);
        if (priorSizes.length > 0) {
          mutate(ctx, `note the sizing disagreement on #${issue.number}`, [
            'gh',
            'issue',
            'comment',
            String(issue.number),
            '--body',
            loopNote(
              `Re-sized at ${result.points} points, previously \`${priorSizes.join('`, `')}\`. ${result.reason}`,
            ),
          ]);
        }
        // Worked whole was the knife's judgment of the issue at its old size; a new size asks again.
        if (issue.labels.some((l) => l.name === WORK_WHOLE)) {
          mutate(ctx, `unlabel #${issue.number} ${WORK_WHOLE} (re-sized)`, [
            'gh',
            'issue',
            'edit',
            String(issue.number),
            '--remove-label',
            WORK_WHOLE,
          ]);
        }
      }
      // The stamp is a record for the knife's guard; a stamp that cannot be written costs that
      // record, never the appraisal the size label already settled.
      try {
        postStamp(ctx, before.issue, issue.number, base, result.points, result.touches ?? null);
      } catch (error) {
        if (error instanceof RunStopping || isStopping()) throw error;
        say(
          `the appraisal stamp could not be written (${(error as Error).message.split('\n')[0]}); the guard will read this issue as stamp-missing`,
        );
      }
      // The size is on the issue; what happens next for an issue of this size is the producer's.
      // A released trunk fires no callback: the burndown that asked for the release appraisal
      // carves an oversized remainder itself, under the claim it already holds.
      if (options.callbacks && !options.release) {
        // A callback can be another driver, and a long one: say what is running before it starts,
        // so the log does not go silent while a carve happens somewhere else.
        say(
          `handing #${issue.number} to the ${result.points}-point size callback in ${options.callbacks.dir}; its own log is where that callback writes one`,
        );
        outcome.callback = await runSizeCallback(
          ctx,
          options.callbacks.dir,
          options.callbacks.seat,
          issue,
          {
            issue: issue.number,
            title: issue.title,
            points: result.points,
            priorPoints,
            verdict: 'valid',
            reason: result.reason,
            repo: ctx.project.repo,
            baseBranch: ctx.project.baseBranch,
            repoRoot: ctx.repoRoot,
          },
          say,
          {
            timeoutMs:
              (options.sizeCallbackTimeoutMinutes ?? APPRAISE_DEFAULTS.sizeCallbackTimeoutMinutes) *
              60_000,
          },
        );
      }
      break;

    case 'failed':
      if (existsSync(cwd)) rmSync(cwd, { recursive: true, force: true });
      return countFailedAppraisal(ctx, issue, cap, result.reason, run.logPath, say);
  }
  if (existsSync(cwd)) rmSync(cwd, { recursive: true, force: true });
  return outcome;
}
