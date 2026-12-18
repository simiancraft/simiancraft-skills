/**
 * carve-github-issue: express one oversized issue as sub-issues, or re-check a carving.
 *
 * The knife. Given an issue sized over the ceiling, a carver names the parts along the highest
 * natural seam, matches each against the backlog so nothing is authored twice, and another maker's model
 * confirms the cut covers the parent before anything is created. Given a trunk that was carved
 * already, it asks whether the carving is still good. Everything it decides lands on the tracker:
 * sub-issues, edges, labels, and a carving record on the trunk's thread. This file is the command;
 * the library it drives is in `lib/`, and the burndown calls `carveIssue` directly.
 *
 * This file is shared: it ships with the skill and is not copied into a repository. Everything
 * true of a repository lives in a config file at that repository's root. Run it from inside the
 * target repository:
 *
 *   bun run <skill-dir>/carve.ts --issue <n>                 # carve, or revisit, one issue
 *   bun run <skill-dir>/carve.ts --issue <n> --dry-run       # with fixture seats: log every write, land nothing
 *   bun run <skill-dir>/carve.ts --issue <n> --ceiling 3     # a one-off ceiling
 *   bun run <skill-dir>/carve.ts --issue <n> --carver codex --confirmer claude
 *
 * Exit codes: 0 for every confirmed verdict, a resumed generation, or an issue left alone; 1 when
 * the knife failed; 3 when another run holds the issue.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { enrichBlockers } from '../fix-github-issue/lib/blockers.ts';
import { resolveCallbacksDir } from '../appraise-github-issues/lib/appraise.ts';
import { invokeRootFrom, loadProjectConfig, PIPELINE_DEFAULTS, type PipelineKnobs, repoRootFrom } from '../fix-github-issue/lib/config.ts';
import { createContext } from '../fix-github-issue/lib/context.ts';
import { isFixture, type Seat } from '../fix-github-issue/lib/engines.ts';
import { parseRoster, resolveSeats } from '../fix-github-issue/lib/roster.ts';
import { ensureLabels } from '../fix-github-issue/lib/labels.ts';
import type { Issue } from '../fix-github-issue/lib/pipeline.ts';
import { log, sh, step, teeConsole } from '../fix-github-issue/lib/shell.ts';
import { ISSUE_LIST_FIELDS } from '../appraise-github-issues/lib/appraise.ts';
import { CARVE_DEFAULTS, type CarveKnobs, JOURNAL_STEPS, type JournalStep } from './lib/carve.ts';
import { carveIssue } from './lib/knife.ts';
import { installStopHandler } from '../fix-github-issue/lib/stop.ts';
import { guardCli } from '../fix-github-issue/lib/cli.ts';
import type { Board } from '../burn-down-github-issues/board.ts';
import { type BoardWriter, waitForBoard, createBoardWriter } from '../burn-down-github-issues/lib/board-writer.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROMPTS = join(HERE, 'prompts');

const args = process.argv.slice(2);

/** Every flag this command reads is named here and in USAGE; a source test holds the three together. */
export const CLI = { flags: ['dry-run'], options: ['issue', 'ceiling', 'carver', 'confirmer', 'fail-after'] } as const;
export const USAGE = `carve-github-issue: carve one oversized issue into sub-issues, or revisit one already carved.
Run it from inside the target repository.

  bun run <skill-dir>/carve.ts --issue <n> [flags]

  --issue <n>             the issue to carve or revisit (required)
  --dry-run               with fixture seats: log every write, land nothing
  --ceiling <n>           a one-off ceiling, in points (default: the config's)
  --carver, --confirmer <seat>
                          that seat: a roster tier (tier:<name>) or an explicit engine[:model]
  --fail-after <step>     testing only: exit hard after that journal step
  --help, -h              print this and exit`;
// Before anything else: an argument this command does not know must never fall through to a real run.
guardCli(args, CLI, USAGE);
const flag = (name: string) => args.includes(`--${name}`);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const value = args[i + 1];
  if (value === undefined || value.startsWith('--')) {
    console.error(`--${name} needs a value`);
    process.exit(1);
  }
  return value;
};
const positive = (name: string): number | undefined => {
  const raw = opt(name);
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    console.error(`--${name} expects a positive integer, got '${raw}'`);
    process.exit(1);
  }
  return parsed;
};

const DRY_RUN = flag('dry-run');
const ISSUE_NUMBER = positive('issue');
if (ISSUE_NUMBER === undefined) {
  console.error('usage: bun run carve.ts --issue <n> [--dry-run] [--ceiling <n>] [--carver <seat>] [--confirmer <seat>]');
  process.exit(2);
}
const FAIL_AFTER = (() => {
  const raw = opt('fail-after');
  if (raw === undefined) return undefined;
  if (process.env.CARVE_DEV !== '1') {
    console.error('--fail-after is a development flag; set CARVE_DEV=1 to use it');
    process.exit(1);
  }
  if (!JOURNAL_STEPS.includes(raw as JournalStep)) {
    console.error(`--fail-after expects one of ${JOURNAL_STEPS.join(', ')}, got '${raw}'`);
    process.exit(1);
  }
  return raw as JournalStep;
})();

const REPO_ROOT = repoRootFrom(process.cwd());
const INVOKE_ROOT = invokeRootFrom(process.cwd(), REPO_ROOT);

/** Its own config when the repository has one, the burndown's otherwise. */
const CONFIG_FILE = ['carve-github-issue.config.ts', 'burn-down-github-issues.config.ts'].find((name) => existsSync(join(INVOKE_ROOT, name)));

type Knobs = PipelineKnobs & { maxPoints: number; callbacksDir: string; carve: typeof CARVE_DEFAULTS };

const CONFIG = await loadProjectConfig<Knobs>({
  invokeRoot: INVOKE_ROOT,
  repoRoot: REPO_ROOT,
  fileName: CONFIG_FILE ?? 'carve-github-issue.config.ts',
  defaults: { ...PIPELINE_DEFAULTS, maxPoints: 2, callbacksDir: '<worktreeRoot>/appraisal-callbacks', carve: CARVE_DEFAULTS },
  positiveIntegers: ['maxPoints', 'maxReviewRounds', 'checksTimeoutMinutes', 'smokeTimeoutMinutes', 'maxWorkerAttempts', 'carve.maxDepth', 'carve.maxChildren', 'carve.maxCarveRounds', 'carve.maxCarveAttempts', 'carve.maxGenerations', 'carve.maxRevisitsPerGeneration'],
  blocks: ['carve'],
  help: [
    'The knife is shared across repositories; everything true of a repository lives in that file.',
    'Copy the template from references/adopting.md in this skill (or adopt burn-down-github-issues, whose config this command also reads).',
  ],
});

const SEATS = (() => {
  try {
    const carverSpec = opt('carver') ?? process.env.LOOP_CARVER ?? CONFIG.seats.carver ?? CONFIG.seats.worker;
    const confirmerSpec = opt('confirmer') ?? process.env.LOOP_CARVE_CONFIRMER ?? CONFIG.seats.carveConfirmer ?? CONFIG.seats.confirmer ?? CONFIG.seats.reviewer;
    const { seats, picks } = resolveSeats(
      [
        { role: 'carver', spec: carverSpec, source: '--carver' },
        { role: 'confirmer', spec: confirmerSpec, source: '--confirmer', checks: ['carver'] },
        // Carried by the context only; the knife never runs either, so neither is checked.
        { role: 'worker', spec: CONFIG.seats.worker, source: 'seats.worker', neverRuns: true },
        { role: 'reviewer', spec: CONFIG.seats.reviewer, source: 'seats.reviewer', neverRuns: true },
      ],
      parseRoster(CONFIG.roster, 'roster'),
    );
    return { ...(seats as Record<'worker' | 'carver' | 'reviewer' | 'confirmer', Seat>), picks };
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
})();

const ctx = createContext({
  project: CONFIG.project,
  knobs: {
    autoMerge: 'never',
    maxReviewRounds: CONFIG.maxReviewRounds,
    checksTimeoutMinutes: CONFIG.checksTimeoutMinutes,
    agentTimeoutMinutes: CONFIG.agentTimeoutMinutes,
    smokeTimeoutMinutes: CONFIG.smokeTimeoutMinutes,
    pointScale: CONFIG.pointScale,
    maxWorkerAttempts: CONFIG.maxWorkerAttempts,
  },
  seats: { worker: SEATS.worker, reviewer: SEATS.reviewer },
  repoRoot: REPO_ROOT,
  invokeRoot: INVOKE_ROOT,
  promptsDirs: [PROMPTS, join(HERE, '..', 'appraise-github-issues', 'prompts')],
  dryRun: DRY_RUN,
});

const KNOBS: CarveKnobs = {
  ceiling: positive('ceiling') ?? CONFIG.maxPoints,
  ...CONFIG.carve,
  callbacksDir: resolveCallbacksDir(ctx, CONFIG.callbacksDir),
  seats: { carver: SEATS.carver, confirmer: SEATS.confirmer },
  failAfter: FAIL_AFTER,
};

teeConsole(join(ctx.runDir, 'carve.log'));
step(`${ctx.project.name} carve-github-issue`);
log(`run pid ${process.pid} started ${new Date().toISOString()}`);
log(`issue #${ISSUE_NUMBER} | ceiling ${KNOBS.ceiling} | scale ${ctx.knobs.pointScale.join(', ')} | depth up to ${KNOBS.maxDepth} | up to ${KNOBS.maxChildren} children | ${KNOBS.maxCarveRounds} rounds | config ${CONFIG_FILE}`);
log(`seats: ${SEATS.picks.join(' | ')} | callbacks ${KNOBS.callbacksDir}`);
if (DRY_RUN) log('DRY RUN: no lock, no claim, no journal file; only fixture seats run; only this log is written');

// Not refused here: finishing an announced generation runs no seat, so a dry run can rehearse a
// resume without one. The knife stops at the first seat it would actually have to run and says so.
if (DRY_RUN && !(isFixture(SEATS.carver) && isFixture(SEATS.confirmer))) {
  log('DRY RUN: no fixture seats, so anything that needs the carver or the confirmer stops there; an announced generation is still rehearsed to its end');
}

let writer: BoardWriter | undefined;
installStopHandler(log, () => waitForBoard(writer));

if (!DRY_RUN) ensureLabels(ctx);

// The knife moves its own cards (C2, C3, C4) when it knows where the board is. A carve started by
// hand, or by a producer's size callback, is otherwise invisible for its whole run: the card sits
// wherever the driver that dispatched it last left it. The pointer is the one card.ts reads.
if (!DRY_RUN) {
  const pointer = join(resolve(REPO_ROOT, CONFIG.project.worktreeRoot, 'runs'), 'board.json');
  try {
    if (existsSync(pointer)) {
      writer = createBoardWriter(JSON.parse(readFileSync(pointer, 'utf8')) as Board, CONFIG.project.repo, log);
      ctx.onLane = (event) => {
        writer?.onLane(event);
      };
      log(`board: moving #${ISSUE_NUMBER}'s card on ${pointer}`);
    }
  } catch (error) {
    // A board is a projection. An unreadable one costs the operator a moving card, never the carve.
    log(`board: ${pointer} could not be read (${(error as Error).message.split('\n')[0]}); carving without it`);
  }
}

const issue: Issue = JSON.parse(sh(ctx, ['gh', 'issue', 'view', String(ISSUE_NUMBER), '--json', ISSUE_LIST_FIELDS]));
enrichBlockers(ctx, [issue]);
const result = await carveIssue(ctx, issue, KNOBS);
log(`${result.outcome}: ${result.reason}${result.generation !== undefined ? ` (generation ${result.generation})` : ''}${result.children?.length ? ` children ${result.children.map((n) => `#${n}`).join(', ')}` : ''}`);
step(result.outcome);
await writer?.settled();
process.exit(result.outcome === 'failed' ? 1 : result.outcome === 'busy' ? 3 : 0);
