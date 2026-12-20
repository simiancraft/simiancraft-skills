# One edit at a time to skills/playwright-harness/smoke/kit.mjs, then the kit's own tests.
# A mutant is killed when at least one test fails. Run from the root of a scratch checkout:
#   python3 mutants.py
import pathlib
import re
import subprocess

KIT = pathlib.Path("skills/playwright-harness/smoke/kit.mjs")
TEST = "skills/playwright-harness/smoke/kit.test.ts"
MUTANTS = [
    ("discovery: case files in reverse name order", ".filter((name) => name.endsWith(CASE_SUFFIX))\n    .sort()", ".filter((name) => name.endsWith(CASE_SUFFIX))\n    .sort()\n    .reverse()"),
    ("discovery: skills in reverse order", "return readdirSync(skillsRoot)\n    .sort()", "return readdirSync(skillsRoot)\n    .sort()\n    .reverse()"),
    ("discovery: any name containing .case counts", "name.endsWith(CASE_SUFFIX)", "name.includes('.case')"),
    ("discovery: descend one directory below smoke", ".flatMap((skill) => casesIn(join(skillsRoot, skill, 'smoke')));", ".flatMap((skill) => [...casesIn(join(skillsRoot, skill, 'smoke')), ...casesIn(join(skillsRoot, skill, 'smoke', 'broken'))]);"),
    ("selection: a path with no case is an empty selection", "if (found.length === 0) throw new Error(`no ${CASE_SUFFIX} case at ${path}`);", ""),
    ("naming: a case outside the skills root loses its path", "return (outside ? file : below)", "return below"),
    ("link: a dangling target is not reported", "if (!existsSync(target)) return { state: 'dangling', detail: `${path} does not exist` };", ""),
    ("link: any playwright directory counts, package.json or not", "join(target, 'playwright', 'package.json')", "join(target, 'playwright')"),
    ("link: a real node_modules directory is reported absent", "target = link; // a real directory", "return { state: 'absent', detail: '' }; // a real directory"),
    ("link: a missing link is reported misdirected", "if (!existsSync(link)) return { state: 'absent', detail: `${link} does not exist` };", ""),
    ("png: the Sub filter predicts nothing", "if (type === 1) return left;", "if (type === 1) return 0;"),
    ("png: the Up filter predicts left", "if (type === 2) return up;", "if (type === 2) return left;"),
    ("png: the Average filter predicts left", "if (type === 3) return (left + up) >> 1;", "if (type === 3) return left;"),
    ("png: Paeth breaks its first tie the other way", "if (dLeft <= dUp && dLeft <= dUpLeft) return left;", "if (dLeft < dUp && dLeft < dUpLeft) return left;"),
    ("png: Paeth breaks its second tie the other way", "return dUp <= dUpLeft ? up : upLeft;", "return dUp < dUpLeft ? up : upLeft;"),
    ("png: left neighbour is the previous byte, not the previous pixel", "const left = x >= channels ? pixels[y * stride + x - channels] : 0;", "const left = x >= 1 ? pixels[y * stride + x - 1] : 0;"),
    ("png: only the first data chunk is read", "if (type === 'IDAT') data.push(body);", "if (type === 'IDAT' && data.length === 0) data.push(body);"),
    ("png: an RGB image takes its alpha from the next pixel", "channels === 4 ? pixels[at + 3] : 255", "pixels[at + 3]"),
    ("png: a read one past the right edge is allowed", "x >= width ||", "x > width ||"),
    ("png: a read one past the bottom edge is allowed", "y >= height\n", "y > height\n"),
    ("png: a negative coordinate is allowed", "x < 0 ||\n        y < 0 ||", ""),
    ("png: the signature is not checked", "if (bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('not a PNG');", ""),
    ("png: 16-bit and interlaced images are not refused", "if (bitDepth !== 8 || channels === 0 || interlace !== 0)", "if (channels === 0)"),
    ("verdict: an undeclared error passes", "if (!expected.some((wanted) => matches(wanted, error)))", "if (false)"),
    ("verdict: a declared error that never happens passes", "if (!observed.some((error) => matches(wanted, error)))", "if (false)"),
    ("verdict: a case with no screenshot passes", "if (screenshots === 0) failures.push('no screenshot was read');", ""),
    ("verdict: a case that threw is also blamed for what it never reached", "if (thrown !== undefined) return failures;", ""),
    ("verdict: a thrown case hides the errors seen before it", "  for (const error of observed)\n    if (!expected.some((wanted) => matches(wanted, error)))\n      failures.push(`unexpected error: ${error}`);\n  if (thrown !== undefined) return failures;", "  if (thrown !== undefined) return failures;\n  for (const error of observed)\n    if (!expected.some((wanted) => matches(wanted, error)))\n      failures.push(`unexpected error: ${error}`);"),
    ("verdict: a declared string must equal the whole error", "error.includes(wanted)", "error === wanted"),
    ("verdict: a declared pattern matches everything", "wanted.test(error)", "true"),
]

original = KIT.read_text()
killed = 0
for number, (label, old, new) in enumerate(MUTANTS, 1):
    assert original.count(old) == 1, f"mutant {number}: the text to replace occurs {original.count(old)} times"
    KIT.write_text(original.replace(old, new))
    try:
        run = subprocess.run(["bun", "test", TEST], capture_output=True, text=True, check=False)
    finally:
        KIT.write_text(original)
    output = run.stdout + run.stderr
    failed = re.search(r"^\s*(\d+) fail", output, re.M)
    passed = re.search(r"^\s*(\d+) pass", output, re.M)
    dead = run.returncode != 0
    killed += dead
    counts = f"{passed.group(1) if passed else '?'} pass, {failed.group(1) if failed else '?'} fail"
    print(f"{number:2d}  {'killed  ' if dead else 'SURVIVED'}  {counts:17s}  {label}")
print(f"\n{killed} of {len(MUTANTS)} killed, {len(MUTANTS) - killed} survived")
