#!/usr/bin/env bash
# backlink-link-form.sh <checkout>
#
# Eight registrations of a real lane, cut by the checkout's own `worktreeFor`: one as git wrote it,
# four that the stored backlink-forms.sh showed the driver binding at e3b6feb (forms 09, 11, 15,
# and 16), and three more (forms 24 and 25 of backlink-forms-v2.sh, and 24 again with the link
# kept out of status), where the registration's
# `gitdir` text is `<lane>/sub/../.git`, `sub` is a link out of the lane, and the `.git` it leads
# to is a LINK to the lane's own `.git` file (form 16 has a copy of that file there).
#
# For each it prints
#   git's reading     `git worktree list --porcelain`, `git worktree lock <lane>` (unlocked again at
#                     once when it succeeds), `git worktree prune --dry-run --verbose`, and, where
#                     git lists the worktree somewhere else, `git worktree lock <that place>` and
#                     what `git -C <that place> rev-parse --show-toplevel --git-dir` answers
#   the driver's      `laneRefusal(repo, lane)`, then reuse (`worktreeFor`) and cleanup
#                     (`removeLane`), with every git process the driver started in the lane counted
#                     by a recording `git` first on PATH
#
# Each scene gets a new temporary repository with a bare remote. The script's own git calls go to
# the real git by path and are not recorded. Nothing reaches a network. Needs bash, git, and bun.
set -u
[ $# -ge 1 ] || { echo "usage: backlink-link-form.sh <checkout>" >&2; exit 2; }
CHECKOUT=$(cd "$1" && pwd -P)
export REAL_GIT
REAL_GIT=$(command -v git)
T=$(mktemp -d)
export GIT_RECORD="$T/calls.tsv"
: > "$GIT_RECORD"
mkdir "$T/bin"
cat > "$T/bin/git" <<RECORDER
#!/usr/bin/env bash
args="\$*"
printf '%s\t%s\t%s\t%s\t%s\t%s\n' "\$(ps -o comm= -p \$PPID)" "\$(pwd -P)" "\${GIT_DIR-}" "\${GIT_COMMON_DIR-}" "\${GIT_WORK_TREE-}" "\${args//[\$'\t\n']/ }" >> "\$GIT_RECORD"
exec "$REAL_GIT" "\$@"
RECORDER
chmod +x "$T/bin/git"

echo "backlink-link-form: git's reading and the driver's, with reuse and cleanup, for eight registrations of a lane"
echo "checkout commit: $("$REAL_GIT" -C "$CHECKOUT" rev-parse HEAD)"
echo "$("$REAL_GIT" --version); bun $(bun --version)"

cat > "$T/probe.ts" <<'TS'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, relative } from 'node:path';

const CHECKOUT = process.argv[2];
const REAL = process.env.REAL_GIT as string;
const RECORD = process.env.GIT_RECORD as string;
const lib = (file: string) => import(join(CHECKOUT, 'skills', 'fix-github-issue', 'lib', file));
const { removeLane, worktreeFor } = await lib('lane.ts');
const { laneRefusal } = await lib('lane-git.ts');

const run = (cwd: string, ...args: string[]) => {
  const out = Bun.spawnSync(
    [REAL, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
    { cwd, stdout: 'pipe', stderr: 'pipe' },
  );
  return { code: out.exitCode, out: out.stdout.toString().trim(), err: out.stderr.toString().trim() };
};
const git = (cwd: string, ...args: string[]) => {
  const got = run(cwd, ...args);
  if (got.code !== 0) throw new Error(`git ${args.join(' ')}: ${got.err}`);
  return got.out;
};

type World = { W: string; repo: string; lane: string; admin: string };
type Scene = { id: string; what: string; text: (w: World) => string | null };
const out = (w: World, how: 'copy' | 'link' | 'nothing') => {
  mkdirSync(join(w.W, 'elsewhere', 'deep'), { recursive: true });
  symlinkSync(join(w.W, 'elsewhere', 'deep'), join(w.lane, 'sub'));
  if (how === 'copy') writeFileSync(join(w.W, 'elsewhere', '.git'), readFileSync(join(w.lane, '.git')));
  if (how === 'link') symlinkSync(join(w.lane, '.git'), join(w.W, 'elsewhere', '.git'));
};
const SCENES: Scene[] = [
  { id: '01', what: 'as git wrote it (control)', text: () => null },
  { id: '09', what: '<lane>/.git followed by spaces and an empty line', text: (w) => `${w.lane}/.git  \n\n` },
  { id: '11', what: '<lane>/.git after a leading space', text: (w) => ` ${w.lane}/.git\n` },
  {
    id: '15',
    what: '<lane>/sub/../.git, where sub is a link to <W>/elsewhere/deep (nothing at <W>/elsewhere/.git)',
    text: (w) => (out(w, 'nothing'), `${w.lane}/sub/../.git\n`),
  },
  {
    id: '16',
    what: '<lane>/sub/../.git, where sub is a link to <W>/elsewhere/deep and <W>/elsewhere/.git is a copy of the lane pointer',
    text: (w) => (out(w, 'copy'), `${w.lane}/sub/../.git\n`),
  },
  {
    id: '24',
    what: '<lane>/sub/../.git, where sub is a link to <W>/elsewhere/deep and <W>/elsewhere/.git is a LINK to <lane>/.git',
    text: (w) => (out(w, 'link'), `${w.lane}/sub/../.git\n`),
  },
  {
    id: '24x',
    what: 'form 24, with sub named in <repo>/.git/info/exclude so that status in the lane is clean',
    text: (w) => {
      out(w, 'link');
      writeFileSync(join(w.repo, '.git', 'info', 'exclude'), 'sub\n');
      return `${w.lane}/sub/../.git\n`;
    },
  },
  {
    id: '25',
    what: 'the form 24 link, reached by a path relative to the registration',
    text: (w) => (out(w, 'link'), `${relative(w.admin, w.lane)}/sub/../.git\n`),
  },
];

const ROOT = '/tmp/proof4-296';
mkdirSync(ROOT, { recursive: true });
const N = 7;
const summary: string[] = [];
for (const scene of SCENES) {
  const W = realpathSync(mkdtempSync(join(ROOT, 'linkform-')));
  const repo = join(W, 'repo');
  const remote = join(W, 'origin.git');
  git(W, 'init', '-q', '--bare', '-b', 'main', remote);
  git(W, 'clone', '-q', remote, repo);
  writeFileSync(join(repo, 'a.txt'), 'one\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'one');
  git(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  git(repo, 'fetch', '-q', 'origin');
  const logged: string[] = [];
  const ctx = {
    project: { remote: 'origin', baseBranch: 'main', worktreeRoot: '../lanes' },
    repoRoot: repo,
    runId: 'this-run',
    dryRun: false,
    log: (line: string) => logged.push(line),
  };
  const lane = worktreeFor(ctx, N);
  const admin = join(repo, '.git', 'worktrees', `issue-${N}`);
  const show = (text: string) =>
    text
      .replaceAll(lane, '<lane>')
      .replaceAll(join(repo, '.git'), '<repo>/.git')
      .replaceAll(repo, '<repo>')
      .replaceAll(W, '<W>')
      .replace(/\b[0-9a-f]{40}\b/g, '<commit>');
  console.log(`\n==== form ${scene.id}: ${scene.what}`);
  const text = scene.text({ W, repo, lane, admin });
  if (text !== null) writeFileSync(join(admin, 'gitdir'), text);
  console.log(`  <registration>/gitdir holds: ${JSON.stringify(show(readFileSync(join(admin, 'gitdir'), 'utf8')))}`);

  // git's reading
  const blocks = git(repo, 'worktree', 'list', '--porcelain').split('\n\n');
  const linked = blocks.filter((block) => !block.startsWith(`worktree ${repo}\n`) && block.trim());
  let prunable = false;
  let listed = '';
  for (const block of linked) {
    const lines = block.split('\n');
    listed = lines[0].replace(/^worktree /, '');
    const why = lines.find((line) => line.startsWith('prunable'));
    if (why) prunable = true;
    console.log(`  git lists: worktree ${show(listed)}${why ? `, ${why}` : ', not prunable'}`);
  }
  const lock = run(repo, 'worktree', 'lock', lane);
  const finds = lock.code === 0;
  if (finds) git(repo, 'worktree', 'unlock', lane);
  console.log(`  git worktree lock <lane>: ${finds ? 'exit 0 (unlocked again)' : `exit ${lock.code}: ${show(lock.err)}`}`);
  const prune = run(repo, 'worktree', 'prune', '--dry-run', '--verbose');
  console.log(
    `  git worktree prune --dry-run --verbose: ${show([prune.out, prune.err].filter(Boolean).join(' | ')) || '(would remove nothing)'}`,
  );
  if (listed && listed !== lane && existsSync(listed)) {
    // .native: Bun's plain realpathSync folds `..` as text and would answer the lane here.
    const place = realpathSync.native(listed);
    const there = run(repo, 'worktree', 'lock', place);
    if (there.code === 0) git(repo, 'worktree', 'unlock', place);
    console.log(`  git worktree lock ${show(place)}: ${there.code === 0 ? 'exit 0 (git finds this registration there; unlocked again)' : `exit ${there.code}: ${show(there.err)}`}`);
    const top = run(place, 'rev-parse', '--show-toplevel', '--git-dir');
    console.log(`  git -C ${show(place)} rev-parse --show-toplevel --git-dir: ${top.code === 0 ? show(top.out.split('\n').join(' ; ')) : `exit ${top.code}: ${show(top.err)}`}`);
  }
  const gitLive = finds && !prunable;

  // the driver's reading
  const attempt = (label: string, call: () => unknown) => {
    logged.length = 0;
    const mark = readFileSync(RECORD, 'utf8').length;
    let line: string;
    let threw = false;
    try {
      line = `returned ${JSON.stringify(call())}`;
    } catch (error) {
      threw = true;
      line = `THREW ${String((error as Error).message).split('\n').map((p) => p.trim()).filter(Boolean).join(' | ')}`;
    }
    console.log(`  ${label}: ${show(line)}`);
    for (const said of logged) console.log(`      driver log: ${show(said.trim())}`);
    const calls = readFileSync(RECORD, 'utf8')
      .slice(mark)
      .split('\n')
      .filter(Boolean)
      .map((row) => row.split('\t'))
      .filter(([comm, cwd]) => comm === 'bun' && (cwd === lane || cwd.startsWith(`${lane}/`)));
    const all = calls.filter(([, , a, b, c]) => a && b && c).length;
    console.log(`      git the driver ran in the lane: ${calls.length} (all three variables set: ${all}; otherwise: ${calls.length - all})`);
    return threw;
  };
  const refusal = laneRefusal(repo, lane);
  console.log(`  laneRefusal(repo, lane): ${refusal === null ? 'null (the driver would bind it)' : show(JSON.stringify(refusal))}`);
  const reuseThrew = attempt(`reuse: worktreeFor(${N})`, () => worktreeFor(ctx, N));
  const cleanupThrew = attempt(`cleanup: removeLane(${N}, lane)`, () => removeLane(ctx, N, lane));
  console.log(`      afterwards: the lane directory exists: ${existsSync(lane)}; its registration exists: ${existsSync(admin)}`);
  const binds = refusal === null;
  const line = `form ${scene.id}: git ${gitLive ? 'holds a live worktree at the lane' : 'holds no live worktree at the lane'}; the driver ${binds ? 'binds' : 'refuses'}; reuse ${reuseThrew ? 'refused' : 'returned'}; cleanup ${cleanupThrew ? 'threw' : 'returned'}, lane ${existsSync(lane) ? 'kept' : 'removed'}${binds === gitLive ? '' : '   <-- the two readings part'}`;
  console.log(`  => ${line}`);
  summary.push(line);
}
console.log('\n==== summary');
for (const line of summary) console.log(line);
TS

PATH="$T/bin:$PATH" bun "$T/probe.ts" "$CHECKOUT"
rc=$?
echo
echo "probe exit status: $rc"
