#!/usr/bin/env python3
"""Tie the device scripts to a commit: every command line in a fenced bash block of
skills/android-emulator-harness/references/device-state.md at that commit must appear in the
capture scripts that were run, and the cited URLs must be the ones the source check fetches.

usage (from a checkout): python3 -I at-head.py <full commit SHA> <capture scripts bundle> <source check script>
Reads the commit with git only; changes nothing.
"""
import re, subprocess, sys

sha, bundle, srccheck = sys.argv[1:4]
DOC = "skills/android-emulator-harness/references/device-state.md"
git = lambda *a: subprocess.run(("git",) + a, check=True, capture_output=True, text=True).stdout
print(f"commit        {git('rev-parse', sha).strip()}")
print(f"blob of {DOC}  {git('rev-parse', sha + ':' + DOC).strip()}")
doc = git("show", f"{sha}:{DOC}")
scripts = open(bundle).read()
squash = lambda s: re.sub(r"\s+", " ", s).strip()
hay = squash(scripts.replace("\\$ADB", "$ADB").replace('\\"', '"'))

# fenced bash blocks: join continuation lines, drop trailing comments and comment-only lines
cmds, inblock, buf, start = [], False, "", 0
for n, line in enumerate(doc.split("\n"), 1):
    if re.match(r"^\s*```bash\s*$", line):
        inblock = True; continue
    if inblock and re.match(r"^\s*```\s*$", line):
        inblock = False; continue
    if not inblock:
        continue
    if not buf:
        start = n
    if line.rstrip().endswith("\\"):
        buf += line.rstrip()[:-1] + " "; continue
    full = squash(buf + line); buf = ""
    full = squash(re.sub(r"\s+#\s.*$", "", full))
    if full and not full.startswith("#"):
        cmds.append((start, full))

missing = 0
print(f"\n## {len(cmds)} command lines in the fenced bash blocks at this commit")
for n, c in cmds:
    needle = squash(c)
    found = needle in hay
    how = "as written"
    if not found:
        # the demo function's body, and commands the scripts wrap in run '...' with the same words
        inner = needle.replace("demo() { ", "").replace("; }", "")
        if inner in hay:
            found, how = True, "the function body, as written"
    missing += 0 if found else 1
    print(f"{'ok  ' if found else 'MISS'} line {n:3}: {c}\n       {how if found else 'not found in the scripts'}")
print(f"\n{len(cmds)} command lines, {missing} not found in the scripts")

# the URLs the frontmatter cites against the pages the source check names
cited = sorted(set(u.split("#")[0] for u in re.findall(r"https://[^\s)]+", doc.split("\n---\n")[0])))
src = open(srccheck).read()
consts = dict(re.findall(r'^([A-Z0-9]+) = "(https://[^"]+)"', src, re.M))
gs = re.search(r'^GS = "([^"]+)"', src, re.M).group(1); tuner = re.search(r'^TUNER = "([^"]+)"', src, re.M).group(1)
for name, tmpl, arg in re.findall(r'^([A-Z0-9]+) = (GS|TUNER) % "([^"]+)"', src, re.M):
    consts[name] = (gs if tmpl == "GS" else tuner) % arg
checked = sorted(set(consts.values()) - {gs, tuner})
print(f"\n## URLs: {len(cited)} cited in the frontmatter at this commit, {len(checked)} fetched by the source check")
for u in cited:
    print(f"{'ok  ' if u in checked else 'MISS'} {u}")
extra = [u for u in checked if u not in cited]
for u in extra:
    print(f"also fetched, not cited: {u}")
uncovered = [u for u in cited if u not in checked]
print(f"{len(uncovered)} cited URLs the source check does not fetch")
sys.exit(1 if missing or uncovered else 0)
