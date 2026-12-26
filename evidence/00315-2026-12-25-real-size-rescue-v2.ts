// real-size-rescue-v2.ts (v2 adds two marked files to the work and runs both documented recovery commands)
// Run from a checkout's root: `bun real-size-rescue-v2.ts`. Calls the checkout's own
// `keepUncommittedWork` on a lane of a throwaway clone of this repository (made under the system
// temporary directory, with dependencies installed in the lane so thousands of ignored files sit
// beside the work), and prints: every git command the rescue starts, the lane's index file before
// and after (SHA-256, inode, size, modification time), the ref it wrote, and what the documented
// recovery gives back. Paths are printed as <clone> and <index>. Nothing outside the clone is written.
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = process.cwd();
const { keepUncommittedWork } = await import(resolve(root, 'skills/fix-github-issue/lib/lane.ts'));
const run = (cwd: string, ...cmd: string[]) => {
  const p = Bun.spawnSync(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (p.exitCode !== 0) throw new Error(`${cmd.join(' ')}\n${p.stderr.toString()}`);
  return p.stdout.toString().trim();
};
const head = run(root, 'git', 'rev-parse', 'HEAD');
const tmp = fs.mkdtempSync(join(tmpdir(), 'proof-149-real-'));
const clone = join(tmp, 'repo');
run(tmp, 'git', 'clone', '-q', '--no-checkout', root, clone);
run(clone, 'git', 'checkout', '-q', '--detach', head);
const lane = join(tmp, 'wt', 'issue-9999');
run(clone, 'git', 'worktree', 'add', '-q', '--detach', lane, head);
run(lane, 'bun', 'install', '--frozen-lockfile');

// The work: a staged edit then another edit; a staged new file then deleted; an untracked file in a
// new directory; a deleted tracked file; an executable bit.
const readme = join(lane, 'README.md');
fs.appendFileSync(readme, '\nreal-size: the staged text\n');
run(lane, 'git', 'add', 'README.md');
fs.appendFileSync(readme, 'real-size: the work tree text\n');
fs.writeFileSync(join(lane, 'only-staged.txt'), 'real-size: staged, then deleted\n');
run(lane, 'git', 'add', 'only-staged.txt');
fs.rmSync(join(lane, 'only-staged.txt'));
fs.mkdirSync(join(lane, 'scratch/deep'), { recursive: true });
fs.writeFileSync(join(lane, 'scratch/deep/notes.txt'), 'real-size: untracked\n');
fs.rmSync(join(lane, 'LICENSE'));
fs.chmodSync(join(lane, 'package.json'), 0o755);
// v2: an edit under skip-worktree and an edit under assume-unchanged, which `git status` does not report.
run(lane, 'git', 'update-index', '--skip-worktree', 'biome.jsonc');
run(lane, 'git', 'update-index', '--assume-unchanged', 'tsconfig.json');
fs.appendFileSync(join(lane, 'biome.jsonc'), '\n// real-size: edited under skip-worktree\n');
fs.appendFileSync(join(lane, 'tsconfig.json'), '\n// real-size: edited under assume-unchanged\n');
const marks = () => run(lane, 'git', 'ls-files', '-v').split('\n').filter((l) => /^[Sa-z]/.test(l)).join(', ');

const N = (s: string) => s.split(tmp).join('<clone>').split(head).join('<head>');
const count = (dir: string): number =>
  fs.readdirSync(dir, { withFileTypes: true }).reduce((n, e) => {
    if (e.name === '.git') return n;
    return n + (e.isDirectory() ? count(join(dir, e.name)) : 1);
  }, 0);
const index = run(lane, 'git', 'rev-parse', '--path-format=absolute', '--git-path', 'index');
const indexFacts = () => {
  const st = fs.statSync(index);
  return `sha256 ${createHash('sha256').update(fs.readFileSync(index)).digest('hex').slice(0, 16)}, inode ${st.ino}, ${st.size} bytes, modified ${st.mtimeMs}`;
};
const status = () => run(lane, 'git', 'status', '--porcelain');
const stage = () => createHash('sha256').update(run(lane, 'git', 'ls-files', '--stage')).digest('hex').slice(0, 16);

console.log(`# checkout HEAD: ${head}; lane.ts blob ${run(root, 'git', 'hash-object', 'skills/fix-github-issue/lib/lane.ts')}`);
console.log(`# git ${run(root, 'git', '--version').split(' ')[2]}, bun ${Bun.version}`);
console.log(`lane: ${run(lane, 'git', 'ls-files').split('\n').length} tracked file(s); ${count(lane)} file(s) on disk, ${count(join(lane, 'node_modules'))} of them under node_modules (ignored)`);
const statusBefore = status();
const marksBefore = marks();
console.log(`marks before: ${marksBefore}`);
const stageBefore = stage();
console.log(`status before:\n${statusBefore.split('\n').map((l) => `    ${l}`).join('\n')}`);
const before = indexFacts();
console.log(`index file before: ${before}`);

const commands: string[] = [];
const original = Bun.spawnSync;
// biome-ignore lint/suspicious/noExplicitAny: a recorder around the spawn the rescue uses
(Bun as any).spawnSync = (args: string[], opts: any) => {
  commands.push(
    N(args.join(' '))
      .split(index)
      .join('<index>')
      .replace(/rescue-[A-Za-z0-9]{6}/g, 'rescue-<random>')
      .replace(/\b[0-9a-f]{40}\b/g, '<object>'),
  );
  return original(args, opts);
};
const ctx = { project: { repo: 'o/r' }, repoRoot: clone, dryRun: false, log: () => {} };
for (const call of [1, 2]) {
  commands.length = 0;
  const t0 = performance.now();
  let ref = '';
  let threw = '';
  try {
    ref = keepUncommittedWork(ctx, 9999, lane);
  } catch (error) {
    threw = (error as Error).message.split('\n').slice(-1)[0];
  }
  const ms = Math.round(performance.now() - t0);
  console.log(`\ncall ${call}: ${threw ? `THREW ${threw}` : `returned ${ref.replace(/[0-9a-f]{12}$/, '<sha>')}`} (${ms < 2000 ? 'under 2 s' : `${ms} ms`}); it started ${commands.length} command(s):`);
  for (const c of commands) console.log(`    ${c}`);
  if (call === 1 && ref) (globalThis as { firstRef?: string }).firstRef = ref;
  else if (ref) console.log(`    the same ref as call 1: ${ref === (globalThis as { firstRef?: string }).firstRef}`);
}
(Bun as { spawnSync: typeof original }).spawnSync = original;
const after = indexFacts();
console.log(`\nindex file after:  ${after}`);
console.log(`index file unchanged (bytes, inode, size, and time): ${before === after}`);
console.log(`git ls-files --stage unchanged: ${stage() === stageBefore}; git status --porcelain unchanged: ${status() === statusBefore}; marks unchanged: ${marks() === marksBefore}`);
const gitDir = run(lane, 'git', 'rev-parse', '--absolute-git-dir');
console.log(`names holding "rescue" in the lane's git directory: ${fs.readdirSync(gitDir).filter((n) => /rescue/.test(n)).length}`);

const refs = run(clone, 'git', 'for-each-ref', '--format=%(refname)', 'refs/loop/rescued/').split('\n').filter(Boolean);
console.log(`\nrescue refs: ${refs.length}`);
for (const ref of refs) {
  const parents = run(clone, 'git', 'rev-list', '--parents', '-n', '1', ref).split(' ').slice(1);
  console.log(`  parents: ${parents.length}; first is the lane's HEAD: ${parents[0] === head}${parents[1] ? `; second parent's parent is the lane's HEAD: ${run(clone, 'git', 'rev-parse', `${parents[1]}^`) === head}` : ''}`);
  const names = run(clone, 'git', 'ls-tree', '-r', '--name-only', ref).split('\n');
  console.log(`  tree: ${names.length} file(s); under node_modules: ${names.filter((n) => n.startsWith('node_modules/')).length}; scratch/deep/notes.txt: ${names.includes('scratch/deep/notes.txt')}; LICENSE: ${names.includes('LICENSE')}; only-staged.txt: ${names.includes('only-staged.txt')}`);
  if (parents[1]) {
    const staged = run(clone, 'git', 'ls-tree', '-r', '--name-only', parents[1]).split('\n');
    console.log(`  second parent's tree: ${staged.length} file(s); only-staged.txt: ${staged.includes('only-staged.txt')}; LICENSE: ${staged.includes('LICENSE')}`);
    console.log(`  git show <ref>^2:only-staged.txt -> ${JSON.stringify(run(clone, 'git', 'show', `${ref}^2:only-staged.txt`))}`);
    console.log(`  last line of <ref>^2:README.md -> ${JSON.stringify(run(clone, 'git', 'show', `${ref}^2:README.md`).split('\n').at(-1))}`);
  }
  console.log(`  last line of <ref>:README.md -> ${JSON.stringify(run(clone, 'git', 'show', `${ref}:README.md`).split('\n').at(-1))}`);
  for (const f of ['biome.jsonc', 'tsconfig.json'])
    console.log(`  <ref>:${f} equals the lane's file byte for byte: ${Buffer.compare(Bun.spawnSync(['git', 'show', `${ref}:${f}`], { cwd: clone }).stdout, fs.readFileSync(join(lane, f))) === 0}; last line -> ${JSON.stringify(run(clone, 'git', 'show', `${ref}:${f}`).split('\n').at(-1))}`);
  const back = join(tmp, 'wt', 'recovered');
  run(clone, 'git', 'worktree', 'add', '-q', '--detach', back, `${ref}^1`);
  const apply = Bun.spawnSync(['git', 'stash', 'apply', '--index', ref], { cwd: back, stdout: 'pipe', stderr: 'pipe' });
  const first = run(back, 'git', 'status', '--porcelain');
  const second = Bun.spawnSync(['git', 'read-tree', `${ref}^2`], { cwd: back, stdout: 'pipe', stderr: 'pipe' });
  const got = run(back, 'git', 'status', '--porcelain');
  console.log(`  recovery (a checkout of <ref>^1, then git stash apply --index <ref>, then git read-tree <ref>^2): exits ${apply.exitCode} and ${second.exitCode}${apply.exitCode ? ` (${apply.stderr.toString().trim().split('\n')[0].replace(/'refs[^']*'/, '<ref>')})` : ''}; the second command changed the status: ${first !== got}; git status --porcelain equals the lane's: ${got === statusBefore}`);
  if (got !== statusBefore) {
    const was = new Set(statusBefore.split('\n'));
    console.log(`    lines the recovered checkout reports that the lane did not: ${got.split('\n').filter((l) => !was.has(l)).map((l) => JSON.stringify(l)).join(', ') || 'none'}`);
    const now = new Set(got.split('\n'));
    console.log(`    lines the lane reported that the recovered checkout does not: ${statusBefore.split('\n').filter((l) => !now.has(l)).map((l) => JSON.stringify(l)).join(', ') || 'none'}`);
  }
  const differing = run(clone, 'git', 'ls-tree', '-r', '--name-only', ref).split('\n').filter((n) => {
    const a = join(lane, n);
    const b = join(back, n);
    const ea = fs.existsSync(a);
    const eb = fs.existsSync(b);
    return ea !== eb || (ea && Buffer.compare(fs.readFileSync(a), fs.readFileSync(b)) !== 0);
  });
  console.log(`    files of the ref's tree that differ between the lane and the recovered checkout: ${differing.length}${differing.length ? ` (${differing.join(', ')})` : ''}`);
  run(clone, 'git', 'worktree', 'remove', '--force', back);
}
run(clone, 'git', 'worktree', 'remove', '--force', lane);
console.log(`\n# the lane and the recovery checkout were removed; the clone stays under the temporary directory`);
