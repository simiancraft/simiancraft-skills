// Probe: resumePull, read from a checkout's loop.ts source, run with the lane rule (keepsOut) and the
// lane judgement (judgeLane) that checkout ships, over lanes real git made in a temporary directory.
// The tracker is not contacted: gh is refused, the pull request head is supplied, and parking and
// redriving are recorded instead of performed. It asserts nothing; it prints what happened per case,
// so the same script run on two checkouts gives two transcripts to compare.
//
// Usage: bun probe.ts <checkout-root>
// Layout: <tmp>/repo is the main checkout; lanes live outside it at <tmp>/lanes/issue-<n>
// (worktreeRoot '../lanes'), as the configuration requires of a real run.
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(process.argv[2] ?? '.');
await import(join(root, 'test/no-real-gh.preload.ts'));
const { topLevelFunction } = await import(join(root, 'test/source-shape.ts'));
const { keepsOut } = await import(join(root, 'skills/fix-github-issue/lib/lane.ts'));
const { judgeLane } = await import(join(root, 'skills/fix-github-issue/lib/resume.ts'));

const run = (cwd: string, ...args: string[]) => {
  const p = Bun.spawnSync(
    ['git', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
    { cwd, stdout: 'pipe', stderr: 'pipe' },
  );
  if (p.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${p.stderr.toString()}`);
  return p.stdout.toString().trim();
};

const loopPath = 'skills/burn-down-github-issues/loop.ts';
const source = await Bun.file(join(root, loopPath)).text();
console.log(`checkout HEAD:        ${run(root, 'rev-parse', 'HEAD')}`);
console.log(`loop.ts blob on disk: ${run(root, 'hash-object', loopPath)}`);
console.log(`resumePull calls keepsOut: ${/keepsOut\(/.test(topLevelFunction(source, 'async function resumePull('))}`);
console.log('');

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'resume-pull-probe-')));
const repo = join(tmp, 'repo');
const lanes = join(tmp, 'lanes');
mkdirSync(lanes);
run(tmp, 'init', '-q', '-b', 'main', repo);
run(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
const prHead = run(repo, 'rev-parse', 'HEAD');
run(repo, 'commit', '-q', '--allow-empty', '-m', 'later');
const other = run(repo, 'rev-parse', 'HEAD');
const lane = (issue: number) => join(lanes, `issue-${issue}`);
const cut = (issue: number, at = prHead) => {
  run(repo, 'worktree', 'add', '-q', '--detach', lane(issue), at);
  return lane(issue);
};
const dirty = (dir: string) => writeFileSync(join(dir, 'unfinished.txt'), 'work\n');
const lock = (dir: string) => run(repo, 'worktree', 'lock', dir);
const tidy = (text: string) =>
  text.replaceAll(tmp, '<tmp>').replaceAll(prHead, '<pr-head>').replaceAll(other, '<other-commit>');

async function resume(issue: number) {
  const seen = { parked: [] as string[], redriven: 0, logs: [] as string[] };
  const log = (message: string) => seen.logs.push(message);
  const ctx = { repoRoot: repo, project: { worktreeRoot: '../lanes', repo: 'o/r' }, log };
  const deps: Record<string, unknown> = {
    ctx,
    resolve,
    MAX_POINTS: 2,
    SEATS: { confirmer: 'confirmer' },
    waitForGo: async () => {},
    claimHolder: () => null,
    keepsOut,
    judgeLane,
    sh: () => JSON.stringify({ headRefOid: prHead }),
    parkForInspection: (_ctx: unknown, _issue: number, reason: string) => seen.parked.push(reason),
    log,
    place: () => {},
    lastObjection: () => null,
    redriveIssue: async () => {
      seen.redriven += 1;
      return { outcome: 'merged' };
    },
    isStopping: () => false,
    RunStopping: class extends Error {},
  };
  const js = new Bun.Transpiler({ loader: 'ts' }).transformSync(
    topLevelFunction(source, 'async function resumePull('),
  );
  const api = new Function(...Object.keys(deps), `${js}\nreturn { resumePull };`)(...Object.values(deps));
  await api.resumePull({
    issue: { number: issue, title: 'probe', labels: [] },
    pull: { number: 100, branch: `fix/probe-${issue}` },
  });
  return seen;
}

const cases: Array<[number, string, () => void]> = [
  [401, 'its own lane, clean, at the pull request head', () => void cut(401)],
  [402, 'its own lane, holding uncommitted work', () => dirty(cut(402))],
  [403, 'holding uncommitted work, under `git worktree lock`', () => {
    dirty(cut(403));
    lock(lane(403));
  }],
  [404, 'clean but off the pull request head, under `git worktree lock`', () => lock(cut(404, other))],
  [405, 'clean at the pull request head, under `git worktree lock`', () => lock(cut(405))],
  [406, "another repository's checkout put at the lane path", () => {
    run(tmp, 'init', '-q', '-b', 'main', lane(406));
    run(lane(406), 'commit', '-q', '--allow-empty', '-m', 'someone else');
  }],
  [407, 'a plain directory at the lane path, no checkout', () => {
    mkdirSync(lane(407));
    writeFileSync(join(lane(407), 'theirs.txt'), 'not a worktree\n');
  }],
  [408, "a link at the lane path to another issue's lane (#402, dirty)", () => symlinkSync(lane(402), lane(408))],
  [409, 'a dangling link at the lane path', () => symlinkSync(join(tmp, 'nowhere'), lane(409))],
  [410, 'directory gone, its registration under `git worktree lock`', () => {
    lock(cut(410));
    rmSync(lane(410), { recursive: true });
  }],
  [411, 'directory gone, its registration left unlocked', () => rmSync(cut(411), { recursive: true })],
  [412, 'nothing at the lane path, nothing registered', () => {}],
];

for (const [issue, what, arrange] of cases) {
  arrange();
  const at = lstatSync(lane(issue), { throwIfNoEntry: false });
  const seen = await resume(issue);
  const outcome =
    seen.parked.length > 0 ? 'PARKED (dead-lettered)' : seen.redriven > 0 ? 'REDRIVEN' : 'LEFT AS IT IS';
  console.log(`#${issue}  ${what}`);
  console.log(`  at the path: ${at ? (at.isSymbolicLink() ? 'link' : 'directory') : 'nothing'}`);
  console.log(`  outcome: ${outcome}`);
  for (const reason of seen.parked) console.log(`  parked with: ${tidy(reason)}`);
  for (const line of seen.logs) console.log(`  log: ${tidy(line)}`);
  console.log('');
}
console.log(`git worktree list, after every case (nothing was removed or unlocked by the probe's subject):`);
console.log(tidy(run(repo, 'worktree', 'list')).replace(/ [0-9a-f]{7,} /g, ' '));
rmSync(tmp, { recursive: true, force: true });
