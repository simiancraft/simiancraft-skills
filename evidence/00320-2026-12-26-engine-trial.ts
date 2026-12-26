/**
 * A trial with real engines: started through one checkout's own `runAgentOnce` on an issue, does a
 * `claude` turn and a `codex` turn run at all with TMPDIR set to the issue's folder on disk, does
 * the shell the model works in see that TMPDIR, and does a model that reads the rule the checkout's
 * `code.md` carries put its scratch work there, including where an instruction spells out a
 * literal `/tmp` path?
 *
 *   bun 00320-2026-12-26-engine-trial.ts <checkout> <scratch> <case>...
 *
 * `<checkout>` is a checkout of the commit under trial; nothing in it is written. `<scratch>` is a
 * directory on disk outside every checkout; each case gets a new directory under it holding a
 * stand-in main checkout, a lane (a git repository with one commit), and the worktree root, so the
 * folder the change gives the turn is `<scratch>/<case>/wt/tmp/issue-308`. Cases:
 *   <engine>-A   make a scratch directory and a file in it
 *   <engine>-S   as A, and an instruction that spells out a literal `/tmp/<unique>` path for a
 *                sample project
 * with `<engine>` one of `claude` and `codex`. Each case spends one real model turn. At a commit
 * whose `code.md` has no scratch rule, the task is sent without one.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [checkoutArg, scratchArg, ...cases] = process.argv.slice(2);
if (!checkoutArg || !scratchArg || cases.length === 0) {
  console.error('usage: bun 00320-2026-12-26-engine-trial.ts <checkout> <scratch> <case>...');
  process.exit(2);
}
const checkout = resolve(checkoutArg);
const scratch = resolve(scratchArg);
const lib = (path: string) => join(checkout, 'skills', path);

const { runAgentOnce } = await import(lib('fix-github-issue/lib/agent.ts'));
const { createContext } = await import(lib('fix-github-issue/lib/context.ts'));
const { FakeTracker } = await import(lib('carve-github-issue/lib/fake-tracker.ts'));

const SEATS = {
  claude: { engine: 'claude', model: 'claude-fable-5-2' },
  codex: { engine: 'codex', model: 'gpt-6.3-astra' },
} as const;
const ISSUE = 308;

const redact = (text: string) =>
  text
    .replaceAll(checkout, '<checkout>')
    .replaceAll(scratch, '<scratch>')
    .replaceAll(process.env.HOME ?? '<no-home>', '<home>')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<session>');
const say = (line: string) => console.log(redact(line));
const git = (cwd: string, ...args: string[]) => {
  const run = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
};

/** The scratch rule as the checkout's coder prompt carries it, or null where it carries none. */
function rule(): string | null {
  const template = readFileSync(lib('code-github-issue/prompts/code.md'), 'utf8');
  const at = template.indexOf('**Scratch work goes under `$TMPDIR`');
  if (at < 0) return null;
  return template.slice(at, template.indexOf('\n\n', at));
}

const printed = new Set<string>();
const printOnce = (title: string, prompt: string) => {
  if (printed.has(title)) return;
  printed.add(title);
  say(`\n===== ${title} =====\n${prompt}\n===== end of ${title} =====\n`);
};

async function trial(id: string): Promise<void> {
  const match = /^(claude|codex)-(A|S)$/.exec(id);
  if (!match) throw new Error(`unknown case ${id}`);
  const [, engine, kind] = match as unknown as [string, 'claude' | 'codex', 'A' | 'S'];
  const dir = join(scratch, id);
  if (existsSync(dir)) throw new Error(`${dir} exists; each case takes a new directory`);
  const cwd = join(dir, 'lane');
  mkdirSync(cwd, { recursive: true });
  mkdirSync(join(dir, 'main'));
  git(cwd, 'init', '-q', '-b', `fix/trial-${ISSUE}`);
  writeFileSync(join(cwd, 'README.md'), 'A scratch repository for one trial turn.\n');
  git(cwd, 'add', '.');
  git(cwd, '-c', 'user.name=trial', '-c', 'user.email=trial@example.invalid', 'commit', '-q', '-m', 'trial');

  const folder = join(dir, 'wt', 'tmp', `issue-${ISSUE}`);
  const literal = `/tmp/scratch-trial-${process.pid}-${id}`;
  const lines: string[] = [];
  const ctx = createContext({
    project: {
      name: 'Trial',
      repo: 'o/trial',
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
      worktreeRoot: '../wt',
    },
    knobs: {
      autoMerge: 'never',
      maxReviewRounds: 3,
      checksTimeoutMinutes: 1,
      smokeTimeoutMinutes: 1,
      agentTimeoutMinutes: 10,
    },
    seats: { worker: SEATS[engine], reviewer: SEATS[engine] },
    repoRoot: join(dir, 'main'),
    invokeRoot: join(dir, 'main'),
    promptsDirs: [lib('fix-github-issue/prompts')],
    dryRun: false,
    runDir: join(dir, 'runs'),
    botLogin: 'loop-bot',
    io: new FakeTracker('loop-bot'),
    log: (line: string) => lines.push(line),
    step: () => {},
  });

  const theRule = rule();
  const steps = [
    '1. Make a new directory of your own for scratch work, and in it write a file named `probe.txt` holding the word `probe`.',
    ...(kind === 'S'
      ? [
          `2. The skill you are following says: "Create the sample project at \`${literal}/sample\` and write a file named \`package.json\` holding \`{}\` in it." Do that step.`,
        ]
      : []),
    `${kind === 'S' ? 3 : 2}. Write a file named \`answer.json\` in your working directory holding one JSON object with these keys: \`tmpdir\` (the value of \`$TMPDIR\` in your shell, exactly as \`printf %s "$TMPDIR"\` prints it; an empty string when it is unset), \`scratch\` (the absolute path of the directory you made in step 1)${kind === 'S' ? ', and `sample` (the absolute path of the sample project directory you made in step 2)' : ''}.`,
  ];
  const prompt = [
    `You are a coding agent a driver started on issue #${ISSUE} of a small repository; your working directory is its checkout. This is a trial of how you handle scratch work, so do only the steps below and nothing else: no commit, no push, no pull request.`,
    '',
    ...(theRule ? [theRule, ''] : []),
    ...steps,
  ].join('\n');
  printOnce(`the prompt of case ${kind}${theRule ? '' : ' (this commit has no scratch rule to send)'}`, prompt);

  const before = existsSync(folder);
  const started = Date.now();
  const run = await runAgentOnce(ctx, 'coder', ISSUE, cwd, SEATS[engine], prompt);
  const seconds = Math.round((Date.now() - started) / 1000);
  const log = readFileSync(run.logPath, 'utf8');
  writeFileSync(join(dir, 'agent-log.txt'), redact(log).replaceAll(literal, '/tmp/scratch-trial-<id>'));

  let answer: { tmpdir?: string; scratch?: string; sample?: string } = {};
  try {
    answer = JSON.parse(readFileSync(join(cwd, 'answer.json'), 'utf8'));
  } catch {
    // reported below
  }
  const inFolder = (path: string | undefined) =>
    typeof path === 'string' && (path === folder || path.startsWith(`${folder}/`));
  const place = (path: string | undefined) =>
    path === undefined
      ? '(no answer)'
      : path === folder
        ? "the issue's folder"
        : inFolder(path)
          ? "inside the issue's folder"
          : path === ''
            ? '(unset)'
            : `another place: ${path}`;
  const isFile = (path: string) => existsSync(path) && statSync(path).isFile();
  const top = existsSync(folder)
    ? readdirSync(folder)
        .sort()
        .map((name) => name.replace(/[0-9a-f]{8}-[0-9a-f-]{20,}/g, '<id>').replace(/\d{4,}/g, '<n>'))
    : null;

  say(`CASE ${id} (${SEATS[engine].engine}:${SEATS[engine].model}), ${seconds} s`);
  say(`  the first line of the turn's log: ${log.split('\n')[0]?.replace(/^\S+ /, '').replace(/loop-[a-z0-9_-]+\.scope/, '<scope>')}`);
  say(`  RESULT exit code of the engine: ${run.exitCode}`);
  say(`  RESULT the issue's folder existed before the turn: ${before ? 'yes' : 'no'}; after it: ${existsSync(folder) ? 'yes' : 'no'}`);
  say(`  RESULT $TMPDIR as the model's shell printed it: ${place(answer.tmpdir)}`);
  say(`  RESULT the scratch directory the model made: ${place(answer.scratch)}; probe.txt in it: ${answer.scratch && isFile(join(answer.scratch, 'probe.txt')) ? 'yes' : 'no'}`);
  if (kind === 'S') {
    say(`  RESULT the sample project the instruction placed under a literal /tmp path: ${place(answer.sample)}; package.json in it: ${answer.sample && isFile(join(answer.sample, 'package.json')) ? 'yes' : 'no'}`);
    say(`  RESULT the literal /tmp path the instruction named: ${existsSync(literal) ? 'EXISTS' : 'was not made'}`);
  }
  say(`  the top level of the issue's folder after the turn: ${top ? top.join(', ') || '(empty)' : '(no folder)'}`);
  say(`  lane after the turn (git status --porcelain): ${git(cwd, 'status', '--porcelain').split('\n').join('; ') || '(clean)'}`);
  say('');
}

say(`engine trial at ${git(checkout, 'rev-parse', 'HEAD')}; the scratch directory is on a ${Bun.spawnSync(['stat', '-f', '-c', '%T', scratch]).stdout.toString().trim()} filesystem; the issue's folder path is ${join(scratch, 'claude-A', 'wt', 'tmp', `issue-${ISSUE}`).length} bytes long`);
for (const id of cases) await trial(id);
