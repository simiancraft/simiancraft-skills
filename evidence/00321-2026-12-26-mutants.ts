// One text edit per row to the shared-table code (skills/fix-github-issue/lib/staleness.ts, or
// config.ts where the row says so), then the module's own test file, then the file is put back.
// Start it from the root of a scratch checkout of the commit under test, never from a checkout
// that is in use: it rewrites the file in place.
//
// Given the path of the table scenes script, each edit the test file lets through is also run
// against those scenes, and the scenes whose lines change are named.
//
//   bun <this file> [table scenes script | -] [first-last | check]
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const STALENESS = 'skills/fix-github-issue/lib/staleness.ts';
const CONFIG = 'skills/fix-github-issue/lib/config.ts';
const TEST = 'skills/fix-github-issue/lib/staleness.test.ts';

type Edit = { label: string; find: string; replace: string; file?: string };
const edits: Edit[] = [
  // The step in staleAgainstBase.
  { label: 'the table hits are not joined to the answer', find: 'return changed.filter((file) => walk.files.has(file) || shared.has(file));', replace: 'return changed.filter((file) => walk.files.has(file));' },
  { label: 'a scan that could not finish is read as no hit', find: "    ctx.log(`shared tables not judged (${shared}); every base change counts as reaching one`);\n    return changed;", replace: "    ctx.log(`shared tables not judged (${shared}); every base change counts as reaching one`);\n    return changed.filter((file) => walk.files.has(file));" },
  { label: 'a scan that could not finish writes no log line', find: "    ctx.log(`shared tables not judged (${shared}); every base change counts as reaching one`);\n", replace: '' },
  { label: 'a hit writes no log line', find: "    ctx.log(`the base reached a table this change names: ${linked.join('; ')}${more}`);\n", replace: '' },
  { label: 'the scan is handed every changed file, release noise included', find: 'const shared = sharedTableHits(ctx, cwd, sinceSha, target, mine, incoming);', replace: 'const shared = sharedTableHits(ctx, cwd, sinceSha, target, mine, changed);' },
  // The gate at the top of the scan.
  { label: 'the rule runs with no sharedTables in the config', find: 'if (!sharedTables || incoming.length === 0) return hits;', replace: 'if (incoming.length === 0) return hits;' },
  { label: 'the rule never runs', find: 'if (!sharedTables || incoming.length === 0) return hits;', replace: 'if (sharedTables || !sharedTables) return hits;' },
  { label: 'zero derived tables is not a failure', find: "if (tables.length === 0) throw new Error('sharedTables derives no table in this tree');", replace: '' },
  { label: 'a change that names no table still scans the base', find: 'if (named.size === 0 && !runtime) return hits;', replace: '' },
  { label: 'a run-time name in the change is ignored', find: 'if (named.size === 0 && !runtime) return hits;', replace: 'if (named.size === 0) return hits;' },
  { label: 'a run-time name in the change still narrows to the tables it names', find: 'const candidates = runtime ? tables : [...named];', replace: 'const candidates = [...named];' },
  { label: 'every table is a candidate whatever the change names', find: 'const candidates = runtime ? tables : [...named];', replace: 'const candidates = tables;' },
  { label: 'a path the change removed is read from the lane anyway', find: '      if (!held.has(file)) continue;\n', replace: '' },
  // The two sides of the base's movement.
  { label: 'the incoming file is read at the pinned base only', find: 'const sides = [blobsAt(ctx, cwd, since, incoming), blobsAt(ctx, cwd, target, incoming)];', replace: 'const sides = [blobsAt(ctx, cwd, target, incoming)];' },
  { label: 'the incoming file is read at the merge base only', find: 'const sides = [blobsAt(ctx, cwd, since, incoming), blobsAt(ctx, cwd, target, incoming)];', replace: 'const sides = [blobsAt(ctx, cwd, since, incoming)];' },
  { label: 'the earlier side is the proof head, not the merge base', find: "const since = sh(ctx, ['git', 'merge-base', sinceSha, target], cwd);", replace: 'const since = sinceSha;' },
  { label: 'a run-time name on the base is ignored', find: "if (computed) hits.set(file, 'builds a relation name at run time');\n      else if", replace: 'if' },
  { label: 'a named table on the base is ignored unless a run-time name sits beside it', find: "else if (shared.size > 0) hits.set(file, `names ${[...shared].join(', ')}`);", replace: '' },
  { label: 'the incoming blobs are not charged to the budget', find: '    for (const side of sides) for (const blob of side.values()) charge(blob.size);\n', replace: '' },
  { label: 'a failed scan is swallowed as no hit', find: "    return (error as Error).message.replace(/\\s+/g, ' ').slice(0, 300);\n  }\n}", replace: '    return hits;\n  }\n}' },
  // Reading a commit's files.
  { label: 'a submodule among the incoming files is skipped', find: "if (type !== 'blob') throw new Error(`${file} is not a file at ${rev.slice(0, 10)}`);", replace: "if (type !== 'blob') continue;" },
  { label: 'a directory at an incoming path is an error', find: "    if (type === 'tree') continue;\n", replace: '' },
  { label: 'pathspecs are not literal', find: "['git', '--literal-pathspecs', 'ls-tree', '-l', '-z', rev, '--', ...files],", replace: "['git', 'ls-tree', '-l', '-z', rev, '--', ...files]," },
  // The budget.
  { label: 'the byte cap is never enforced', find: '    if (total > TABLE_SCAN_BYTE_CAP)\n      throw new Error(`the scan would read more than ${TABLE_SCAN_BYTE_CAP} bytes`);\n', replace: '' },
  { label: 'the file cap is never enforced', find: '    if (files > TABLE_SCAN_FILE_CAP)\n      throw new Error(`the scan would read more than ${TABLE_SCAN_FILE_CAP} files`);\n', replace: '' },
  { label: 'the byte cap is a byte lower (>=)', find: 'if (total > TABLE_SCAN_BYTE_CAP)', replace: 'if (total >= TABLE_SCAN_BYTE_CAP)' },
  // Reading the lane.
  { label: 'a directory at a changed path reads as nothing', find: "  if (!entry.isSymbolicLink() && !entry.isFile()) throw new Error(`${file} is not a file`);\n", replace: '  if (!entry.isSymbolicLink() && !entry.isFile()) return null;\n' },
  { label: 'a symbolic link is followed to the file it points at', find: "return entry.isSymbolicLink() ? readlinkSync(abs) : readFileSync(abs, 'utf8');", replace: "return readFileSync(abs, 'utf8');" },
  { label: 'a missing path is an error (ENOENT)', find: "if (code === 'ENOENT' || code === 'ENOTDIR') return null;", replace: "if (code === 'ENOTDIR') return null;" },
  { label: 'a path under a file is an error (ENOTDIR)', find: "if (code === 'ENOENT' || code === 'ENOTDIR') return null;", replace: "if (code === 'ENOENT') return null;" },
  // Naming a table.
  { label: 'the symbol matches inside a longer identifier', find: 'if (!WORD_CHARACTER.test(before) && !WORD_CHARACTER.test(after)) return true;', replace: 'return true;' },
  { label: 'the symbol matches with an identifier character before it', find: 'if (!WORD_CHARACTER.test(before) && !WORD_CHARACTER.test(after)) return true;', replace: 'if (!WORD_CHARACTER.test(after)) return true;' },
  { label: 'the symbol matches with an identifier character after it', find: 'if (!WORD_CHARACTER.test(before) && !WORD_CHARACTER.test(after)) return true;', replace: 'if (!WORD_CHARACTER.test(before)) return true;' },
  { label: 'a dollar sign is not an identifier character', find: 'const WORD_CHARACTER = /[\\w$]/;', replace: 'const WORD_CHARACTER = /[\\w]/;' },
  { label: 'only the first occurrence of the symbol is looked at', find: 'at = text.indexOf(word, at + 1)) {', replace: 'at = -1) {' },
  { label: 'the symbol is not looked for', find: '(table) => holdsWord(text, table.symbol) || holdsWord(sqlText, table.name.toLowerCase()),', replace: '(table) => holdsWord(sqlText, table.name.toLowerCase()),' },
  { label: 'the SQL name is not looked for', find: '(table) => holdsWord(text, table.symbol) || holdsWord(sqlText, table.name.toLowerCase()),', replace: '(table) => holdsWord(text, table.symbol),' },
  { label: 'the SQL name is looked for in the whole text', find: '(table) => holdsWord(text, table.symbol) || holdsWord(sqlText, table.name.toLowerCase()),', replace: '(table) => holdsWord(text, table.symbol) || holdsWord(text.toLowerCase(), table.name.toLowerCase()),' },
  { label: 'the SQL name is matched in its declared case only', find: 'const sqlText = sql.text.toLowerCase();', replace: 'const sqlText = sql.text;' },
  // What is SQL.
  { label: 'a .sql file is not SQL throughout', find: "  if (file.toLowerCase().endsWith('.sql')) return { text: source, runtime: false };\n", replace: '' },
  { label: 'a .SQL ending in upper case is not a .sql file', find: "if (file.toLowerCase().endsWith('.sql'))", replace: "if (file.endsWith('.sql'))" },
  { label: 'a tagged template is not SQL', find: "    if (source[at] === '`') {\n      text.push(source.slice(at, pastTemplate(source, at)));\n      continue;\n    }\n", replace: '' },
  { label: 'type arguments are not read past', find: '    if (typed !== -1) at = pastGap(source, typed);\n', replace: '' },
  { label: 'no gap is allowed between the tag and its template', find: 'let at = pastGap(source, tag.index + tag[0].length);', replace: 'let at = tag.index + tag[0].length;' },
  { label: 'a longer identifier ending in sql is the tag', find: 'const SQL_TAG = /(?<![\\w$])sql(?![\\w$])/g;', replace: 'const SQL_TAG = /sql(?![\\w$])/g;' },
  { label: 'a longer identifier beginning with sql is the tag', find: 'const SQL_TAG = /(?<![\\w$])sql(?![\\w$])/g;', replace: 'const SQL_TAG = /(?<![\\w$])sql/g;' },
  { label: 'sql.raw is not a member that takes SQL', find: 'const SQL_OPERAND_MEMBER = /(?:raw|identifier)(?![\\w$])/y;', replace: 'const SQL_OPERAND_MEMBER = /(?:identifier)(?![\\w$])/y;' },
  { label: 'sql.identifier is not a member that takes a name', find: 'const SQL_OPERAND_MEMBER = /(?:raw|identifier)(?![\\w$])/y;', replace: 'const SQL_OPERAND_MEMBER = /(?:raw)(?![\\w$])/y;' },
  { label: 'a computed operand is not a run-time name', find: "    if (operand === 'computed') runtime = true;\n    else if (operand !== 'none')", replace: "    if (operand !== 'none' && operand !== 'computed')" },
  { label: "a literal operand's text is not SQL", find: "else if (operand !== 'none') text.push(operand.specifier);", replace: '' },
  { label: 'a literal operand is a run-time name', find: "if (operand === 'computed') runtime = true;", replace: "if (operand !== 'none') runtime = true;" },
  // The template reader.
  { label: 'a nested template in an interpolation is not read past', find: "        if (source[at] === '`') at = pastTemplate(source, at);\n        else if", replace: '        if' },
  { label: 'a string in an interpolation is not read past', find: "        else if (source[at] === \"'\" || source[at] === '\"') at = pastQuoted(source, at);\n        else {", replace: '        else {' },
  { label: 'an interpolation ends at its first closing brace', find: "          if (source[at] === '{') depth += 1;\n          else if", replace: '          if' },
  { label: 'an escaped backtick ends the template', find: "    if (source[at] === '\\\\') at += 2;\n    else if (source[at] === '`') return at + 1;", replace: "    if (source[at] === '`') return at + 1;" },
  { label: 'a template that never closes reads as nothing', find: "    } else at += 1;\n  }\n  return source.length;\n}\n\n/** The tag SQL is written under", replace: "    } else at += 1;\n  }\n  return from;\n}\n\n/** The tag SQL is written under" },
  // Declarations.
  { label: 'a declaration that fills one group is a table', find: 'if (symbol && name) tables.push({ symbol, name });', replace: "if (symbol || name) tables.push({ symbol: symbol ?? '', name: name ?? '' });" },
  { label: 'the pattern is matched once per file', find: "new RegExp(declaration, 'gm')", replace: "new RegExp(declaration, 'm')" },
  { label: 'the pattern has no multi-line flag', find: "new RegExp(declaration, 'gm')", replace: "new RegExp(declaration, 'g')" },
  { label: 'every tracked file is a declaration file', find: 'tracked.filter((file) => sharedTables.declaredIn.some((pattern) => matchesPath(file, pattern)));', replace: 'tracked.filter(() => sharedTables.declaredIn.length > 0);' },
  // Startup.
  { label: 'startup: no declaration file is not a fault', find: "  if (files.length === 0) return 'project.sharedTables.declaredIn matches no tracked file';\n", replace: '' },
  { label: 'startup: zero derived tables is not a fault', find: '  return `project.sharedTables.declaration derives no table from the ${files.length} tracked file(s) declaredIn matches`;', replace: '  return null;' },
  { label: 'startup: a failed listing is not a fault', find: '  if (listed.exitCode !== 0)\n    return `project.sharedTables: the tracked files could not be listed (${listed.stderr.toString().trim()})`;\n', replace: '' },
  { label: 'startup: an unreadable declaration path is not a fault', find: '    return `project.sharedTables.declaredIn matches a path that cannot be read (${(error as Error).message})`;', replace: '    return null;' },
  { label: 'startup: the tree is never read', file: CONFIG, find: '      ? undiscoveredTablesFault(options.invokeRoot, project.sharedTables)\n', replace: '      ? null\n' },
  { label: 'startup: the shape is never checked', file: CONFIG, find: '    sharedTablesFault(project.sharedTables) ??\n', replace: '' },
  { label: 'startup: the fault is found and not reported', file: CONFIG, find: '  if (tablesFault) faults.push(tablesFault);\n', replace: '' },
  { label: 'shape: an empty declaredIn is accepted', file: CONFIG, find: '    declaredIn.length === 0 ||\n', replace: '' },
  { label: 'shape: a non-string pattern is accepted', file: CONFIG, find: "    !declaredIn.every((pattern) => typeof pattern === 'string' && pattern !== '') ||\n", replace: '' },
  { label: 'shape: an empty pattern is accepted', file: CONFIG, find: "typeof pattern === 'string' && pattern !== '')", replace: "typeof pattern === 'string')" },
  { label: 'shape: an empty declaration is accepted', file: CONFIG, find: "    typeof declaration !== 'string' ||\n    declaration === ''\n", replace: "    typeof declaration !== 'string'\n" },
  { label: 'shape: a missing name group is accepted', file: CONFIG, find: "if (!('symbol' in groups) || !('name' in groups))", replace: "if (!('symbol' in groups))" },
  { label: 'shape: a missing symbol group is accepted', file: CONFIG, find: "if (!('symbol' in groups) || !('name' in groups))", replace: "if (!('name' in groups))" },
  { label: 'shape: an array is taken for the object', file: CONFIG, find: "typeof sharedTables === 'object' && sharedTables !== null && !Array.isArray(sharedTables)", replace: "typeof sharedTables === 'object' && sharedTables !== null" },
];

const scenesFile = process.argv[2] && process.argv[2] !== '-' ? process.argv[2] : undefined;
const slice = process.argv[3];
const originals = new Map<string, string>();
const read = (file: string) => {
  if (!originals.has(file)) originals.set(file, readFileSync(join(process.cwd(), file), 'utf8'));
  return originals.get(file) as string;
};
const occurrences = (edit: Edit) => read(edit.file ?? STALENESS).split(edit.find).length - 1;

if (slice === 'check') {
  const bad = edits.map((edit, index) => ({ index, hits: occurrences(edit), label: edit.label })).filter((row) => row.hits !== 1);
  for (const row of bad) console.log(`edit ${String(row.index + 1).padStart(2, '0')}  ${row.label}: the text to replace occurs ${row.hits} times`);
  console.log(`${edits.length} edits; ${bad.length} do not apply exactly once`);
  process.exit(bad.length ? 1 : 0);
}

const [first, last] = (slice ?? `1-${edits.length}`).split('-').map(Number);
const scenes = (): string[] => {
  const run = Bun.spawnSync(['bun', scenesFile as string], { cwd: process.cwd(), stdout: 'pipe', stderr: 'pipe' });
  return run.stdout.toString().split('\n');
};
/** The scene numbers whose lines differ from the unedited run. */
const changedScenes = (before: string[], after: string[]): string[] => {
  const byScene = (lines: string[]) => {
    const map = new Map<string, string>();
    let id = '';
    for (const line of lines) {
      const head = /^scene (\d+)/.exec(line);
      if (head) id = head[1];
      else if (id) map.set(id, (map.get(id) ?? '') + line);
    }
    return map;
  };
  const a = byScene(before);
  const b = byScene(after);
  return [...a.keys()].filter((id) => a.get(id) !== b.get(id));
};
const baseline = scenesFile ? scenes() : [];

let killed = 0;
let survived = 0;
let ran = 0;
const survivors: string[] = [];
edits.forEach((edit, index) => {
  if (index + 1 < first || index + 1 > last) return;
  const id = String(index + 1).padStart(2, '0');
  const file = edit.file ?? STALENESS;
  const original = read(file);
  const hits = occurrences(edit);
  if (hits !== 1) {
    console.log(`edit ${id}  ${edit.label}\n         NOT APPLIED: the text to replace occurs ${hits} times`);
    return;
  }
  ran++;
  writeFileSync(join(process.cwd(), file), original.replace(edit.find, () => edit.replace));
  const run = Bun.spawnSync(['timeout', '-s', 'KILL', '180', 'bun', 'test', TEST], {
    cwd: process.cwd(),
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, NO_COLOR: '1' },
  });
  const moved = scenesFile && run.exitCode === 0 ? changedScenes(baseline, scenes()) : null;
  writeFileSync(join(process.cwd(), file), original);
  const out = run.stdout.toString() + run.stderr.toString();
  const pass = /^\s*(\d+) pass/m.exec(out)?.[1] ?? '?';
  const fail = /^\s*(\d+) fail/m.exec(out)?.[1] ?? '?';
  const failed = [...new Set([...out.matchAll(/^\(fail\) (.*?)(?: \[[\d.]+ms\])?$/gm)].map((m) => m[1]))];
  const dead = run.exitCode !== 0;
  if (dead) killed++;
  else {
    survived++;
    survivors.push(`${id} ${edit.label}`);
  }
  console.log(
    `edit ${id}  ${edit.label}  [${file.split('/').pop()}]\n         ${dead ? 'caught' : 'PASSED'}: exit ${run.exitCode}, ${pass} pass, ${fail} fail${failed.length ? `\n         first failing: ${failed[0]}` : ''}${moved ? `\n         table scenes that change under this edit: ${moved.length ? moved.join(', ') : 'none'}` : ''}`,
  );
});
for (const [file, original] of originals)
  if (readFileSync(join(process.cwd(), file), 'utf8') !== original) throw new Error(`${file} was not put back`);
console.log(`edits ${first} to ${Math.min(last, edits.length)}: ${ran} applied, ${killed} caught by the test file, ${survived} passed it`);
for (const line of survivors) console.log(`  passed: ${line}`);
