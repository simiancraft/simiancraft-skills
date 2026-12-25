#!/usr/bin/env bash
# seat-cycle-record.sh <checkout>
#
# Records every git process started while the checkout's own `worktreeFor`, `runCode`, `runProve`,
# and a reviewer turn (`runAgent`, `readResult`) run one issue through a coder, a prover, and a
# reviewer, and prints which of them carried GIT_DIR, GIT_COMMON_DIR, and GIT_WORK_TREE.
#
# The world is temporary: a bare remote, a main checkout (<work>/repo), and lanes beside it
# (<work>/lanes). The three seats are the checkout's `fixture` engines: each answers from a file and
# runs a small shell script in the lane (the coder's makes a branch, commits, and pushes). The
# tracker is the checkout's in-memory FakeTracker, and a `gh` that answers three reads from the
# local remote is first on PATH. Nothing reaches GitHub and no model runs.
#
# The recorder is the one driver-git-record.sh uses: a `git` first on PATH that appends one line
# per call and then runs the real git unchanged. A call is the driver's when its parent process is
# `bun`; the seats' own git calls have a shell as parent. The tally is
# 00304-2026-12-25-git-record-tally.awk, beside this script. Needs bash, git, and bun on PATH.
set -u
[ $# -ge 1 ] || { echo "usage: seat-cycle-record.sh <checkout>" >&2; exit 2; }
CHECKOUT=$(cd "$1" && pwd -P)
HERE=$(cd "$(dirname "$0")" && pwd -P)
REAL_GIT=$(command -v git)
W=$(mktemp -d)
g() { "$REAL_GIT" -c user.name=t -c user.email=t@t -c commit.gpgsign=false "$@"; }

g init -q --bare -b main "$W/origin.git"
g clone -q "$W/origin.git" "$W/repo" 2>/dev/null
echo one > "$W/repo/a.txt"
g -C "$W/repo" add .
g -C "$W/repo" commit -q -m one
g -C "$W/repo" push -q origin HEAD:refs/heads/main

mkdir -p "$W/answers" "$W/answers2" "$W/bin" "$W/rec"
echo 'fix/trace-7' > "$W/branch"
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
EOF
cat > "$W/answers/verdict.prover.json" <<'EOF'
{"issue":7,"verdict":"proved","reason":"the change holds","pr":70,"sha":"SHA"}
EOF
cat > "$W/answers/verdict.prover.sh" <<'EOF'
set -e
sed -i "s/SHA/$(git rev-parse HEAD)/g" "${LOOP_RESULT_DIR:-.}/loop-proof.json"
EOF
cat > "$W/answers2/review.json" <<'EOF'
{"pr":70,"decision":"merge","adequacy":"receipts cover the change","confidence":"high","blocking":[]}
EOF
echo 'true' > "$W/answers2/review.reviewer.sh"
cat > "$W/bin/gh" <<'EOF'
#!/usr/bin/env bash
oid=$(git -C "$CYCLE_W/origin.git" rev-parse "refs/heads/$(cat "$CYCLE_W/branch")" 2>/dev/null || true)
case "$1 $2" in
  "pr view") echo "{\"state\":\"OPEN\",\"headRefOid\":\"$oid\"}" ;;
  "pr list") echo "[{\"body\":\"Fixes #7\",\"title\":\"t\",\"headRefName\":\"$(cat "$CYCLE_W/branch")\",\"headRefOid\":\"$oid\"}]" ;;
  "issue view") echo "OPEN" ;;
esac
EOF
chmod +x "$W/bin/gh"

export GIT_RECORD="$W/rec/calls.tsv"
: > "$GIT_RECORD"
cat > "$W/rec/git" <<RECORDER
#!/usr/bin/env bash
args="\$*"
printf '%s\t%s\t%s\t%s\t%s\t%s\n' "\$(ps -o comm= -p \$PPID)" "\$(pwd -P)" "\${GIT_DIR-}" "\${GIT_COMMON_DIR-}" "\${GIT_WORK_TREE-}" "\${args//[\$'\t\n']/ }" >> "\$GIT_RECORD"
exec "$REAL_GIT" "\$@"
RECORDER
chmod +x "$W/rec/git"

cat > "$W/cycle.ts" <<'EOF'
import { join } from 'node:path';
const SKILLS = process.env.SKILLS ?? '';
const W = process.env.CYCLE_W ?? '';
const lib = (path: string) => import(join(SKILLS, path));
const { FakeTracker, fakeIssue } = await lib('carve-github-issue/lib/fake-tracker.ts');
const { runCode } = await lib('code-github-issue/lib/code.ts');
const { runProve } = await lib('prove-github-issue/lib/prove.ts');
const { readResult, renderPrompt, runAgent } = await lib('fix-github-issue/lib/agent.ts');
const { createContext } = await lib('fix-github-issue/lib/context.ts');
const { REVIEW_FILE } = await lib('fix-github-issue/lib/control-files.ts');
const { dirtyPaths, worktreeFor } = await lib('fix-github-issue/lib/lane.ts');

const ISSUE = { number: 7, title: 'trace', labels: [], body: '', createdAt: '2026-09-01T00:00:00Z' };
const repo = join(W, 'repo');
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
    reviewer: { engine: 'fixture2', model: join(W, 'answers2', 'review.json') },
  },
  repoRoot: repo,
  invokeRoot: repo,
  promptsDirs: [join(SKILLS, 'fix-github-issue', 'prompts')],
  dryRun: false,
  botLogin: 'loop-bot',
  io: new FakeTracker('loop-bot', [fakeIssue(7)]),
  log: (line: string) => console.log(`    driver| ${line.replaceAll(W, '<work>')}`),
  step: () => {},
});

const cwd = worktreeFor(ctx, 7);
console.log(`lane cut: ${cwd.replaceAll(W, '<work>')}`);
const coded = await runCode(ctx, ISSUE, cwd, 3, { kind: 'first' });
console.log(`runCode returned: ${coded.verdict} branch=${coded.branch} sha is the lane's head: ${coded.sha === Bun.spawnSync([process.env.REAL_GIT ?? '', 'rev-parse', 'HEAD'], { cwd }).stdout.toString().trim()}`);
const proved = await runProve(ctx, ISSUE, cwd, { branch: coded.branch, gated: coded.sha }, { kind: 'handoff', text: coded.handoff });
console.log(`runProve returned: ${proved.verdict} pr=${proved.pr}`);
const turn = await runAgent(
  ctx,
  'reviewer',
  7,
  cwd,
  ctx.seats.reviewer,
  renderPrompt(ctx, 'review.md', { PR: '70', ISSUE: '7', ROUND: '1', MAX_ROUNDS: '3', FRESHNESS: '' }),
);
const review = readResult(cwd, REVIEW_FILE) as { decision: string } | null;
console.log(`reviewer exit ${turn.exitCode}; decision read from the lane: ${review?.decision}`);
console.log(`dirtyPaths(lane) after the three turns: ${JSON.stringify(dirtyPaths(ctx, cwd))}`);
console.log(`worktreeFor(7) again: ${String(worktreeFor(ctx, 7)).replaceAll(W, '<work>')}`);
EOF

echo "seat-cycle-record: every git process started during a coder, a prover, and a reviewer turn"
echo "checkout commit: $("$REAL_GIT" -C "$CHECKOUT" rev-parse HEAD)"
echo "$("$REAL_GIT" --version); bun $(bun --version)"
echo
echo "##### the cycle"
(cd "$W/repo" && PATH="$W/rec:$W/bin:$PATH" SKILLS="$CHECKOUT/skills" CYCLE_W="$W" REAL_GIT="$REAL_GIT" NO_COLOR=1 timeout -k 5 240 bun "$W/cycle.ts" 2>&1) \
  | sed -E -e "s#$W#<work>#g" -e "s#$CHECKOUT#<checkout>#g" -e 's/[0-9a-f]{40}/<commit>/g' -e 's/^[0-9]{2}:[0-9]{2}:[0-9]{2}  /HH:MM:SS  /'
echo "cycle exit status: ${PIPESTATUS[0]}"
echo
echo "##### git calls recorded: $(wc -l < "$GIT_RECORD")"
awk -F'\t' -v main=repo -f "$HERE/00304-2026-12-25-git-record-tally.awk" "$GIT_RECORD"
echo
echo "the recorder's raw lines were left in a temporary directory, not stored"
