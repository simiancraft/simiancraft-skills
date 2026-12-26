/**
 * Durable state on the tracker: the labels that carry an issue's progress between runs, and the
 * transitions that write them.
 *
 * Every fact the pipeline needs across runs lives on the issue, not in a process. A run that dies
 * loses only the agents in flight; the next one reads the same labels and carries on. It also means
 * the state is legible on the forge rather than in a log nobody kept.
 */

import type { CloseEvent, Context } from './context.ts';
import { loopNote } from './note.ts';
import {
  ghWaiting,
  mutate,
  mutateWaiting,
  RateLimitWaitExhausted,
  RunStopping,
  sh,
  throughRateLimit,
} from './shell.ts';

/** The shape every function here reads. Callers carry richer issues; these only need the labels. */
export type LabelledIssue = { number: number; labels: Array<{ name: string }> };

/**
 * One command of a transition: a mutation (the line it is logged as, and its argv), a `gh` read
 * (the arguments after `gh`, answered with what it printed), or a view of an injected tracker.
 */
type Step = { write: string; cmd: string[] } | { read: string[] } | { view: number };

/**
 * A transition, written once as the commands it makes, in order. Who makes them is the caller's:
 * `atOnce` makes each through the synchronous shell, where a refusal for rate is thrown on the
 * spot, and `waiting` waits each one out. A command that fails is thrown where the transition asked
 * for it, so what a transition does about a failure is the same under both.
 */
type Transition<T> = Generator<Step, T, unknown>;

function* write(description: string, cmd: string[]): Transition<void> {
  yield { write: description, cmd };
}

function* read(args: string[]): Transition<string> {
  return (yield { read: args }) as string;
}

function* view(issue: number): Transition<unknown> {
  return yield { view: issue };
}

/** Makes a transition's commands at once: the contract every transition here has always had. */
function atOnce<T>(ctx: Context, transition: Transition<T>): T {
  let turn = transition.next();
  while (!turn.done) {
    const step = turn.value;
    let answer: unknown;
    try {
      if ('write' in step) mutate(ctx, step.write, step.cmd);
      else if ('read' in step) answer = sh(ctx, ['gh', ...step.read]);
      else answer = ctx.io?.view?.(step.view);
    } catch (error) {
      turn = transition.throw(error);
      continue;
    }
    turn = transition.next(answer);
  }
  return turn.value;
}

/**
 * Makes a transition's commands for a caller that can wait: each one is waited on through a
 * refusal for rate (`mutateWaiting`, `ghWaiting`, and an injected tracker's view the same way).
 * Only the refused command is made again, so a step GitHub took (a count, a comment, a close) is
 * never made twice. A refusal that outlasts every wait (`RateLimitWaitExhausted`) and a stopping
 * run (`RunStopping`) end the transition where they struck: no later step is made.
 */
async function waiting<T>(ctx: Context, transition: Transition<T>): Promise<T> {
  let turn = transition.next();
  while (!turn.done) {
    const step = turn.value;
    let answer: unknown;
    try {
      if ('write' in step) await mutateWaiting(ctx, step.write, step.cmd);
      else if ('read' in step) answer = await ghWaiting(ctx, step.read);
      else answer = await throughRateLimit(ctx, () => ctx.io?.view?.(step.view));
    } catch (error) {
      turn = transition.throw(error);
      continue;
    }
    turn = transition.next(answer);
  }
  return turn.value;
}

/**
 * A failure that is no answer to the command: GitHub refused it for rate through every wait, or
 * the run began stopping. Neither is the refusal a transition expects of a command (a label that
 * already exists, one that is gone, a thread that cannot be read), so each is thrown as it came.
 */
const unanswered = (error: unknown): boolean =>
  error instanceof RateLimitWaitExhausted || error instanceof RunStopping;

/** Every label the collection writes, with its color and description; GitHub caps a description at 100 characters. */
/**
 * The knife's confirmed answer that an issue is one piece: `small-enough` (the size was wrong) or
 * `indivisible` (no admissible cut exists at this ceiling). Either way the issue is worked as it
 * stands, so the label lifts the size ceiling for this issue alone.
 */
export const WORK_WHOLE = 'loop/work-whole';

/**
 * The ceiling one issue is held to: the run's, unless the knife judged the issue one piece, in
 * which case its own size is its ceiling. Every gate that compares a size with the ceiling asks
 * this, so a work-whole issue is never sent back to the knife for its size alone.
 */
export function ceilingFor(
  labels: string[],
  points: number | null | undefined,
  ceiling: number,
): number {
  if (!labels.includes(WORK_WHOLE) || points === null || points === undefined) return ceiling;
  return Math.max(ceiling, points);
}

export function loopLabels(): Array<[string, string, string]> {
  return [
    ['needs-decision', 'ededed', 'Blocked on a product decision, not on effort'],
    ['needs-human', 'ededed', 'Needs access or authority an agent does not have'],
    ['loop/skip', 'ededed', 'Permanently out of the issue loop'],
    ['loop/parked', 'fbca04', 'The loop worked it and a human needs to finish the call'],
    ...DLQ_PHASES.map((phase): [string, string, string] => [
      dlqLabel(phase),
      'b60205',
      `${DLQ_DESCRIPTION[phase]}; remove to redrive`,
    ]),
    ['loop/carved', '5319e7', 'Carved into sub-issues; worked by closing them'],
    ['loop/carving', '5319e7', 'A carve is in progress; other runs wait'],
    ['loop/released', '5319e7', 'Carving finished; awaiting re-appraisal'],
    ['loop/working', '1d76db', 'A worker has this issue; other runs wait'],
    ['loop/paused', 'fbca04', 'Paused by its parent while a question is open'],
    [
      'loop/handed-off',
      'ededed',
      'The knife handed this off before carving it; found by the sweep when the hold lifts',
    ],
    [
      WORK_WHOLE,
      '5319e7',
      'The knife judged it one piece; worked whole, above the size ceiling if need be',
    ],
    [
      'loop/deliberating',
      'fbca04',
      'A panel of frontier models is weighing whether a person must decide',
    ],
    ['spike', '0e8a16', 'Answer a question with evidence; no pull request'],
  ];
}

export function ensureLabels(ctx: Context): void {
  atOnce(ctx, ensureLabelsSteps());
}

/** `ensureLabels`, waiting out a refusal for rate; a label already created is not created again. */
export function ensureLabelsWaiting(ctx: Context): Promise<void> {
  return waiting(ctx, ensureLabelsSteps());
}

function* ensureLabelsSteps(): Transition<void> {
  const listed = yield* read([
    'label',
    'list',
    '--limit',
    '200',
    '--json',
    'name',
    '--jq',
    '.[].name',
  ]);
  const existing = new Set(listed.split('\n'));
  for (const [name, color, description] of loopLabels()) {
    if (existing.has(name)) continue;
    // --force: two drivers starting together can both see the label missing; the loser must not abort.
    yield* write(`create label ${name}`, [
      'gh',
      'label',
      'create',
      name,
      '--force',
      '--color',
      color,
      '--description',
      description,
    ]);
  }
}

/**
 * The dead-letter queues, one per phase that runs a machine, as `loop/dlq: <phase>` labels. Each
 * phase's letters are triaged differently (references/state-machine.md, "Dead letters"), and an
 * operator listing one queue must not have to read the reasons to tell them apart. The bare
 * `loop/dlq` of earlier runs is still read as a hold and as the review queue, never written.
 */
export const DLQ_PHASES = ['appraisal', 'carve', 'work', 'review', 'landing'] as const;
export type DlqPhase = (typeof DLQ_PHASES)[number];

const DLQ_DESCRIPTION: Record<DlqPhase, string> = {
  appraisal: 'Appraiser or confirmer failed past the cap',
  carve: 'Carve failed or disputed past a cap',
  work: 'Worker failed past the cap, or left undeclared work',
  review: 'Review rounds exhausted, or no trusted verdict',
  landing: 'Conflict, red checks, failed smoke, refresh cap, or unreported merge',
};

export const dlqLabel = (phase: DlqPhase): string => `loop/dlq: ${phase}`;

/** True for any dead-letter label: a phase's, or the bare one earlier runs wrote. */
export function isDlqLabel(name: string): boolean {
  return name === 'loop/dlq' || name.startsWith('loop/dlq:');
}

/** Which queue holds the issue, or null when none does; the bare legacy label reads as the review queue. */
export function dlqPhase(labels: Array<{ name: string }>): DlqPhase | null {
  for (const { name } of labels) {
    if (name === 'loop/dlq') return 'review';
    const match = /^loop\/dlq:\s*(\w+)$/.exec(name);
    if (match && (DLQ_PHASES as readonly string[]).includes(match[1])) return match[1] as DlqPhase;
  }
  return null;
}

/** True when a person's label, a dead letter, or the caller's own skip list holds the issue. */
export function isHeldBy(labels: Array<{ name: string }>, skipLabels: string[]): boolean {
  return labels.some((l) => skipLabels.includes(l.name) || isDlqLabel(l.name));
}

/**
 * The six counters, each a `loop/<kind>: N` label: review rounds, carve attempts, appraisal
 * attempts, worker attempts, redrives out of a dead-letter queue, and decision panels. One
 * pattern, one set of functions, six names.
 */
export type Counter = 'reviews' | 'carves' | 'appraisals' | 'attempts' | 'redrives' | 'panels';

const COUNTER_LABEL: Record<Counter, { color: string; description: string }> = {
  reviews: { color: 'd4c5f9', description: 'Review rounds consumed' },
  carves: { color: 'd4c5f9', description: 'Carve attempts consumed' },
  appraisals: { color: 'd4c5f9', description: 'Appraisal attempts consumed' },
  attempts: { color: 'd4c5f9', description: 'Worker attempts consumed' },
  redrives: { color: 'd4c5f9', description: 'Redrives out of a dead-letter queue' },
  panels: { color: 'd4c5f9', description: 'Decision panels convened before a hold' },
};

/**
 * How many of `kind` this issue has already consumed, read from its `loop/<kind>: N` label.
 * Max rather than first match: the increment is add-then-remove, so a crash between the two
 * leaves both labels, and the honest reading of that state is the higher count.
 */
export function countOf(kind: Counter, labels: Array<{ name: string }>): number {
  const pattern = new RegExp(`^loop/${kind}:\\s*(\\d+)$`);
  let count = 0;
  for (const { name } of labels) {
    const match = pattern.exec(name);
    if (match) count = Math.max(count, Number(match[1]));
  }
  return count;
}

/** The labels this process has already seen exist, by repository, so each is ensured once. */
const ensuredLabels = new Set<string>();

const labelKey = (ctx: Context, label: string) => `${ctx.project?.repo ?? ''}\n${label}`;
const forgetLabel = (ctx: Context, label: string) => ensuredLabels.delete(labelKey(ctx, label));

/**
 * Makes sure a label exists before it is put on an issue. A label that is already there is the
 * expected case and is left as it is: no --force, which would overwrite a person's edit to its
 * color or description on every count. Any other refusal is the caller's to know about.
 */
export function ensureLabel(ctx: Context, label: string, color: string, description: string): void {
  atOnce(ctx, ensureLabelSteps(ctx, label, color, description));
}

/**
 * `ensureLabel`, waiting out a refusal for rate. A label whose create was refused through every
 * wait, or cut short by a stop, is not remembered as ensured.
 */
export function ensureLabelWaiting(
  ctx: Context,
  label: string,
  color: string,
  description: string,
): Promise<void> {
  return waiting(ctx, ensureLabelSteps(ctx, label, color, description));
}

function* ensureLabelSteps(
  ctx: Context,
  label: string,
  color: string,
  description: string,
): Transition<void> {
  const key = labelKey(ctx, label);
  if (ensuredLabels.has(key)) return;
  try {
    // A mutation like any other: a dry run logs it and a fake tracker receives it.
    yield* write(`ensure label ${label} exists`, [
      'gh',
      'label',
      'create',
      label,
      '--color',
      color,
      '--description',
      description,
    ]);
  } catch (error) {
    // Never for a refusal that outlasted the waits or a stop: the message carries the command
    // line, and a description can hold these words.
    if (unanswered(error) || !/already exists/i.test((error as Error).message)) throw error;
  }
  // A dry run made nothing, so it has ensured nothing.
  if (!ctx.dryRun) ensuredLabels.add(key);
}

/**
 * Records one more of `kind`. Written by one role only per kind, so the count cannot be lost.
 *
 * Label edits are not compare-and-swap, so two writers incrementing concurrently would drop an
 * increment and silently break the burndown guarantee: the pull master alone writes reviews, the
 * knife alone writes carves, and so on.
 */
export function recordCount(ctx: Context, kind: Counter, issue: number, previous: number): number {
  return atOnce(ctx, recordCountSteps(ctx, kind, issue, previous));
}

/**
 * `recordCount`, waiting out a refusal for rate. Only the refused command is made again: a count
 * GitHub took is not added a second time while the old one's removal waits, and a refusal that
 * outlasts every wait leaves what a crash at that step would, which `countOf` reads the same way.
 */
export function recordCountWaiting(
  ctx: Context,
  kind: Counter,
  issue: number,
  previous: number,
): Promise<number> {
  return waiting(ctx, recordCountSteps(ctx, kind, issue, previous));
}

function* recordCountSteps(
  ctx: Context,
  kind: Counter,
  issue: number,
  previous: number,
): Transition<number> {
  const next = previous + 1;
  const label = `loop/${kind}: ${next}`;
  yield* ensureLabelSteps(ctx, label, COUNTER_LABEL[kind].color, COUNTER_LABEL[kind].description);
  // Add the new count before removing the old one. A crash between the two leaves both labels,
  // and countOf reads the max; the other order would refund every spent round on a crash.
  const mark = () =>
    write(`mark #${issue} at ${label}`, [
      'gh',
      'issue',
      'edit',
      String(issue),
      '--add-label',
      label,
    ]);
  try {
    yield* mark();
  } catch (error) {
    // The label was ensured earlier in this process and may have been deleted since: gh then says
    // `'<label>' not found`. Ensure it afresh and try once more; a second refusal, and any other
    // failure (the issue gone, access lost, a rate limit), is the caller's to know about.
    if (unanswered(error) || !/not found/i.test((error as Error).message)) throw error;
    forgetLabel(ctx, label);
    yield* ensureLabelSteps(ctx, label, COUNTER_LABEL[kind].color, COUNTER_LABEL[kind].description);
    yield* mark();
  }
  if (previous > 0) {
    yield* write(`clear loop/${kind}: ${previous} on #${issue}`, [
      'gh',
      'issue',
      'edit',
      String(issue),
      '--remove-label',
      `loop/${kind}: ${previous}`,
    ]);
  }
  return next;
}

/**
 * Takes every `loop/<kind>: N` off an issue, reading the labels live rather than trusting the
 * caller's snapshot, since an earlier add-before-remove crash can have left lower counts behind.
 */
export function clearCount(ctx: Context, kind: Counter, issue: number): void {
  atOnce(ctx, clearCountSteps(ctx, kind, issue));
}

/** `clearCount`, waiting out a refusal for rate on the read and on each removal. */
export function clearCountWaiting(ctx: Context, kind: Counter, issue: number): Promise<void> {
  return waiting(ctx, clearCountSteps(ctx, kind, issue));
}

function* clearCountSteps(ctx: Context, kind: Counter, issue: number): Transition<void> {
  const prefix = `loop/${kind}:`;
  let names: string[];
  // Read through the context's tracker when it has one, so a fake tracker under test is the one read.
  if (ctx.io?.view) {
    const viewed = (yield* view(issue)) as { labels?: Array<{ name: string }> } | null | undefined;
    names = (viewed?.labels ?? []).map((l) => l.name);
  } else {
    const listed = yield* read([
      'issue',
      'view',
      String(issue),
      '--json',
      'labels',
      '--jq',
      '.labels[].name',
    ]);
    names = listed.split('\n');
  }
  const current = names.filter((name) => name.startsWith(prefix));
  for (const label of current) {
    yield* write(`clear ${label} on #${issue}`, [
      'gh',
      'issue',
      'edit',
      String(issue),
      '--remove-label',
      label,
    ]);
  }
}

const CODED_BY = 'loop/coded-by: ';

/**
 * The makers whose models took a coding turn on an issue, read from its
 * `loop/coded-by: <maker>` labels. Each is added before the turn runs, so work a coder pushed, or
 * committed and never pushed, still names its maker. None is ever cleared: whether an earlier
 * coder's work is really gone cannot be read reliably (a reused lane, an ambiguous branch), so a
 * record outlives it, and the cost is a review refused that could have run.
 */
export function codedByMakers(labels: Array<{ name: string }>): string[] {
  return labels
    .filter((label) => label.name.startsWith(CODED_BY))
    .map((label) => label.name.slice(CODED_BY.length).trim())
    .filter(Boolean);
}

/** Records, before a coding turn can push anything, that a model from `maker` is coding the issue. */
export function recordCodedBy(ctx: Context, issue: number, maker: string): void {
  atOnce(ctx, recordCodedBySteps(ctx, issue, maker));
}

/** `recordCodedBy`, waiting out a refusal for rate, so the record is on the issue before the turn. */
export function recordCodedByWaiting(ctx: Context, issue: number, maker: string): Promise<void> {
  return waiting(ctx, recordCodedBySteps(ctx, issue, maker));
}

function* recordCodedBySteps(ctx: Context, issue: number, maker: string): Transition<void> {
  const label = `${CODED_BY}${maker}`;
  const description = 'A model from this maker took a coding turn on this issue';
  yield* ensureLabelSteps(ctx, label, 'd4c5f9', description);
  const mark = () =>
    write(`mark #${issue} ${label}`, ['gh', 'issue', 'edit', String(issue), '--add-label', label]);
  try {
    yield* mark();
  } catch (error) {
    // As in recordCount: a label deleted since this process ensured it is ensured afresh, once.
    if (unanswered(error) || !/not found/i.test((error as Error).message)) throw error;
    forgetLabel(ctx, label);
    yield* ensureLabelSteps(ctx, label, 'd4c5f9', description);
    yield* mark();
  }
}

export const reviewCount = (labels: Array<{ name: string }>) => countOf('reviews', labels);
export const recordReview = (ctx: Context, issue: number, previous: number) =>
  recordCount(ctx, 'reviews', issue, previous);
export const carveCount = (labels: Array<{ name: string }>) => countOf('carves', labels);
export const recordCarve = (ctx: Context, issue: number, previous: number) =>
  recordCount(ctx, 'carves', issue, previous);
export const clearCarves = (ctx: Context, issue: number) => clearCount(ctx, 'carves', issue);
export const appraisalCount = (labels: Array<{ name: string }>) => countOf('appraisals', labels);
export const recordAppraisal = (ctx: Context, issue: number, previous: number) =>
  recordCount(ctx, 'appraisals', issue, previous);
export const clearAppraisals = (ctx: Context, issue: number) =>
  clearCount(ctx, 'appraisals', issue);
export const attemptCount = (labels: Array<{ name: string }>) => countOf('attempts', labels);
export const recordAttempt = (ctx: Context, issue: number, previous: number) =>
  recordCount(ctx, 'attempts', issue, previous);
export const clearAttempts = (ctx: Context, issue: number) => clearCount(ctx, 'attempts', issue);
export const redriveCount = (labels: Array<{ name: string }>) => countOf('redrives', labels);
export const recordRedrive = (ctx: Context, issue: number, previous: number) =>
  recordCount(ctx, 'redrives', issue, previous);

/** The counter whose spent budget a phase's dead letter takes off; landing spends none. */
const DLQ_COUNTER: Partial<Record<DlqPhase, Counter>> = {
  review: 'reviews',
  work: 'attempts',
  appraisal: 'appraisals',
  carve: 'carves',
};

/**
 * Ejects an issue to one phase's dead-letter queue, retained with the reason that put it there.
 * The phase's counter comes off too, or the redrive would be a lie: with `loop/attempts: 3`
 * surviving, lifting the letter would hand the issue back with no budget at all.
 */
export function sendToDlq(ctx: Context, issue: number, phase: DlqPhase, reason: string): void {
  atOnce(ctx, sendToDlqSteps(ctx, issue, phase, reason));
}

/**
 * `sendToDlq`, waiting out a refusal for rate. Only the refused command is made again, so the
 * reason is posted once however long the label after it waits.
 */
export function sendToDlqWaiting(
  ctx: Context,
  issue: number,
  phase: DlqPhase,
  reason: string,
): Promise<void> {
  return waiting(ctx, sendToDlqSteps(ctx, issue, phase, reason));
}

function* sendToDlqSteps(
  ctx: Context,
  issue: number,
  phase: DlqPhase,
  reason: string,
): Transition<void> {
  const label = dlqLabel(phase);
  // Reason first, label second: a crash between the two leaves an explained issue that is not yet
  // ejected, which the next run finishes; the other order hides an issue with no explanation.
  yield* write(`comment on #${issue}`, [
    'gh',
    'issue',
    'comment',
    String(issue),
    '--body',
    loopNote(
      `Moved to the ${phase} dead-letter queue.\n\n${reason}\n\nRemove the \`${label}\` label, or run the fix command with \`--redrive\`, to put it back with a fresh budget.`,
    ),
  ]);
  yield* write(`send #${issue} to the ${phase} DLQ`, [
    'gh',
    'issue',
    'edit',
    String(issue),
    '--add-label',
    label,
  ]);
  const counter = DLQ_COUNTER[phase];
  if (counter) yield* clearCountSteps(ctx, counter, issue);
}

/** Lifts every dead-letter label an issue carries, the bare legacy one included. Returns what came off. */
export function liftDlq(ctx: Context, issue: number, labels: Array<{ name: string }>): string[] {
  return atOnce(ctx, liftDlqSteps(issue, labels));
}

/** `liftDlq`, waiting out a refusal for rate; a label already lifted is not lifted again. */
export function liftDlqWaiting(
  ctx: Context,
  issue: number,
  labels: Array<{ name: string }>,
): Promise<string[]> {
  return waiting(ctx, liftDlqSteps(issue, labels));
}

function* liftDlqSteps(issue: number, labels: Array<{ name: string }>): Transition<string[]> {
  const lifted = labels.map((l) => l.name).filter(isDlqLabel);
  for (const name of lifted)
    yield* write(`lift ${name} on #${issue}`, [
      'gh',
      'issue',
      'edit',
      String(issue),
      '--remove-label',
      name,
    ]);
  return lifted;
}

/** The labels under which a person, not the loop, owns an issue; dead letters are `isDlqLabel`. */
export const HOLD_LABELS = [
  'needs-human',
  'needs-decision',
  'loop/skip',
  'loop/parked',
  'loop/dlq',
  ...DLQ_PHASES.map(dlqLabel),
  'loop/paused',
];

/**
 * Repairs label states a crash can leave half-written, so every durable transition is
 * re-runnable rather than a one-shot. Runs under the instance lock, before any lane starts.
 *
 * Reviews keep their original two wrecks: an issue at the review cap that never received
 * `loop/dlq` (its ejection half done, invisible to selection forever), and a DLQed issue still
 * carrying `loop/reviews:*` counts (its redrive would not actually requeue it). The three newer
 * counters trip a hold whose hand-off comment names them, and a person removing that hold is the
 * reset: a counter at its cap on an issue with no hold is cleared here, so the redrive is real.
 *
 * `skipLabels` is the caller's, since which labels shelve an issue is a driver's policy; `caps`
 * are the caller's too, and a cap it does not know is not repaired.
 */
export function repairDurableState(
  ctx: Context,
  all: LabelledIssue[],
  skipLabels: string[],
  caps: Partial<Record<Counter, number>> = { reviews: ctx.knobs.maxReviewRounds },
): void {
  atOnce(ctx, repairDurableStateSteps(ctx, all, skipLabels, caps));
}

/**
 * `repairDurableState`, waiting out a refusal for rate. A repair GitHub took is not made again,
 * and a refusal that outlasts every wait ends the pass there: what is left is still half-written,
 * as it was, and the next run's repair finds it.
 */
export function repairDurableStateWaiting(
  ctx: Context,
  all: LabelledIssue[],
  skipLabels: string[],
  caps: Partial<Record<Counter, number>> = { reviews: ctx.knobs.maxReviewRounds },
): Promise<void> {
  return waiting(ctx, repairDurableStateSteps(ctx, all, skipLabels, caps));
}

function* repairDurableStateSteps(
  ctx: Context,
  all: LabelledIssue[],
  skipLabels: string[],
  caps: Partial<Record<Counter, number>>,
): Transition<void> {
  for (const issue of all) {
    const names = issue.labels.map((l) => l.name);
    const counts = names.filter((name) => /^loop\/reviews:/.test(name));
    const dlq = dlqPhase(issue.labels) === 'review';
    const shelved = names.some((name) => skipLabels.includes(name));
    const held = names.some((name) => HOLD_LABELS.includes(name) || skipLabels.includes(name));

    if (dlq && counts.length > 0) {
      for (const label of counts) {
        yield* write(`repair: clear ${label} on DLQed #${issue.number}`, [
          'gh',
          'issue',
          'edit',
          String(issue.number),
          '--remove-label',
          label,
        ]);
      }
      continue;
    }
    if (
      caps.reviews !== undefined &&
      !dlq &&
      !shelved &&
      reviewCount(issue.labels) >= caps.reviews
    ) {
      ctx.log(
        `repair: #${issue.number} sits at the review cap without loop/dlq; finishing the ejection`,
      );
      yield* sendToDlqSteps(
        ctx,
        issue.number,
        'review',
        `The review budget of ${reviewCount(issue.labels)} rounds is spent. Completing an ejection an earlier run started and did not finish.`,
      );
      continue;
    }
    for (const kind of ['carves', 'appraisals', 'attempts'] as const) {
      const cap = caps[kind];
      if (cap === undefined || held || countOf(kind, issue.labels) < cap) continue;
      ctx.log(
        `repair: #${issue.number} sits at the ${kind} cap with no hold; a person redrove it, so the counter resets`,
      );
      yield* clearCountSteps(ctx, kind, issue.number);
    }
  }
}

/** A close's announcement: the first thing `closeIssue` writes, so a crash before the close is finishable. */
export function closeMarker(verdict: string, by: CloseEvent['by']): string {
  return `<!-- loop-close verdict=${verdict} by=${by} -->`;
}

/**
 * Closes an issue: posts the explanation carrying its `loop-close` marker (the close intent), then
 * closes, then reads the close time back and tells the driver. Every close in the collection goes
 * through here, so a driver's `onClosed` hook sees all of them.
 *
 * An unfinished close announcement on the same issue by this account, younger than thirty minutes,
 * is finished rather than repeated; older than that it is stale, and a person may have acted since,
 * so a fresh announcement is posted.
 */
export async function closeIssue(
  ctx: Context,
  issue: number,
  comment: string,
  event: Omit<CloseEvent, 'issue' | 'closedAt'>,
): Promise<void> {
  const closedAt = atOnce(ctx, closeIssueSteps(ctx, issue, comment, event));
  if (closedAt === null || !ctx.onClosed) return;
  await tellClosed(ctx, { ...event, issue, closedAt });
}

/**
 * `closeIssue`, waiting out a refusal for rate. Only the refused command is made again, so the
 * announcement is posted once and the close is made once however long a later step waits. A
 * refusal that outlasts every wait, and a stop, are thrown as they came, the read for an
 * unfinished announcement included: an unread thread is not taken for one with no announcement.
 * The driver is told only of a close that was made and read back.
 */
export async function closeIssueWaiting(
  ctx: Context,
  issue: number,
  comment: string,
  event: Omit<CloseEvent, 'issue' | 'closedAt'>,
): Promise<void> {
  const closedAt = await waiting(ctx, closeIssueSteps(ctx, issue, comment, event));
  if (closedAt === null || !ctx.onClosed) return;
  await tellClosed(ctx, { ...event, issue, closedAt });
}

/** The commands of a close. Answers when the issue closed, or null for a dry run, which closed nothing. */
function* closeIssueSteps(
  ctx: Context,
  issue: number,
  comment: string,
  event: Omit<CloseEvent, 'issue' | 'closedAt'>,
): Transition<string | null> {
  const marker = closeMarker(
    event.kind === 'merged' ? 'merged' : event.reason.split(/\s/)[0] || event.kind,
    event.by,
  );
  if (!(yield* pendingCloseSteps(ctx, issue, marker))) {
    yield* write(`comment on #${issue}`, [
      'gh',
      'issue',
      'comment',
      String(issue),
      '--body',
      `${marker}\n${comment}`,
    ]);
  }
  const stateReason =
    event.kind === 'closed' && /^(obsolete|not-planned|superseded)/.test(event.reason)
      ? 'not planned'
      : 'completed';
  yield* write(`close #${issue}`, ['gh', 'issue', 'close', String(issue), '--reason', stateReason]);
  if (ctx.dryRun) return null;
  let closedAt: string | null | undefined;
  if (ctx.io?.view) {
    closedAt = ((yield* view(issue)) as { closedAt?: string | null } | null | undefined)?.closedAt;
  } else {
    closedAt = yield* read([
      'issue',
      'view',
      String(issue),
      '--json',
      'closedAt',
      '--jq',
      '.closedAt',
    ]);
  }
  return closedAt || new Date().toISOString();
}

/** Tells the driver of a close. A throw of the driver's is logged, never propagated. */
async function tellClosed(ctx: Context, event: CloseEvent): Promise<void> {
  try {
    await ctx.onClosed?.(event);
  } catch (error) {
    ctx.log(`  onClosed for #${event.issue} threw: ${(error as Error).message}`);
  }
}

const CLOSE_ANNOUNCEMENT_FRESH_MS = 30 * 60 * 1000;

/** True when this account already announced this close on the thread recently and the issue is still open. */
function* pendingCloseSteps(ctx: Context, issue: number, marker: string): Transition<boolean> {
  if (ctx.dryRun) return false;
  let thread: {
    state: string;
    comments: Array<{ author: string; body: string; createdAt: string }>;
  };
  if (ctx.io?.view) {
    const node = (yield* view(issue)) as {
      state: string;
      comments: Array<{ author: string; body: string; createdAt: string }>;
    } | null;
    if (!node) return false;
    thread = node;
  } else {
    try {
      const raw = JSON.parse(
        yield* read(['issue', 'view', String(issue), '--json', 'state,comments']),
      ) as {
        state: string;
        comments: Array<{ author: { login: string } | null; body: string; createdAt: string }>;
      };
      thread = {
        state: raw.state,
        comments: raw.comments.map((c) => ({
          author: c.author?.login ?? 'ghost',
          body: c.body,
          createdAt: c.createdAt,
        })),
      };
    } catch (error) {
      // A thread GitHub would not show for rate, or a stop, is not a thread with no announcement.
      if (unanswered(error)) throw error;
      return false;
    }
  }
  if (thread.state !== 'OPEN') return false;
  return thread.comments.some(
    (c) =>
      c.author === ctx.botLogin &&
      c.body.startsWith(marker) &&
      Date.now() - Date.parse(c.createdAt) < CLOSE_ANNOUNCEMENT_FRESH_MS,
  );
}

/**
 * Hands an issue to a human, with the reason on the issue rather than only in a local log. A parked
 * issue is one a person now owns, so it has to say what stopped it.
 */
export function parkIssue(ctx: Context, issue: number, reason: string): void {
  atOnce(ctx, parkIssueSteps(issue, reason));
}

/** `parkIssue`, waiting out a refusal for rate; the reason is posted once however long the label waits. */
export function parkIssueWaiting(ctx: Context, issue: number, reason: string): Promise<void> {
  return waiting(ctx, parkIssueSteps(issue, reason));
}

function* parkIssueSteps(issue: number, reason: string): Transition<void> {
  // Comment first, then the label that hides the issue from selection: a crash between the two
  // leaves an issue that is still selectable, never one held without a reason on its thread.
  yield* write(`comment on #${issue}`, [
    'gh',
    'issue',
    'comment',
    String(issue),
    '--body',
    loopNote(reason),
  ]);
  yield* write(`park #${issue}`, [
    'gh',
    'issue',
    'edit',
    String(issue),
    '--add-label',
    'loop/parked',
  ]);
}
