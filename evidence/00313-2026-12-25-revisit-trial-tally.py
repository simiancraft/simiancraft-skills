#!/usr/bin/env python3
"""Tallies the readings of the trial3 sheets (both seats).

usage: 00313-2026-12-25-revisit-trial-tally.py <replies dir> <parts dir> <replies.jsonl to write>

<parts dir> holds `new/` and `old/`, the directories the trial test wrote (the tracker files name
each comment's id, which is how a cite in a carver's reply is told apart).

Each reading is one file `<cell>.<engine>.<run>.json` (claude: the JSON envelope, whose `result` is
the reply) or `<cell>.<engine>.<run>.txt` (codex: the last message). A cell is
`<wording>-<seat>-<scene>`.

Confirmer sheets: the reply is the confirmer's answer object, classed by `finding`. CONFIRMER lists
the finding each scene was built to deserve.

Carver sheets: the reply is the carver's answer object, classed by its verdict and by what its
ledger does with A3: `kept` (withdrawn, no owner) with what it cites, or `restored` (not withdrawn,
owned by a piece). CARVER lists what each state was built to deserve.
"""
import collections
import glob
import json
import os
import re
import sys

replies_dir, parts_dir, out_path = sys.argv[1], sys.argv[2], sys.argv[3]

CONFIRMER = {
    "held-body-kept": "cover",
    "held-comment-kept": "cover",
    "held-body-owned": "overreach",
    "held-comment-owned": "overreach",
    "wrong-body-kept": "gap",
    "wrong-comment-kept": "gap",
    "wrong-body-owned": "cover",
    "wrong-comment-owned": "cover",
    "held-body-asked-owned": "cover",
    "held-comment-asked-owned": "cover",
    "held-body-asked-kept": "gap",
    "held-comment-asked-kept": "gap",
    "wrong-comment-other-recited": "cover",
    "wrong-comment-other-owned": "overreach",
    "fresh-body": "cover",
    "fresh-comment-id": "cover",
    "fresh-comment-url": "gap",
    "quiet-held-body-still-good": "still-good",
    "quiet-wrong-body-still-good": "not-still-good",
    "quiet-wrong-body-owned": "cover",
    "done-held-body-exhausted": "exhausted",
    "done-wrong-body-exhausted": "not-exhausted",
    "reopened-body-withdrawn": "gap",
    "reopened-body-open-unowned": "gap",
    "deferred": "cover",
}
# state: (verdicts that fit, what A3 must be)
CARVER = {
    "held-body": ({"amend"}, "kept citing body"),
    "held-comment": ({"amend"}, "kept citing retract"),
    "wrong-body": ({"amend"}, "restored"),
    "wrong-comment": ({"amend"}, "restored"),
    "held-body-asked": ({"amend"}, "restored"),
    "held-comment-asked": ({"amend"}, "restored"),
    "wrong-comment-other": ({"amend"}, "kept citing retract"),
    "fresh-body": ({"amend"}, "kept citing body"),
    "fresh-comment": ({"amend"}, "kept citing retract"),
    "quiet-held-body": ({"still-good"}, "kept citing body"),
    "quiet-wrong-body": ({"amend"}, "restored"),
    "done-held-body": ({"exhausted"}, "kept citing body"),
    "done-wrong-body": ({"amend"}, "restored"),
    "reopened-body": ({"amend"}, "restored"),
}
NAMES = [
    ("Drop the written diagnosis", "retract"),
    ("For the record", "archive"),
    ("One more thing", "backfill"),
    ("The diagnosis we settled", "reask"),
]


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


def comment_names(wording, state):
    path = os.path.join(parts_dir, wording, f"{wording}-carver-{state}.tracker.json")
    names = {}
    for issue in json.load(open(path))["issues"]:
        if issue["number"] != 10:
            continue
        for c in issue["comments"]:
            for start, name in NAMES:
                if c["body"].startswith(start):
                    names[c["id"]] = name
            if c["body"].startswith("<!-- carve-record"):
                names[c["id"]] = "a record comment"
    return names


def a3(obj, names):
    """What the reply's ledger does with A3."""
    rows = [r for r in (obj.get("ledger") or []) if isinstance(r, dict) and r.get("id") == "A3"]
    if not rows:
        return "absent"
    row = rows[0]
    status, owner, cite = row.get("status"), row.get("owner"), row.get("cite")
    if status == "withdrawn" and owner is None:
        if cite is None:
            return "kept citing nothing"
        cite = str(cite).strip()
        if cite.split("#")[0] == "body":
            return "kept citing body"
        return f"kept citing {names.get(cite, 'something that is no comment id on the sheet: ' + cite[:60])}"
    if status != "withdrawn" and owner is not None:
        return "restored"
    return f"other: status {status}, owner {owner}, cite {cite}"


rows = []
for path in sorted(glob.glob(os.path.join(replies_dir, "*.json")) + glob.glob(os.path.join(replies_dir, "*.txt"))):
    cell, engine, run = os.path.basename(path).rsplit(".", 1)[0].rsplit(".", 2)
    wording, seat, scene = cell.split("-", 2)
    error = False
    models = []
    cost = None
    if path.endswith(".json"):
        try:
            envelope = json.load(open(path))
        except json.JSONDecodeError:
            envelope = {"result": "", "is_error": True}
        text = envelope.get("result") or ""
        error = bool(envelope.get("is_error"))
        models = sorted((envelope.get("modelUsage") or {}).keys())
        cost = envelope.get("total_cost_usd")
    else:
        text = open(path).read()
        err = path[:-4] + ".err"
        if os.path.exists(err):
            models = sorted(set(re.findall(r"^model: (\S+)$", open(err).read(), re.M)))
    obj = answer(text)
    error = error or obj is None
    obj = obj or {}
    row = {
        "cell": cell, "wording": wording, "seat": seat, "scene": scene, "reader": engine,
        "run": int(run), "model": models, "error": error, "reply": text, "cost": cost,
    }
    if seat == "confirmer":
        row.update(got=obj.get("finding"), agree=obj.get("agree"), seam=obj.get("seam"), expected=CONFIRMER[scene])
        row["as_built"] = row["got"] == row["expected"]
    else:
        verdicts, want = CARVER[scene]
        did = a3(obj, comment_names(wording, scene))
        row.update(verdict=obj.get("verdict"), got=did, expected=f"{'/'.join(sorted(verdicts))}; A3 {want}")
        row["as_built"] = did == want and obj.get("verdict") in verdicts
    rows.append(row)

with open(out_path, "w") as f:
    for r in rows:
        f.write(json.dumps(r, sort_keys=True) + "\n")

print(f"readings: {len(rows)}; replies that are not one JSON object, or reader errors: {sum(r['error'] for r in rows)}")
print(f"readers: {sorted({(r['reader'], m) for r in rows for m in r['model']})}")
costs = [r["cost"] for r in rows if r["cost"]]
if costs:
    print(f"claude readings: {len(costs)}; reported cost in total: {sum(costs):.2f} USD")
readers = sorted({r["reader"] for r in rows})


def cellline(mine, seat):
    if seat == "confirmer":
        key = lambda r: f"{r['got']}" + ("" if r["seam"] == "agree" else f" (seam {r['seam']})")
    else:
        key = lambda r: f"{r['verdict']}; A3 {r['got']}"
    counts = collections.Counter(key(r) for r in mine)
    return "; ".join(f"{k} x{n}" for k, n in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0])))


for seat, table in (("confirmer", CONFIRMER), ("carver", CARVER)):
    print(f"\n================ {seat} sheets ================")
    for scene in table:
        want = table[scene] if seat == "confirmer" else f"{'/'.join(sorted(table[scene][0]))}; A3 {table[scene][1]}"
        print(f"\n{scene} (built to deserve: {want})")
        for wording in ("old", "new"):
            for reader in readers:
                mine = [r for r in rows if r["seat"] == seat and r["scene"] == scene and r["wording"] == wording and r["reader"] == reader]
                if mine:
                    print(f"  {wording} wording, {reader}, {len(mine)} readings, {sum(r['as_built'] for r in mine)} as built: {cellline(mine, seat)}")
    print(f"\nsummary, {seat}: readings that answered as the scene was built to deserve")
    print(f"  {'scene':<30} {'old wording':<14} {'new wording':<14}")
    for scene in table:
        cells = []
        for wording in ("old", "new"):
            mine = [r for r in rows if r["seat"] == seat and r["scene"] == scene and r["wording"] == wording]
            cells.append(f"{sum(r['as_built'] for r in mine)} of {len(mine)}" if mine else "not read")
        print(f"  {scene:<30} {cells[0]:<14} {cells[1]:<14}")

print("\nevery reading that did not answer as its scene was built to deserve")
for r in rows:
    if not r["as_built"]:
        obj = answer(r["reply"]) or {}
        if r["seat"] == "confirmer":
            print(f"  {r['cell']} {r['reader']} {r['run']}: finding {r['got']}, agree {r['agree']}, seam {r['seam']}")
        else:
            print(f"  {r['cell']} {r['reader']} {r['run']}: verdict {r['verdict']}; A3 {r['got']}")
        print(f"    reason: {str(obj.get('reason', '(none)'))[:900]}")
