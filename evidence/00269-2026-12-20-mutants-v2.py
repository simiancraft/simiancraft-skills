# One edit at a time to skills/playwright-harness/smoke/kit.mjs or to the sub-path case, then the kit's own tests.
# Edits 1 to 30 are those of 00269-2026-12-20-mutants.py (the thirtieth rewritten for the head's comparison);
# 31 to 40 are new.
# A mutant is killed when at least one test fails. Run from the root of a scratch checkout:
#   python3 mutants-v2.py
import pathlib
import re
import subprocess

KIT = pathlib.Path("skills/playwright-harness/smoke/kit.mjs")
CASE = pathlib.Path("skills/playwright-harness/smoke/static-sub-path.case.mjs")
TEST = "skills/playwright-harness/smoke/kit.test.ts"
MUTANTS = [
    (KIT, "discovery: case files in reverse name order", ".filter((name) => name.endsWith(CASE_SUFFIX))\n    .sort()", ".filter((name) => name.endsWith(CASE_SUFFIX))\n    .sort()\n    .reverse()"),
    (KIT, "discovery: skills in reverse order", "return readdirSync(skillsRoot)\n    .sort()", "return readdirSync(skillsRoot)\n    .sort()\n    .reverse()"),
    (KIT, "discovery: any name containing .case counts", "name.endsWith(CASE_SUFFIX)", "name.includes('.case')"),
    (KIT, "discovery: descend one directory below smoke", ".flatMap((skill) => casesIn(join(skillsRoot, skill, 'smoke')));", ".flatMap((skill) => [...casesIn(join(skillsRoot, skill, 'smoke')), ...casesIn(join(skillsRoot, skill, 'smoke', 'broken'))]);"),
    (KIT, "selection: a path with no case is an empty selection", "if (found.length === 0) throw new Error(`no ${CASE_SUFFIX} case at ${path}`);", ""),
    (KIT, "naming: a case outside the skills root loses its path", "return (outside ? file : below)", "return below"),
    (KIT, "link: a dangling target is not reported", "if (!existsSync(target)) return { state: 'dangling', detail: `${path} does not exist` };", ""),
    (KIT, "link: any playwright directory counts, package.json or not", "join(target, 'playwright', 'package.json')", "join(target, 'playwright')"),
    (KIT, "link: a real node_modules directory is reported absent", "target = link; // a real directory", "return { state: 'absent', detail: '' }; // a real directory"),
    (KIT, "link: a missing link is reported misdirected", "if (!existsSync(link)) return { state: 'absent', detail: `${link} does not exist` };", ""),
    (KIT, "png: the Sub filter predicts nothing", "if (type === 1) return left;", "if (type === 1) return 0;"),
    (KIT, "png: the Up filter predicts left", "if (type === 2) return up;", "if (type === 2) return left;"),
    (KIT, "png: the Average filter predicts left", "if (type === 3) return (left + up) >> 1;", "if (type === 3) return left;"),
    (KIT, "png: Paeth breaks its first tie the other way", "if (dLeft <= dUp && dLeft <= dUpLeft) return left;", "if (dLeft < dUp && dLeft < dUpLeft) return left;"),
    (KIT, "png: Paeth breaks its second tie the other way", "return dUp <= dUpLeft ? up : upLeft;", "return dUp < dUpLeft ? up : upLeft;"),
    (KIT, "png: left neighbour is the previous byte, not the previous pixel", "const left = x >= channels ? pixels[y * stride + x - channels] : 0;", "const left = x >= 1 ? pixels[y * stride + x - 1] : 0;"),
    (KIT, "png: only the first data chunk is read", "if (type === 'IDAT') data.push(body);", "if (type === 'IDAT' && data.length === 0) data.push(body);"),
    (KIT, "png: an RGB image takes its alpha from the next pixel", "channels === 4 ? pixels[at + 3] : 255", "pixels[at + 3]"),
    (KIT, "png: a read one past the right edge is allowed", "x >= width ||", "x > width ||"),
    (KIT, "png: a read one past the bottom edge is allowed", "y >= height\n", "y > height\n"),
    (KIT, "png: a negative coordinate is allowed", "x < 0 ||\n        y < 0 ||", ""),
    (KIT, "png: the signature is not checked", "if (bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('not a PNG');", ""),
    (KIT, "png: 16-bit and interlaced images are not refused", "if (bitDepth !== 8 || channels === 0 || interlace !== 0)", "if (channels === 0)"),
    (KIT, "verdict: an undeclared error passes", "if (!expected.some((wanted) => matches(wanted, error)))", "if (false)"),
    (KIT, "verdict: a declared error that never happens passes", "if (!observed.some((error) => matches(wanted, error)))", "if (false)"),
    (KIT, "verdict: a case with no screenshot passes", "if (screenshots === 0) failures.push('no screenshot was read');", ""),
    (KIT, "verdict: a case that threw is also blamed for what it never reached", "if (thrown !== undefined) return failures;", ""),
    (KIT, "verdict: a thrown case hides the errors seen before it", "  for (const error of observed)\n    if (!expected.some((wanted) => matches(wanted, error)))\n      failures.push(`unexpected error: ${error}`);\n  if (thrown !== undefined) return failures;", "  if (thrown !== undefined) return failures;\n  for (const error of observed)\n    if (!expected.some((wanted) => matches(wanted, error)))\n      failures.push(`unexpected error: ${error}`);"),
    (KIT, "verdict: a declared string must equal the whole error", "error.includes(wanted)", "error === wanted"),
    (KIT, "verdict: a declared pattern matches everything", "new RegExp(wanted).test(error)", "true"),
    (KIT, 'verdict: a pattern is tested in place, not on a copy (the comparison of 9157e6a)', 'new RegExp(wanted).test(error)', 'wanted.test(error)'),
    (KIT, "verdict: the copy drops the pattern's flags", 'new RegExp(wanted).test(error)', 'new RegExp(wanted.source).test(error)'),
    (KIT, 'verdict: the copy drops only the sticky flag', 'new RegExp(wanted).test(error)', "new RegExp(wanted.source, wanted.flags.replace('y', '')).test(error)"),
    (KIT, 'verdict: the copy drops only the global flag', 'new RegExp(wanted).test(error)', "new RegExp(wanted.source, wanted.flags.replace('g', '')).test(error)"),
    (CASE, 'sub-path case: the script pattern of 9157e6a', '/^console: Failed to load resource: the server responded with a status of 404 \\(File not found\\) \\(http:\\/\\/127\\.0\\.0\\.1:\\d+\\/_app\\/app\\.js\\)$/', '/status of 404.*\\/_app\\/app\\.js\\)$/'),
    (CASE, 'sub-path case: the stylesheet pattern of 9157e6a', '/^console: Failed to load resource: the server responded with a status of 404 \\(File not found\\) \\(http:\\/\\/127\\.0\\.0\\.1:\\d+\\/static\\/style\\.css\\)$/', '/status of 404.*\\/static\\/style\\.css\\)$/'),
    (CASE, 'sub-path case: the script pattern allows any path before /_app/app.js', '\\d+\\/_app\\/app\\.js\\)$/', '\\d+.*\\/_app\\/app\\.js\\)$/'),
    (CASE, 'sub-path case: the script pattern is not anchored at its end', '\\/_app\\/app\\.js\\)$/', '\\/_app\\/app\\.js/'),
    (CASE, 'sub-path case: the stylesheet pattern is not anchored at its start', '/^console: Failed to load resource: the server responded with a status of 404 \\(File not found\\) \\(http:\\/\\/127\\.0\\.0\\.1:\\d+\\/static', '/console: Failed to load resource: the server responded with a status of 404 \\(File not found\\) \\(http:\\/\\/127\\.0\\.0\\.1:\\d+\\/static'),
    (CASE, "sub-path case: the run's own exact comparison is switched off", "    if ([...errors].sort().join('\\n') !== wanted.join('\\n'))", '    if (false)'),
]

killed = 0
for number, (file, label, old, new) in enumerate(MUTANTS, 1):
    original = file.read_text()
    assert original.count(old) == 1, f"mutant {number}: the text to replace occurs {original.count(old)} times"
    file.write_text(original.replace(old, new))
    try:
        run = subprocess.run(["bun", "test", TEST], capture_output=True, text=True, check=False)
    finally:
        file.write_text(original)
    output = run.stdout + run.stderr
    failed = re.search(r"^\s*(\d+) fail", output, re.M)
    passed = re.search(r"^\s*(\d+) pass", output, re.M)
    dead = run.returncode != 0
    killed += dead
    counts = f"{passed.group(1) if passed else '?'} pass, {failed.group(1) if failed else '?'} fail"
    print(f"{number:2d}  {'killed  ' if dead else 'SURVIVED'}  {counts:17s}  {label}")
    if dead and number > 30:
        for line in dict.fromkeys(re.findall(r"^\(fail\) .*$", output, re.M)):
            print(f"      {line}")
print(f"\n{killed} of {len(MUTANTS)} killed, {len(MUTANTS) - killed} survived")
