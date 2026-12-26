// Calls one checkout's own runAgentOnce, closeIssue, sendToDlq, and parkIssue directly and prints
// what each scene comes to, so the same file runs at the base and at the head and the two outputs
// compare line by line. No model runs and nothing reaches GitHub: the seat is the collection's
// fixture engine, played by a shell that writes down what it finds, and the tracker is the
// collection's in-memory FakeTracker.
//
//   bun 00320-2026-12-26-seat-and-close-probe.ts <checkout> [files]
//
// <checkout> is a checkout of the collection at the commit to probe. [files] is how many files the
// large-folder scene makes (default 163000, the count the issue reports from one day on one host).
// Everything is made in one new directory under ${TMPDIR:-/tmp} and deleted at the end. In the
// output that directory prints as <root>; the project's worktreeRoot is `wt` under <root>/repo, so
// the folder this change gives issue n is <root>/repo/wt/tmp/issue-<n>.

import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const checkout = realpathSync(process.argv[2] ?? '');
const FILES = Number(process.argv[3] ?? 163000);
const lib = join(checkout, 'skills', 'fix-github-issue', 'lib');
const { runAgentOnce, agentScope } = await import(join(lib, 'agent.ts'));
const { ENGINES } = await import(join(lib, 'engines.ts'));
const { createContext } = await import(join(lib, 'context.ts'));
const { closeIssue, parkIssue, sendToDlq } = await import(join(lib, 'labels.ts'));
const { FakeTracker, fakeIssue } = await import(
  join(checkout, 'skills', 'carve-github-issue', 'lib', 'fake-tracker.ts')
);

const root = realpathSync(mkdtempSync(join(tmpdir(), 'scratch-probe-')));
const inherited = join(root, 'inherited');
mkdirSync(inherited, { recursive: true });
process.env.TMPDIR = inherited;

const PROJECT = {
  name: 'Probe',
  repo: 'o/scratch',
  remote: 'origin',
  baseBranch: 'main',
  evidenceBranch: 'evidence',
  checkCommand: 'true',
  installCommand: 'true',
  conventionDocs: [],
  sizingScale: 'fib',
  sharedServices: [],
  portBase: 9000,
  portSpan: 10,
  pathAliases: [],
  sourceExtensions: ['.ts'],
  alwaysInvalidates: [],
  touchPaths: { migration: [], ci: [] },
  worktreeRoot: 'wt',
};

const lines: string[] = [];
function context(options: { dryRun?: boolean; issues?: number[]; project?: object; repoRoot?: string } = {}) {
  const io = new FakeTracker(
    'loop-bot',
    (options.issues ?? []).map((n: number) => fakeIssue(n)),
  );
  const ctx = createContext({
    project: { ...PROJECT, ...(options.project ?? {}) },
    knobs: { autoMerge: 'never', maxReviewRounds: 3, checksTimeoutMinutes: 1, smokeTimeoutMinutes: 1 },
    seats: {},
    repoRoot: options.repoRoot ?? join(root, 'repo'),
    invokeRoot: options.repoRoot ?? join(root, 'repo'),
    promptsDirs: [join(lib, '..', 'prompts')],
    dryRun: options.dryRun ?? false,
    runDir: join(root, 'runs'),
    botLogin: 'loop-bot',
    io,
    log: (line: string) => lines.push(line),
    step: () => {},
  });
  return Object.assign(ctx, { io });
}

const folder = (n: number) => join(root, 'repo', 'wt', 'tmp', `issue-${n}`);
const shown = (text: string) => text.split(root).join('<root>').replace(/tmp\.[A-Za-z0-9]{6,}/g, 'tmp.<random>');
const say = (line: string) => console.log(shown(line));
function where(path: string | null): string {
  if (path === null || path === '') return '(nothing written)';
  for (const n of [308, 309]) {
    if (path === folder(n)) return `the folder of issue ${n}`;
    if (path.startsWith(`${folder(n)}/`)) return `inside the folder of issue ${n}`;
  }
  if (path === inherited) return "the driver's own temporary directory";
  if (path.startsWith(`${inherited}/`)) return "inside the driver's own temporary directory";
  return `another place: ${path}`;
}

/** One fixture seat's turn, played by a shell that writes down what a seat finds in its own shell. */
async function turn(ctx: unknown, issue: number, role: string, environment?: Record<string, string>) {
  const cwd = join(root, 'lanes', `turn-${issue}-${role}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(cwd, { recursive: true });
  const report = [
    '[ -d "$TMPDIR" ] && echo yes > existed || echo no > existed',
    'printf %s "$TMPDIR" > variable',
    'mktemp -d > made',
    `'${process.execPath}' -e 'process.stdout.write(require("node:os").tmpdir())' > os`,
    'python3 -c "import tempfile; print(tempfile.gettempdir())" > python',
    'printf %s "${STAGE-(unset)}" > stage',
  ].join('; ');
  const original = ENGINES.fixture.command;
  ENGINES.fixture.command = () => ['sh', '-c', report];
  let run: { exitCode: number; logPath: string; notRun?: boolean } | undefined;
  try {
    run = await runAgentOnce(ctx, role, issue, cwd, { engine: 'fixture' }, 'prompt', environment);
  } finally {
    ENGINES.fixture.command = original;
  }
  const read = (name: string) =>
    existsSync(join(cwd, name)) ? readFileSync(join(cwd, name), 'utf8').trim() : null;
  const first = run ? readFileSync(run.logPath, 'utf8').split('\n')[0] : '';
  return {
    exit: run?.exitCode,
    contained: / in loop-[^ ]+\.scope/.test(first) ? 'a systemd scope' : 'setsid alone',
    existed: read('existed'),
    variable: read('variable'),
    made: read('made'),
    os: read('os'),
    python: read('python'),
    stage: read('stage'),
  };
}

function used(n: number): string {
  mkdirSync(folder(n), { recursive: true });
  writeFileSync(join(folder(n), 'probe.sh'), 'echo probe\n');
  return folder(n);
}
const state = (path: string) => {
  try {
    const s = lstatSync(path);
    if (s.isSymbolicLink()) return 'there (a link)';
    return s.isDirectory() ? `there, holding ${readdirSync(path).length} entr${readdirSync(path).length === 1 ? 'y' : 'ies'}` : 'there';
  } catch {
    return 'gone';
  }
};

say(`probe of ${checkout.split('/').pop()} at ${Bun.spawnSync(['git', '-C', checkout, 'rev-parse', 'HEAD']).stdout.toString().trim()}`);
say(`the driver's own TMPDIR is <root>/inherited; systemd scopes are ${agentScope.use ? 'in use where the manager allows' : 'off'}`);
say('');

// ---- the seats -------------------------------------------------------------------------------
const ROLES = [
  'coder', 'coder-revise', 'coder-conflict', 'prover', 'reviewer', 'appraiser', 'confirmer',
  'carver', 'callback', 'panel-framer', 'panelist', 'panel-judge', 'reprove',
];
for (const path of ['scope', 'setsid'] as const) {
  agentScope.use = path === 'scope';
  rmSync(join(root, 'repo', 'wt', 'tmp'), { recursive: true, force: true });
  say(`SEATS, launched ${path === 'scope' ? 'as the driver does on this host' : 'with systemd scopes switched off'}:`);
  const ctx = context();
  say(`  the folder of issue 308 before any turn: ${state(folder(308))}`);
  for (const role of ROLES) {
    const t = await turn(ctx, 308, role);
    say(
      `  RESULT ${role.padEnd(14)} on #308 (in ${t.contained}): exit ${t.exit}; $TMPDIR ${where(t.variable)}, there at the start ${t.existed}; mktemp -d ${where(t.made)}; bun ${where(t.os)}; python3 ${where(t.python)}`,
    );
  }
  const ci = await turn(ctx, 308, 'reviewer', { STAGE: 'test', APP_REGION: 'ci-region' });
  say(`  RESULT reviewer with a CI environment (STAGE, APP_REGION) on #308: $TMPDIR ${where(ci.variable)}; STAGE is ${ci.stage}`);
  const other = await turn(ctx, 309, 'coder');
  say(`  RESULT coder on #309: $TMPDIR ${where(other.variable)}; mktemp -d ${where(other.made)}`);
  const none = await turn(ctx, 0, 'walker');
  say(`  RESULT walker on no issue (0): $TMPDIR ${where(none.variable)}; mktemp -d ${where(none.made)}; a folder issue-0: ${state(folder(0))}`);
  say(`  <root>/repo/wt/tmp after the turns holds: ${existsSync(join(root, 'repo', 'wt', 'tmp')) ? readdirSync(join(root, 'repo', 'wt', 'tmp')).sort().join(', ') : '(not there)'}`);
  say('');
}
agentScope.use = true;
{
  const cwd = join(root, 'lanes', 'dry');
  const run = await runAgentOnce(context({ dryRun: true }), 'coder', 315, cwd, { engine: 'claude' }, 'prompt');
  say(`RESULT a dry run of a real engine on #315: started ${run.notRun ? 'no' : 'yes'}; the folder of issue 315: ${state(folder(315))}`);
  say('');
}

// ---- the closes ------------------------------------------------------------------------------
say('CLOSES (each issue is given a folder holding one file first):');
{
  const kinds: Array<[number, string, object]> = [
    [21, 'merged', { kind: 'merged', pr: 9, mergeSha: 'abc', reason: 'merged #9', by: 'worker' }],
    [22, 'closed as already fixed', { kind: 'closed', reason: 'already-fixed', by: 'worker' }],
    [23, 'closed as obsolete by the appraiser', { kind: 'closed', reason: 'obsolete', by: 'appraiser' }],
    [24, 'answered', { kind: 'answered', reason: 'answered', by: 'worker' }],
  ];
  const ctx = context({ issues: [21, 22, 23, 24, 25, 27, 28, 31, 32] });
  used(25);
  for (const [n, name, event] of kinds) {
    used(n);
    let seen = '(onClosed not called)';
    ctx.onClosed = async () => {
      seen = state(folder(n));
    };
    await closeIssue(ctx, n, 'done', event);
    say(`  RESULT #${n} ${name}: issue ${ctx.io.view(n)?.state}; its folder ${state(folder(n))}; when onClosed was called it was ${seen}`);
  }
  ctx.onClosed = undefined;
  say(`  RESULT #25, open and untouched through those four closes: its folder ${state(folder(25))}`);
  used(27);
  sendToDlq(ctx, 27, 'work', 'the worker failed three times');
  say(`  RESULT #27 dead-lettered: issue ${ctx.io.view(27)?.state}, labels ${JSON.stringify(ctx.io.view(27)?.labels.map((l: { name: string }) => l.name))}; its folder ${state(folder(27))}`);
  used(28);
  parkIssue(ctx, 28, 'a person must look');
  say(`  RESULT #28 parked for a person: issue ${ctx.io.view(28)?.state}; its folder ${state(folder(28))}`);

  used(31);
  ctx.io.throwOn = /close #31/;
  let threw = 'no';
  try {
    await closeIssue(ctx, 31, 'done', { kind: 'closed', reason: 'obsolete', by: 'worker' });
  } catch (error) {
    threw = `yes ("${(error as Error).message.slice(0, 60)}")`;
  }
  say(`  RESULT #31 whose close write fails: closeIssue threw ${threw}; issue ${ctx.io.view(31)?.state}; its folder ${state(folder(31))}`);

  const dry = context({ dryRun: true, issues: [26] });
  used(26);
  await closeIssue(dry, 26, 'done', { kind: 'closed', reason: 'obsolete', by: 'worker' });
  say(`  RESULT #26 closed in a dry run: its folder ${state(folder(26))}`);

  await closeIssue(ctx, 32, 'done', { kind: 'closed', reason: 'obsolete', by: 'worker' });
  say(`  RESULT #32 which never had a folder: issue ${ctx.io.view(32)?.state}`);
}
say('');

// ---- what a removal takes ----------------------------------------------------------------------
say('WHAT A REMOVAL TAKES:');
{
  const ctx = context({ issues: [41, 42, 43, 44] });
  // A link inside the folder to a directory outside it.
  const outside = join(root, 'outside');
  mkdirSync(join(outside, 'kept'), { recursive: true });
  writeFileSync(join(outside, 'kept', 'theirs.txt'), 'theirs\n');
  used(41);
  symlinkSync(join(outside, 'kept'), join(folder(41), 'link-to-outside'));
  await closeIssue(ctx, 41, 'done', { kind: 'closed', reason: 'obsolete', by: 'worker' });
  say(`  RESULT #41, folder holding a link to a directory outside it: folder ${state(folder(41))}; the file outside ${existsSync(join(outside, 'kept', 'theirs.txt')) ? 'intact' : 'DELETED'}`);

  // The folder's own path is a link to a directory outside.
  const target = join(root, 'outside', 'target');
  mkdirSync(target, { recursive: true });
  writeFileSync(join(target, 'theirs.txt'), 'theirs\n');
  mkdirSync(dirname(folder(42)), { recursive: true });
  symlinkSync(target, folder(42));
  await closeIssue(ctx, 42, 'done', { kind: 'closed', reason: 'obsolete', by: 'worker' });
  say(`  RESULT #42, whose folder path is itself a link to a directory outside: the path ${state(folder(42))}; the file outside ${existsSync(join(target, 'theirs.txt')) ? 'intact' : 'DELETED'}`);

  // A directory inside that the user cannot write, as some package caches leave.
  used(43);
  mkdirSync(join(folder(43), 'cache', 'pkg'), { recursive: true });
  writeFileSync(join(folder(43), 'cache', 'pkg', 'file'), 'x');
  chmodSync(join(folder(43), 'cache', 'pkg'), 0o555);
  lines.length = 0;
  let told = 'no';
  ctx.onClosed = async () => {
    told = 'yes';
  };
  await closeIssue(ctx, 43, 'done', { kind: 'closed', reason: 'obsolete', by: 'worker' });
  ctx.onClosed = undefined;
  const logged = lines.find((l) => /scratch/.test(l));
  say(`  RESULT #43, folder holding a directory that cannot be written (mode 555): issue ${ctx.io.view(43)?.state}; onClosed called ${told}; folder ${state(folder(43))}; the driver logged: ${logged ? logged.trim() : '(nothing about the folder)'}`);
  if (existsSync(join(folder(43), 'cache', 'pkg'))) chmodSync(join(folder(43), 'cache', 'pkg'), 0o755);

  // A worktree root above the main checkout, where the folder's path would hold the checkout.
  const repoRoot = join(root, 'above', 'tmp', 'issue-44', 'repo');
  mkdirSync(repoRoot, { recursive: true });
  writeFileSync(join(repoRoot, 'README.md'), 'the main checkout\n');
  const above = context({ issues: [44], repoRoot, project: { worktreeRoot: '../../..' } });
  await closeIssue(above, 44, 'done', { kind: 'closed', reason: 'obsolete', by: 'worker' });
  say(`  RESULT #44, a worktree root that puts the main checkout inside <root>/above/tmp/issue-44: issue ${above.io.view(44)?.state}; the checkout's file ${existsSync(join(repoRoot, 'README.md')) ? 'intact' : 'DELETED'}`);
}
say('');

// ---- a large folder --------------------------------------------------------------------------
say('A LARGE FOLDER:');
{
  const ctx = context({ issues: [51] });
  used(51);
  const dirs = 400;
  const made = performance.now();
  for (let d = 0; d < dirs; d++) {
    const dir = join(folder(51), `work-${d}`);
    mkdirSync(dir);
    for (let f = 0; f < FILES / dirs; f++) writeFileSync(join(dir, `f${f}`), 'x');
  }
  const making = performance.now() - made;
  let ticks = 0;
  const timer = setInterval(() => ticks++, 10);
  const started = performance.now();
  await closeIssue(ctx, 51, 'done', { kind: 'merged', pr: 9, mergeSha: 'abc', reason: 'merged #9', by: 'worker' });
  const took = performance.now() - started;
  clearInterval(timer);
  console.log(
    `  RESULT #51, folder of ${FILES} files in ${dirs} directories (made in ${(making / 1000).toFixed(1)} s): closed; folder ${state(folder(51))}; closeIssue took ${(took / 1000).toFixed(2)} s, in which a 10 ms timer in the same process fired ${ticks} time${ticks === 1 ? '' : 's'}`,
  );
}

rmSync(root, { recursive: true, force: true });
