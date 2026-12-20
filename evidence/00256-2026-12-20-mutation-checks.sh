#!/bin/bash
# Apply one mutation at a time to a scratch checkout of the head, run the focused tests, restore.
set -u
W=skills/burn-down-github-issues/lib/board-writer.ts
C=skills/burn-down-github-issues/card.ts
L=skills/burn-down-github-issues/loop.ts
run() { # name, file, python-replace old, new, tests...
  local name="$1" file="$2" old="$3" new="$4"; shift 4
  python3 - "$file" "$old" "$new" <<'PY'
import sys
f, old, new = sys.argv[1:4]
s = open(f).read()
assert s.count(old) == 1, f"expected exactly one match in {f}, found {s.count(old)}"
open(f, 'w').write(s.replace(old, new))
PY
  [ $? -eq 0 ] || { echo "MUTATION $name: could not apply"; git checkout -q -- .; return; }
  echo "=== MUTATION: $name"
  git diff --stat | tail -1
  out=$(env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT -u AGENT -u REPL_ID NO_COLOR=1 bun test "$@" 2>&1); rc=$?
  echo "bun test exit code: $rc"
  echo "$out" | grep -E '^\(fail\)| pass$| fail$' 
  git checkout -q -- .
}
T=skills/burn-down-github-issues/lib/board-writer.test.ts
P=skills/burn-down-github-issues/lib/pressure.test.ts
echo "=== UNMUTATED at $(git rev-parse HEAD)"
out=$(env -u CLAUDECODE -u CLAUDE_CODE_ENTRYPOINT -u AGENT -u REPL_ID NO_COLOR=1 bun test $T $P 2>&1); echo "bun test exit code: $?"; echo "$out" | grep -E '^\(fail\)| pass$| fail$'
run "settled() resolves at once" $W $'  const settled = async (): Promise<void> => {\n    let tail: Promise<unknown> | undefined;\n    // A card placed during the wait joins the queue, so wait again until none has.\n    while (tail !== queue) {\n      tail = queue;\n      await tail;\n    }\n  };' '  const settled = async (): Promise<void> => {};' $T
run "settled() waits once, not again for a card placed during the wait" $W $'    while (tail !== queue) {\n      tail = queue;\n      await tail;\n    }' $'    tail = queue;\n    await tail;' $T
run "stop check removed from the queued write" $W '    if (isStopping() && !finishing) return false;' '' $T
run "exemption ignored (every card refused once stopping)" $W '    if (isStopping() && !finishing) return false;' '    if (isStopping()) return false;' $T
run "exemption read when the write runs, not when the card is placed" $W '    if (isStopping() && !finishing) return false;' '    if (isStopping() && !isFinishing()) return false;' $T
run "queue bypassed (each write starts at once)" $W '    const landed = queue.then(() => write(event, finishing));' '    const landed = write(event, finishing);' $T
run "stop check added between the Status and Phase writes" $W $'      await setOption(item, status, laneLabel(lane));\n' $'      await setOption(item, status, laneLabel(lane));\n      if (isStopping() && !finishing) return false;\n' $T
run "Status and Phase writes swapped" $W $'      await setOption(item, status, laneLabel(lane));\n      await setOption(item, phase, phaseLabel(lane.phase));' $'      await setOption(item, phase, phaseLabel(lane.phase));\n      await setOption(item, status, laneLabel(lane));' $T
run "gh spawned synchronously again" $W $'  const proc = Bun.spawn([\'gh\', ...args], { stderr: \'pipe\', stdout: \'pipe\' });\n  const [stdout, stderr, exitCode] = await Promise.all([\n    new Response(proc.stdout).text(),\n    new Response(proc.stderr).text(),\n    proc.exited,\n  ]);' $'  const proc = Bun.spawnSync([\'gh\', ...args], { stderr: \'pipe\', stdout: \'pipe\' });\n  const [stdout, stderr, exitCode] = [proc.stdout.toString(), proc.stderr.toString(), proc.exitCode];' $T
run "a failed write rejects instead of resolving false" $W $'    } catch (error) {\n      log(`#${event.issue}  board write failed' $'    } catch (error) {\n      if (error) throw error;\n      log(`#${event.issue}  board write failed' $T
run "card.ts --lane does not await onLane" $C 'process.exit((await writer.onLane({ issue: ISSUE, title, lane: LANE, note: opt('"'"'note'"'"') })) ? 0 : 1);' 'process.exit((writer.onLane({ issue: ISSUE, title, lane: LANE, note: opt('"'"'note'"'"') }) as unknown) ? 0 : 1);' $T
run "card.ts --show does not await laneOf" $C '  const lane = await writer.laneOf(ISSUE);' '  const lane = (writer.laneOf(ISSUE) as unknown) as Awaited<ReturnType<typeof writer.laneOf>>;' $T
run "loop.ts placeBacklog does not await snapshot" $L '      cards = await BOARD.snapshot();' '      cards = BOARD.snapshot() as unknown as typeof cards;' $P
git status --short
