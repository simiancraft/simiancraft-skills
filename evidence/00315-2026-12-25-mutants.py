#!/usr/bin/env python3
"""mutants.py <scratch checkout of the head>
One text edit at a time to the two production files of the change; after each, the committed
lane-work.test.ts runs whole. Prints, per edit, whether a test failed and which. Restores the file."""
import subprocess, sys, os, re
co = sys.argv[1]
lib = os.path.join(co, 'skills/fix-github-issue/lib')
LANE, RESUME = 'lane.ts', 'resume.ts'
M = [
 ('R1', RESUME, "drop `judged === dir`: a sibling judged through a standing parent is rescued too",
  "if (judged === dir && isClosed(ctx, Number(issue))) {", "if (isClosed(ctx, Number(issue))) {"),
 ('R2', RESUME, "rescue when the state is anything but CLOSED",
  "?.state === 'CLOSED';", "?.state !== 'CLOSED';"),
 ('R3', RESUME, "a state read that throws counts as closed",
  "    if (error instanceof RunStopping || isStopping()) throw error;\n    return false;\n  }\n}\n\n/** Who else holds",
  "    if (error instanceof RunStopping || isStopping()) throw error;\n    return true;\n  }\n}\n\n/** Who else holds"),
 ('R4', RESUME, "do not count the removed lane as cleared",
  "          );\n          repaired++;\n        }\n        continue;", "          );\n        }\n        continue;"),
 ('R5', RESUME, "no `continue` after the closed branch: fall through to the inspection line and the dead letter",
  "          repaired++;\n        }\n        continue;\n      }", "          repaired++;\n        }\n      }"),
 ('R6', RESUME, "log the kept-and-removed line even when the lane stayed",
  "        if (ref) {\n          ctx.log(\n            `reconcile: #${issue} is closed;", "        if (true) {\n          ctx.log(\n            `reconcile: #${issue} is closed;"),
 ('R7', RESUME, "every dirty lane counts as closed",
  "if (judged === dir && isClosed(ctx, Number(issue))) {", "if (judged === dir) {"),
 ('L1', LANE, "removeDirtyLane: no refusal check before staging",
  "  const kept = reuseRefusal(ctx, issue, dir) ?? nestedRefusal(canonicalPath(dir));\n  if (kept) {\n    ctx.log(`  leaving ${dir}: ${kept}`);\n    return null;\n  }\n  let ref: string;",
  "  let ref: string;"),
 ('L2', LANE, "removeDirtyLane: check the lane's ownership only, not a nested checkout",
  "  const kept = reuseRefusal(ctx, issue, dir) ?? nestedRefusal(canonicalPath(dir));\n  if (kept) {\n    ctx.log(`  leaving ${dir}: ${kept}`);\n    return null;\n  }\n  let ref: string;",
  "  const kept = reuseRefusal(ctx, issue, dir);\n  if (kept) {\n    ctx.log(`  leaving ${dir}: ${kept}`);\n    return null;\n  }\n  let ref: string;"),
 ('L3', LANE, "removeDirtyLane: check a nested checkout only, not the lane's ownership",
  "  const kept = reuseRefusal(ctx, issue, dir) ?? nestedRefusal(canonicalPath(dir));\n  if (kept) {\n    ctx.log(`  leaving ${dir}: ${kept}`);\n    return null;\n  }\n  let ref: string;",
  "  const kept = nestedRefusal(canonicalPath(dir));\n  if (kept) {\n    ctx.log(`  leaving ${dir}: ${kept}`);\n    return null;\n  }\n  let ref: string;"),
 ('L4', LANE, "removeDirtyLane: return the ref even when git refused the removal",
  "  return removeLane(ctx, issue, dir) ? ref : null;", "  removeLane(ctx, issue, dir);\n  return ref;"),
 ('L5', LANE, "removeDirtyLane: remove the lane even when the work could not be kept",
  "[0]})`,\n    );\n    return null;\n  }\n  return removeLane(ctx, issue, dir) ? ref : null;",
  "[0]})`,\n    );\n    return removeLane(ctx, issue, dir) ? 'refs/loop/rescued/none' : null;\n  }\n  return removeLane(ctx, issue, dir) ? ref : null;"),
 ('L6', LANE, "keepUncommittedWork: stage tracked files only (`git add --update`)",
  "sh(ctx, ['git', 'add', '--all'], dir);", "sh(ctx, ['git', 'add', '--update'], dir);"),
 ('L7', LANE, "keepUncommittedWork: stage nothing",
  "  sh(ctx, ['git', 'add', '--all'], dir);\n", ""),
 ('L8', LANE, "keepUncommittedWork: a commit with no parent",
  "      tree,\n      '-p',\n      head,\n      '-m',", "      tree,\n      '-m',"),
 ('L9', LANE, "keepUncommittedWork: never reuse an earlier ref",
  "  if (before) return before.split(' ')[0];\n", ""),
 ('L10', LANE, "keepUncommittedWork: reuse any earlier ref of the issue, whatever its tree",
  ".find((line) => line.endsWith(` ${tree} ${head}`));", ".find((line) => line.length > 0);"),
 ('L11', LANE, "keepUncommittedWork: reuse an earlier ref with the same tree on any parent",
  ".find((line) => line.endsWith(` ${tree} ${head}`));", ".find((line) => line.includes(` ${tree} `));"),
 ('L12', LANE, "keepUncommittedWork: reuse an earlier ref with the same parent, whatever its tree",
  ".find((line) => line.endsWith(` ${tree} ${head}`));", ".find((line) => line.endsWith(` ${head}`));"),
 ('L13', LANE, "keepUncommittedWork: write no ref",
  "  sh(ctx, ['git', 'update-ref', ref, sha], dir);\n  return ref;", "  return ref;"),
 ('L14', LANE, "keepUncommittedWork: look for earlier refs of every issue",
  "  const refs = `refs/loop/rescued/issue-${issue}/`;\n  const before = sh(ctx, ['git', 'for-each-ref', '--format=%(refname) %(tree) %(parent)', refs])",
  "  const refs = `refs/loop/rescued/issue-${issue}/`;\n  const before = sh(ctx, ['git', 'for-each-ref', '--format=%(refname) %(tree) %(parent)', 'refs/loop/rescued/'])"),
]
if __name__ == '__main__':
    only = sys.argv[2].split(',') if len(sys.argv) > 2 else None
    def run():
        try:
            p = subprocess.run(['bun', 'test', 'lib/lane-work.test.ts'], cwd=os.path.dirname(lib),
                               capture_output=True, text=True, timeout=180,
                               env={**os.environ, 'NO_COLOR': '1'})
        except subprocess.TimeoutExpired:
            return None, []
        text = p.stdout + p.stderr
        fails = sorted(set(re.findall(r'^\(fail\) (.*?)(?: \[[\d.]+ms\])?$', text, re.M)))
        return p.returncode, fails
    head = subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=co, capture_output=True, text=True).stdout.strip()
    print(f'# checkout HEAD: {head}; each edit is applied to lib/lane.ts or lib/resume.ts, then:')
    print('$ cd skills/fix-github-issue && bun test lib/lane-work.test.ts', flush=True)
    rc, fails = run()
    print(f'unedited: exit {rc}, {len(fails)} failing test(s)', flush=True)
    killed = 0; total = 0
    for id_, f, what, old, new in M:
        if only and id_ not in only: continue
        path = os.path.join(lib, f)
        src = open(path).read()
        n = src.count(old)
        if n != 1:
            print(f'{id_} NOT APPLIED ({n} matches): {what}', flush=True); continue
        total += 1
        open(path, 'w').write(src.replace(old, new))
        try:
            rc, fails = run()
        finally:
            open(path, 'w').write(src)
        if rc is None:
            print(f'{id_} never ended (180 s): {what}', flush=True)
        elif rc == 0:
            print(f'{id_} PASSED (no test noticed): {what}', flush=True)
        else:
            killed += 1
            print(f'{id_} failed {len(fails)} test(s): {what}', flush=True)
            for t in fails: print(f'      - {t}', flush=True)
    print(f'{killed} of {total} edits failed at least one test', flush=True)
