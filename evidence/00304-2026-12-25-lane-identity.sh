#!/usr/bin/env bash
# lane-identity.sh <checkout>
#
# How the driver decides what a directory at a registered lane path is, for the three rules that
# ask: reuse (`worktreeFor`), cleanup (`removeLane`), and the release of a branch another lane of
# the issue holds (`releaseBranch`). The checkout's own functions run against real linked worktrees
# in a temporary world, and for each step the script prints what came back, what the driver logged,
# which commands of an armed second repository ran, and every git process the driver started with
# the directory as its working directory, split by whether GIT_DIR, GIT_COMMON_DIR, and
# GIT_WORK_TREE were all set. The count comes from a recording `git` first on PATH (parent process
# `bun`); the script's own git calls go to the real git by path and are not recorded.
#
# Two worlds: lanes inside the main checkout (`wt`), and lanes outside it (`../lanes`).
# Reuse and cleanup scenes, one lane each:
#   A  a lane as the driver cut it (control)
#   B  a clone of the second repository standing at the lane's path
#   C  another worktree of this repository moved into the lane's path
#   D  the lane's .git naming the common directory
#   E  a plain directory: the lane's .git removed
#   F  the lane's .git replaced by a symbolic link to a copy of the pointer kept elsewhere
#   G  a bare repository initialized at the lane's path, its .git removed
#   H  the lane's .git naming another lane's registration
#   I  the registration's HEAD file removed
#   J  the registration moved away and a symbolic link left in its place
#   K  the lane's .git written relative (gitdir: ../../.git/worktrees/<name> or its like)
#   L  the lane's directory removed, the registration left
# Release scenes, a holder `issue-<n>-before` on the branch:
#   R1 the holder as git left it (control)     R2 the holder's directory removed
#   R3 the holder's .git naming the second repository, which stands on the same branch name
#   R4 a clone of the second repository, on the same branch name, standing at the holder's path
#   R5 the holder's registration's commondir naming the second repository
#
# It imports nothing the change adds, so it runs unchanged before the change and after it. Nothing
# reaches a network. Needs bash, git, and bun.
set -u
[ $# -ge 1 ] || { echo "usage: lane-identity.sh <checkout>" >&2; exit 2; }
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

echo "lane-identity: reuse, cleanup, and branch release at a registered lane path, and the git the driver runs there"
echo "checkout commit: $("$REAL_GIT" -C "$CHECKOUT" rev-parse HEAD)"
echo "$("$REAL_GIT" --version); bun $(bun --version)"

cat > "$T/probe.ts" <<'TS'
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, resolve } from 'node:path';

const CHECKOUT = process.argv[2];
const REAL = process.env.REAL_GIT as string;
const RECORD = process.env.GIT_RECORD as string;
const lib = (file: string) => import(join(CHECKOUT, 'skills', 'fix-github-issue', 'lib', file));
const { releaseBranch, removeLane, worktreeFor } = await lib('lane.ts');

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

const ROOT = '/tmp/proof3-296';
mkdirSync(ROOT, { recursive: true });
const totals = { bound: 0, unbound: 0 };

function world(title: string, worktreeRoot: string) {
  const W = realpathSync(mkdtempSync(join(ROOT, 'identity-')));
  const repo = join(W, 'repo');
  const remote = join(W, 'origin.git');
  git(W, 'init', '-q', '--bare', '-b', 'main', remote);
  git(W, 'clone', '-q', remote, repo);
  writeFileSync(join(repo, 'a.txt'), 'one\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'one');
  git(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  git(repo, 'fetch', '-q', 'origin');
  const lanes = resolve(repo, worktreeRoot);
  const names: [string, string][] = [
    [join(repo, '.git'), "<repo>/.git"],
    [lanes, '<lanes>'],
    [repo, '<repo>'],
    [W, '<W>'],
  ];
  const show = (text: string) => {
    let out = text;
    for (const [value, name] of [...names].sort((a, b) => b[0].length - a[0].length))
      out = out.replaceAll(value, name);
    return out.replace(/\b[0-9a-f]{40}\b/g, '<commit>');
  };
  const logged: string[] = [];
  const ctx = {
    project: { remote: 'origin', baseBranch: 'main', worktreeRoot },
    repoRoot: repo,
    runId: 'this-run',
    dryRun: false,
    log: (line: string) => logged.push(line),
  };
  const admin = (name: string) => join(repo, '.git', 'worktrees', name);
  console.log(`\n######## world: ${title} (worktreeRoot: ${worktreeRoot})`);

  // The second repository: same history, a commit of its own, and commands that leave a mark.
  const other = join(W, 'other');
  const marker = join(W, 'other.ran');
  git(W, 'clone', '-q', repo, other);
  writeFileSync(join(other, 'theirs.txt'), 'the other repository\n');
  git(other, 'add', '.');
  git(other, 'commit', '-q', '-m', 'theirs');
  const bin = join(W, 'other-bin');
  mkdirSync(bin);
  const script = (file: string, key: string) => {
    writeFileSync(file, `#!/bin/sh\necho '${key}' >> '${marker}'\n`);
    chmodSync(file, 0o755);
  };
  script(join(bin, 'fsmonitor'), 'core.fsmonitor');
  for (const hook of ['reference-transaction', 'post-checkout', 'post-index-change'])
    script(join(bin, hook), `hook:${hook}`);
  const arm = (dir: string) => {
    git(dir, 'config', 'core.fsmonitor', join(bin, 'fsmonitor'));
    git(dir, 'config', 'core.hooksPath', bin);
  };
  arm(other);
  names.unshift([join(other, '.git'), "<the other repository's .git>"]);

  /** One driver call: what it returned or threw, what it logged, what ran, and its git in `dir`. */
  function attempt(label: string, dir: string, call: () => unknown) {
    logged.length = 0;
    if (existsSync(marker)) rmSync(marker);
    const mark = readFileSync(RECORD, 'utf8').length;
    let line: string;
    try {
      line = `returned ${JSON.stringify(call())}`;
    } catch (error) {
      line = `THREW ${String((error as Error).message).split('\n').map((p) => p.trim()).filter(Boolean).join(' | ')}`;
    }
    console.log(`  ${label}`);
    console.log(`      ${show(line)}`);
    for (const said of logged) console.log(`      driver log: ${show(said.trim())}`);
    const ran = existsSync(marker)
      ? [...new Set(readFileSync(marker, 'utf8').trim().split('\n'))].sort().join(', ')
      : '(none)';
    const calls = readFileSync(RECORD, 'utf8')
      .slice(mark)
      .split('\n')
      .filter(Boolean)
      .map((row) => row.split('\t'))
      .filter(([comm, cwd]) => comm === 'bun' && (cwd === dir || cwd.startsWith(`${dir}/`)));
    const bound = calls.filter(([, , a, b, c]) => a && b && c);
    const unbound = calls.filter(([, , a, b, c]) => !(a && b && c));
    totals.bound += bound.length;
    totals.unbound += unbound.length;
    console.log(
      `      git the driver ran in the directory: ${calls.length} (all three variables set: ${bound.length}; otherwise: ${unbound.length}${unbound.length ? `: ${unbound.map((row) => `git ${row[5].split(' ').slice(0, 2).join(' ')}`).join(', ')}` : ''}); commands of the other repository that ran: ${ran}`,
    );
  }

  /** A reuse and cleanup scene: cut a lane, change it, then ask the two rules. */
  function scene(letter: string, title2: string, n: number, change: (dir: string, name: string) => void) {
    console.log(`\n==== ${letter}: ${title2}`);
    const dir = worktreeFor(ctx, n);
    const name = `issue-${n}`;
    change(dir, name);
    attempt(`reuse: worktreeFor(${n})`, dir, () => worktreeFor(ctx, n));
    attempt(`cleanup: removeLane(${n}, lane)`, dir, () => removeLane(ctx, n, dir));
    console.log(
      `      afterwards: the directory exists: ${existsSync(dir)}; its registration exists: ${existsSync(admin(name))}`,
    );
  }

  scene('A', 'a lane as the driver cut it (control)', 11, () => {});
  scene('B', "a clone of the second repository standing at the lane's path", 12, (dir) => {
    rmSync(dir, { recursive: true, force: true });
    git(W, 'clone', '-q', other, dir);
    arm(dir);
  });
  scene('C', "another worktree of this repository moved into the lane's path", 13, (dir) => {
    const from = join(lanes, 'elsewhere-13');
    git(repo, 'worktree', 'add', '-q', '--detach', from, 'origin/main');
    rmSync(dir, { recursive: true, force: true });
    renameSync(from, dir);
  });
  scene('D', "the lane's .git naming the common directory", 14, (dir) => {
    writeFileSync(join(dir, '.git'), `gitdir: ${join(repo, '.git')}\n`);
  });
  scene('E', "a plain directory: the lane's .git removed", 15, (dir) => {
    rmSync(join(dir, '.git'));
  });
  scene('F', "the lane's .git replaced by a symbolic link to a copy of the pointer kept elsewhere", 16, (dir) => {
    const kept = join(W, `kept-pointer-${title.length}`);
    cpSync(join(dir, '.git'), kept);
    rmSync(join(dir, '.git'));
    symlinkSync(kept, join(dir, '.git'));
  });
  scene('G', "a bare repository initialized at the lane's path, its .git removed", 17, (dir) => {
    rmSync(join(dir, '.git'));
    git(dir, 'init', '-q', '--bare', '.');
  });
  scene('H', "the lane's .git naming another lane's registration", 18, (dir) => {
    const second = join(lanes, 'issue-180');
    git(repo, 'worktree', 'add', '-q', '--detach', second, 'origin/main');
    writeFileSync(join(dir, '.git'), `gitdir: ${admin('issue-180')}\n`);
  });
  scene('I', "the registration's HEAD file removed", 19, (_dir, name) => {
    rmSync(join(admin(name), 'HEAD'));
  });
  scene('J', 'the registration moved away and a symbolic link left in its place', 20, (_dir, name) => {
    const away = join(W, `moved-registration-${title.length}`);
    renameSync(admin(name), away);
    symlinkSync(away, admin(name));
  });
  scene('K', "the lane's .git written relative to the lane", 21, (dir, name) => {
    writeFileSync(join(dir, '.git'), `gitdir: ${relative(dir, admin(name))}\n`);
  });
  scene('L', "the lane's directory removed, the registration left", 22, (dir) => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** A release scene: a holder of the branch beside the issue's lane path. */
  function release(letter: string, title2: string, n: number, change: (held: string, name: string, branch: string) => void) {
    console.log(`\n==== ${letter}: ${title2}`);
    const here = join(lanes, `issue-${n}`);
    const held = join(lanes, `issue-${n}-before`);
    const branch = `fix/held-${n}`;
    git(repo, 'worktree', 'add', '-q', '--detach', held, 'origin/main');
    git(held, 'switch', '-q', '-c', branch);
    change(held, `issue-${n}-before`, branch);
    attempt(`release: releaseBranch(${n}, ${branch}, <lanes>/issue-${n})`, held, () =>
      releaseBranch(ctx, n, branch, here),
    );
    const head = existsSync(held) ? run(held, 'symbolic-ref', '-q', 'HEAD') : null;
    console.log(
      `      afterwards: the holder exists: ${existsSync(held)}; its registration exists: ${existsSync(admin(`issue-${n}-before`))}; git, left to itself there, names HEAD as: ${head === null ? '(no directory)' : head.code === 0 ? head.out : '(detached, or no answer)'}`,
    );
    const theirs = run(other, 'symbolic-ref', '-q', 'HEAD');
    console.log(`      the other repository's HEAD: ${theirs.code === 0 ? theirs.out : '(detached)'}`);
  }

  release('R1', 'the holder as git left it (control)', 31, () => {});
  release('R2', "the holder's directory removed", 32, (held) => {
    rmSync(held, { recursive: true, force: true });
  });
  release('R3', "the holder's .git naming the second repository, which stands on the same branch name", 33, (held, _name, branch) => {
    git(other, 'switch', '-q', '-C', branch);
    writeFileSync(join(held, '.git'), `gitdir: ${join(other, '.git')}\n`);
  });
  release('R4', "a clone of the second repository, on the same branch name, standing at the holder's path", 34, (held, _name, branch) => {
    rmSync(held, { recursive: true, force: true });
    git(W, 'clone', '-q', other, held);
    arm(held);
    git(held, 'switch', '-q', '-C', branch);
  });
  release('R5', "the holder's registration's commondir naming the second repository", 35, (_held, name, branch) => {
    git(other, 'switch', '-q', '-C', branch);
    writeFileSync(join(admin(name), 'commondir'), `${join(other, '.git')}\n`);
  });
}

world('lanes inside the main checkout', 'wt');
world('lanes outside the main checkout', '../lanes');

console.log('\n==== tally over both worlds');
console.log(`git the driver ran in a lane or holder directory with all three variables set: ${totals.bound}`);
console.log(`git the driver ran there otherwise: ${totals.unbound}`);
TS

PATH="$T/bin:$PATH" bun "$T/probe.ts" "$CHECKOUT"
rc=$?
echo
echo "probe exit status: $rc"
