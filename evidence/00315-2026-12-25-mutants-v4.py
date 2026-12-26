#!/usr/bin/env python3
"""mutants-v4.py <scratch checkout of the head> [id,id,...]  (v3 with L24 and L30 found by their new text and L43 to L61 added for the third revision; ids R1 to R7 and L1 to L27 keep their meaning from v2; six of them are
found by new text, listed under REWORDED, because the revision changed the lines they edit; L28 to L42 are new; there is no L26)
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
  "    inCopy('add', '--all');\n", "    inCopy('add', '--update');\n"),
 ('L7', LANE, "keepUncommittedWork: stage nothing, so the work tree commit holds the index",
  "    inCopy('add', '--all');\n", ""),
 ('L8', LANE, "keepUncommittedWork: the work tree commit has the index commit as its only parent",
  "    `uncommitted work in the lane for #${issue}`,\n    head,\n", "    `uncommitted work in the lane for #${issue}`,\n"),
 ('L9', LANE, "keepUncommittedWork: never reuse an earlier ref",
  "  if (before) return before[0];\n", ""),
 ('L10', LANE, "keepUncommittedWork: reuse any earlier ref of the issue",
  "        held === tree &&\n        first === head &&\n        second !== undefined &&\n        sh(ctx, ['git', 'rev-parse', `${second}^{tree}`]) === staged,",
  "        Boolean(held && first && second),"),
 ('L11', LANE, "keepUncommittedWork: reuse ignores HEAD",
  "        first === head &&\n", "        first !== undefined &&\n"),
 ('L12', LANE, "keepUncommittedWork: reuse ignores the work tree's tree",
  "        held === tree &&\n", "        held !== undefined &&\n"),
 ('L13', LANE, "keepUncommittedWork: write no ref",
  "  sh(ctx, ['git', 'update-ref', ref, sha], dir);\n  return ref;", "  return ref;"),
 ('L14', LANE, "keepUncommittedWork: look for earlier refs of every issue",
  "['git', 'for-each-ref', '--format=%(refname) %(tree) %(parent)', refs])",
  "['git', 'for-each-ref', '--format=%(refname) %(tree) %(parent)', 'refs/loop/rescued/'])"),
 # ---- edits added for the revision (v2) ----
 ('L15', LANE, "keepUncommittedWork: reuse ignores the index's tree",
  "        sh(ctx, ['git', 'rev-parse', `${second}^{tree}`]) === staged,", "        true,"),
 ('L16', LANE, "keepUncommittedWork: both trees written through the lane's own index",
  "      sh(ctx, ['env', `GIT_INDEX_FILE=${copy}`, 'git', ...args], dir);", "      sh(ctx, ['git', ...args], dir);"),
 ('L17', LANE, "keepUncommittedWork: the index commit is given the work tree's tree",
  "    commit(staged, `the index of the lane for #${issue}`, head),", "    commit(tree, `the index of the lane for #${issue}`, head),"),
 ('L18', LANE, "keepUncommittedWork: no check for an unresolved merge",
  "  if (sh(ctx, ['git', 'ls-files', '--unmerged'], dir))\n    throw new Error('its index holds an unresolved merge, which no commit can hold');\n", ""),
 ('L19', LANE, "keepUncommittedWork: the scratch copy of the index is left behind",
  "    rmSync(scratch, { recursive: true, force: true });\n", ""),
 ('L20', LANE, "keepUncommittedWork: the index commit has no parent",
  "    commit(staged, `the index of the lane for #${issue}`, head),", "    commit(staged, `the index of the lane for #${issue}`),"),
 ('L21', LANE, "keepUncommittedWork: the index's tree is read after the work tree is staged",
  "    staged = inCopy('write-tree');\n    inCopy('add', '--all');\n", "    inCopy('add', '--all');\n    staged = inCopy('write-tree');\n"),
 ('L22', LANE, "keepUncommittedWork: the parents are swapped (the index commit first, HEAD second)",
  "    head,\n    commit(staged, `the index of the lane for #${issue}`, head),\n", "    commit(staged, `the index of the lane for #${issue}`, head),\n    head,\n"),
 ('L23', LANE, "keepUncommittedWork: the lane's index is not copied (the trees start from an empty index)",
  "    if (existsSync(index)) copyFileSync(index, copy);\n", ""),
 ('L24', LANE, "keepUncommittedWork: the scratch copy is removed only when the trees were written",
  "    tree = inCopy('write-tree');\n  } finally {\n    rmSync(scratch, { recursive: true, force: true });\n  }",
  "    tree = inCopy('write-tree');\n    rmSync(scratch, { recursive: true, force: true });\n  } finally {\n  }"),
 ('L25', LANE, "removeDirtyLane: the log line gives the first line of the failure, not the last",
  "its uncommitted work could not be kept under a ref (${(error as Error).message.split('\\n').slice(-1)[0]})`,", "its uncommitted work could not be kept under a ref (${(error as Error).message.split('\\n')[0]})`,"),
 ('L27', LANE, "keepUncommittedWork: no work tree commit is made; the ref points at the index commit",
  "  const sha = commit(\n    tree,\n    `uncommitted work in the lane for #${issue}`,\n    head,\n    commit(staged, `the index of the lane for #${issue}`, head),\n  );",
  "  const sha = commit(staged, `the index of the lane for #${issue}`, head);"),
]

# ---- the same edits, found by the text the lines have at this head ----
REWORDED = {
 'L6': ("    inCopy('add', '--all', '--sparse');\n", "    inCopy('add', '--update', '--sparse');\n"),
 'L7': ("    inCopy('add', '--all', '--sparse');\n", ""),
 'L16': ("      shUntrimmed(ctx, ['env', `GIT_INDEX_FILE=${copy}`, 'git', ...args], dir);", "      shUntrimmed(ctx, ['git', ...args], dir);"),
 'L21': ([("    staged = inCopy('write-tree').trim();\n", ""),
          ("    inCopy('add', '--all', '--sparse');\n", "    inCopy('add', '--all', '--sparse');\n    staged = inCopy('write-tree').trim();\n")], None),
 'L23': ("    if (existsSync(index)) {\n      copyFileSync(index, copy);", "    if (false) {\n      copyFileSync(index, copy);"),
 'L24': ("    tree = inCopy('write-tree').trim();\n  } finally {\n    rmSync(scratch, { recursive: true, force: true });\n  }",
         "    tree = inCopy('write-tree').trim();\n    rmSync(scratch, { recursive: true, force: true });\n  } finally {\n  }"),
}
M = [(i, f, w, *REWORDED.get(i, (o, n))) for i, f, w, o, n in M]
# ---- edits added for the second revision (v3) ----
M += [
 ('L28', LANE, "keepUncommittedWork: the assume-unchanged mark is never taken off in the copy",
  "    unmark(\n      '--no-assume-unchanged',\n      marked.filter((entry) => entry[0] !== 'S'),\n    );\n", ""),
 ('L29', LANE, "keepUncommittedWork: the skip-worktree mark is never taken off in the copy",
  "    unmark(\n      '--no-skip-worktree',\n      marked.filter((entry) => entry[0].toUpperCase() === 'S'),\n    );\n", ""),
 ('L30', LANE, "keepUncommittedWork: the marks come off for a file that is not on disk too",
  " && present(join(dir, entry.slice(2))));", ");"),
 ('L31', LANE, "keepUncommittedWork: skip-worktree is not taken off an entry that carries both marks (tag `s`)",
  "marked.filter((entry) => entry[0].toUpperCase() === 'S'),", "marked.filter((entry) => entry[0] === 'S'),"),
 ('L32', LANE, "keepUncommittedWork: assume-unchanged is not taken off an entry that carries both marks (tag `s`)",
  "marked.filter((entry) => entry[0] !== 'S'),", "marked.filter((entry) => entry[0] !== 'S' && entry[0] !== 's'),"),
 ('L33', LANE, "keepUncommittedWork: `git add --all` without `--sparse`",
  "    inCopy('add', '--all', '--sparse');\n", "    inCopy('add', '--all');\n"),
 ('L34', LANE, "keepUncommittedWork: the copy of the index keeps the time it was made",
  "      utimesSync(copy, atime, mtime);\n", ""),
 ('L35', LANE, "keepUncommittedWork: no refusal when staging leaves a path out",
  "    if (left.length > 0)\n", "    if (false)\n"),
 ('L36', LANE, "keepUncommittedWork: the check after staging reads the first status column, not the second",
  ".filter((line) => line && line[1] !== ' ');", ".filter((line) => line && line[0] !== ' ');"),
 ('L37', LANE, "keepUncommittedWork: the check after staging passes over untracked paths",
  ".filter((line) => line && line[1] !== ' ');", ".filter((line) => line && line[1] !== ' ' && line[1] !== '?');"),
 ('L38', LANE, "keepUncommittedWork: each call of 500 paths drops its last one",
  "entries.slice(at, at + 500).map((e) => e.slice(2))", "entries.slice(at, at + 499).map((e) => e.slice(2))"),
 ('L39', LANE, "keepUncommittedWork: only lowercase tags count as marked (a plain skip-worktree entry, tag `S`, does not)",
  "/^[Sa-z]/.test(entry)", "/^[a-z]/.test(entry)"),
 ('L40', LANE, "keepUncommittedWork: git's output in the copy is read trimmed",
  "      shUntrimmed(ctx, ['env', `GIT_INDEX_FILE=${copy}`, 'git', ...args], dir);", "      sh(ctx, ['env', `GIT_INDEX_FILE=${copy}`, 'git', ...args], dir);"),
 ('L41', LANE, "present: a path that cannot be inspected counts as absent, whatever the reason",
  "    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;\n    throw error;\n  }\n}\n\n/** Whether the base branch",
  "    return false;\n  }\n}\n\n/** Whether the base branch"),
 ('L42', LANE, "keepUncommittedWork: the marks come off in the copy, but the files are staged through the lane's own index",
  "    inCopy('add', '--all', '--sparse');\n", "    sh(ctx, ['git', 'add', '--all', '--sparse'], dir);\n"),
]
# ---- v4: the third revision (c3e4c7d) changed the line L30 edits; it is found by its new text ----
M = [(i, f, w, *({'L30': ("    const marked = marks.filter((entry) => held.has(entry.slice(2)));\n", "    const marked = marks;\n"),
                   'L24': ("  } finally {\n    rmSync(scratch, { recursive: true, force: true });\n  }", "    rmSync(scratch, { recursive: true, force: true });\n  } finally {\n  }")}.get(i, (o, n)))) for i, f, w, o, n in M]
# ---- edits added for the third revision (v4): the walk of the disk and the lookup of each file ----
M += [
 ('L43', LANE, "keepUncommittedWork: no refusal for a file on disk that is in neither list",
  "    if (missed.length > 0)\n", "    if (false)\n"),
 ('L44', LANE, "keepUncommittedWork: an ignored file counts as not kept",
  "!kept.has(path) && !ignored.has(path)", "!kept.has(path)"),
 ('L45', LANE, "keepUncommittedWork: the ignored list is asked for without `--exclude-standard`",
  "inCopy('ls-files', '--others', '--ignored', '--exclude-standard', '-z')", "inCopy('ls-files', '--others', '--ignored', '-z')"),
 ('L46', LANE, "keepUncommittedWork: the kept paths are read from the index's tree, not the working tree's",
  "['git', 'ls-tree', '-r', '-z', '--name-only', tree]", "['git', 'ls-tree', '-r', '-z', '--name-only', staged]"),
 ('L47', LANE, "keepUncommittedWork: the kept paths are read without `-r` (top level only)",
  "['git', 'ls-tree', '-r', '-z', '--name-only', tree]", "['git', 'ls-tree', '-z', '--name-only', tree]"),
 ('L48', LANE, "heldOnDisk: directories are not entered",
  "      if (entry.isDirectory()) pending.push(path);\n", "      if (entry.isDirectory()) continue;\n"),
 ('L49', LANE, "heldOnDisk: a named pipe, a socket, and a device count as files",
  "      else if (entry.isFile() || entry.isSymbolicLink()) files.add(path);", "      else files.add(path);"),
 ('L50', LANE, "heldOnDisk: a link does not count",
  "      else if (entry.isFile() || entry.isSymbolicLink()) files.add(path);", "      else if (entry.isFile()) files.add(path);"),
 ('L51', LANE, "heldOnDisk: the root's own `.git` is walked like any entry",
  "      if (here === '' && entry.name === '.git') continue;\n", ""),
 ('L52', LANE, "heldOnDisk: an entry named `.git` is passed over at any depth",
  "      if (here === '' && entry.name === '.git') continue;\n", "      if (entry.name === '.git') continue;\n"),
 ('L53', LANE, "heldOnDisk: a directory that cannot be read is passed over",
  "      throw new Error(\n        `its directory ${JSON.stringify(here || '.')} cannot be read (${(error as NodeJS.ErrnoException).code})`,\n      );\n", "      continue;\n"),
 ('L54', LANE, "keepUncommittedWork: no refusal for a marked entry whose name is not UTF-8 text",
  "    if (unnamed)\n", "    if (false)\n"),
 ('L55', LANE, "keepUncommittedWork: the files not kept are not sorted before one is named",
  "!ignored.has(path)).sort();", "!ignored.has(path));"),
 ('L56', LANE, "keepUncommittedWork: no marked entry counts as on disk (no mark comes off)",
  "    const marked = marks.filter((entry) => held.has(entry.slice(2)));\n", "    const marked = marks.filter(() => false);\n"),
 ('L57', LANE, "keepUncommittedWork: the refusal names the last file not kept, not the first",
  "JSON.stringify(missed[0])} among them", "JSON.stringify(missed[missed.length - 1])} among them"),
 ('L58', LANE, "keepUncommittedWork: the ignored list is read through the lane's own index, not the copy",
  "inCopy('ls-files', '--others', '--ignored', '--exclude-standard', '-z')", "shUntrimmed(ctx, ['git', 'ls-files', '--others', '--ignored', '--exclude-standard', '-z'], dir)"),
 ('L59', LANE, "keepUncommittedWork: the refusal counts one file too few",
  "`${missed.length} file(s) in it are neither", "`${missed.length - 1} file(s) in it are neither"),
 ('L60', LANE, "keepUncommittedWork: the disk is walked after the working tree is staged, not before the copy is made",
  [("  const held = heldOnDisk(dir);\n", ""), ("    const marks = inCopy('ls-files', '-v', '-z')", "    const held = heldOnDisk(dir);\n    const marks = inCopy('ls-files', '-v', '-z')")], None),
 ('L61', LANE, "keepUncommittedWork: an `at += 501` step in the unmark calls (every 501st path is skipped)",
  "for (let at = 0; at < entries.length; at += 500)", "for (let at = 0; at < entries.length; at += 501)"),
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
        pairs = old if isinstance(old, list) else [(old, new)]
        n = [src.count(o) for o, _ in pairs]
        if any(c != 1 for c in n):
            print(f'{id_} NOT APPLIED ({n} matches): {what}', flush=True); continue
        total += 1
        edited = src
        for o, r in pairs: edited = edited.replace(o, r)
        open(path, 'w').write(edited)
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
