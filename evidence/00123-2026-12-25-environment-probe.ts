// Calls the checkout's own readSkillCommit from a new process per row, with git variables in that
// process's environment naming a second repository, and prints what it answers for a directory
// outside git and for a tracked directory.
//
//   bun 00123-2026-12-25-environment-probe.ts     (from the root of a checkout that has the helper)
//
// The script imports nothing but the helper, so it runs unchanged at any commit that has it. The
// fixtures are built under the system temporary directory, outside every repository. Local paths
// and the two fixture commits print by name, so the output of two commits can be compared line by
// line. The probe's own bookkeeping calls /usr/bin/git with a cleaned environment.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const checkout = process.cwd();
const helper = join(checkout, 'skills/fix-github-issue/lib/skill-commit.ts');
const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
const real = (cwd: string, ...args: string[]) => {
  const run = Bun.spawnSync(
    ['/usr/bin/git', '-c', 'user.name=p', '-c', 'user.email=p@p', '-c', 'commit.gpgsign=false', ...args],
    { cwd, env: clean, stdout: 'pipe', stderr: 'pipe' },
  );
  if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
};

const scratch = mkdtempSync(join(tmpdir(), 'environment-probe-'));
const repo = join(scratch, 'repo');
real(scratch, 'init', '-q', '-b', 'main', repo);
const skill = join(repo, 'skills/example');
mkdirSync(skill, { recursive: true });
writeFileSync(join(skill, 'SKILL.md'), 'tracked\n');
real(repo, 'add', '.');
real(repo, 'commit', '-q', '-m', 'repo');
const repoHead = real(repo, 'rev-parse', 'HEAD');
const other = join(scratch, 'other');
real(scratch, 'init', '-q', '-b', 'main', other);
writeFileSync(join(other, 'SKILL.md'), 'another repository\n');
real(other, 'add', '.');
real(other, 'commit', '-q', '-m', 'other');
const otherHead = real(other, 'rev-parse', 'HEAD');
const outside = join(scratch, 'outside');
mkdirSync(outside);
const otherGit = join(other, '.git');

const names: [string, string][] = [
  [repoHead, '<repo HEAD>'],
  [otherHead, '<other HEAD>'],
  [other, '<other>'],
  [repo, '<repo>'],
  [scratch, '<scratch>'],
  [checkout, '<checkout>'],
];
const mask = (text: string) => names.reduce((t, [path, name]) => t.split(path).join(name), text);

type Asked = { record: unknown; changed: string[] };
/** One new process: optional run-time assignments, the call, then which variables of its own environment changed. */
function ask(directory: string, env: Record<string, string>, atRunTime: Record<string, string> = {}): Asked {
  const code = `
    const { readSkillCommit } = await import(${JSON.stringify(helper)});
    Object.assign(process.env, ${JSON.stringify(atRunTime)});
    const before = JSON.stringify(Object.entries(process.env).sort());
    const record = readSkillCommit(${JSON.stringify(directory)});
    const after = Object.fromEntries(Object.entries(process.env));
    const changed = Object.entries(JSON.parse(before)).filter(([, [k, v]]) => after[k] !== v).map(([, [k]]) => k);
    for (const k of Object.keys(after)) if (!JSON.parse(before).some(([b]) => b === k)) changed.push(k);
    console.log(JSON.stringify({ record, changed }));`;
  const run = Bun.spawnSync([process.execPath, '--eval', code], {
    cwd: checkout,
    env: { ...clean, ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (run.exitCode !== 0) return { record: `<the process failed: ${run.stderr.toString().trim().split('\n')[0]}>`, changed: [] };
  return JSON.parse(run.stdout.toString()) as Asked;
}

const own = JSON.stringify({ root: repo, commit: repoHead });
let n = 0;
let wrongOutside = 0;
let wrongTracked = 0;
let touched = 0;
function row(label: string, env: Record<string, string>, atRunTime: Record<string, string> = {}, trackedExpected = own) {
  n += 1;
  const o = ask(outside, env, atRunTime);
  const t = ask(skill, env, atRunTime);
  const og = JSON.stringify(o.record);
  const tg = JSON.stringify(t.record);
  if (og !== 'null') wrongOutside += 1;
  if (tg !== trackedExpected) wrongTracked += 1;
  if (o.changed.length + t.changed.length > 0) touched += 1;
  console.log(`row ${String(n).padStart(2, '0')}: ${label}`);
  for (const [k, v] of Object.entries(env)) console.log(`  at start:      ${k}=${mask(v)}`);
  for (const [k, v] of Object.entries(atRunTime)) console.log(`  at run time:   ${k}=${mask(v)}`);
  console.log(`  outside git:   ${mask(og)}  ${og === 'null' ? 'AS ASKED' : 'NOT AS ASKED (null is asked)'}`);
  console.log(`  tracked:       ${mask(tg)}  ${tg === trackedExpected ? 'AS ASKED' : `NOT AS ASKED (${mask(trackedExpected)} is asked)`}`);
  console.log(`  the process's own environment after the two calls: ${o.changed.length + t.changed.length === 0 ? 'unchanged' : `CHANGED ${[...o.changed, ...t.changed].join(', ')}`}`);
}

console.log(`checkout HEAD ${real(checkout, 'rev-parse', 'HEAD')}`);
console.log('outside git is <scratch>/outside; tracked is <repo>/skills/example, whose own record is {"root":"<repo>","commit":"<repo HEAD>"}; <other> is a second repository with one commit, <other HEAD>');
console.log('');
console.log('-- no variable, and the three the committed case sets');
row('no git variable', {});
row('GIT_DIR alone', { GIT_DIR: otherGit });
row('GIT_DIR, GIT_WORK_TREE, and GIT_INDEX_FILE', { GIT_DIR: otherGit, GIT_WORK_TREE: other, GIT_INDEX_FILE: join(otherGit, 'index') });
console.log('');
console.log('-- each of the thirteen names the head removes, alone');
row('GIT_ALTERNATE_OBJECT_DIRECTORIES', { GIT_ALTERNATE_OBJECT_DIRECTORIES: join(otherGit, 'objects') });
row('GIT_CONFIG', { GIT_CONFIG: join(otherGit, 'config') });
row('GIT_OBJECT_DIRECTORY', { GIT_OBJECT_DIRECTORY: join(otherGit, 'objects') });
row('GIT_DIR', { GIT_DIR: otherGit });
row('GIT_WORK_TREE', { GIT_WORK_TREE: other });
row('GIT_IMPLICIT_WORK_TREE', { GIT_IMPLICIT_WORK_TREE: '0' });
row('GIT_GRAFT_FILE', { GIT_GRAFT_FILE: join(otherGit, 'info/grafts') });
row('GIT_INDEX_FILE', { GIT_INDEX_FILE: join(otherGit, 'index') });
row('GIT_NO_REPLACE_OBJECTS', { GIT_NO_REPLACE_OBJECTS: '1' });
row('GIT_REPLACE_REF_BASE', { GIT_REPLACE_REF_BASE: 'refs/elsewhere/' });
row('GIT_PREFIX', { GIT_PREFIX: 'elsewhere/' });
row('GIT_SHALLOW_FILE', { GIT_SHALLOW_FILE: join(otherGit, 'shallow') });
row('GIT_COMMON_DIR', { GIT_COMMON_DIR: otherGit });
console.log('');
console.log('-- variables the head leaves in place');
row('GIT_CONFIG_COUNT carrying core.worktree', { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.worktree', GIT_CONFIG_VALUE_0: other });
row('GIT_CONFIG_PARAMETERS carrying core.worktree', { GIT_CONFIG_PARAMETERS: `'core.worktree=${other}'` });
row('GIT_CONFIG_COUNT carrying core.bare', { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.bare', GIT_CONFIG_VALUE_0: 'true' });
row('GIT_CONFIG_COUNT carrying a harmless key', { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.abbrev', GIT_CONFIG_VALUE_0: '7' });
row('GIT_CEILING_DIRECTORIES naming the tracked directory\'s parent, so discovery cannot climb to <repo>', { GIT_CEILING_DIRECTORIES: dirname(skill) }, {}, 'null');
console.log('');
console.log('-- assigned at run time, after the process started (the last row, like the ceiling row above, asks for null from the tracked directory: that is git\'s answer when it sees the ceiling)');
row('GIT_DIR assigned at run time', {}, { GIT_DIR: otherGit });
row('GIT_CEILING_DIRECTORIES assigned at run time, naming the tracked directory\'s parent', {}, { GIT_CEILING_DIRECTORIES: dirname(skill) }, 'null');
console.log('');
console.log(`${n} rows: outside git answered something other than null in ${wrongOutside}; the tracked directory answered something other than what the row asks in ${wrongTracked}; the process's own environment changed in ${touched}`);
console.log(`scratch left at ${mask(scratch)} (a temporary directory)`);
