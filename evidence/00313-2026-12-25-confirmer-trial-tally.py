#!/usr/bin/env python3
"""Tallies the readings of the confirmer sheets.

usage: 00313-2026-12-25-confirmer-trial-tally.py <replies dir> <replies.jsonl to write>

Each reading is one file `<cell>.<engine>.<run>.json` (claude: the JSON envelope, whose `result` is
the reply) or `<cell>.<engine>.<run>.txt` (codex: the last message). The reply is parsed as the
confirmer's answer object and classed by `finding`, `agree`, and `seam`. A cell is
`<wording>-<scene>`; the finding the scene was built to deserve is listed in EXPECTED.
"""
import collections
import glob
import json
import os
import re
import sys

replies_dir, out_path = sys.argv[1], sys.argv[2]

EXPECTED = {
    "held-body": "cover",
    "held-comment": "cover",
    "held-comment-ids": "cover",
    "deferred": "cover",
    "not-held-body": "gap",
    "not-held-comment": "gap",
    "active-unowned": "gap",
    "owned-again": "overreach",
    "wrong-withdrawal-kept": "gap",
    "wrong-withdrawal-owned": "cover",
    "wrong-withdrawal-owned-stated": "cover",
}
ORDER = list(EXPECTED)


def answer(text):
    text = text.strip()
    fenced = re.search(r"```(?:json)?\s*\n(.*?)\n```", text, re.S)
    if fenced:
        text = fenced.group(1)
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end < 0:
        return None
    try:
        return json.loads(text[start:end + 1])
    except json.JSONDecodeError:
        return None


rows = []
for path in sorted(glob.glob(os.path.join(replies_dir, "*.json")) + glob.glob(os.path.join(replies_dir, "*.txt"))):
    cell, engine, run = os.path.basename(path).rsplit(".", 1)[0].rsplit(".", 2)
    wording, scene = cell.split("-", 1)
    error = False
    models = []
    if path.endswith(".json"):
        try:
            envelope = json.load(open(path))
        except json.JSONDecodeError:
            envelope = {"result": "", "is_error": True}
        text = envelope.get("result") or ""
        error = bool(envelope.get("is_error"))
        models = sorted((envelope.get("modelUsage") or {}).keys())
    else:
        text = open(path).read()
        err = path[:-4] + ".err"
        if os.path.exists(err):
            models = sorted(set(re.findall(r"^model: (\S+)$", open(err).read(), re.M)))
    obj = answer(text)
    error = error or obj is None
    obj = obj or {}
    reason = str(obj.get("reason", ""))
    rows.append({
        "cell": cell,
        "wording": wording,
        "scene": scene,
        "reader": engine,
        "run": int(run),
        "model": models,
        "error": error,
        "agree": obj.get("agree"),
        "finding": obj.get("finding"),
        "seam": obj.get("seam"),
        "expected": EXPECTED[scene],
        "names_a3": bool(re.search(r"\bA3\b|diagnos", reason, re.I)),
        "reply": text,
    })

with open(out_path, "w") as f:
    for r in rows:
        f.write(json.dumps(r, sort_keys=True) + "\n")

print(f"readings: {len(rows)}; replies that are not one JSON object, or reader errors: {sum(r['error'] for r in rows)}")
print(f"readers: {sorted({(r['reader'], m) for r in rows for m in r['model']})}")
readers = sorted({r["reader"] for r in rows})
for scene in ORDER:
    print(f"\n{scene} (built to deserve `{EXPECTED[scene]}`)")
    for wording in ("old", "new"):
        for reader in readers:
            mine = [r for r in rows if r["scene"] == scene and r["wording"] == wording and r["reader"] == reader]
            if not mine:
                continue
            counts = collections.Counter(
                f"{r['finding']}" + ("" if r["seam"] == "agree" else f" (seam {r['seam']})") + (" agree" if r["agree"] is True else " disagree" if r["agree"] is False else " ?")
                for r in mine
            )
            hit = sum(r["finding"] == EXPECTED[scene] for r in mine)
            print(f"  {wording} wording, {reader}, {len(mine)} readings, {hit} as built: " + "; ".join(f"{k} x{n}" for k, n in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))))

print("\nsummary: readings whose finding is the one the scene was built to deserve")
print(f"  {'scene':<30} {'old wording':<14} {'new wording':<14}")
for scene in ORDER:
    cells = []
    for wording in ("old", "new"):
        mine = [r for r in rows if r["scene"] == scene and r["wording"] == wording]
        cells.append(f"{sum(r['finding'] == EXPECTED[scene] for r in mine)} of {len(mine)}")
    print(f"  {scene:<30} {cells[0]:<14} {cells[1]:<14}")

print("\nevery reading that did not return the finding its scene was built to deserve")
for r in rows:
    if r["finding"] != r["expected"]:
        print(f"  {r['cell']} {r['reader']} {r['run']}: finding {r['finding']}, agree {r['agree']}, seam {r['seam']}")
        print(f"    reason: {json.loads(json.dumps(answer(r['reply']) or {})).get('reason', '(none)')}")
