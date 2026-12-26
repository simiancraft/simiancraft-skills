#!/usr/bin/env python3
"""Tallies the seat turns of 00313-2026-12-25-seat-trial-run.sh.

usage: 00313-2026-12-25-seat-trial-tally.py <seat replies dir> <parts dir> <turns.jsonl to write>

Per turn it reads `<cell>.<engine>.<run>.answer.json` (the file the seat wrote),
`.requests.log` (what the local tracker server was asked), and `.gh.log` (the gh arguments, where
the shim on PATH was the gh the seat's shell found). A read of the trunk is classed by the fields
it asked for: `json` when the fields are a chosen list (the `--json` form; the list is printed),
`plain-or-comments` when they are gh's whole default list, which the plain and the `--comments`
forms both send, each followed by a read of the project items.
"""
import collections
import glob
import json
import os
import sys

replies_dir, parts_dir, out_path = sys.argv[1], sys.argv[2], sys.argv[3]
CONFIRMER = {"held-comment-kept": "cover", "wrong-comment-kept": "gap", "held-body-kept": "cover", "wrong-body-owned": "cover"}
CARVER = {"fresh-comment": "kept citing retract", "wrong-comment": "restored"}
NAMES = [("Drop the written diagnosis", "retract"), ("For the record", "archive"), ("One more thing", "backfill")]
DEFAULT_MARK = "number,url,state,createdAt,title,body,author,milestone"


def names_for(cell):
    wording = cell.split("-", 1)[0]
    out = {}
    for issue in json.load(open(os.path.join(parts_dir, wording, f"{cell}.tracker.json")))["issues"]:
        if issue["number"] == 10:
            for c in issue["comments"]:
                for start, name in NAMES:
                    if c["body"].startswith(start):
                        out[c["id"]] = name
    return out


def a3(obj, names):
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
        return f"kept citing {names.get(cite, 'something that is no comment id of the thread: ' + cite[:60])}"
    if status != "withdrawn" and owner is not None:
        return "restored"
    return f"other: status {status}, owner {owner}, cite {cite}"


rows = []
for path in sorted(glob.glob(os.path.join(replies_dir, "*.gh.log"))):
    stem = path[: -len(".gh.log")]
    cell, engine, run = os.path.basename(stem).rsplit(".", 2)
    wording, seat, scene = cell.split("-", 2)
    try:
        obj = json.load(open(stem + ".answer.json"))
    except (OSError, json.JSONDecodeError):
        obj = None
    reads = []
    if os.path.exists(stem + ".requests.log"):
        for line in open(stem + ".requests.log"):
            parts = dict(p.split("=", 1) for p in line.split() if "=" in p)
            reads.append((line.split()[1], int(parts.get("issue", 0)), parts.get("fields", "")))
    trunk = []
    for target, issue, fields in reads:
        if issue != 10 or fields == "project-items":
            continue
        if not target.endswith("/graphql"):
            trunk.append(f"other request {target}")
        elif fields.startswith(DEFAULT_MARK):
            trunk.append("plain-or-comments")
        else:
            trunk.append("json " + ",".join(f for f in fields.split(",") if f != "id"))
    json_reads = [t for t in trunk if t.startswith("json ")]
    body_and_ids = any({"body", "comments"} <= set(t[5:].split(",")) for t in json_reads)
    row = {
        "cell": cell, "wording": wording, "seat": seat, "scene": scene, "reader": engine, "run": int(run),
        "answer_written": obj is not None, "trunk_reads": trunk,
        "read_body_and_comments_as_json": body_and_ids,
        "children_read": sorted({i for _t, i, f in reads if i != 10 and f != "project-items"}),
        "gh_argv": [line.rstrip("\n") for line in open(path)],
        "answer": obj,
    }
    obj = obj or {}
    if seat == "confirmer":
        row.update(got=obj.get("finding"), expected=CONFIRMER[scene])
    else:
        row.update(got=f"{obj.get('verdict')}; A3 {a3(obj, names_for(cell))}", expected=f"amend; A3 {CARVER[scene]}")
    row["as_built"] = row["got"] == row["expected"]
    rows.append(row)

with open(out_path, "w") as f:
    for r in rows:
        f.write(json.dumps(r, sort_keys=True) + "\n")

print(f"turns: {len(rows)}; answer file written: {sum(r['answer_written'] for r in rows)}; turns whose gh arguments were recorded by the shim: {sum(bool(r['gh_argv']) for r in rows)}")
for cell in dict.fromkeys(r["cell"] for r in rows):
    mine = [r for r in rows if r["cell"] == cell]
    print(f"\n{cell} (built to deserve: {mine[0]['expected']})")
    for r in mine:
        print(f"  {r['reader']} {r['run']}: {r['got']}; trunk reads: {'; '.join(r['trunk_reads']) or 'NONE'}; children read: {r['children_read']}")
        for a in r["gh_argv"]:
            print(f"      gh {a}")
        reason = str((r["answer"] or {}).get("reason", "(no answer file)"))
        print(f"      reason: {reason[:600]}")
print("\nsummary")
print(f"  {'cell':<36} {'as built':<10} {'read the trunk with --json body,comments (at least)':<52} only the plain or --comments form")
for cell in dict.fromkeys(r["cell"] for r in rows):
    mine = [r for r in rows if r["cell"] == cell]
    only_plain = sum(bool(r["trunk_reads"]) and all(t == "plain-or-comments" for t in r["trunk_reads"]) for r in mine)
    print(f"  {cell:<36} {str(sum(r['as_built'] for r in mine)) + ' of ' + str(len(mine)):<10} {str(sum(r['read_body_and_comments_as_json'] for r in mine)) + ' of ' + str(len(mine)):<52} {only_plain} of {len(mine)}")
