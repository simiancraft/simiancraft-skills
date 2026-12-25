#!/usr/bin/env bash
# backlink-forms-v2.sh <checkout>
#
# The 23 forms of backlink-forms.sh, unchanged, and forms 24 to 41 added for the fourth proof.
#
# A registration's `gitdir` file (<repository>/.git/worktrees/<name>/gitdir) is a backlink to a
# worktree's `.git`. This script writes one form of it at a time into the registration of a real
# linked worktree (a lane), leaves the lane's own `.git` file as git wrote it, and prints two
# readings side by side:
#
#   git's      `git worktree list --porcelain` from the main checkout (the path it lists, and
#              whether it calls the registration prunable), and whether `git worktree lock <lane>`
#              finds a worktree for the lane's path (unlocked again at once when it does)
#              and what `git worktree prune --dry-run --verbose` says it would remove
#   the driver's   `laneBinding(repoRoot, lane)` from the checkout named, then `dirtyPaths` (status)
#              and `sh(['git', 'update-ref', ...])` (a write) in the lane, with every git process
#              the driver started in the lane counted by a recording `git` first on PATH
#
# The closing tally counts the forms where the two readings part. Each form gets a new temporary
# repository, so nothing carries over. The script's own git calls go to the real git by path and
# are not recorded. It imports `laneBinding` from the checkout, so it runs at any commit that has
# `skills/fix-github-issue/lib/lane-git.ts`. Nothing reaches a network. Needs bash, git, and bun.
set -u
[ $# -ge 1 ] || { echo "usage: backlink-forms-v2.sh <checkout>" >&2; exit 2; }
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

echo "backlink-forms: what git lists, and what the driver binds, for each form of a registration's gitdir file"
echo "checkout commit: $("$REAL_GIT" -C "$CHECKOUT" rev-parse HEAD)"
echo "$("$REAL_GIT" --version); bun $(bun --version)"

cat > "$T/probe.ts" <<'TS'
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

const CHECKOUT = process.argv[2];
const REAL = process.env.REAL_GIT as string;
const RECORD = process.env.GIT_RECORD as string;
const lib = (file: string) => import(join(CHECKOUT, 'skills', 'fix-github-issue', 'lib', file));
const { dirtyPaths } = await lib('lane.ts');
const { sh } = await lib('shell.ts');
const { laneBinding } = await lib('lane-git.ts');

const run = (cwd: string, ...args: string[]) => {
  const out = Bun.spawnSync(
    [REAL, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
    { cwd, stdout: 'pipe', stderr: 'pipe' },
  );
  return {
    code: out.exitCode,
    out: out.stdout.toString().trim(),
    err: out.stderr.toString().trim(),
  };
};
const git = (cwd: string, ...args: string[]) => {
  const got = run(cwd, ...args);
  if (got.code !== 0) throw new Error(`git ${args.join(' ')}: ${got.err}`);
  return got.out;
};

type World = { W: string; repo: string; lane: string; admin: string };
/** What to write into the registration's gitdir file, given the world; may prepare the world first. */
type Form = { id: string; what: string; text: (w: World) => string };

const FORMS: Form[] = [
  { id: '01', what: '<lane>/.git, as git wrote it (control)', text: (w) => `${w.lane}/.git\n` },
  { id: '02', what: '<lane>/other', text: (w) => `${w.lane}/other\n` },
  { id: '03', what: '<lane>/.git/', text: (w) => `${w.lane}/.git/\n` },
  { id: '04', what: '<lane>/.git/.', text: (w) => `${w.lane}/.git/.\n` },
  { id: '05', what: '<lane>/other.git', text: (w) => `${w.lane}/other.git\n` },
  { id: '06', what: '<lane>/.GIT', text: (w) => `${w.lane}/.GIT\n` },
  { id: '07', what: '<lane> (no last part at all)', text: (w) => `${w.lane}\n` },
  { id: '08', what: '<lane>/.git/other', text: (w) => `${w.lane}/.git/other\n` },
  {
    id: '09',
    what: '<lane>/.git followed by spaces and an empty line',
    text: (w) => `${w.lane}/.git  \n\n`,
  },
  { id: '10', what: '<lane>/.git with a carriage return', text: (w) => `${w.lane}/.git\r\n` },
  { id: '11', what: '<lane>/.git after a leading space', text: (w) => ` ${w.lane}/.git\n` },
  { id: '12', what: '<lane>//.git', text: (w) => `${w.lane}//.git\n` },
  { id: '13', what: '<lane>/./.git', text: (w) => `${w.lane}/./.git\n` },
  {
    id: '14',
    what: '<lane>/sub/../.git, where sub is a directory in the lane',
    text: (w) => {
      mkdirSync(join(w.lane, 'sub'));
      return `${w.lane}/sub/../.git\n`;
    },
  },
  {
    id: '15',
    what: '<lane>/sub/../.git, where sub is a link to <W>/elsewhere/deep (nothing at <W>/elsewhere/.git)',
    text: (w) => {
      mkdirSync(join(w.W, 'elsewhere', 'deep'), { recursive: true });
      symlinkSync(join(w.W, 'elsewhere', 'deep'), join(w.lane, 'sub'));
      return `${w.lane}/sub/../.git\n`;
    },
  },
  {
    id: '16',
    what: '<lane>/sub/../.git, where sub is a link to <W>/elsewhere/deep and <W>/elsewhere/.git is a copy of the lane pointer',
    text: (w) => {
      mkdirSync(join(w.W, 'elsewhere', 'deep'), { recursive: true });
      symlinkSync(join(w.W, 'elsewhere', 'deep'), join(w.lane, 'sub'));
      writeFileSync(join(w.W, 'elsewhere', '.git'), readFileSync(join(w.lane, '.git')));
      return `${w.lane}/sub/../.git\n`;
    },
  },
  {
    id: '17',
    what: 'relative to the registration, ending in the lane .git (../../../wt/issue-1/.git)',
    text: () => '../../../wt/issue-1/.git\n',
  },
  {
    id: '18',
    what: 'relative to the registration, ending in other (../../../wt/issue-1/other)',
    text: () => '../../../wt/issue-1/other\n',
  },
  {
    id: '19',
    what: 'relative to the registration, ending in .git/ (../../../wt/issue-1/.git/)',
    text: () => '../../../wt/issue-1/.git/\n',
  },
  {
    id: '20',
    what: '<link to the lane>/.git, where <W>/lane-link is a link to the lane',
    text: (w) => {
      symlinkSync(w.lane, join(w.W, 'lane-link'));
      return `${join(w.W, 'lane-link')}/.git\n`;
    },
  },
  { id: '21', what: 'an empty file', text: () => '' },
  { id: '22', what: 'gitdir: <lane>/.git (the prefix of a pointer file)', text: (w) => `gitdir: ${w.lane}/.git\n` },
  {
    id: '23',
    what: '<lane>/.git on the second line, after a line naming <lane>/other',
    text: (w) => `${w.lane}/other\n${w.lane}/.git\n`,
  },
  {
    id: '24',
    what: '<lane>/sub/../.git, where sub is a link to <W>/elsewhere/deep and <W>/elsewhere/.git is a LINK to <lane>/.git',
    text: (w) => {
      mkdirSync(join(w.W, 'elsewhere', 'deep'), { recursive: true });
      symlinkSync(join(w.W, 'elsewhere', 'deep'), join(w.lane, 'sub'));
      symlinkSync(join(w.lane, '.git'), join(w.W, 'elsewhere', '.git'));
      return `${w.lane}/sub/../.git\n`;
    },
  },
  {
    id: '25',
    what: 'the form 24 link, reached by a path relative to the registration (../../../wt/issue-1/sub/../.git)',
    text: (w) => {
      mkdirSync(join(w.W, 'elsewhere', 'deep'), { recursive: true });
      symlinkSync(join(w.W, 'elsewhere', 'deep'), join(w.lane, 'sub'));
      symlinkSync(join(w.lane, '.git'), join(w.W, 'elsewhere', '.git'));
      return '../../../wt/issue-1/sub/../.git\n';
    },
  },
  {
    id: '26',
    what: '<lane>/sub/../.git, where sub is a link to <W>/elsewhere/deep and <W>/elsewhere/.git is a HARD link to <lane>/.git',
    text: (w) => {
      mkdirSync(join(w.W, 'elsewhere', 'deep'), { recursive: true });
      symlinkSync(join(w.W, 'elsewhere', 'deep'), join(w.lane, 'sub'));
      linkSync(join(w.lane, '.git'), join(w.W, 'elsewhere', '.git'));
      return `${w.lane}/sub/../.git\n`;
    },
  },
  {
    id: '27',
    what: '<lane>/.git and one trailing space, where a link named ".git " beside the pointer leads to .git',
    text: (w) => {
      symlinkSync('.git', join(w.lane, '.git '));
      return `${w.lane}/.git \n`;
    },
  },
  { id: '28', what: '<lane>/.git and a trailing tab', text: (w) => `${w.lane}/.git\t\n` },
  { id: '29', what: '<lane>/.git and a trailing no-break space (U+00A0)', text: (w) => `${w.lane}/.git\u00a0\n` },
  { id: '30', what: '<lane>/.git and mixed line ends (\\n\\r\\n\\n)', text: (w) => `${w.lane}/.git\n\r\n\n` },
  { id: '31', what: '<lane>/.git with no line end', text: (w) => `${w.lane}/.git` },
  { id: '32', what: '<lane>/sub/../.git, where nothing is at <lane>/sub', text: (w) => `${w.lane}/sub/../.git\n` },
  {
    id: '33',
    what: '<lane>/sub/../.git, where sub is a file',
    text: (w) => {
      writeFileSync(join(w.lane, 'sub'), 'x\n');
      return `${w.lane}/sub/../.git\n`;
    },
  },
  { id: '34', what: '<lane>/.git/../.git (.. after the pointer file)', text: (w) => `${w.lane}/.git/../.git\n` },
  { id: '35', what: '<lane>/../issue-1/.git (.. after the lane directory)', text: (w) => `${w.lane}/../issue-1/.git\n` },
  {
    id: '36',
    what: '<lane>/sub/../.git, where sub is a link to <lane>/real, a directory in the lane',
    text: (w) => {
      mkdirSync(join(w.lane, 'real'));
      symlinkSync(join(w.lane, 'real'), join(w.lane, 'sub'));
      return `${w.lane}/sub/../.git\n`;
    },
  },
  {
    id: '37',
    what: '<W>/hop/../issue-1/.git, where <W>/hop is a link to <repo>/wt/other (the text folds elsewhere; the file system reaches the lane)',
    text: (w) => {
      mkdirSync(join(w.repo, 'wt', 'other'));
      symlinkSync(join(w.repo, 'wt', 'other'), join(w.W, 'hop'));
      return `${w.W}/hop/../issue-1/.git\n`;
    },
  },
  {
    id: '38',
    what: '<lane>/self/.git, where <lane>/self is a link to the lane',
    text: (w) => {
      symlinkSync('.', join(w.lane, 'self'));
      return `${w.lane}/self/.git\n`;
    },
  },
  { id: '39', what: '<lane>/.git, a NUL byte, then /../.git', text: (w) => `${w.lane}/.git\u0000/../.git\n` },
  { id: '40', what: '/<lane>/.git (two leading slashes)', text: (w) => `/${w.lane}/.git\n` },
  {
    id: '41',
    what: '<lane>/sub/.git, where sub is a link to the lane ("." as its target) and the text has no ..',
    text: (w) => {
      symlinkSync('.', join(w.lane, 'sub'));
      return `${w.lane}/sub/.git\n`;
    },
  },
];

const ROOT = '/tmp/proof4-296';
mkdirSync(ROOT, { recursive: true });
const tally = { forms: 0, binds: 0, gitLive: 0, both: 0 };
const driverOnly: string[] = [];
const gitOnly: string[] = [];

for (const form of FORMS) {
  const W = realpathSync(mkdtempSync(join(ROOT, 'backlink-')));
  const repo = join(W, 'repo');
  git(W, 'init', '-q', '-b', 'main', repo);
  writeFileSync(join(repo, 'a.txt'), 'one\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'one');
  const base = git(repo, 'rev-parse', 'HEAD');
  const lane = join(repo, 'wt', 'issue-1');
  git(repo, 'worktree', 'add', '-q', '--detach', lane, 'HEAD');
  const admin = join(repo, '.git', 'worktrees', 'issue-1');
  const world = { W, repo, lane, admin };
  const show = (text: string) =>
    text.replaceAll(lane, '<lane>').replaceAll(repo, '<repo>').replaceAll(W, '<W>').replaceAll(base, '<base commit>');
  const logged: string[] = [];
  const ctx = {
    project: { remote: 'origin', baseBranch: 'main', worktreeRoot: 'wt' },
    repoRoot: repo,
    runId: 'this-run',
    dryRun: false,
    log: (line: string) => logged.push(line),
  };

  const text = form.text(world);
  writeFileSync(join(admin, 'gitdir'), text);
  console.log(`\n==== form ${form.id}: ${form.what}`);
  console.log(`  <registration>/gitdir holds: ${JSON.stringify(show(text))}`);

  // git's reading
  const blocks = git(repo, 'worktree', 'list', '--porcelain').split('\n\n');
  const linked = blocks.filter((block) => !block.startsWith(`worktree ${repo}\n`) && block.trim());
  let listedAtLane = false;
  let prunable = false;
  for (const block of linked) {
    const lines = block.split('\n');
    const path = lines[0].replace(/^worktree /, '');
    const why = lines.find((line) => line.startsWith('prunable'));
    if (path === lane) listedAtLane = true;
    if (why) prunable = true;
    console.log(`  git lists: worktree ${show(path)}${why ? `, ${why}` : ', not prunable'}`);
  }
  if (linked.length === 0) console.log('  git lists: no linked worktree');
  const lock = run(repo, 'worktree', 'lock', lane);
  const finds = lock.code === 0;
  if (finds) git(repo, 'worktree', 'unlock', lane);
  console.log(
    `  git worktree lock <lane>: ${finds ? 'exit 0 (a worktree is found for the path; unlocked again)' : `exit ${lock.code}: ${show(lock.err)}`}`,
  );
  const prune = run(repo, 'worktree', 'prune', '--dry-run', '--verbose');
  console.log(
    `  git worktree prune --dry-run --verbose: ${show([prune.out, prune.err].filter(Boolean).join(' | ')) || '(would remove nothing)'}`,
  );
  const gitLive = finds && !prunable;
  console.log(
    `  git's reading: the listed path is the lane, as text: ${listedAtLane ? 'yes' : 'no'}; a worktree is found for the lane's path: ${finds ? 'yes' : 'no'}; prunable: ${prunable ? 'yes' : 'no'}`,
  );

  // the driver's reading
  const mark = readFileSync(RECORD, 'utf8').length;
  const attempt = (label: string, call: () => unknown) => {
    let line: string;
    let threw = false;
    try {
      line = `returned ${JSON.stringify(call())}`;
    } catch (error) {
      threw = true;
      line = `THREW ${String((error as Error).message).split('\n').map((p) => p.trim()).filter(Boolean).join(' | ')}`;
    }
    console.log(`  ${label}: ${show(line)}`);
    return threw;
  };
  const refused = attempt('laneBinding(repo, lane)', () => {
    const binding = laneBinding(repo, lane);
    return binding && {
      worktree: binding.worktree,
      gitDirIsTheRegistration: binding.gitDir === admin,
      commonDirIsTheRepository: binding.commonDir === join(repo, '.git'),
    };
  });
  attempt('status: dirtyPaths(lane)', () => dirtyPaths(ctx, lane));
  attempt('write: sh git update-ref refs/probe/written <base commit>', () =>
    sh(ctx, ['git', 'update-ref', 'refs/probe/written', base], lane, 1),
  );
  const ref = run(repo, 'rev-parse', '--verify', '-q', 'refs/probe/written');
  console.log(`  refs/probe/written exists in the repository afterwards: ${ref.code === 0 ? 'yes' : 'no'}`);
  const calls = readFileSync(RECORD, 'utf8')
    .slice(mark)
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split('\t'))
    .filter(([comm, cwd]) => comm === 'bun' && (cwd === lane || cwd.startsWith(`${lane}/`)));
  const all = calls.filter(([, , a, b, c]) => a && b && c).length;
  console.log(
    `  git processes the driver started in the lane: ${calls.length} (all three variables set: ${all}; otherwise: ${calls.length - all})`,
  );

  const binds = !refused;
  tally.forms++;
  if (binds) tally.binds++;
  if (gitLive) tally.gitLive++;
  if (binds && gitLive) tally.both++;
  if (binds && !gitLive) driverOnly.push(form.id);
  if (!binds && gitLive) gitOnly.push(form.id);
  console.log(
    `  => git: ${gitLive ? 'a worktree at the lane, not prunable' : 'no live worktree at the lane'}; the driver: ${binds ? 'binds' : 'refuses'}${binds === gitLive ? '' : '   <-- the two readings part'}`,
  );
  if (!existsSync(lane)) console.log('  (the lane directory is gone)');
}

console.log('\n==== tally');
console.log(`forms: ${tally.forms}`);
console.log(`the driver binds: ${tally.binds}`);
console.log(`git finds a worktree for the lane's path and does not call it prunable: ${tally.gitLive}`);
console.log(`both: ${tally.both}`);
console.log(`the driver binds where git has no live worktree at the lane: ${driverOnly.length}${driverOnly.length ? ` (forms ${driverOnly.join(', ')})` : ''}`);
console.log(`the driver refuses where git has one: ${gitOnly.length}${gitOnly.length ? ` (forms ${gitOnly.join(', ')})` : ''}`);
TS

PATH="$T/bin:$PATH" bun "$T/probe.ts" "$CHECKOUT"
rc=$?
echo
echo "probe exit status: $rc"
