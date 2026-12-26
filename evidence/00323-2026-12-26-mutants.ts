// One text edit at a time to skills/prove-github-issue/lib/prove.ts, the committed tests run over it, the file restored.
// Usage (from a scratch checkout of the head, never the checkout under proof): bun mutants.ts
// An edit the focused describe lets through is run again under the whole test file.
import { readFileSync, writeFileSync } from 'node:fs';

const FILE = 'skills/prove-github-issue/lib/prove.ts';
const TEST = 'skills/fix-github-issue/lib/work-lanes.test.ts';
const FOCUS = 'believed only on the head it was given';
const original = readFileSync(FILE, 'utf8');

const CHECK = `      if (remote.exitCode !== 0)
        return fail(
          issue.number,
          \`proved \${head.slice(0, 12)}, but could not read \${ctx.project.remote}/\${coded.branch}: \${remote.stderr.toString().trim()}; log ends: \${logTail(logPath)}\`,
        );
`;
const COMPARE = `      const onRemote = remote.stdout.toString().trim().split(/\\s+/)[0] ?? '';
      if (onRemote !== head)
        return fail(
          issue.number,
          \`proved \${head.slice(0, 12)}, but \${ctx.project.remote}/\${coded.branch} is \${onRemote ? onRemote.slice(0, 12) : 'not there'}; log ends: \${logTail(logPath)}\`,
        );
`;

type Edit = { id: string; what: string; find: string; replace: string };
const edits: Edit[] = [
  { id: 'M01', what: 'the new check removed (the base behaviour)', find: CHECK, replace: '' },
  {
    id: 'M02',
    what: 'the check reversed: exit 0 is the unreadable one',
    find: 'if (remote.exitCode !== 0)',
    replace: 'if (remote.exitCode === 0)',
  },
  {
    id: 'M03',
    what: 'only a positive exit code counts (a git killed by a signal has none)',
    find: 'if (remote.exitCode !== 0)',
    replace: 'if (remote.exitCode !== null && remote.exitCode > 0)',
  },
  {
    id: 'M04',
    what: 'only exit code 128 counts',
    find: 'if (remote.exitCode !== 0)',
    replace: 'if (remote.exitCode === 128)',
  },
  {
    id: 'M05',
    what: "git's error left out of the reason",
    find: 'could not read ${ctx.project.remote}/${coded.branch}: ${remote.stderr.toString().trim()};',
    replace: 'could not read ${ctx.project.remote}/${coded.branch};',
  },
  {
    id: 'M06',
    what: 'stdout quoted in place of stderr',
    find: 'could not read ${ctx.project.remote}/${coded.branch}: ${remote.stderr.toString().trim()};',
    replace: 'could not read ${ctx.project.remote}/${coded.branch}: ${remote.stdout.toString().trim()};',
  },
  {
    id: 'M07',
    what: "git's error not trimmed",
    find: 'could not read ${ctx.project.remote}/${coded.branch}: ${remote.stderr.toString().trim()};',
    replace: 'could not read ${ctx.project.remote}/${coded.branch}: ${remote.stderr.toString()};',
  },
  {
    id: 'M08',
    what: 'the wording changed to "could not reach"',
    find: 'but could not read ${ctx.project.remote}',
    replace: 'but could not reach ${ctx.project.remote}',
  },
  {
    id: 'M09',
    what: 'the branch left out of the reason',
    find: 'could not read ${ctx.project.remote}/${coded.branch}: ',
    replace: 'could not read ${ctx.project.remote}: ',
  },
  {
    id: 'M10',
    what: 'the remote left out of the reason',
    find: 'could not read ${ctx.project.remote}/${coded.branch}: ',
    replace: 'could not read ${coded.branch}: ',
  },
  {
    id: 'M11',
    what: 'the comparison run before the exit code is read',
    find: CHECK + COMPARE,
    replace: COMPARE + CHECK,
  },
  {
    id: 'M12',
    what: 'an unreadable remote believed: the check returns nothing and the proof stands',
    find: CHECK + COMPARE,
    replace: `      const onRemote = remote.stdout.toString().trim().split(/\\s+/)[0] ?? '';
      if (remote.exitCode === 0 && onRemote !== head)
        return fail(
          issue.number,
          \`proved \${head.slice(0, 12)}, but \${ctx.project.remote}/\${coded.branch} is \${onRemote ? onRemote.slice(0, 12) : 'not there'}; log ends: \${logTail(logPath)}\`,
        );
`,
  },
  {
    id: 'M13',
    what: 'the unreadable reason given the old words as well ("is not there")',
    find: 'but could not read ${ctx.project.remote}/${coded.branch}: ',
    replace: 'but ${ctx.project.remote}/${coded.branch} is not there, could not read ${ctx.project.remote}/${coded.branch}: ',
  },
  {
    id: 'M14',
    what: 'the verdict of an unreadable remote changed from failed to needs-human',
    find: CHECK,
    replace: `      if (remote.exitCode !== 0)
        return {
          issue: issue.number,
          verdict: 'needs-human',
          reason: \`proved \${head.slice(0, 12)}, but could not read \${ctx.project.remote}/\${coded.branch}: \${remote.stderr.toString().trim()}; log ends: \${logTail(logPath)}\`,
        };
`,
  },
];

function run(filter: string | null): { failed: string[]; code: number | null } {
  const args = ['bun', 'test', TEST, ...(filter ? ['-t', filter] : [])];
  const proc = Bun.spawnSync(args, {
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, NO_COLOR: '1' },
    timeout: 600_000,
  });
  const text = proc.stdout.toString() + proc.stderr.toString();
  const failed = [...new Set(text.split('\n').filter((line) => line.startsWith('(fail)')))].map(
    (line) => line.replace(/ \[[0-9.]+ms\]$/, '').replace(/^\(fail\) /, ''),
  );
  return { failed, code: proc.exitCode };
}

console.log(`file under edit: ${FILE}`);
console.log(`focused run: bun test ${TEST} -t "${FOCUS}"`);
const clean = run(FOCUS);
console.log(`unedited: exit ${clean.code}, ${clean.failed.length} failing`);
let killed = 0;
let survived = 0;
try {
  for (const edit of edits) {
    const count = original.split(edit.find).length - 1;
    if (count !== 1) throw new Error(`${edit.id}: the text to replace occurs ${count} times`);
    writeFileSync(FILE, original.replace(edit.find, edit.replace));
    let result = run(FOCUS);
    let where = 'the focused describe';
    if (result.code === 0) {
      result = run(null);
      where = 'the whole test file';
    }
    const dead = result.code !== 0;
    if (dead) killed += 1;
    else survived += 1;
    console.log(`\n${edit.id}: ${edit.what}`);
    console.log(`  ${dead ? `KILLED by ${where}` : 'SURVIVED the focused describe and the whole test file'}`);
    for (const name of result.failed) console.log(`    fails: ${name}`);
  }
} finally {
  writeFileSync(FILE, original);
}
console.log(`\n${edits.length} edits: ${killed} killed, ${survived} survived`);
