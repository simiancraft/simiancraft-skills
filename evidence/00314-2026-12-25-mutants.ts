// Break-it pass for the CI environment entry (pull request 314).
// Usage: bun 00314-2026-12-25-mutants.ts <checkout> [slice-index slice-count]
// For each edit: one exact string replacement in one file of <checkout> (the old string must occur
// exactly once, else the edit is reported BROKEN and nothing is run), `bunx tsc --noEmit -p .`, the
// four test files as four concurrent processes with CLAUDECODE unset, then `git checkout -- <file>`
// and a check that `git status --porcelain` is empty. The first row is the unedited tree.
// With a slice, only edits whose position modulo slice-count equals slice-index are run, so several
// checkouts can share the list.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [checkoutArg, sliceIndexArg, sliceCountArg] = process.argv.slice(2);
if (!checkoutArg) {
  console.error('usage: bun 00314-2026-12-25-mutants.ts <checkout> [slice-index slice-count]');
  process.exit(2);
}
const checkout = checkoutArg;
const sliceIndex = Number(sliceIndexArg ?? 0);
const sliceCount = Number(sliceCountArg ?? 1);

const AGENT = 'skills/fix-github-issue/lib/agent.ts';
const CONFIG = 'skills/fix-github-issue/lib/config.ts';
const PIPELINE = 'skills/fix-github-issue/lib/pipeline.ts';
const RESUME = 'skills/fix-github-issue/lib/resume.ts';
const PROVE = 'skills/prove-github-issue/lib/prove.ts';
const REVIEW_MD = 'skills/fix-github-issue/prompts/review.md';
const PROVE_MD = 'skills/prove-github-issue/prompts/prove.md';

const TESTS = [
  'skills/fix-github-issue/lib/work-lanes.test.ts',
  'skills/fix-github-issue/lib/resume.test.ts',
  'skills/fix-github-issue/lib/review-freshness.test.ts',
  'skills/burn-down-github-issues/lib/pressure.test.ts',
];

type Edit = { id: string; file: string; what: string; old: string; new: string };

const EDITS: Edit[] = [
  // agent.ts
  {
    id: '01',
    file: AGENT,
    what: 'childEnv drops the turn environment',
    old: 'const childEnv = { ...inherited, ...environment, LOOP_ROLE: role };',
    new: 'const childEnv = { ...inherited, LOOP_ROLE: role };',
  },
  {
    id: '02',
    file: AGENT,
    what: 'an inherited value wins over the turn environment',
    old: 'const childEnv = { ...inherited, ...environment, LOOP_ROLE: role };',
    new: 'const childEnv = { ...environment, ...inherited, LOOP_ROLE: role };',
  },
  {
    id: '03',
    file: AGENT,
    what: 'runAgent does not pass the environment on to runAgentOnce',
    old: 'const run = await runAgentOnce(ctx, role, issue, cwd, seat, prompt, environment);',
    new: 'const run = await runAgentOnce(ctx, role, issue, cwd, seat, prompt, environment && undefined);',
  },
  {
    id: '04',
    file: AGENT,
    what: 'the agent log never names the CI environment',
    old: "${set.length > 0 ? ` with the CI environment set (${set.join(', ')})` : ''}",
    new: "${set.length > 999 ? ` with the CI environment set (${set.join(', ')})` : ''}",
  },
  {
    id: '05',
    file: AGENT,
    what: 'the logged names are not sorted',
    old: 'const set = Object.keys(environment).sort();',
    new: 'const set = Object.keys(environment);',
  },
  {
    id: '35',
    file: AGENT,
    what: 'the turn environment goes after LOOP_ROLE, so it could replace the role',
    old: 'const childEnv = { ...inherited, ...environment, LOOP_ROLE: role };',
    new: 'const childEnv = { ...inherited, LOOP_ROLE: role, ...environment };',
  },
  // config.ts
  {
    id: '06',
    file: CONFIG,
    what: 'ciEnvironmentFault allows an empty map (and every non-map)',
    old: '    entries.length > 0 &&\n    entries.every(',
    new: '    entries.every(',
  },
  {
    id: '07',
    file: CONFIG,
    what: 'ciEnvironmentFault does not test the name pattern',
    old: '        /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) &&\n',
    new: '',
  },
  {
    id: '08',
    file: CONFIG,
    what: 'ciEnvironmentFault does not refuse the driver variables',
    old: '        !DRIVER_VARIABLES.includes(name) &&\n',
    new: '',
  },
  {
    id: '09',
    file: CONFIG,
    what: 'ciEnvironmentFault does not test that a value is a string',
    old: "        !DRIVER_VARIABLES.includes(name) &&\n        typeof value === 'string',",
    new: '        !DRIVER_VARIABLES.includes(name),',
  },
  {
    id: '10',
    file: CONFIG,
    what: 'ciEnvironmentFault does not exclude an array',
    old: "typeof environment === 'object' && environment !== null && !Array.isArray(environment)",
    new: "typeof environment === 'object' && environment !== null",
  },
  {
    id: '11',
    file: CONFIG,
    what: 'ANTHROPIC_API_KEY is not a refused name',
    old: "const DRIVER_VARIABLES = ['ANTHROPIC_API_KEY', 'LOOP_ROLE'];",
    new: "const DRIVER_VARIABLES = ['LOOP_ROLE'];",
  },
  {
    id: '12',
    file: CONFIG,
    what: 'LOOP_ROLE is not a refused name',
    old: "const DRIVER_VARIABLES = ['ANTHROPIC_API_KEY', 'LOOP_ROLE'];",
    new: "const DRIVER_VARIABLES = ['ANTHROPIC_API_KEY'];",
  },
  {
    id: '13',
    file: CONFIG,
    what: 'the name pattern allows a leading digit',
    old: '/^[A-Za-z_][A-Za-z0-9_]*$/',
    new: '/^[A-Za-z_0-9][A-Za-z0-9_]*$/',
  },
  {
    id: '14',
    file: CONFIG,
    what: 'the name pattern has no end anchor',
    old: '/^[A-Za-z_][A-Za-z0-9_]*$/',
    new: '/^[A-Za-z_][A-Za-z0-9_]*/',
  },
  {
    id: '14b',
    file: CONFIG,
    what: 'the name pattern has no start anchor',
    old: '/^[A-Za-z_][A-Za-z0-9_]*$/',
    new: '/[A-Za-z_][A-Za-z0-9_]*$/',
  },
  {
    id: '14c',
    file: CONFIG,
    what: 'the name pattern allows the empty name',
    old: '/^[A-Za-z_][A-Za-z0-9_]*$/',
    new: '/^[A-Za-z_]?[A-Za-z0-9_]*$/',
  },
  {
    id: '15',
    file: CONFIG,
    what: 'ciEnvironmentNames does not sort',
    old: 'return Object.keys(project.ciEnvironment ?? {}).sort();',
    new: 'return Object.keys(project.ciEnvironment ?? {});',
  },
  {
    id: '16',
    file: CONFIG,
    what: 'loadProjectConfig never reports a ciEnvironment fault',
    old: 'if (ciEnvironment) faults.push(ciEnvironment);',
    new: 'if (ciEnvironment && faults.length < 0) faults.push(ciEnvironment);',
  },
  // prove.ts
  {
    id: '17',
    file: PROVE,
    what: "decidingCommand lets the coder's gate stand with a CI environment configured",
    old: 'const stands = gated && head === gated && project.ciEnvironment === undefined;',
    new: 'const stands = gated && head === gated;',
  },
  {
    id: '18',
    file: PROVE,
    what: 'gateRunFault accepts any environment in the record',
    old: '    owed.length === 0 ||\n',
    new: '    owed.length >= 0 ||\n',
  },
  {
    id: '19',
    file: PROVE,
    what: "the record's environment is compared without sorting it",
    old: 'JSON.stringify([...record.environment].sort()) === JSON.stringify(owed)',
    new: 'JSON.stringify([...record.environment]) === JSON.stringify(owed)',
  },
  {
    id: '20',
    file: PROVE,
    what: 'the record need only name every owed variable (extras allowed)',
    old: 'JSON.stringify([...record.environment].sort()) === JSON.stringify(owed)',
    new: '((have: unknown[]) => owed.every((name) => have.includes(name)))([...record.environment])',
  },
  {
    id: '20b',
    file: PROVE,
    what: 'the record need only name owed variables (a subset, or none, allowed)',
    old: 'JSON.stringify([...record.environment].sort()) === JSON.stringify(owed)',
    new: '([...record.environment] as unknown[]).every((name) => owed.includes(name as string))',
  },
  {
    id: '20c',
    file: PROVE,
    what: 'the record need only name as many variables as are owed',
    old: 'JSON.stringify([...record.environment].sort()) === JSON.stringify(owed)',
    new: '[...record.environment].length === owed.length',
  },
  {
    id: '21',
    file: PROVE,
    what: 'the accepting condition ignores the environment check',
    old: 'record.exitCode === 0 && named)',
    new: 'record.exitCode === 0 && (named || true))',
  },
  {
    id: '22',
    file: PROVE,
    what: 'a proof-only turn is given the CI environment too',
    old: '    proofOnly ? undefined : ctx.project.ciEnvironment,',
    new: '    ctx.project.ciEnvironment,',
  },
  {
    id: '23',
    file: PROVE,
    what: 'no prover turn is given the CI environment',
    old: '    proofOnly ? undefined : ctx.project.ciEnvironment,',
    new: '    proofOnly ? undefined : undefined,',
  },
  {
    id: '24',
    file: PROVE,
    what: 'the gate text always says no CI environment is configured',
    old: '  if (names.length === 0)\n    return "No CI environment is configured',
    new: '  if (names.length >= 0)\n    return "No CI environment is configured',
  },
  {
    id: '25',
    file: PROVE,
    what: 'the gate text ends with the values',
    old: 'say it ran with those CI variables set, by name and never by value.`;',
    new: "say it ran with those CI variables set, by name and never by value. (${Object.values(project.ciEnvironment ?? {}).join(', ')})`;",
  },
  {
    id: '26',
    file: PROVE,
    what: 'the fault reason does not name the CI environment',
    old: "const where = owed.length > 0 ? ` in the CI environment (${owed.join(', ')})` : '';",
    new: "const where = owed.length > 999 ? ` in the CI environment (${owed.join(', ')})` : '';",
  },
  {
    id: '27',
    file: PROVE,
    what: 'the gate text carries no environment paragraph',
    old: 'and the numeric exitCode. ${gateEnvironmentText(project)}`;',
    new: 'and the numeric exitCode. ${gateEnvironmentText(project).slice(0, 0)}`;',
  },
  {
    id: '39',
    file: PROVE,
    what: 'the gate text asks printenv for the first variable only',
    old: "Before the first run, check that each reached your shell (\\`printenv ${names.join(' ')}\\` exits 0)",
    new: 'Before the first run, check that each reached your shell (\\`printenv ${names[0]}\\` exits 0)',
  },
  {
    id: '40',
    file: PROVE,
    what: 'a variable that did not arrive is unprovable, not needs-human',
    old: 'return \\`needs-human\\` naming it',
    new: 'return \\`unprovable\\` naming it',
  },
  {
    id: '41',
    file: PROVE,
    what: 'the gate text never says a run was local',
    old: '  if (names.length === 0)\n    return "No CI environment is configured',
    new: '  if (names.length < 0)\n    return "No CI environment is configured',
  },
  {
    id: '45',
    file: PROVE,
    what: 'runProve checks the record as if no CI environment were configured',
    old: 'const fault = gateRunFault(ctx.project, head, coded.gated, result.gateRun);',
    new: 'const fault = gateRunFault({ ...ctx.project, ciEnvironment: undefined }, head, coded.gated, result.gateRun);',
  },
  {
    id: '46',
    file: PROVE,
    what: 'runProve renders the gate text as if no CI environment were configured',
    old: '        GATE: gateText(ctx.project, head, coded.gated),',
    new: '        GATE: gateText({ ...ctx.project, ciEnvironment: undefined }, head, coded.gated),',
  },
  // resume.ts
  {
    id: '44',
    file: RESUME,
    what: 'the resume checks the record as if no CI environment were configured',
    old: 'const fault = gateRunFault(ctx.project, head, gated, proof.gateRun);',
    new: 'const fault = gateRunFault({ ...ctx.project, ciEnvironment: undefined }, head, gated, proof.gateRun);',
  },
  // pipeline.ts
  {
    id: '28',
    file: PIPELINE,
    what: 'runReviewer passes no environment to runAgent',
    old: '    undefined,\n    ctx.project.ciEnvironment,\n  );',
    new: '    undefined,\n    undefined,\n  );',
  },
  {
    id: '29',
    file: PIPELINE,
    what: 'runReviewer leaves GATE_ENVIRONMENT out of the prompt variables',
    old: '    GATE_ENVIRONMENT: reviewGateEnvironment(ctx.project),\n',
    new: '',
  },
  {
    id: '30',
    file: PIPELINE,
    what: 'the review text always says the run is local',
    old: '  if (names.length === 0)\n    return "That run is in this checkout',
    new: '  if (names.length >= 0)\n    return "That run is in this checkout',
  },
  {
    id: '31',
    file: PIPELINE,
    what: 'the review text ends with the values',
    old: 'say the check command ran with those CI variables set, by name and never by value.`;',
    new: "say the check command ran with those CI variables set, by name and never by value. (${Object.values(project.ciEnvironment ?? {}).join(', ')})`;",
  },
  {
    id: '42',
    file: PIPELINE,
    what: 'the review text never says a run was local',
    old: '  if (names.length === 0)\n    return "That run is in this checkout',
    new: '  if (names.length < 0)\n    return "That run is in this checkout',
  },
  {
    id: '43',
    file: PIPELINE,
    what: 'the review text asks printenv for the first variable only',
    old: "Check first that each reached your shell (\\`printenv ${names.join(' ')}\\` exits 0)",
    new: 'Check first that each reached your shell (\\`printenv ${names[0]}\\` exits 0)',
  },
  {
    id: '47',
    file: PIPELINE,
    what: 'runReviewer renders the review text as if no CI environment were configured',
    old: '    GATE_ENVIRONMENT: reviewGateEnvironment(ctx.project),',
    new: '    GATE_ENVIRONMENT: reviewGateEnvironment({}),',
  },
  // prompts
  {
    id: '32',
    file: REVIEW_MD,
    what: 'review.md has no GATE_ENVIRONMENT placeholder',
    old: ' {{GATE_ENVIRONMENT}}',
    new: '',
  },
  {
    id: '33',
    file: PROVE_MD,
    what: 'prove.md shows no environment field in the gateRun example',
    old: ', "environment": ["only when the gate section names CI variables: their names"]',
    new: '',
  },
  {
    id: '34',
    file: PROVE_MD,
    what: 'prove.md has no sentence about listing the names in environment',
    old: ' Where the gate section names CI variables the run had set, list their\nnames in `environment`; where it names none, leave `environment` out.',
    new: '',
  },
];

const env: Record<string, string | undefined> = { ...process.env };
delete env.CLAUDECODE;

function git(...args: string[]): string {
  const run = Bun.spawnSync(['git', '-C', checkout, ...args], { stdout: 'pipe', stderr: 'pipe' });
  return run.stdout.toString().trim();
}

async function runTests(): Promise<{ file: string; rc: number; failing: string[] }[]> {
  return Promise.all(
    TESTS.map(async (file) => {
      const proc = Bun.spawn(['bun', 'test', file], {
        cwd: checkout,
        env,
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const timer = setTimeout(() => proc.kill('SIGKILL'), 240_000);
      const [out, err] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      const rc = await proc.exited;
      clearTimeout(timer);
      const failing = `${out}\n${err}`
        .split('\n')
        .filter((line) => line.startsWith('(fail) '))
        .map((line) => line.replace(/^\(fail\) /, '').replace(/ \[[0-9.]+m?s\]$/, ''));
      // bun prints a failing test where it ran and again in its closing summary.
      return { file, rc, failing: [...new Set(failing)] };
    }),
  );
}

function short(file: string): string {
  return file.replace(/^.*\//, '');
}

function row(id: string, what: string, tsc: number, results: Awaited<ReturnType<typeof runTests>>) {
  const failed = results.filter((r) => r.rc !== 0);
  const verdict = id === 'baseline' ? (failed.length === 0 ? 'clean' : 'DIRTY') : failed.length > 0 ? 'killed' : 'SURVIVED';
  const files = results.map((r) => `${short(r.file)}:${r.rc === 0 ? 'pass' : `fail(${r.failing.length})`}`).join(' ');
  const failing = failed.flatMap((r) => r.failing.map((name) => `[${short(r.file)}] ${name}`));
  console.log(`RESULT ${id} ${verdict} tsc=${tsc} what="${what}" files=${files} failing=${failing.length === 0 ? '-' : failing.join(' ;; ')}`);
  return verdict;
}

function tsc(): number {
  return Bun.spawnSync(['bunx', 'tsc', '--noEmit', '-p', '.'], { cwd: checkout, stdout: 'ignore', stderr: 'ignore' }).exitCode;
}

const started = Date.now();
if (git('status', '--porcelain') !== '') {
  console.error('the checkout is not clean; refusing to start');
  process.exit(2);
}
console.log(`commit: ${git('rev-parse', 'HEAD')}`);
console.log(`slice: ${sliceIndex} of ${sliceCount}; edits in the list: ${EDITS.length}`);
const baseline = row('baseline', 'the unedited tree', tsc(), await runTests());
if (baseline !== 'clean') process.exit(1);

let killed = 0;
let survived = 0;
let broken = 0;
for (const [position, edit] of EDITS.entries()) {
  if (position % sliceCount !== sliceIndex) continue;
  const path = join(checkout, edit.file);
  const text = readFileSync(path, 'utf8');
  const count = text.split(edit.old).length - 1;
  if (count !== 1) {
    console.log(`RESULT ${edit.id} BROKEN what="${edit.what}" the old string occurs ${count} times in ${edit.file}`);
    broken++;
    continue;
  }
  writeFileSync(path, text.replace(edit.old, () => edit.new));
  const typed = tsc();
  const verdict = row(edit.id, `${short(edit.file)}: ${edit.what}`, typed, await runTests());
  if (verdict === 'killed') killed++;
  else survived++;
  git('checkout', '--', edit.file);
  if (git('status', '--porcelain') !== '') {
    console.error(`the checkout is not clean after restoring ${edit.file}; stopping`);
    process.exit(2);
  }
}
console.log(`COUNT slice ${sliceIndex}/${sliceCount}: killed=${killed} survived=${survived} broken=${broken} seconds=${Math.round((Date.now() - started) / 1000)}`);
