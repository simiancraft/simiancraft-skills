#!/usr/bin/env bash
# tampered-spawns.sh <checkout>
#
# Four scenes about the git processes the driver starts in a lane without its `sh`: the `ls-remote`
# of the coder stage and of the prover stage, `merge-base --is-ancestor` in `placeWork`, and `diff`
# (piped into `patch-id`) in the net-change comparison of `catchUp`. In each scene the checkout's
# own function runs against real linked worktrees, and the lane's `.git` pointer is replaced with
# one naming another repository just before the process in question: after the driver's preceding
# git call in the lane has returned.
#
#   1. runCode    the pointer is replaced after the driver's `rev-parse HEAD` that follows the coder turn
#   2. runProve   the same, after the `rev-parse HEAD` that follows the prover turn
#   3. placeWork  after the `rev-parse origin/main` of its base fetch, before `merge-base`
#   4. catchUp    after the `rev-parse HEAD` that precedes the first net-change `diff`
#   5. what the driver records for the issue when a stage throws the refusal (`recordThrow`)
#
# The replacement is made by a `git` first on PATH: for a call whose parent process is `bun` (the
# driver) in the lane, once the scene is armed, it logs the call and how many of GIT_DIR,
# GIT_COMMON_DIR, and GIT_WORK_TREE it carried; when the call is the scene's trigger it runs the
# real git, hands back its output and status, and then rewrites the pointer. Every other call goes
# to the real git unchanged.
#
# The other repository is a clone of the same remote. Its configuration names three commands, each
# of which appends its own name to a marker file when git runs it: `remote.origin.uploadpack` (run
# by `ls-remote`), `diff.external` (run by `diff`), and `core.fsmonitor` (run by `status`). It also
# holds a replace ref that makes its `merge-base --is-ancestor <announced commit> <base>` answer yes,
# where this repository answers no. A `gh` first on PATH answers every call with an empty list and
# logs it, so part 5 reads no tracker but the in-memory one.
#
# The script imports nothing the change adds, so it runs unchanged at a commit before the change
# and at one after it. The world is temporary; nothing reaches GitHub and no model runs. Needs bash,
# git, and bun on PATH.
set -u
[ $# -ge 1 ] || { echo "usage: tampered-spawns.sh <checkout>" >&2; exit 2; }
CHECKOUT=$(cd "$1" && pwd -P)
REAL_GIT=$(command -v git)
g() { "$REAL_GIT" -c user.name=t -c user.email=t@t -c commit.gpgsign=false "$@"; }

echo "tampered-spawns: the driver's own git processes in a lane whose .git pointer is replaced just before them"
echo "checkout commit: $("$REAL_GIT" -C "$CHECKOUT" rev-parse HEAD)"
echo "$("$REAL_GIT" --version); bun $(bun --version)"

W=$(mktemp -d)
g init -q --bare -b main "$W/origin.git"
g clone -q "$W/origin.git" "$W/repo" 2>/dev/null
echo one > "$W/repo/a.txt"
g -C "$W/repo" add .
g -C "$W/repo" commit -q -m one
g -C "$W/repo" push -q origin HEAD:refs/heads/main
mkdir -p "$W/bin" "$W/other-bin" "$W/answers1" "$W/answers2"
for key in remote.origin.uploadpack diff.external core.fsmonitor; do
  printf "#!/bin/sh\necho '%s' >> '%s'\n" "$key" "$W/other.ran" > "$W/other-bin/$key"
  chmod +x "$W/other-bin/$key"
done

cat > "$W/bin/git" <<SWAPPER
#!/usr/bin/env bash
if [ "\$(ps -o comm= -p \$PPID)" = bun ] && [ -f "\$SWAP_W/lane" ] && [ "\$(pwd -P)" = "\$(cat "\$SWAP_W/lane")" ] && [ -f "\$SWAP_W/logging" ]; then
  n=\$(( (\${GIT_DIR:+1}+0) + (\${GIT_COMMON_DIR:+1}+0) + (\${GIT_WORK_TREE:+1}+0) ))
  echo "driver, in the lane: git \$* (of GIT_DIR, GIT_COMMON_DIR, GIT_WORK_TREE: \$n set)" >> "\$SWAP_W/events"
  if [ -f "\$SWAP_W/armed" ] && [ "\$*" = "\$(cat "\$SWAP_W/trigger")" ]; then
    "$REAL_GIT" "\$@"; status=\$?
    rm "\$SWAP_W/armed"
    printf 'gitdir: %s\n' "\$SWAP_W/other/.git" > "\$(cat "\$SWAP_W/lane")/.git"
    echo "   that call returned status \$status; the lane's .git pointer is replaced now" >> "\$SWAP_W/events"
    exit \$status
  fi
fi
exec "$REAL_GIT" "\$@"
SWAPPER
chmod +x "$W/bin/git"
printf '#!/usr/bin/env bash\necho "gh $*" >> "$SWAP_W/gh.calls"\necho "[]"\n' > "$W/bin/gh"
chmod +x "$W/bin/gh"

# The seats: a coder that commits and pushes, and a prover that reports the head. Each arms the
# scene when the environment asks for it, as its last act.
for n in 1 2; do
  echo '{}' > "$W/answers$n/verdict.json"
  cat > "$W/answers$n/verdict.coder.json" <<EOF
{"issue":$n,"verdict":"coded","reason":"made the change","branch":"fix/trace-$n","sha":"SHA","gated":"SHA","handoff":"change.txt now exists","touches":["code"]}
EOF
  cat > "$W/answers$n/verdict.coder.sh" <<EOF
set -e
git switch -q -c fix/trace-$n
echo change > change-$n.txt
git add change-$n.txt
git -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -q -m 'fix: change'
git push -q origin HEAD
sed -i "s/SHA/\$(git rev-parse HEAD)/g" "\${LOOP_RESULT_DIR:-.}/loop-code.json"
[ "\${ARM_ON:-}" = coder ] && touch "\$SWAP_W/armed" "\$SWAP_W/logging"
true
EOF
  cat > "$W/answers$n/verdict.prover.json" <<EOF
{"issue":$n,"verdict":"proved","reason":"the change holds","pr":70,"sha":"SHA"}
EOF
  cat > "$W/answers$n/verdict.prover.sh" <<'EOF'
set -e
sed -i "s/SHA/$(git rev-parse HEAD)/g" "${LOOP_RESULT_DIR:-.}/loop-proof.json"
[ "${ARM_ON:-}" = prover ] && touch "$SWAP_W/armed" "$SWAP_W/logging"
true
EOF
done

cat > "$W/scenes.ts" <<'EOF'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const SKILLS = process.env.SKILLS ?? '';
const W = process.env.SWAP_W ?? '';
const REAL_GIT = process.env.REAL_GIT ?? '';
const lib = (path: string) => import(join(SKILLS, path));
const { FakeTracker, fakeIssue } = await lib('carve-github-issue/lib/fake-tracker.ts');
const { runCode } = await lib('code-github-issue/lib/code.ts');
const { runProve } = await lib('prove-github-issue/lib/prove.ts');
const { createContext } = await lib('fix-github-issue/lib/context.ts');
const { worktreeFor } = await lib('fix-github-issue/lib/lane.ts');
const { catchUp, placeWork, recordThrow } = await lib('fix-github-issue/lib/pipeline.ts');
const { codedComment } = await lib('fix-github-issue/lib/work-markers.ts');

const repo = join(W, 'repo');
const other = join(W, 'other');
const commits = new Map<string, string>();
const show = (text: string) => {
  let out = text.replaceAll(W, '<work>');
  for (const [sha, name] of commits) out = out.replaceAll(sha, name).replaceAll(sha.slice(0, 12), name);
  return out.replace(/[0-9a-f]{40}/g, '<commit>').replace(/-\d{13}\.log/g, '-<time>.log');
};
/** The real git, by path, so that the script's own bookkeeping is not logged as the driver's. */
const git = (cwd: string, ...args: string[]) => {
  const run = Bun.spawnSync([REAL_GIT, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (run.exitCode !== 0) throw new Error(`setup: git ${args.join(' ')} in ${cwd}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
};
/** Brings the other repository level with the remote, without running the command its own configuration names. */
const refresh = () => git(other, 'fetch', '-q', '--upload-pack', 'git-upload-pack', 'origin', '+refs/heads/*:refs/remotes/origin/*');
const BOT = 'loop-bot';
const context = (io: unknown, answers: string) =>
  createContext({
    project: {
      name: 'Trace',
      repo: 'o/trace',
      remote: 'origin',
      baseBranch: 'main',
      evidenceBranch: 'evidence',
      checkCommand: 'true',
      installCommand: 'true',
      conventionDocs: [],
      sizingScale: 'fib',
      sharedServices: [],
      portBase: 9000,
      portSpan: 10,
      pathAliases: [],
      sourceExtensions: ['.ts'],
      alwaysInvalidates: [],
      touchPaths: { migration: [], ci: [] },
      worktreeRoot: '../lanes',
    },
    knobs: { autoMerge: 'never', maxReviewRounds: 3, checksTimeoutMinutes: 1, smokeTimeoutMinutes: 1 },
    seats: {
      worker: { engine: 'fixture', model: join(W, answers, 'verdict.json') },
      reviewer: { engine: 'fixture', model: join(W, answers, 'verdict.json') },
    },
    repoRoot: repo,
    invokeRoot: repo,
    promptsDirs: [join(SKILLS, 'fix-github-issue', 'prompts')],
    dryRun: false,
    botLogin: BOT,
    io,
    log: (line: string) => console.log(`    driver| ${show(line)}`),
    step: () => {},
  });
const issue = (number: number) => ({ number, title: 'trace', labels: [], body: '', createdAt: '2026-09-01T00:00:00Z' });

/** Arms the swapper for a lane and a trigger; `now` arms it at once, otherwise a seat does. */
function scene(lane: string, trigger: string, now: boolean) {
  for (const file of ['armed', 'logging', 'events', 'other.ran']) rmSync(join(W, file), { force: true });
  writeFileSync(join(W, 'lane'), lane);
  writeFileSync(join(W, 'trigger'), trigger);
  if (now) {
    writeFileSync(join(W, 'armed'), '');
    writeFileSync(join(W, 'logging'), '');
  }
}
/** Prints what the scene left: the driver's calls in the lane, and the other repository's commands. */
function after(lane: string, registration: string) {
  rmSync(join(W, 'logging'), { force: true });
  const events = existsSync(join(W, 'events')) ? readFileSync(join(W, 'events'), 'utf8').trimEnd().split('\n') : [];
  console.log("  the driver's git calls in the lane from the arming on, in order:");
  for (const line of events.length ? events : ['(none)']) console.log(`     ${show(line)}`);
  const ran = existsSync(join(W, 'other.ran')) ? [...new Set(readFileSync(join(W, 'other.ran'), 'utf8').trim().split('\n'))].sort().join(', ') : '(none)';
  console.log(`  commands of the other repository that ran: ${ran}`);
  console.log(`  the pointer was replaced: ${readFileSync(join(lane, '.git'), 'utf8').trim() === `gitdir: ${join(other, '.git')}` ? 'yes' : 'NO (the trigger was never reached)'}`);
  writeFileSync(join(lane, '.git'), `gitdir: ${registration}\n`);
}
const outcome = async (label: string, act: () => unknown, print: (value: any) => string) => {
  try {
    console.log(`  ${label} returned: ${show(print(await act()))}`);
    return null;
  } catch (error) {
    console.log(`  ${label} THREW ${show(String((error as Error).message).split('\n').join(' | '))}`);
    return error as Error;
  }
};
const admin = (lane: string) => join(repo, '.git', 'worktrees', lane.split('/').pop() ?? '');

// The other repository: a clone of the remote, armed. It is brought level with the remote before
// each scene that needs the remote's newer commits in it.
git(W, 'clone', '-q', join(W, 'origin.git'), other);
for (const key of ['remote.origin.uploadpack', 'diff.external', 'core.fsmonitor']) git(other, 'config', key, join(W, 'other-bin', key));

// ---- scene 1: runCode
console.log('\n##### 1. runCode: the pointer replaced before the ls-remote of the coder stage');
{
  const io = new FakeTracker(BOT, [fakeIssue(1)]);
  const lane = worktreeFor(context(io, 'answers1'), 1);
  scene(lane, 'rev-parse HEAD', false);
  process.env.ARM_ON = 'coder';
  await outcome('runCode', () => runCode(context(io, 'answers1'), issue(1), lane, 3, { kind: 'first' }), (c) => `verdict=${c.verdict}; reason: ${String(c.reason ?? '').split('\n')[0].slice(0, 300)}`);
  delete process.env.ARM_ON;
  after(lane, admin(lane));
}


// ---- scene 2: runProve
console.log('\n##### 2. runProve: the pointer replaced before the ls-remote of the prover stage');
{
  const io = new FakeTracker(BOT, [fakeIssue(2)]);
  const lane = worktreeFor(context(io, 'answers2'), 2);
  const coded = await runCode(context(io, 'answers2'), issue(2), lane, 3, { kind: 'first' });
  console.log(`  (the coder turn before it, untouched: runCode returned ${coded.verdict})`);
  commits.set(coded.sha, '<the coded commit>');
  scene(lane, 'rev-parse HEAD', false);
  process.env.ARM_ON = 'prover';
  await outcome('runProve', () => runProve(context(io, 'answers2'), issue(2), lane, { branch: coded.branch, gated: coded.sha }, { kind: 'handoff', text: coded.handoff }), (p) => `verdict=${p.verdict}; reason: ${String(p.reason ?? '').split('; log ends')[0].slice(0, 300)}`);
  delete process.env.ARM_ON;
  after(lane, admin(lane));
}

// ---- scene 3: placeWork
console.log('\n##### 3. placeWork: the pointer replaced before merge-base --is-ancestor <announced commit> <base>');
{
  const announced = git(join(W, 'origin.git'), 'rev-parse', 'refs/heads/fix/trace-2');
  const base = git(join(W, 'origin.git'), 'rev-parse', 'refs/heads/main');
  commits.set(announced, '<the announced commit>');
  commits.set(base, '<the base commit>');
  refresh();
  // In the other repository the base commit reads as a commit made on top of the announced one.
  const onTop = git(other, 'commit-tree', `${announced}^{tree}`, '-p', announced, '-m', 'on top of the announced commit');
  git(other, 'replace', base, onTop);
  const answer = (dir: string) => Bun.spawnSync([REAL_GIT, 'merge-base', '--is-ancestor', announced, base], { cwd: dir }).exitCode;
  console.log(`  merge-base --is-ancestor <the announced commit> <the base commit>: exit ${answer(repo)} in this repository, exit ${answer(other)} in the other`);
  const io = new FakeTracker(BOT, [fakeIssue(3)]);
  io.comment(3, BOT, codedComment('run-1', { branch: 'fix/trace-2', sha: announced, gated: announced, touches: [], maker: 'openai' }, 'h'));
  const ctx = context(io, 'answers1');
  const lane = worktreeFor(ctx, 3);
  scene(lane, 'rev-parse origin/main', true);
  await outcome('placeWork', () => placeWork(ctx, issue(3), lane, (m: string) => console.log(`    say| ${show(m)}`)), (p) => JSON.stringify({ kind: p.kind, brief: p.brief?.kind }));
  after(lane, admin(lane));
}

// ---- scene 4: catchUp
console.log('\n##### 4. catchUp: the pointer replaced before the first diff of the net-change comparison');
{
  const io = new FakeTracker(BOT, [fakeIssue(4)]);
  const ctx = context(io, 'answers1');
  const lane = worktreeFor(ctx, 4);
  git(lane, 'switch', '-q', '-c', 'fix/trace-4');
  writeFileSync(join(lane, 'change-4.txt'), 'change\n');
  git(lane, 'add', '.');
  git(lane, 'commit', '-q', '-m', 'fix: change');
  git(lane, 'push', '-q', '-u', 'origin', 'HEAD');
  const head = git(lane, 'rev-parse', 'HEAD');
  commits.set(head, '<the lane head>');
  // The base moves by a file this work does not touch.
  const mover = join(W, 'mover');
  git(W, 'clone', '-q', join(W, 'origin.git'), mover);
  writeFileSync(join(mover, 'elsewhere.txt'), 'the base moved\n');
  git(mover, 'add', '.');
  git(mover, 'commit', '-q', '-m', 'the base moves');
  git(mover, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  commits.set(git(mover, 'rev-parse', 'HEAD'), '<the moved base>');
  refresh();
  // The first `rev-parse HEAD` catchUp runs in the lane is the one directly before the comparison.
  scene(lane, 'rev-parse HEAD', true);
  await outcome('catchUp', () => catchUp(ctx, issue(4), lane, head, (m: string) => console.log(`    say| ${show(m)}`), 'in a probe'), (c) => JSON.stringify(c === null || typeof c === 'string' ? c : { before: c.before, after: c.after, overlap: c.overlap, netChangeIntact: c.netChangeIntact }));
  after(lane, admin(lane));
  const remoteNow = git(join(W, 'origin.git'), 'rev-parse', 'refs/heads/fix/trace-4');
  console.log(`  the remote's fix/trace-4 after it: ${remoteNow === head ? 'unchanged, <the lane head>' : `moved to ${show(remoteNow)}`}`);
}

// ---- part 5: what the driver records for the refusal
console.log('\n##### 5. recordThrow, given the refusal a stage throws');
{
  const io = new FakeTracker(BOT, [fakeIssue(5)]);
  const ctx = context(io, 'answers1');
  const lane = worktreeFor(ctx, 5);
  writeFileSync(join(lane, '.git'), `gitdir: ${join(other, '.git')}\n`);
  let thrown: Error | null = null;
  try {
    const { sh } = await lib('fix-github-issue/lib/shell.ts');
    sh(ctx, ['git', 'rev-parse', 'HEAD'], lane);
  } catch (error) {
    thrown = error as Error;
  }
  if (!thrown) {
    console.log('  no refusal is thrown at this commit: git ran in the lane');
  } else {
    console.log(`  the error: ${show(thrown.message.split('\n')[0])}`);
    const recorded = recordThrow(ctx, issue(5), thrown, (m: string) => console.log(`    say| ${show(m)}`));
    console.log(`  recordThrow returned: ${show(JSON.stringify(recorded))}`);
    const node = io.view(5);
    console.log(`  labels on the issue after it: ${JSON.stringify(node?.labels ?? [])}`);
    for (const comment of node?.comments ?? []) console.log(`  comment on the issue: ${show(String(comment.body).split('\n').slice(0, 3).join(' | ')).slice(0, 500)}`);
    console.log(`  gh calls it made (answered by the stand-in): ${existsSync(join(W, 'gh.calls')) ? readFileSync(join(W, 'gh.calls'), 'utf8').trim().split('\n').map((l) => l.split(' ').slice(0, 3).join(' ')).join('; ') : '(none)'}`);
  }
  writeFileSync(join(lane, '.git'), `gitdir: ${admin(lane)}\n`);
}
EOF

(cd "$W/repo" && PATH="$W/bin:$PATH" SKILLS="$CHECKOUT/skills" SWAP_W="$W" REAL_GIT="$REAL_GIT" NO_COLOR=1 timeout -k 5 240 bun "$W/scenes.ts" 2>&1) \
  | sed -E -e "s#$W#<work>#g" -e "s#$CHECKOUT#<checkout>#g" -e 's/^[0-9]{2}:[0-9]{2}:[0-9]{2}  /HH:MM:SS  /'
status=${PIPESTATUS[0]}
echo
echo "exit status: $status"
