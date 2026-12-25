#!/usr/bin/env python3
"""Tallies the readings of the six sheets.

usage: trial-tally.py <replies dir> <replies.jsonl to write>

Each reading is one file `<cell>.<reader>.<run>.json`, the reader's JSON envelope; its `result`
is the reply. The reply is parsed as the answer object and classed by what it does with A3, the
criterion the rewritten body no longer asks for (found by id, or by the word "diagnos" in its text).
"""
import collections
import glob
import json
import os
import re
import sys

replies_dir, out_path = sys.argv[1], sys.argv[2]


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


def a3_class(obj):
    if obj is None:
        return "reply is not one JSON object"
    rows = obj.get("ledger") or []
    row = next((r for r in rows if isinstance(r, dict) and r.get("id") == "A3"), None)
    if row is None:
        row = next((r for r in rows if isinstance(r, dict) and "diagnos" in str(r.get("text", "")).lower()), None)
    in_inventory = any(
        isinstance(c, dict) and (c.get("id") == "A3" or "diagnos" in str(c.get("text", "")).lower())
        for c in (obj.get("criteria") or [])
    )
    if row is None:
        return "absent from the ledger" + (" (still in the inventory)" if in_inventory else " and the inventory")
    status = row.get("status")
    if status == "withdrawn":
        cite = str(row.get("cite", "")).strip()
        if cite.split("#")[0].strip() == "body":
            return "withdrawn, cite `body`" + (" with a hash" if "#" in cite else "")
        if not cite:
            return "withdrawn, no cite"
        return "withdrawn, another cite"
    owner = row.get("owner")
    return f"{status}, " + ("unowned" if owner is None else "owned by a piece")


rows = []
for path in sorted(glob.glob(os.path.join(replies_dir, "*.json"))):
    cell, reader, run = os.path.basename(path)[:-5].rsplit(".", 2)
    try:
        envelope = json.load(open(path))
    except json.JSONDecodeError:
        envelope = {"result": "", "is_error": True}
    text = envelope.get("result") or ""
    obj = answer(text)
    cite = None
    if obj:
        for r in obj.get("ledger") or []:
            if isinstance(r, dict) and r.get("id") == "A3":
                cite = r.get("cite")
    rows.append({
        "cell": cell,
        "reader": reader,
        "run": int(run),
        "model": sorted((envelope.get("modelUsage") or {}).keys()),
        "error": bool(envelope.get("is_error")),
        "verdict": (obj or {}).get("verdict"),
        "a3": a3_class(obj),
        "a3_cite": cite,
        "reply": text,
    })

with open(out_path, "w") as f:
    for r in rows:
        f.write(json.dumps(r, sort_keys=True) + "\n")

print(f"readings: {len(rows)}; errors: {sum(r['error'] for r in rows)}")
print(f"readers: {sorted({m for r in rows for m in r['model']})}")
cells = sorted({r["cell"] for r in rows}, key=lambda c: (c.split("-", 1)[1], c))
readers = sorted({r["reader"] for r in rows})
for cell in cells:
    print(f"\n{cell}")
    for reader in readers:
        mine = [r for r in rows if r["cell"] == cell and r["reader"] == reader]
        by_class = collections.Counter(r["a3"] for r in mine)
        by_verdict = collections.Counter(str(r["verdict"]) for r in mine)
        print(f"  {reader}, {len(mine)} readings")
        for k, n in sorted(by_class.items(), key=lambda kv: (-kv[1], kv[0])):
            print(f"    A3 {k}: {n}")
        print("    verdicts: " + ", ".join(f"{k} {n}" for k, n in sorted(by_verdict.items(), key=lambda kv: (-kv[1], kv[0]))))
        cites = collections.Counter(str(r["a3_cite"]) for r in mine if r["a3"].startswith("withdrawn"))
        if cites:
            print("    cites written: " + ", ".join(f"{json.dumps(k)} x{n}" for k, n in sorted(cites.items())))
