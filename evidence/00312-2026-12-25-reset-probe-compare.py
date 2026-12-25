#!/usr/bin/env python3
"""Sets two outputs of the reset probe side by side, one row per scene, as a Markdown table.

    compare.py <output with main's lane.ts> <output at the head>

Per scene and side it prints what resetLane did (returned, returned after a logged failure, or
refused), which watched paths were gone afterwards, and what removeLane then answered. It closes
with counts computed from the rows.
"""
import re
import sys


def scenes(path):
    found = {}
    current = None
    for line in open(path).read().split("\n"):
        start = re.match(r"^scene (\d+): (.*)$", line)
        if start:
            current = {"name": start.group(2), "outcome": "", "logged": [], "gone": [], "kept": [], "removal": "", "lines": []}
            found[int(start.group(1))] = current
            continue
        if current is None:
            continue
        if not line.strip():
            current = None
            continue
        current["lines"].append(line)
        if line.startswith("  resetLane "):
            current["outcome"] = line[len("  resetLane "):]
        elif line.startswith("  logged: "):
            current["logged"].append(line[len("  logged: "):])
        elif line.startswith("  removeLane afterwards returned "):
            current["removal"] = line[len("  removeLane afterwards returned "):].split(";")[0]
        else:
            state = re.match(r"^    (.+): present -> (present|GONE)$", line)
            if state and not state.group(1).startswith(("HEAD: probe", "branch probe")):
                (current["gone"] if state.group(2) == "GONE" else current["kept"]).append(state.group(1))
    return found


def cell(scene):
    if scene["outcome"].startswith("THREW"):
        did = "refused"
    elif any("could not reset the lane" in line for line in scene["logged"]):
        failed = next(line for line in scene["logged"] if "could not reset the lane" in line)
        step = re.search(r"Error: (git [a-z-]+)", failed)
        did = f"ran, and failed at `{step.group(1)}` (logged)" if step else "ran, and failed (logged)"
    else:
        did = "ran"
    gone = ", ".join(f"`{path}`" for path in scene["gone"]) or "nothing"
    return f"{did}; gone: {gone}"


main, head = scenes(sys.argv[1]), scenes(sys.argv[2])
print("| Scene | State of the lane | With main's `lane.ts` | At the head | `removeLane` afterwards (main, head) |")
print("|---|---|---|---|---|")
lost_main = lost_head = refused_main = refused_head = 0
for number in sorted(main):
    if number == 8830:
        continue
    a, b = main[number], head[number]
    print(f"| {number} | {a['name']} | {cell(a)} | {cell(b)} | {a['removal']}, {b['removal']} |")
    refused_main += a["outcome"].startswith("THREW")
    refused_head += b["outcome"].startswith("THREW")
    lost_main += any(path != "scratch.txt" for path in a["gone"])
    lost_head += any(path != "scratch.txt" for path in b["gone"])
print()
print(f"scenes: {len([n for n in main if n != 8830])}")
print(f"refused with main's lane.ts: {refused_main}; refused at the head: {refused_head}")
print(f"scenes where a watched path other than scratch.txt was gone: {lost_main} with main's lane.ts, {lost_head} at the head")
same = [n for n in sorted(main) if n != 8830 and cell(main[n]) == cell(head[n]) and main[n]["removal"] == head[n]["removal"]]
print(f"scenes whose row is the same on both sides ({len(same)}): {' '.join(map(str, same))}")
print()
for label, side in (("main's lane.ts", main), ("the head", head)):
    print(f"scene 8830 with {label}:")
    for line in side[8830]["lines"]:
        print(line)
