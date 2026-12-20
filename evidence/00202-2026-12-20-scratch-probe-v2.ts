// Observes where a callback prompt's and an appraiser's turns run and what is on disk afterwards. It asserts nothing,
// so the same script run against two checkouts shows the difference between them.
//
//   bun 00202-2026-12-20-scratch-probe-v2.ts <checkout-root> <label>
//
// Every agent turn is a stand-in `sh` command; no model is called and nothing leaves a temporary
// directory, which is removed at the end.

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const root = resolve(process.argv[2] ?? '.');
const lib = (path: string) => import(join(root, 'skills', path));
const { runCallbackPrompt, CALLBACK_FILE } = await lib('fix-github-issue/lib/callbacks.ts');
const { createContext } = await lib('fix-github-issue/lib/context.ts');
const { ENGINES } = await lib('fix-github-issue/lib/engines.ts');
const { RunStopping } = await lib('fix-github-issue/lib/shell.ts');
const { FakeTracker } = await lib('carve-github-issue/lib/fake-tracker.ts');

const scratch = mkdtempSync(join(tmpdir(), 'scratch-probe-'));
const pidSuffix = new RegExp(`-${process.pid}(?![0-9])`, 'g');
const show = (text: string) => text.replaceAll(scratch, '<scratch>').replace(pidSuffix, '-<pid>');
const line = (label: string, value: unknown) =>
  console.log(`  ${label.padEnd(34)}: ${show(typeof value === 'string' ? value : JSON.stringify(value))}`);

const PROJECT = {
  name: 'Probe', repo: 'o/probe', remote: 'origin', baseBranch: 'main', evidenceBranch: 'evidence',
  checkCommand: 'true', installCommand: 'true', conventionDocs: [], sizingScale: 'fib',
  sharedServices: [], portBase: 9000, portSpan: 10, pathAliases: [], sourceExtensions: ['.ts'],
  alwaysInvalidates: [], touchPaths: { migration: [], ci: [] }, worktreeRoot: 'wt',
};

function context(runs: string) {
  return createContext({
    project: PROJECT,
    knobs: { autoMerge: 'never', maxReviewRounds: 3, checksTimeoutMinutes: 1, smokeTimeoutMinutes: 1 },
    seats: { worker: { engine: 'fixture' }, reviewer: { engine: 'fixture2' } },
    repoRoot: scratch, invokeRoot: scratch, promptsDirs: [], dryRun: false, runDir: runs,
    botLogin: 'probe-bot', io: new FakeTracker('probe-bot'), log: () => {}, step: () => {},
  });
}

/** One callback turn with the same inputs every time; `stand` is the command the engine starts. */
async function call(runs: string, turns: string[], stand: (turn: number) => string[]) {
  const original = ENGINES.fixture.command;
  ENGINES.fixture.command = (cwd: string) => {
    turns.push(cwd);
    return stand(turns.length);
  };
  try {
    const result = await runCallbackPrompt(
      context(runs), { engine: 'fixture' }, 'after-merge', 'Record the outcome in {{CALLBACK_FILE}}.', {}, 7, () => {},
    );
    return `returned ${JSON.stringify(result)}`;
  } catch (error) {
    return `threw ${(error as Error).constructor.name}: ${(error as Error).message}`;
  } finally {
    ENGINES.fixture.command = original;
  }
}

const answer = (reason: string, delay = 0) => [
  'sh', '-c',
  `sleep ${delay}; printf '%s' '${JSON.stringify({ outcome: 'recorded', reason })}' > ${CALLBACK_FILE}`,
];

/** A directory holding one file at the path the base built from the process id. */
function plant(runs: string) {
  const dir = join(runs, `callback-after-merge-7-${process.pid}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'theirs.txt'), "not this call's\n");
  return {
    dir,
    state: () => {
      const file = join(dir, 'theirs.txt');
      if (!existsSync(file)) return existsSync(dir) ? 'file GONE (directory emptied and reused)' : 'GONE';
      const beside = readdirSync(dir).filter((entry) => entry !== 'theirs.txt');
      return readFileSync(file, 'utf8') === "not this call's\n" && beside.length === 0
        ? 'unchanged, nothing beside it'
        : `changed (beside it: ${beside.join(' ') || 'nothing'})`;
    },
  };
}

const directories = (runs: string) =>
  readdirSync(runs).filter((entry) => statSync(join(runs, entry)).isDirectory()).sort().join(' ') || '(none)';

console.log(`checkout: ${process.argv[3] ?? '(unnamed)'}`);
console.log('caller  : runCallbackPrompt(ctx, seat, "after-merge", template, {}, 7, say), identical inputs every call\n');

{
  console.log('CASE A: two calls one after the other, a directory planted at the pid-named path');
  const runs = join(scratch, 'a', 'runs');
  const theirs = plant(runs);
  line('planted directory', theirs.dir);
  const turns: string[] = [];
  const first = await call(runs, turns, () => answer('first'));
  line('planted file after call 1', theirs.state());
  const second = await call(runs, turns, () => answer('second'));
  line('call 1', first);
  line('call 2', second);
  line('call 1 ran in', basename(turns[0] ?? '(no turn)'));
  line('call 2 ran in', basename(turns[1] ?? '(no turn)'));
  line('the two calls shared a directory', turns[0] === turns[1] ? 'yes' : 'no');
  line('a call ran in the planted one', turns.includes(theirs.dir) ? 'yes' : 'no');
  line('planted file after both', theirs.state());
  line('directories under runs after', directories(runs));
}

{
  console.log('\nCASE B: two calls overlapping in one process (the first answers after 0.2 s, the second after 0.6 s)');
  const runs = join(scratch, 'b', 'runs');
  mkdirSync(runs, { recursive: true });
  const turns: string[] = [];
  const original = ENGINES.fixture.command;
  ENGINES.fixture.command = (cwd: string) => {
    turns.push(cwd);
    return turns.length === 1 ? answer('first', 0.2) : answer('second', 0.6);
  };
  const run = () =>
    runCallbackPrompt(context(runs), { engine: 'fixture' }, 'after-merge', 'Record the outcome in {{CALLBACK_FILE}}.', {}, 7, () => {});
  const [first, second] = await Promise.all([run(), run()]);
  ENGINES.fixture.command = original;
  line('call 1', `returned ${JSON.stringify(first)}`);
  line('call 2', `returned ${JSON.stringify(second)}`);
  line('call 1 ran in', basename(turns[0] ?? '(no turn)'));
  line('call 2 ran in', basename(turns[1] ?? '(no turn)'));
  line('the two calls shared a directory', turns[0] === turns[1] ? 'yes' : 'no');
  line('directories under runs after', directories(runs));
}

{
  console.log('\nCASE C: turns that fail, a directory planted at the pid-named path');
  const runs = join(scratch, 'c', 'runs');
  const theirs = plant(runs);
  const turns: string[] = [];
  line('seat exits 3', await call(runs, turns, () => ['sh', '-c', 'exit 3']));
  line('directories under runs after', directories(runs));
  line('engine cannot be started (throw)', await call(runs, turns, () => { throw new Error('engine unavailable'); }));
  line('directories under runs after', directories(runs));
  line('a stop (RunStopping thrown)', await call(runs, turns, () => { throw new RunStopping('stopping'); }));
  line('directories under runs after', directories(runs));
  line('turns ran in', turns.map((cwd) => basename(cwd)).join(' '));
  line('a call ran in the planted one', turns.includes(theirs.dir) ? 'yes' : 'no');
  line('planted file after all three', theirs.state());
}

{
  const { appraiseIssue } = await lib('appraise-github-issues/lib/appraise.ts');
  const { fakeIssue } = await lib('carve-github-issue/lib/fake-tracker.ts');
  const unusable = join(scratch, 'unusable.json');
  writeFileSync(unusable, '{}');
  /** One appraisal of issue 31 whose appraiser answers `{}`; the tracker is in memory. */
  const appraise = async (runs: string, said: string[], io: InstanceType<typeof FakeTracker>, cap?: number) => {
    const ctx = createContext({
      project: PROJECT,
      knobs: { autoMerge: 'never', maxReviewRounds: 3, checksTimeoutMinutes: 1, smokeTimeoutMinutes: 1 },
      seats: { worker: { engine: 'fixture' }, reviewer: { engine: 'fixture2' } },
      repoRoot: scratch, invokeRoot: scratch,
      promptsDirs: [join(root, 'skills/carve-github-issue/prompts'), join(root, 'skills/appraise-github-issues/prompts')],
      dryRun: false, runDir: runs, botLogin: 'probe-bot', io,
      log: (message: string) => said.push(message), step: () => {},
    });
    return appraiseIssue(
      ctx,
      { number: 31, title: 'add a palette', createdAt: '2026-09-01T00:00:00Z', labels: [] },
      {
        ageDays: null, seats: { appraiser: { engine: 'fixture', model: unusable } }, confirmCloses: false, skipLabels: [],
        ...(cap === undefined ? {} : { maxAppraiseAttempts: cap }),
      },
    );
  };
  const tracker = () => new FakeTracker('probe-bot', [fakeIssue(31, { title: 'add a palette' })]);
  const files = (runs: string) =>
    readdirSync(runs).filter((entry) => statSync(join(runs, entry)).isFile())
      .map((entry) => entry.replace(/-\d{13}\.log$/, '-<time>.log')).sort().join(' ') || '(none)';
  const logged = (said: string[]) =>
    said.filter((m) => /unusable|appraisal attempt/.test(m)).map((m) => m.replace(/\d{13}/g, '<time>'));

  {
    console.log('\nCASE D: appraiseIssue, the appraiser answering with something unusable ({}), twice for the same issue');
    const runs = join(scratch, 'd', 'runs');
    mkdirSync(runs, { recursive: true });
    const said: string[] = [];
    line('call 1 verdict', (await appraise(runs, said, tracker())).verdict);
    line('directories under runs after 1', directories(runs));
    line('call 2 verdict', (await appraise(runs, said, tracker())).verdict);
    line('directories under runs after 2', directories(runs));
    line('files under runs after 2', files(runs));
    for (const message of logged(said)) line('logged', message);
  }

  {
    console.log('\nCASE E: the same unusable answer with the attempt cap at 1, so the one failure is the dead letter');
    const runs = join(scratch, 'e', 'runs');
    mkdirSync(runs, { recursive: true });
    const said: string[] = [];
    const io = tracker();
    const outcome = await appraise(runs, said, io, 1);
    line('outcome', outcome);
    line('directories under runs after', directories(runs));
    line('files under runs after', files(runs));
    for (const message of logged(said)) line('logged', message);
    const issue = io.view(31);
    line('issue 31 labels after', (issue?.labels ?? []).map((l: { name: string }) => l.name).join(', ') || '(none)');
    for (const comment of issue?.comments ?? []) line('issue 31 comment', comment.body.replace(/\s+/g, ' '));
  }
}

rmSync(scratch, { recursive: true, force: true });
