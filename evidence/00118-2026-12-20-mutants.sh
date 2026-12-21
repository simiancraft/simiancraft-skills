#!/usr/bin/env bash
# Mutation pass over the change: one edit at a time to a source file of the change, then the five
# test files that cover it; the edit is undone before the next. A run still going after 20 seconds
# is killed and reported as never ended. Run from the root of a scratch
# checkout of the commit (it edits tracked files and restores them with `git checkout`).
#
#   bash mutants.sh
set -u
B=skills/burn-down-github-issues
TESTS="$B/lib/line.test.ts $B/lib/pressure.test.ts $B/lib/machine.test.ts $B/loop.source.test.ts $B/status.test.ts"
echo "commit: $(git rev-parse HEAD)"
[ -z "$(git status --porcelain)" ] || { echo "the checkout is not clean; stopping"; exit 2; }
killed=0; survived=0; timedout=0; leftover=0
run() { # id, file, perl substitution, description
  local id=$1 file=$2 edit=$3 what=$4
  perl -0pi -e "$edit" "$file"
  if git diff --quiet -- "$file"; then echo "$id  EDIT DID NOT APPLY ($what)"; exit 3; fi
  echo
  echo "== $id  $file"
  echo "   $what"
  git diff -U0 -- "$file" | grep -E '^[-+][^-+]' | sed 's/^/   /'
  out=$(NO_COLOR=1 timeout -s KILL 20 bun test $TESTS 2>&1); rc=$?
  fails=$(printf '%s\n' "$out" | grep -E '^\(fail\)' | sed -E 's/ \[[0-9.]+ms\]$//' | sort -u)
  if [ "$rc" -eq 137 ]; then
    timedout=$((timedout+1))
    echo "   NEVER ENDED: bun test was still running after 20 s and was killed; it had printed no failure and no totals"
    echo "   last test line printed: $(printf '%s\n' "$out" | grep -E '^\((pass|fail)\)' | tail -1)"
  else
    echo "   bun test exit $rc; $(printf '%s\n' "$out" | grep -E '^ *[0-9]+ pass$' | tr -s ' '),$(printf '%s\n' "$out" | grep -E '^ *[0-9]+ fail$' | tr -s ' ')"
    if [ "$rc" -ne 0 ]; then killed=$((killed+1)); echo "   KILLED by:"; printf '%s\n' "$fails" | sed 's/^/     /'
    else survived=$((survived+1)); echo "   SURVIVED: no test failed"; fi
  fi
  left=$(find $B/lib -maxdepth 1 -name '.line-test-*' | wc -l)
  [ "$left" -eq "$leftover" ] || { echo "   untracked fixture directories left in $B/lib by this run: $((left-leftover))"; leftover=$left; }
  git checkout -q -- "$file"
}
L=$B/lib/line.ts; P=$B/loop.ts
run M01 $L 's/const state = word === .go. \|\| word === .finish. \? word : .pause.;/const state = word === "go" ? word : "pause";/' 'finish is no longer a word: it reads as any unknown word does (the behaviour before the change)'
run M02 $L 's/    if \(state === .finish.\) \{\n      finishing = true;/    finishing = state === "finish";\n    if (state === "finish") {/' 'no latch: finishing follows the current word, so a later go reopens admission'
run M03 $L 's/if \(dispatch && finishing\) \{/if (dispatch \&\& finishing \&\& !announced) {/' 'refusal only on the first read of a hold: a lane already holding on pause does not refuse when finish is written'
run M04 $L 's/if \(dispatch && finishing\) \{/if (dispatch \&\& sw.state === "finish") {/' 'refusal follows the current word instead of the latch'
run M05 $L 's/if \(sw.state === .go. \|\| \(passFloorPause/if (sw.state !== "pause" || (passFloorPause/' 'the merge hold passes on finish instead of holding'
run M06 $L 's/if \(sw.state === .go. && !finishing\) report\(.active.\);/if (sw.state === "go") report("active");/' 'a go after finish asks the status line for active (status.ts refuses it separately)'
run M07 $L 's/word === .go. \|\| word === .finish. \? word : .pause.;/word === "go" || word === "finish" || word === "stop" ? (word === "stop" ? "go" : word) : "pause";/' 'the unknown word "stop" reads as go'
run M08 $L 's/const word = first.trim\(\).toLowerCase\(\);/const word = first;/' 'the word is no longer trimmed or lower-cased'
run M09 $L 's/import \{ isStopping, RunStopping \}/import { beginStop, isStopping, RunStopping }/; s/      finishing = true;/      finishing = true;\n      beginStop("finish");/' 'finish sets the run stop'
run M10 $L 's/        options.log\(`line is finishing; refusing \$\{where\}; card left where it is`\);\n//' 'a refusal logs nothing'
run M11 $L 's/      if \(isStopping\(\)\) throw new RunStopping\(`the run is stopping; no longer holding \$\{where\}`\);\n//' 'a signal no longer ends a hold'
run M12 $L 's/\(passFloorPause && sw.reason.startsWith\(.floor:.\)\)/(passFloorPause \&\& sw.state === "pause")/' 'an incident merge passes any pause, not only the floor pause'
run M13 $P 's/async function resumePull\((.*?)\n  if \(!\(await holdForDispatch\(`#\$\{issue.number\}`\)\)\) return;/async function resumePull($1\n  await holdForDispatch(`#\${issue.number}`);/s' 'resumePull asks the hold and ignores a refusal'
run M14 $P 's/      if \(!\(await holdForDispatch\(`#\$\{issue.number\}`\)\)\) return;/      await holdForDispatch(`#\${issue.number}`);/' 'the Ready callback asks the hold and ignores a refusal'
run M15 $P 's/    await waitForGo\(\n      .the merge queue.,/    await holdForDispatch(\n      "the merge queue",/' 'the merge seam calls the dispatch hold'
run M16 $B/status.ts 's/if \(line.state === .finishing. \|\| line.state === state\) return;/if (line.state === state) return;/' 'the status line can leave finishing'
run M17 $B/status.ts 's/  if \(line.state === .finishing.\) return `🏁 finishing \$\{elapsed\(line.since, now\)\}`;\n//' 'the board line and pulse have no finishing text'
run M18 $B/watch.ts "s/    'finishing',\n//" 'the watch event list has no finishing entry'
run M19 $B/lib/machine.ts 's/        finishing: \{\},/        finishing: { on: { GO: { target: "line.active", actions: ["clearBanner"] } } },/' 'line.finishing has an exit on GO'
run M20 $B/lib/machine.ts 's/(        paused: \{\n          on: \{\n            GO: \{ target: .line.active., actions: \[.clearBanner.\] \},\n)            FINISH: \{ target: .line.finishing., actions: \[.banner.\] \},\n/$1/' 'FINISH is not accepted from line.paused'
echo
echo "TOTAL edits: $((killed+survived+timedout)); a test failed: $killed; the run never ended: $timedout; no test failed: $survived"
echo "tree after the pass:"; git status --porcelain | sed "s/^/   /"; echo "   ($(git status --porcelain | grep -vc "line-test-") entries other than leftover fixture directories)"
out=$(NO_COLOR=1 bun test $TESTS 2>&1); echo "unedited tree: bun test exit $?; $(printf '%s\n' "$out" | grep -E '^ *[0-9]+ (pass|fail)$' | tr -s ' ' | tr '\n' ',')"
