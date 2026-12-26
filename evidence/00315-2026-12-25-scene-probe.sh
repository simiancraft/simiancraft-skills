#!/usr/bin/env bash
# scene-probe.sh <checkout> <scene-probe.ts.part> <test-file-commit> <out>
# Appends the probe to the commit's lane-work.test.ts in <checkout>, runs only the probe, writes the
# scenes to <out> (the checkout's path is printed as <checkout>), and puts the test file back as it is at <test-file-commit>.
set -u
checkout=$1 part=$2 commit=$3 out=$4
file=skills/fix-github-issue/lib/lane-work.test.ts
cd "$checkout" || exit 2
echo "# checkout HEAD: $(git rev-parse HEAD)"
echo "# production files against HEAD: $(git status --porcelain -- skills/fix-github-issue/lib/lane.ts skills/fix-github-issue/lib/resume.ts | tr '\n' ';')"
echo "# lane.ts blob:   $(git hash-object skills/fix-github-issue/lib/lane.ts)"
echo "# resume.ts blob: $(git hash-object skills/fix-github-issue/lib/resume.ts)"
echo "# test file: lane-work.test.ts at $commit plus the probe ($(sha256sum < "$part" | cut -c1-64))"
echo "# git $(git --version | cut -d' ' -f3), bun $(bun --version)"
git show "$commit:$file" > "$file"
cat "$part" >> "$file"
cd skills/fix-github-issue || exit 2
PROBE_OUT="$out" NO_COLOR=1 bun test lib/lane-work.test.ts -t 'probe 149' > "$out.run" 2>&1
rc=$?
grep -v '^(skip)' "$out.run" | sed "s#$checkout#<checkout>#g"
cd "$checkout" || exit 2
git show "$commit:$file" > "$file"
echo "# bun test exit: $rc"
