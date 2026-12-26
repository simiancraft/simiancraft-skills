// disk-walk-probe.ts
// Run from a checkout's root: `bun disk-walk-probe.ts [ignored-file-count]`. Calls the checkout's own
// `keepUncommittedWork` on lanes of throwaway repositories under the system temporary directory and
// prints, per case, whether it returned a ref or threw, the lane's `git status --porcelain` and
// index entries before and after, and how each file on disk reads in the ref. It imports only
// `keepUncommittedWork`, so the same file runs at the commit before the disk walk and at the head.
// Cases: names that are not UTF-8 text (written through `sh` and `printf`), names git may refuse,
// a tracked file replaced by a named pipe, and a lane with many ignored files (timed).
// Paths are printed as <tmp>. Nothing outside the temporary directory is written.
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = process.cwd();
const { keepUncommittedWork } = await import(resolve(root, 'skills/fix-github-issue/lib/lane.ts'));
const many = Number(process.argv[2] ?? 120000);
const tmp = fs.mkdtempSync(join(tmpdir(), 'proof-149-walk-'));
const N = (s: string) => s.split(tmp).join('<tmp>').replace(/\b[0-9a-f]{12}\b/g, '<sha>');
const raw = (cwd: string, ...cmd: string[]) => {
  const p = Bun.spawnSync(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' });
  return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
};
const run = (cwd: string, ...cmd: string[]) => {
  const p = raw(cwd, ...cmd);
  if (p.code !== 0) throw new Error(`${cmd.join(' ')}\n${p.err}`);
  return p.out.trim();
};
const sh = (cwd: string, script: string) => run(cwd, 'sh', '-c', script);
console.log(`# checkout HEAD: ${run(root, 'git', 'rev-parse', 'HEAD')}; lane.ts blob ${run(root, 'git', 'hash-object', 'skills/fix-github-issue/lib/lane.ts')}`);
console.log(`# git ${run(root, 'git', '--version').split(' ')[2]}, bun ${Bun.version}`);

let n = 0;
/** A repository with one commit (a.txt), and a lane of it; `withEntry` adds a submodule entry `sub` with an empty directory. */
const scene = (withEntry: boolean) => {
  n++;
  const repo = join(tmp, `repo-${n}`);
  fs.mkdirSync(repo);
  run(repo, 'git', 'init', '-q', '-b', 'main');
  run(repo, 'git', 'config', 'user.name', 'probe');
  run(repo, 'git', 'config', 'user.email', 'probe@example.invalid');
  fs.writeFileSync(join(repo, 'a.txt'), 'committed\n');
  fs.writeFileSync(join(repo, '.gitignore'), 'node_modules/\n');
  run(repo, 'git', 'add', '.');
  run(repo, 'git', 'commit', '-q', '-m', 'first');
  if (withEntry) {
    run(repo, 'git', 'update-index', '--add', '--cacheinfo', `160000,${run(repo, 'git', 'rev-parse', 'HEAD')},sub`);
    run(repo, 'git', 'commit', '-q', '-m', 'a submodule entry');
  }
  const lane = join(tmp, `wt-${n}`, `issue-${9900 + n}`);
  run(repo, 'git', 'worktree', 'add', '-q', '--detach', lane, 'HEAD');
  if (withEntry) fs.mkdirSync(join(lane, 'sub'), { recursive: true });
  return { repo, lane, issue: 9900 + n };
};
/** Names on disk below the lane as bytes, shown with `ls -b` style escapes by git's own quoting. */
const listing = (lane: string) =>
  sh(lane, "find . -path ./.git -prune -o \\( -type f -o -type l -o -type p \\) -print | LC_ALL=C sort | sed 's#^\\./##' | od -c -An -w200 | tr -s ' ' | head -40")
    .split('\n')
    .map((l) => l.trim())
    .join(' ');
const ask = (title: string, s: { repo: string; lane: string; issue: number }, after?: (ref: string) => void) => {
  console.log(`\n## ${title}`);
  const ctx = { project: { repo: 'o/r' }, repoRoot: s.repo, dryRun: false, log: () => {} };
  const status = () => N(raw(s.lane, 'git', '-c', 'core.quotePath=true', 'status', '--porcelain').out.trim().split('\n').join(' | ')) || '(clean)';
  const index = () => raw(s.lane, 'git', 'ls-files', '--stage', '-v').out;
  const before = { status: status(), index: index() };
  console.log(`status before: ${before.status}`);
  const started = performance.now();
  try {
    const ref = keepUncommittedWork(ctx, s.issue, s.lane);
    console.log(`keepUncommittedWork returned ${N(ref)} in ${Math.round(performance.now() - started)} ms`);
    console.log(`tree of the ref (git ls-tree -r, names quoted by git): ${raw(s.repo, 'git', '-c', 'core.quotePath=true', 'ls-tree', '-r', '--name-only', ref).out.trim().split('\n').slice(0, 12).join(', ')}`);
    after?.(ref);
  } catch (error) {
    console.log(`keepUncommittedWork THREW ${N((error as Error).message.split('\n').slice(-1)[0])} (${Math.round(performance.now() - started)} ms)`);
    console.log(`refs under refs/loop/rescued: ${raw(s.repo, 'git', 'for-each-ref', 'refs/loop/rescued').out.trim().split('\n').filter(Boolean).length}`);
  }
  console.log(`status after: ${status() === before.status ? 'as before' : status()}; index entries and marks: ${index() === before.index ? 'as before' : 'CHANGED'}`);
};
/** Whether `git show <ref>:<name given as bytes through printf>` equals the file on disk. */
const sameBytes = (s: { repo: string; lane: string }, ref: string, printfName: string) => {
  const p = raw(s.lane, 'sh', '-c', `n="$(printf '${printfName}')"; git -C "${s.repo}" show "${ref}:$n" | cmp -s - "$n" && echo same || echo DIFFERENT-OR-ABSENT`);
  return p.out.trim();
};

// 1. An untracked file whose name is not UTF-8 text, at the root.
{
  const s = scene(false);
  sh(s.lane, "printf 'bytes under an odd name\\n' > \"$(printf 'odd\\377.txt')\"");
  ask('1. an untracked file named odd\\377.txt at the root (not UTF-8 text), nothing marked', s, (ref) =>
    console.log(`the file in the ref against the file on disk: ${sameBytes(s, ref, 'odd\\377.txt')}`),
  );
}
// 2. Two untracked files whose names differ only in one byte that is not UTF-8 text (both read as the same text).
{
  const s = scene(false);
  sh(s.lane, "printf 'first\\n' > \"$(printf 'p\\377.txt')\"; printf 'second\\n' > \"$(printf 'p\\376.txt')\"");
  ask('2. two untracked files, p\\377.txt and p\\376.txt, whose names read as the same text', s, (ref) =>
    console.log(`in the ref against disk: p\\377.txt ${sameBytes(s, ref, 'p\\377.txt')}, p\\376.txt ${sameBytes(s, ref, 'p\\376.txt')}`),
  );
}
// 3. The same odd name inside the directory of a submodule entry, beside an untracked file at the root.
{
  const s = scene(true);
  sh(s.lane, "printf 'in the submodule directory\\n' > \"sub/$(printf 'odd\\377.txt')\"; printf 'untracked\\n' > notes.txt");
  ask('3. a file named odd\\377.txt in the directory of a submodule entry, and an untracked file at the root', s);
}
// 4. A committed file named odd\377.txt, and a file of the name odd\376.txt in the submodule directory at the same depth cannot collide (other directory);
//    so: a tracked odd\377.txt at the root AND an untracked odd\376.txt at the root, the tracked one marked skip-worktree and edited.
{
  const s = scene(false);
  sh(s.lane, "printf 'committed\\n' > \"$(printf 'odd\\377.txt')\"; git add . && git commit -q -m odd");
  sh(s.lane, "git update-index --skip-worktree \"$(printf 'odd\\377.txt')\"; printf 'edited under the mark\\n' > \"$(printf 'odd\\377.txt')\"; printf 'untracked\\n' > notes.txt");
  ask('4. a committed odd\\377.txt marked skip-worktree and edited, and an untracked file', s, (ref) =>
    console.log(`the marked file in the ref against the file on disk: ${sameBytes(s, ref, 'odd\\377.txt')}`),
  );
}
// 5. Names git treats specially: a directory named git~1 and a file named .gitmodules that is a link.
{
  const s = scene(false);
  fs.mkdirSync(join(s.lane, 'git~1'));
  fs.writeFileSync(join(s.lane, 'git~1', 'inside.txt'), 'in a directory named git~1\n');
  ask('5. an untracked file in a directory named git~1', s, (ref) =>
    console.log(`git~1/inside.txt in the ref against disk: ${sameBytes(s, ref, 'git~1/inside.txt')}`),
  );
}
{
  const s = scene(false);
  fs.symlinkSync('a.txt', join(s.lane, '.gitmodules'));
  fs.writeFileSync(join(s.lane, 'notes.txt'), 'untracked\n');
  ask('6. an untracked link named .gitmodules, and an untracked file', s);
}
// 7. A tracked file replaced by a named pipe, and an untracked file.
{
  const s = scene(false);
  fs.rmSync(join(s.lane, 'a.txt'));
  run(s.lane, 'mkfifo', 'a.txt');
  fs.writeFileSync(join(s.lane, 'notes.txt'), 'untracked\n');
  ask('7. the tracked a.txt replaced by a named pipe, and an untracked file', s);
}
// 8. Many ignored files: node_modules/ with `many` files in 200 directories, and one untracked file. Three calls.
{
  const s = scene(false);
  const made = performance.now();
  for (let d = 0; d < 200; d++) {
    const dir = join(s.lane, 'node_modules', `pkg-${d}`, 'lib');
    fs.mkdirSync(dir, { recursive: true });
    for (let f = 0; f < many / 200; f++) fs.writeFileSync(join(dir, `module-${f}.js`), '');
  }
  fs.writeFileSync(join(s.lane, 'notes.txt'), 'untracked\n');
  console.log(`\n(${many} ignored files written in ${Math.round(performance.now() - made)} ms; the ignored list git prints for them is ${raw(s.lane, 'git', 'ls-files', '--others', '--ignored', '--exclude-standard', '-z').out.length} bytes)`);
  for (const call of [1, 2, 3]) ask(`8.${call} a lane with ${many} ignored files under node_modules/ and one untracked file, call ${call}`, s);
}
// 9. The directory of a submodule entry replaced by a regular file: the path is in the tree either way, so the bytes are compared.
{
  const s = scene(true);
  fs.rmdirSync(join(s.lane, 'sub'));
  fs.writeFileSync(join(s.lane, 'sub'), 'a file where the submodule directory was\n');
  fs.writeFileSync(join(s.lane, 'notes.txt'), 'untracked\n');
  ask('9. the directory of the submodule entry replaced by a regular file named sub, and an untracked file', s, (ref) => {
    console.log(`sub in the ref: ${raw(s.repo, 'git', 'ls-tree', ref, 'sub').out.trim().split(/\s+/).slice(0, 2).join(' ')}; against the file on disk: ${sameBytes(s, ref, 'sub')}`);
  });
}
// 10. The same directory replaced by a link.
{
  const s = scene(true);
  fs.rmdirSync(join(s.lane, 'sub'));
  fs.symlinkSync('a.txt', join(s.lane, 'sub'));
  fs.writeFileSync(join(s.lane, 'notes.txt'), 'untracked\n');
  ask('10. the directory of the submodule entry replaced by a link named sub (to a.txt), and an untracked file', s, (ref) => {
    console.log(`sub in the ref: ${raw(s.repo, 'git', 'ls-tree', ref, 'sub').out.trim().split(/\s+/).slice(0, 2).join(' ')}; its text in the ref: ${JSON.stringify(raw(s.repo, 'git', 'show', `${ref}:sub`).out)}`);
  });
}
// 11. A marked file whose name is valid UTF-8 and holds the character U+FFFD itself.
{
  const s = scene(false);
  const name = 'real-\uFFFD.txt';
  fs.writeFileSync(join(s.lane, name), 'committed\n');
  run(s.lane, 'git', 'add', '.');
  run(s.lane, 'git', 'commit', '-q', '-m', 'a name with U+FFFD in it');
  run(s.lane, 'git', 'update-index', '--skip-worktree', name);
  fs.writeFileSync(join(s.lane, name), 'edited under the mark\n');
  fs.writeFileSync(join(s.lane, 'notes.txt'), 'untracked\n');
  ask('11. a committed file whose name is valid UTF-8 holding U+FFFD, marked skip-worktree and edited, and an untracked file', s, (ref) =>
    console.log(`the marked file's text in the ref: ${JSON.stringify(raw(s.repo, 'git', 'show', `${ref}:${name}`).out)}`),
  );
}
console.log(`\n# scratch left under ${N(tmp)}`);
console.log(`# real scratch directory name: ${tmp.split('/').pop()}`);
