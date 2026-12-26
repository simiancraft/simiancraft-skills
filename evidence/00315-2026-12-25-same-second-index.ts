// same-second-index.ts
// Run from a checkout's root: `bun same-second-index.ts [trials]`. Calls the checkout's own
// `keepUncommittedWork` on a lane of a throwaway repository under the system temporary directory.
// In each trial a file is written, staged, and edited to other text of the same length, all inside
// one second; 1.1 s then pass; then, by arrangement:
//   direct       nothing reads the lane before the rescue
//   status       `git status --porcelain` runs in the lane first (what a loop start does)
//   no-lock      `git --no-optional-locks status --porcelain` runs in the lane first (a status that
//                may not rewrite the index)
// and the rescue is asked for. Printed per trial: whether the rescue's commit holds the edit, and
// whether its second parent holds the staged text. Nothing outside the temporary directory is written.
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = process.cwd();
const { keepUncommittedWork } = await import(resolve(root, 'skills/fix-github-issue/lib/lane.ts'));
const trials = Number(process.argv[2] ?? 6);
const run = (cwd: string, ...cmd: string[]) => {
  const p = Bun.spawnSync(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (p.exitCode !== 0) throw new Error(`${cmd.join(' ')}\n${p.stderr.toString()}`);
  return p.stdout.toString();
};
const STAGED = 'AAAA the staged text\n';
const EDITED = 'BBBB the edited text\n';
if (STAGED.length !== EDITED.length) throw new Error('the two texts must have one length');

console.log(`# checkout HEAD: ${run(root, 'git', 'rev-parse', 'HEAD').trim()}; lane.ts blob ${run(root, 'git', 'hash-object', 'skills/fix-github-issue/lib/lane.ts').trim()}`);
console.log(`# git ${run(root, 'git', '--version').trim().split(' ')[2]}, bun ${Bun.version}; ${trials} trial(s) an arrangement`);

const tmp = fs.mkdtempSync(join(tmpdir(), 'proof-149-second-'));
const repo = join(tmp, 'repo');
fs.mkdirSync(repo);
run(repo, 'git', 'init', '-q', '-b', 'main');
run(repo, 'git', 'config', 'user.name', 't');
run(repo, 'git', 'config', 'user.email', 't@t');
fs.writeFileSync(join(repo, 'a.txt'), 'as committed, some text\n');
run(repo, 'git', 'add', '.');
run(repo, 'git', 'commit', '-q', '-m', 'one file');
const ctx = { project: { repo: 'o/r' }, repoRoot: repo, dryRun: false, log: () => {} };

let issue = 9100;
const tally = new Map<string, { held: number; lost: number; threw: number }>();
for (const arrangement of ['direct', 'status', 'no-lock'] as const) {
  tally.set(arrangement, { held: 0, lost: 0, threw: 0 });
  for (let trial = 1; trial <= trials; trial++) {
    issue++;
    const lane = join(tmp, 'wt', `issue-${issue}`);
    run(repo, 'git', 'worktree', 'add', '-q', '--detach', lane, 'main');
    const index = run(lane, 'git', 'rev-parse', '--path-format=absolute', '--git-path', 'index').trim();
    let sameSecond = false;
    let tries = 0;
    while (!sameSecond && tries < 40) {
      tries++;
      while (Date.now() % 1000 > 150) Bun.sleepSync(5);
      fs.writeFileSync(join(lane, 'a.txt'), STAGED);
      run(lane, 'git', 'add', 'a.txt');
      fs.writeFileSync(join(lane, 'a.txt'), EDITED);
      sameSecond =
        Math.floor(fs.statSync(index).mtimeMs / 1000) === Math.floor(fs.statSync(join(lane, 'a.txt')).mtimeMs / 1000);
    }
    Bun.sleepSync(1100);
    let read = 'nothing';
    if (arrangement === 'status') read = JSON.stringify(run(lane, 'git', 'status', '--porcelain').trimEnd());
    if (arrangement === 'no-lock')
      read = JSON.stringify(run(lane, 'git', '--no-optional-locks', 'status', '--porcelain').trimEnd());
    const indexBefore = fs.statSync(index).mtimeMs;
    let line: string;
    const t = tally.get(arrangement) as { held: number; lost: number; threw: number };
    try {
      const ref = keepUncommittedWork(ctx, issue, lane);
      const disk = run(repo, 'git', 'show', `${ref}:a.txt`);
      const staged = run(repo, 'git', 'show', `${ref}^2:a.txt`);
      if (disk === EDITED) t.held++;
      else t.lost++;
      line = `the rescue's commit holds ${disk === EDITED ? 'the edit' : disk === STAGED ? 'THE STAGED TEXT, NOT THE EDIT' : 'other text'}; its second parent holds ${staged === STAGED ? 'the staged text' : 'other text'}`;
    } catch (error) {
      t.threw++;
      line = `THREW ${(error as Error).message.split('\n').slice(-1)[0].split(tmp).join('<tmp>')}`;
    }
    console.log(
      `${arrangement} trial ${trial}: staged and edited in one second: ${sameSecond ? 'yes' : 'NO'} (${tries} tr${tries === 1 ? 'y' : 'ies'}); read before the rescue: ${read}; ${line}; the lane's index file time unchanged by the rescue: ${fs.statSync(index).mtimeMs === indexBefore}; the lane still holds the edit: ${fs.readFileSync(join(lane, 'a.txt'), 'utf8') === EDITED}`,
    );
    run(repo, 'git', 'worktree', 'remove', '--force', lane);
  }
}
console.log('');
for (const [arrangement, t] of tally)
  console.log(`${arrangement}: the edit held in ${t.held} of ${trials}, not held in ${t.lost}, threw in ${t.threw}`);
console.log('# the lanes were removed; the repository stays under the temporary directory');
