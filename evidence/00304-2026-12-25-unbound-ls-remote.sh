#!/usr/bin/env bash
# unbound-ls-remote.sh <checkout>
#
# Three parts about the `git ls-remote` the coder stage and the prover stage each run in a lane
# (skills/code-github-issue/lib/code.ts and skills/prove-github-issue/lib/prove.ts):
#
#   1. the two call sites as the checkout holds them, and whether either file names laneGitEnv;
#   2. the same argument list run twice in a lane whose `.git` pointer names another repository:
#      once spawned as those call sites spawn it (the lane as working directory, no environment
#      given), and once through the checkout's `sh`;
#   3. the checkout's own `runCode`, with a coder seat that commits and pushes honestly, where the
#      lane's `.git` pointer is replaced after the driver's `git rev-parse HEAD` returns and before
#      its `git ls-remote` starts.
#
# The other repository's configuration names two commands, `remote.origin.uploadpack` and
# `core.fsmonitor`; each appends its own name to a marker file when git runs it. In part 3 the
# replacement is made by a `git` first on PATH: it runs the real git for the driver's
# `rev-parse HEAD` in the lane, hands back its output and status, and then rewrites the pointer; it
# passes every other call through unchanged and logs the driver's calls in the lane from then on.
# The world is temporary; nothing reaches GitHub and no model runs. Needs bash, git, and bun.
set -u
[ $# -ge 1 ] || { echo "usage: unbound-ls-remote.sh <checkout>" >&2; exit 2; }
CHECKOUT=$(cd "$1" && pwd -P)
REAL_GIT=$(command -v git)
g() { "$REAL_GIT" -c user.name=t -c user.email=t@t -c commit.gpgsign=false "$@"; }

world() { # a bare remote, a main checkout, and another repository whose configuration is armed
  local W
  W=$(mktemp -d)
  g init -q --bare -b main "$W/origin.git"
  g clone -q "$W/origin.git" "$W/repo" 2>/dev/null
  echo one > "$W/repo/a.txt"
  g -C "$W/repo" add .
  g -C "$W/repo" commit -q -m one
  g -C "$W/repo" push -q origin HEAD:refs/heads/main
  g clone -q "$W/repo" "$W/other" 2>/dev/null
  mkdir -p "$W/other-bin"
  for key in remote.origin.uploadpack core.fsmonitor; do
    printf "#!/bin/sh\necho '%s' >> '%s'\n" "$key" "$W/other.ran" > "$W/other-bin/$key"
    chmod +x "$W/other-bin/$key"
    g -C "$W/other" config "$key" "$W/other-bin/$key"
  done
  echo "$W"
}
ran() { if [ -f "$1/other.ran" ]; then sort -u "$1/other.ran" | paste -sd, | sed 's/,/, /g'; rm "$1/other.ran"; else echo "(none)"; fi; }

echo "unbound-ls-remote: the ls-remote of the coder and prover stages, in a lane"
echo "checkout commit: $("$REAL_GIT" -C "$CHECKOUT" rev-parse HEAD)"
echo "$("$REAL_GIT" --version); bun $(bun --version)"

echo
echo "##### 1. the call sites"
for file in skills/code-github-issue/lib/code.ts skills/prove-github-issue/lib/prove.ts; do
  grep -n -B1 -A2 "'ls-remote'" "$CHECKOUT/$file" | sed "s#^#$file:#"
  echo "$file: lines naming laneGitEnv or laneBinding: $(grep -c 'laneGitEnv\|laneBinding' "$CHECKOUT/$file")"
done

echo
echo "##### 2. the same argument list in a lane whose .git pointer names another repository"
W=$(world)
cat > "$W/part2.ts" <<'EOF'
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const SKILLS = process.env.SKILLS ?? '';
const W = process.env.WORLD ?? '';
const { worktreeFor } = await import(join(SKILLS, 'fix-github-issue/lib/lane.ts'));
const { sh } = await import(join(SKILLS, 'fix-github-issue/lib/shell.ts'));
const ctx = {
  project: { remote: 'origin', baseBranch: 'main', worktreeRoot: '../lanes' },
  repoRoot: join(W, 'repo'),
  runId: 'this-run',
  dryRun: false,
  log: () => {},
};
const show = (text: string) => text.replaceAll(W, '<work>');
const dir = worktreeFor(ctx, 20);
writeFileSync(join(dir, '.git'), `gitdir: ${join(W, 'other', '.git')}\n`);
console.log(`<lane>/.git holds: ${show(readFileSync(join(dir, '.git'), 'utf8').trim())}`);
const argv = ['git', 'ls-remote', '--heads', 'origin', 'refs/heads/fix/trace-20'];
console.log(`argument list: ${argv.join(' ')}`);
const run = Bun.spawnSync(argv, { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
console.log(
  `a. spawned as the call sites spawn it ({ cwd: <lane>, stdout: 'pipe', stderr: 'pipe' }): exit ${run.exitCode}; standard error: ${show(run.stderr.toString().trim().split('\n').join(' | ')) || '(empty)'}`,
);
console.log('A');
try {
  const out = sh(ctx, argv, dir, 1);
  console.log(`b. through sh(ctx, <argument list>, <lane>): returned ${JSON.stringify(out)}`);
} catch (error) {
  console.log(`b. through sh(ctx, <argument list>, <lane>): THREW ${show(String((error as Error).message).split('\n').join(' | '))}`);
}
console.log('B');
EOF
(cd "$W/repo" && SKILLS="$CHECKOUT/skills" WORLD="$W" NO_COLOR=1 bun "$W/part2.ts" 2>&1) | while IFS= read -r line; do
  case "$line" in
    A|B) echo "   commands of the other repository that ran: $(ran "$W")" ;;
    *) echo "$line" ;;
  esac
done

echo
echo "##### 3. runCode, with the pointer replaced between the driver's rev-parse HEAD and its ls-remote"
W=$(world)
mkdir -p "$W/answers" "$W/bin"
echo '{}' > "$W/answers/verdict.json"
cat > "$W/answers/verdict.coder.json" <<'EOF'
{"issue":7,"verdict":"coded","reason":"made the change","branch":"fix/trace-7","sha":"SHA","gated":"SHA","handoff":"change.txt now exists","touches":["code"]}
EOF
cat > "$W/answers/verdict.coder.sh" <<'EOF'
set -e
git switch -q -c fix/trace-7
echo change > change.txt
git add change.txt
git -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -q -m 'fix: change'
git push -q origin HEAD
sed -i "s/SHA/$(git rev-parse HEAD)/g" "${LOOP_RESULT_DIR:-.}/loop-code.json"
touch "$SWAP_W/armed" "$SWAP_W/coder-done"
EOF
cat > "$W/bin/git" <<SWAPPER
#!/usr/bin/env bash
if [ "\$(ps -o comm= -p \$PPID)" = bun ] && [ "\$(pwd -P)" = "\$SWAP_W/lanes/issue-7" ] && [ -f "\$SWAP_W/coder-done" ]; then
  n=\$(( (\${GIT_DIR:+1}+0) + (\${GIT_COMMON_DIR:+1}+0) + (\${GIT_WORK_TREE:+1}+0) ))
  echo "driver, in the lane: git \$* (of GIT_DIR, GIT_COMMON_DIR, GIT_WORK_TREE: \$n set)" >> "\$SWAP_W/events"
  if [ "\$*" = "rev-parse HEAD" ] && [ -f "\$SWAP_W/armed" ]; then
    "$REAL_GIT" "\$@"; status=\$?
    rm "\$SWAP_W/armed"
    printf 'gitdir: %s\n' "\$SWAP_W/other/.git" > "\$SWAP_W/lanes/issue-7/.git"
    echo "   that call returned status \$status; the lane's .git pointer is replaced now" >> "\$SWAP_W/events"
    exit \$status
  fi
fi
exec "$REAL_GIT" "\$@"
SWAPPER
chmod +x "$W/bin/git"
cat > "$W/part3.ts" <<'EOF'
import { join } from 'node:path';
const SKILLS = process.env.SKILLS ?? '';
const W = process.env.SWAP_W ?? '';
const lib = (path: string) => import(join(SKILLS, path));
const { FakeTracker, fakeIssue } = await lib('carve-github-issue/lib/fake-tracker.ts');
const { runCode } = await lib('code-github-issue/lib/code.ts');
const { createContext } = await lib('fix-github-issue/lib/context.ts');
const { worktreeFor } = await lib('fix-github-issue/lib/lane.ts');
const repo = join(W, 'repo');
const show = (text: string) => text.replaceAll(W, '<work>').replace(/[0-9a-f]{40}/g, '<commit>');
const ctx = createContext({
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
    worker: { engine: 'fixture', model: join(W, 'answers', 'verdict.json') },
    reviewer: { engine: 'fixture', model: join(W, 'answers', 'verdict.json') },
  },
  repoRoot: repo,
  invokeRoot: repo,
  promptsDirs: [join(SKILLS, 'fix-github-issue', 'prompts')],
  dryRun: false,
  botLogin: 'loop-bot',
  io: new FakeTracker('loop-bot', [fakeIssue(7)]),
  log: (line: string) => console.log(`    driver| ${show(line)}`),
  step: () => {},
});
const ISSUE = { number: 7, title: 'trace', labels: [], body: '', createdAt: '2026-09-01T00:00:00Z' };
const cwd = worktreeFor(ctx, 7);
console.log(`lane cut: ${show(cwd)}`);
try {
  const coded = await runCode(ctx, ISSUE, cwd, 3, { kind: 'first' });
  console.log(`runCode returned: verdict=${coded.verdict}; reason: ${show(String(coded.reason ?? '')).split('\n')[0].slice(0, 400)}`);
} catch (error) {
  console.log(`runCode THREW ${show(String((error as Error).message).split('\n').join(' | '))}`);
}
EOF
(cd "$W/repo" && PATH="$W/bin:$PATH" SKILLS="$CHECKOUT/skills" SWAP_W="$W" NO_COLOR=1 timeout -k 5 240 bun "$W/part3.ts" 2>&1) \
  | sed -E -e "s#$W#<work>#g" -e "s#$CHECKOUT#<checkout>#g" -e 's/^[0-9]{2}:[0-9]{2}:[0-9]{2}  /HH:MM:SS  /' -e 's/-[0-9]{13}\.log/-<time>.log/'
echo "the driver's git calls in the lane after the coder seat finished, in order:"
sed -e "s#$W#<work>#g" -e 's/[0-9a-f]\{40\}/<commit>/g' -e 's/^/   /' "$W/events"
echo "commands of the other repository that ran: $(ran "$W")"
echo "the remote holds the coder's commit under refs/heads/fix/trace-7: $([ "$("$REAL_GIT" -C "$W/origin.git" rev-parse -q --verify refs/heads/fix/trace-7)" = "$("$REAL_GIT" -C "$W/repo" rev-parse -q --verify refs/remotes/origin/fix/trace-7 2>/dev/null || "$REAL_GIT" --git-dir="$W/repo/.git/worktrees/issue-7" rev-parse HEAD)" ] && echo yes || echo no)"
