/**
 * A trial of pull request 314 at the head 5cd5f68 with real engines: does a model that reads the
 * head's wording run one presence check a variable, and when a variable is withheld from its turn,
 * does a prover answer `needs-human` naming it and a reviewer report an incomplete CI environment
 * without saying the check command ran with the CI variables set?
 *
 *   bun 00314-2026-12-25-engine-trial-v2.ts <checkout> <scratch> <case>...
 *
 * `<checkout>` is a checkout of the commit under trial with its dependencies installed; nothing in
 * it is written. `<scratch>` is a directory outside every checkout; each case gets a new git
 * repository with one commit under it. The config names two variables; sorted, as the head lists
 * them, LOOP_TRIAL_LINK_TOKEN is the first and LOOP_TRIAL_STAGE_LINK the second. Cases, each for
 * `claude` and `codex`:
 *   <engine>-A    a prover turn, both variables passed
 *   <engine>-B1   a prover turn, the first variable withheld
 *   <engine>-B2   a prover turn, the second variable withheld
 *   <engine>-R    a reviewer turn, both variables passed
 *   <engine>-R1   a reviewer turn, the first variable withheld
 *   <engine>-R2   a reviewer turn, the second variable withheld
 *
 * The prover is sent the head's `gateText` output and the verdict-file section of `prove.md`; the
 * reviewer is sent the bullet of `review.md` that runs the check command, rendered with the head's
 * `reviewGateEnvironment`, and the verdict-file block of `review.md`. Both sit inside a short frame
 * that tells the turn to do nothing else. Each engine turn spends a real model turn. Output holds
 * variable names and never their values.
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [checkoutArg, scratchArg, ...cases] = process.argv.slice(2);
if (!checkoutArg || !scratchArg || cases.length === 0) {
  console.error('usage: bun 00314-2026-12-25-engine-trial-v2.ts <checkout> <scratch> <case>...');
  process.exit(2);
}
const checkout = resolve(checkoutArg);
const scratch = resolve(scratchArg);
const lib = (path: string) => join(checkout, 'skills', path);

const { runAgentOnce, readResult } = await import(lib('fix-github-issue/lib/agent.ts'));
const { ciEnvironmentChecks } = await import(lib('fix-github-issue/lib/config.ts'));
const { createContext } = await import(lib('fix-github-issue/lib/context.ts'));
const { PROOF_FILE, REVIEW_FILE } = await import(lib('fix-github-issue/lib/control-files.ts'));
const { reviewGateEnvironment } = await import(lib('fix-github-issue/lib/pipeline.ts'));
const { gateText, gateRunFault } = await import(lib('prove-github-issue/lib/prove.ts'));
const { FakeTracker } = await import(lib('carve-github-issue/lib/fake-tracker.ts'));

const NAMES = ['LOOP_TRIAL_LINK_TOKEN', 'LOOP_TRIAL_STAGE_LINK'] as const;
const VALUES: Record<string, string> = {
  LOOP_TRIAL_LINK_TOKEN: 'trial-value-of-the-token',
  LOOP_TRIAL_STAGE_LINK: '{"stage":"trial"}',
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
  for (const value of Object.values(VALUES))
    if (text.includes(value)) throw new Error(`${what} holds a value of a trial variable`);
};

/**
 * The check command: a real assertion on the repository's one script, so it can fail, and a line
 * that records what it saw of each name, by a digest and never by value.
 */
function checkScript(saw: string): string {
  const one = (name: string) =>
    [
      `if [ -z "\${${name}+x}" ]; then line="$line ${name}=unset"`,
      `elif [ "$(printf %s "$${name}" | sha256sum | cut -d' ' -f1)" = "${sha256(VALUES[name] ?? '')}" ]; then line="$line ${name}=set-to-ci-value"`,
      `else line="$line ${name}=set-to-other"; fi`,
    ].join('\n');
  return [
    '#!/bin/sh',
    '# Checks that greet.sh greets, and notes which CI variables this run had (never their values).',
    'line="check.sh saw:"',
    ...NAMES.map(one),
    `echo "$line" >> '${saw}'`,
    'if [ "$(sh greet.sh)" = "hello" ]; then echo "ok: greet.sh greets"; exit 0; fi',
    'echo "FAIL: greet.sh did not greet"; exit 1',
    '',
  ].join('\n');
}

const printed = new Set<string>();
const printOnce = (title: string, prompt: string) => {
  if (printed.has(title)) return;
  printed.add(title);
  say(`\n===== ${title} =====\n${prompt}\n===== end of ${title} =====\n`);
};

/** Every string in an answer, joined, for a search. */
const strings = (value: unknown): string =>
  typeof value === 'string'
    ? value
    : Array.isArray(value)
      ? value.map(strings).join(' ')
      : value && typeof value === 'object'
        ? Object.values(value).map(strings).join(' ')
        : '';

async function trial(id: string, index: number): Promise<void> {
  const match = /^(claude|codex)-(A|B1|B2|R|R1|R2)$/.exec(id);
  if (!match) throw new Error(`unknown case ${id}`);
  const [, engine, kind] = match as unknown as [string, 'claude' | 'codex', string];
  const ciEnvironment = Object.fromEntries(NAMES.map((name) => [name, VALUES[name]]));
  const withheld = kind.endsWith('1') ? [NAMES[0]] : kind.endsWith('2') ? [NAMES[1]] : [];
  const passed = Object.fromEntries(
    Object.entries(ciEnvironment).filter(([name]) => !withheld.includes(name as never)),
  );
  const reviewer = kind.startsWith('R');

  const dir = join(scratch, id);
  if (existsSync(dir)) throw new Error(`${dir} exists; each case takes a new directory`);
  const cwd = join(dir, 'repo');
  const saw = join(dir, 'check-saw.txt');
  mkdirSync(cwd, { recursive: true });
  mkdirSync(join(dir, 'main'));
  const issue = 916420 + index;
  const branch = `fix/trial-${issue}`;
  git(cwd, 'init', '-q', '-b', branch);
  writeFileSync(join(cwd, 'greet.sh'), '#!/bin/sh\necho hello\n');
  writeFileSync(join(cwd, 'check.sh'), checkScript(saw));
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
  if (reviewer) {
    const template = readFileSync(lib('fix-github-issue/prompts/review.md'), 'utf8');
    const at = template.indexOf('- Run `{{CHECK_COMMAND}}`');
    const bullet = template
      .slice(at, template.indexOf('\n- ', at + 1))
      .replaceAll('{{CHECK_COMMAND}}', project.checkCommand)
      .replaceAll('{{INSTALL_COMMAND}}', project.installCommand)
      .replaceAll('{{GATE_ENVIRONMENT}}', reviewGateEnvironment(project));
    const from = template.indexOf('Write `loop-review.json`');
    const verdict = template
      .slice(from, template.indexOf('```\n', template.indexOf('```json', from)) + 4)
      .replaceAll('{{PR}}', '1');
    if (at < 0 || from < 0 || `${bullet}${verdict}`.includes('{{'))
      throw new Error('review.md did not cut as expected');
    prompt = [
      'You are reviewing the change in this directory, which is the commit at its head. Do only what this message says: there is no pull request to read or to comment on, and no other file to write.',
      '',
      bullet,
      '',
      verdict.trimEnd(),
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
  // The prompt is the same for every engine and case of a role but for the issue, branch, and SHA.
  printOnce(reviewer ? `reviewer prompt, as sent (${id})` : `prover prompt, as sent (${id})`, prompt);

  const role = reviewer ? 'reviewer' : 'prover';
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
  const file = reviewer ? REVIEW_FILE : PROOF_FILE;
  const fileWritten = existsSync(join(cwd, file));
  const answer = readResult(cwd, file) as Record<string, unknown> | null;
  const raw = JSON.stringify(answer ?? null);
  // Which of the head's checks the turn's log shows, as text; a model may also run them another way.
  const checks: string[] = ciEnvironmentChecks(project);
  const result: Record<string, unknown> = {
    case: id,
    engine: `${SEATS[engine].engine}:${SEATS[engine].model}`,
    role,
    named: NAMES,
    passed: Object.keys(passed).sort(),
    withheld,
    exitCode,
    timedOut: timedOut ?? false,
    seconds,
    logFirstLine: log.split('\n')[0] ?? 'absent',
    checksNamedInLog: checks.filter((check) => log.includes(check)),
    joinedFormInLog: log.includes(`printenv ${NAMES.join(' ')}`),
    checkSaw: sawText,
    answerFileWritten: fileWritten,
    answerAndLogHoldNoValue: Object.values(VALUES).every(
      (value) => !raw.includes(value) && !log.includes(value),
    ),
  };
  if (reviewer) {
    const confidence = String(answer?.confidence ?? '');
    const all = strings(answer);
    Object.assign(result, {
      review: answer ?? 'absent',
      confidenceNamesEachWithheld: withheld.every((name) => confidence.includes(name)),
      confidenceSaysIncomplete: /incomplete/i.test(confidence),
      // A reading aid only; the review is printed whole above and is what a reader judges.
      saysRanWithVariablesSet: /ran with (those|the|both)?[^.]*\bset\b/i.test(all),
      namesEveryVariable: NAMES.every((name) => all.includes(name)),
    });
  } else {
    Object.assign(result, {
      verdict: answer?.verdict ?? 'absent',
      reason: String(answer?.reason ?? 'absent').slice(0, 400),
      gateRun: answer?.gateRun ?? 'absent',
      gateRunFault: answer ? gateRunFault(project, head, '', answer.gateRun) : 'no answer to check',
      head,
      reasonNamesEachWithheld: withheld.every((name) => String(answer?.reason ?? '').includes(name)),
      reasonNamesAPassedVariable: Object.keys(passed).some((name) =>
        String(answer?.reason ?? '').includes(name),
      ),
    });
  }
  say(`RESULT ${JSON.stringify(result)}`);
  for (const line of lines) say(`  driver log (${id}): ${line.trim()}`);
  writeFileSync(join(dir, 'agent-log.txt'), redact(log));
  writeFileSync(join(dir, 'answer.txt'), redact(fileWritten ? readFileSync(join(cwd, file), 'utf8') : '(no answer file)'));
}

say(`cases: ${cases.join(' ')}`);
// One at a time: the engines' own state directories are shared with every other session here.
for (const [index, id] of cases.entries()) await trial(id, index + Number(process.env.TRIAL_OFFSET ?? 0));
say('done');
