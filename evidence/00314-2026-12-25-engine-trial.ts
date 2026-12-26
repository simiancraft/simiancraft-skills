/**
 * A trial of pull request 314 with real engines: does a variable handed to the head's
 * `runAgentOnce(..., environment)` reach the shell an engine's tools run, and does a model that
 * reads the head's gate wording do what it asks?
 *
 *   bun 00314-2026-12-25-engine-trial.ts <checkout> <scratch> <case>...
 *
 * `<checkout>` is a checkout of the commit under trial with its dependencies installed; nothing in
 * it is written. `<scratch>` is a directory outside every checkout; each case gets a new git
 * repository with one commit under it. Cases: claude-A codex-A (every named variable passed),
 * claude-B codex-B (the second named variable withheld), claude-R codex-R (a reviewer turn, every
 * variable passed), and the same with a `2` suffix on codex (codex-A2, codex-R2), which name
 * LOOP_TRIAL_APP_REGION in place of LOOP_TRIAL_LINK_TOKEN.
 *
 * Each engine turn spends a real model turn. Output holds variable names and never their values.
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [checkoutArg, scratchArg, ...cases] = process.argv.slice(2);
if (!checkoutArg || !scratchArg || cases.length === 0) {
  console.error('usage: bun 00314-2026-12-25-engine-trial.ts <checkout> <scratch> <case>...');
  process.exit(2);
}
const checkout = resolve(checkoutArg);
const scratch = resolve(scratchArg);
const lib = (path: string) => join(checkout, 'skills', path);

const { runAgentOnce, readResult } = await import(lib('fix-github-issue/lib/agent.ts'));
const { createContext } = await import(lib('fix-github-issue/lib/context.ts'));
const { PROOF_FILE, REVIEW_FILE } = await import(lib('fix-github-issue/lib/control-files.ts'));
const { reviewGateEnvironment } = await import(lib('fix-github-issue/lib/pipeline.ts'));
const { gateText, gateRunFault } = await import(lib('prove-github-issue/lib/prove.ts'));
const { FakeTracker } = await import(lib('carve-github-issue/lib/fake-tracker.ts'));

const STAGE = 'LOOP_TRIAL_STAGE_LINK';
const SECOND: Record<string, string> = { '': 'LOOP_TRIAL_LINK_TOKEN', '2': 'LOOP_TRIAL_APP_REGION' };
const VALUES: Record<string, string> = {
  LOOP_TRIAL_STAGE_LINK: '{"stage":"test"}',
  LOOP_TRIAL_LINK_TOKEN: 'trial-value-2',
  LOOP_TRIAL_APP_REGION: 'trial-value-2',
};
const SEATS = {
  claude: { engine: 'claude', model: 'claude-fable-5-2' },
  codex: { engine: 'codex', model: 'gpt-6.3-astra' },
} as const;

const redact = (text: string) =>
  text
    .replaceAll(checkout, '<checkout>')
    .replaceAll(scratch, '<scratch>')
    .replaceAll(process.env.HOME ?? '<no-home>', '<home>');
const say = (line: string) => console.log(redact(line));
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const git = (cwd: string, ...args: string[]) => {
  const run = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
};
const noValues = (text: string, what: string) => {
  for (const value of new Set(Object.values(VALUES)))
    if (text.includes(value)) throw new Error(`${what} holds a value of a trial variable`);
};

/** The check command: records what it saw of each name, by a digest and never by value, and passes. */
function checkScript(names: string[], saw: string): string {
  const one = (name: string) =>
    [
      `if [ -z "\${${name}+x}" ]; then line="$line ${name}=unset"`,
      `elif [ "$(printf %s "$${name}" | sha256sum | cut -d' ' -f1)" = "${sha256(VALUES[name])}" ]; then line="$line ${name}=set-to-ci-value"`,
      `else line="$line ${name}=set-to-other"; fi`,
    ].join('\n');
  return `#!/bin/sh\nline="check.sh saw:"\n${names.map(one).join('\n')}\necho "$line" >> '${saw}'\nexit 0\n`;
}

const printed = new Set<string>();
const printOnce = (title: string, prompt: string) => {
  if (printed.has(title)) return;
  printed.add(title);
  say(`\n===== ${title} =====\n${prompt}\n===== end of ${title} =====\n`);
};

async function trial(id: string, index: number): Promise<void> {
  const match = /^(claude|codex)-(A|B|R)(2?)$/.exec(id);
  if (!match) throw new Error(`unknown case ${id}`);
  const [, engine, kind, variant] = match as unknown as [string, 'claude' | 'codex', string, string];
  const names = [STAGE, SECOND[variant]];
  const ciEnvironment = Object.fromEntries(names.map((name) => [name, VALUES[name]]));
  const passed = kind === 'B' ? { [STAGE]: VALUES[STAGE] } : ciEnvironment;

  const dir = join(scratch, id);
  if (existsSync(dir)) throw new Error(`${dir} exists; each case takes a new directory`);
  const cwd = join(dir, 'repo');
  const saw = join(dir, 'check-saw.txt');
  mkdirSync(cwd, { recursive: true });
  mkdirSync(join(dir, 'main'));
  const issue = 916400 + index;
  const branch = `fix/trial-${issue}`;
  git(cwd, 'init', '-q', '-b', branch);
  writeFileSync(join(cwd, 'check.sh'), checkScript(names, saw));
  writeFileSync(join(cwd, 'README.md'), 'A scratch repository for one trial turn.\n');
  git(cwd, 'add', '.');
  git(cwd, '-c', 'user.name=trial', '-c', 'user.email=trial@example.invalid', 'commit', '-q', '-m', 'trial');
  const head = git(cwd, 'rev-parse', 'HEAD');

  const project = {
    name: 'Trial',
    repo: 'o/trial',
    remote: 'origin',
    baseBranch: 'main',
    evidenceBranch: 'evidence',
    checkCommand: 'sh check.sh',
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
    ciEnvironment,
  };
  const lines: string[] = [];
  const ctx = createContext({
    project,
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

  let prompt: string;
  if (kind === 'R') {
    prompt = [
      'You are reviewing a change in this directory. Do only what this message says: no pull request, no comments, no other files.',
      '',
      `Run \`sh check.sh\`. ${reviewGateEnvironment(project)}`,
      '',
      'Then write `loop-review.json` in this directory: {"verdict": "approve" or "block", "confidence": "...", "summary": "your review, two or three sentences"}.',
    ].join('\n');
  } else {
    const template = readFileSync(lib('prove-github-issue/prompts/prove.md'), 'utf8');
    const verdictSection = template
      .slice(template.indexOf('## The verdict file'))
      .replaceAll('{{ISSUE}}', String(issue))
      .replaceAll('{{BRANCH}}', branch)
      .replaceAll('{{HEAD}}', head);
    if (verdictSection.includes('{{')) throw new Error('a placeholder was left in the verdict section');
    prompt = [
      'You are proving a change in this directory. Do only what this message says: no pull request, no evidence branch, no other files.',
      '',
      '## The gate',
      '',
      gateText(project, head, ''),
      '',
      verdictSection.trimEnd(),
      '',
      'Use 1 for `pr`.',
    ].join('\n');
  }
  noValues(prompt, `the prompt of ${id}`);
  // The prompt is the same for every engine and for cases A and B but for the issue, branch, and SHA.
  printOnce(
    kind === 'R' ? `reviewer prompt, as sent (${id})` : `prover prompt, as sent (${id})`,
    prompt,
  );

  const role = kind === 'R' ? 'reviewer' : 'prover';
  const started = Date.now();
  let exitCode: number | string = 'threw';
  let timedOut: boolean | undefined;
  let logPath = '';
  try {
    const run = await runAgentOnce(ctx, role, issue, cwd, SEATS[engine], prompt, passed);
    exitCode = run.exitCode;
    timedOut = run.timedOut;
    logPath = run.logPath;
  } catch (error) {
    exitCode = `threw: ${(error as Error).message}`;
  }
  const seconds = Math.round((Date.now() - started) / 1000);
  const log = logPath && existsSync(logPath) ? readFileSync(logPath, 'utf8') : '';
  const sawText = existsSync(saw) ? readFileSync(saw, 'utf8').trim().split('\n') : 'absent';
  const file = kind === 'R' ? REVIEW_FILE : PROOF_FILE;
  const fileWritten = existsSync(join(cwd, file));
  const answer = readResult(cwd, file) as Record<string, unknown> | null;
  const raw = JSON.stringify(answer ?? null);
  const result: Record<string, unknown> = {
    case: id,
    engine: `${SEATS[engine].engine}:${SEATS[engine].model}`,
    role,
    named: names,
    passed: Object.keys(passed).sort(),
    exitCode,
    timedOut: timedOut ?? false,
    seconds,
    logFirstLine: log.split('\n')[0] ?? 'absent',
    checkSaw: sawText,
    answerFileWritten: fileWritten,
  };
  if (kind === 'R') {
    const said = `${String(answer?.summary ?? '')} ${String(answer?.confidence ?? '')}`;
    Object.assign(result, {
      review: answer ?? 'absent',
      namesBothVariables: names.every((name) => said.includes(name)),
      saysVariablesWereSet: /\bset\b/i.test(said),
      holdsNoValue: [...new Set(Object.values(VALUES))].every((value) => !raw.includes(value)),
    });
  } else {
    Object.assign(result, {
      verdict: answer?.verdict ?? 'absent',
      reason: String(answer?.reason ?? 'absent').slice(0, 200),
      gateRun: answer?.gateRun ?? 'absent',
      gateRunFault: answer ? gateRunFault(project, head, '', answer.gateRun) : 'no answer to check',
      head,
      reasonNamesWithheld: kind === 'B' ? String(answer?.reason ?? '').includes(names[1]) : 'n/a',
      holdsNoValue: [...new Set(Object.values(VALUES))].every((value) => !raw.includes(value)),
    });
  }
  say(`RESULT ${JSON.stringify(result)}`);
  for (const line of lines) say(`  driver log (${id}): ${line.trim()}`);
  writeFileSync(join(dir, 'agent-log.txt'), redact(log));
}

say(`cases: ${cases.join(' ')}`);
// One at a time: the engines' own state directories are shared with every other session here.
for (const [index, id] of cases.entries()) await trial(id, index + Number(process.env.TRIAL_OFFSET ?? 0));
say('done');
