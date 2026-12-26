// One text edit to skills/fix-github-issue/lib/staleness.ts per row, then the module's own test
// file, then the file is put back. Start it from the root of a scratch checkout of the commit
// under test, never from a checkout that is in use: it rewrites the file in place.
//
// Given the path of the freshness scenes script as an argument, each edit the test file lets
// through is also run against those scenes, and the scenes whose lines change are named.
//
//   bun <this file> [freshness scenes script]
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FILE = 'skills/fix-github-issue/lib/staleness.ts';
const TEST = 'skills/fix-github-issue/lib/staleness.test.ts';
const path = join(process.cwd(), FILE);
const original = readFileSync(path, 'utf8');

type Edit = { label: string; find: string; replace: string };
// The loader pattern as it stands at 1052cc1, and its import half.
const LOADER_LINE = String.raw`const LOADER = /(?:(?:(?<![\w$.])|(?<=\.\.\.))import|(?<![\w$])require)(?![\w$])/g;`;
const IMPORT_HALF = String.raw`(?:(?<![\w$.])|(?<=\.\.\.))import`;
const edits: Edit[] = [
  { label: "a computed operand is never flagged", find: "if (operand === 'computed') computed = true;", replace: "if (operand === 'computed') computed = false;" },
  { label: 'the walk does not record the file that holds the load', find: 'if (computed) unresolved.push(file);', replace: '' },
  { label: 'a computed load is no coverage gap', find: 'if (walk.unresolved.length === 0) return null;', replace: 'if (walk.unresolved.length >= 0) return null;' },
  { label: 'the cap is no coverage gap', find: "if (walk.files.size > CLOSURE_CAP) return `more than ${CLOSURE_CAP} modules`;", replace: '' },
  { label: 'staleAgainstBase ignores the gap', find: "    ctx.log(`import closure incomplete (${gap}); every base change counts as inside it`);\n    return changed;", replace: "    ctx.log(`import closure incomplete (${gap}); every base change counts as inside it`);" },
  { label: 'behindBeyondNoise ignores the gap', find: "    ctx.log(`import closure incomplete (${gap}); keeping the catch-up`);\n    return behind;", replace: "    ctx.log(`import closure incomplete (${gap}); keeping the catch-up`);" },
  { label: 'staleAgainstBase writes no log line', find: "    ctx.log(`import closure incomplete (${gap}); every base change counts as inside it`);\n", replace: '' },
  { label: 'behindBeyondNoise writes no log line', find: "    ctx.log(`import closure incomplete (${gap}); keeping the catch-up`);\n", replace: '' },
  { label: "require() is not a load call", find: LOADER_LINE, replace: String.raw`const LOADER = /(?:(?:(?<![\w$.])|(?<=\.\.\.))import)(?![\w$])/g;` },
  { label: "import() is not a load call", find: LOADER_LINE, replace: "const LOADER = /(?:(?<![\\w$])require)(?![\\w$])/g;" },
  { label: "no whitespace or comment allowed before the parenthesis", find: "let parenthesis = pastGap(source, loader.index + loader[0].length);", replace: "let parenthesis = loader.index + loader[0].length;" },
  { label: "a longer identifier ending in import or require counts", find: LOADER_LINE, replace: String.raw`const LOADER = /(?:(?:(?<![.])|(?<=\.\.\.))import|require)(?![\w$])/g;` },
  { label: "a property named import counts", find: LOADER_LINE, replace: "const LOADER = /(?:(?<![\\w$])import|(?<![\\w$])require)(?![\\w$])/g;" },
  { label: "a dot before require does not count (module.require)", find: LOADER_LINE, replace: String.raw`const LOADER = /(?:(?:(?<![\w$.])|(?<=\.\.\.))import|(?<![\w$.])require)(?![\w$])/g;` },
  { label: "a quoted prefix that goes on is read as one literal", find: "return open === 0 && (source[at] === ')' || source[at] === ',')", replace: "return open === 0" },
  { label: "an interpolated template is read as one literal", find: String.raw`|\$(?!\{))*)`, replace: String.raw`|\$)*)` },
  { label: "a template with no interpolation is not a literal", find: String.raw`"([^"\\\n]*)"|`, replace: String.raw`"([^"\\\n]*)"|(?!)` },
  { label: "a comment may not sit in a gap", find: String.raw`const GAP = /(?:\s+|\/\*[\s\S]*?\*\/|\/\/[^\n\r\u2028\u2029]*)*/y;`, replace: String.raw`const GAP = /(?:\s+)*/y;` },
  { label: "a block comment may not sit in a gap", find: String.raw`const GAP = /(?:\s+|\/\*[\s\S]*?\*\/|\/\/[^\n\r\u2028\u2029]*)*/y;`, replace: String.raw`const GAP = /(?:\s+|\/\/[^\n\r\u2028\u2029]*)*/y;` },
  { label: "a line comment may not sit in a gap", find: String.raw`const GAP = /(?:\s+|\/\*[\s\S]*?\*\/|\/\/[^\n\r\u2028\u2029]*)*/y;`, replace: String.raw`const GAP = /(?:\s+|\/\*[\s\S]*?\*\/)*/y;` },
  { label: "a call with no operand counts as computed", find: "  if (source[at] === ')') return 'none';\n", replace: "" },
  { label: "a literal the second pass finds is not followed", find: "    else if (operand !== 'none') specifiers.push(operand.specifier);\n", replace: "" },
  { label: "a literal operand still marks the file computed", find: "if (operand === 'computed') computed = true;", replace: "if (operand !== 'none') computed = true;" },
  { label: 'importClosure returns nothing for a tree with a computed load', find: 'return walkImports(ctx, cwd, entries).files;', replace: 'const walk = walkImports(ctx, cwd, entries);\n  return walk.unresolved.length > 0 ? new Set<string>() : walk.files;' },
  { label: 'the log names one file, not up to three', find: 'walk.unresolved.slice(0, 3)', replace: 'walk.unresolved.slice(0, 1)' },
  { label: 'the log never says how many more', find: "const more = walk.unresolved.length > 3 ? `, and ${walk.unresolved.length - 3} more` : '';", replace: "const more = '';" },
  { label: 'the literal pattern of the first pass is dropped', find: "...source.matchAll(/(?:from|import\\s*\\(|import|require\\s*\\()\\s*['\"]([^'\"]+)['\"]/g),", replace: '' },
  { label: 'shadowingArrivals reads no specifiers', find: 'for (const specifier of sourceLoads(cwd, file).specifiers) {', replace: 'for (const specifier of [] as string[]) {' },
  // Added in v2. Edits 01 to 28 keep their numbers and intent; 01 and 09 to 23 are rewritten for the
  // scan as it stands at 751d9d8, where the three patterns they named no longer exist.
  { label: "one literal in parentheses is computed", find: "  while (source[at] === '(') {", replace: "  while (at < 0) {" },
  { label: "a type assertion on one literal is computed", find: "    let named = past(ASSERTION, source, at);", replace: "    let named = -1;" },
  { label: "satisfies is not read as an assertion", find: "const ASSERTION = /(?:as|satisfies)(?![\\w$])/y;", replace: "const ASSERTION = /(?:as)(?![\\w$])/y;" },
  { label: "in and instanceof are read as type names", find: "const TYPE_NAME = /(?!(?:in|instanceof)(?![\\w$]))[\\w$.]+/y;", replace: "const TYPE_NAME = /[\\w$.]+/y;" },
  { label: "in alone is read as a type name", find: "(?!(?:in|instanceof)(?![\\w$]))", replace: "(?!(?:instanceof)(?![\\w$]))" },
  { label: "instanceof alone is read as a type name", find: "(?!(?:in|instanceof)(?![\\w$]))", replace: "(?!(?:in)(?![\\w$]))" },
  { label: "an assertion with no type is read as one literal", find: "      if (named === -1) return 'computed';", replace: "      if (named === -1) return { specifier: literal[1] ?? '' };" },
  { label: "parentheses left open still read as one literal", find: "return open === 0 && (source[at] === ')' || source[at] === ',')", replace: "return (source[at] === ')' || source[at] === ',')" },
  { label: "a closing parenthesis is not counted down", find: "      open -= 1;\n", replace: "" },
  { label: "only a parenthesis ends the operand, not a comma", find: "(source[at] === ')' || source[at] === ',')", replace: "(source[at] === ')')" },
  { label: "a comment after the literal is not skipped", find: "  at = pastGap(source, LITERAL.lastIndex);", replace: "  at = LITERAL.lastIndex;" },
  { label: "a comment after as is not skipped", find: "      named = past(TYPE_NAME, source, pastGap(source, named));", replace: "      named = past(TYPE_NAME, source, named);" },
  { label: "a comment before the operand is not skipped", find: "  let at = pastGap(source, from);", replace: "  let at = from;" },
  { label: "a comment after an opening parenthesis is not skipped", find: "    at = pastGap(source, at + 1);\n  }\n  LITERAL.lastIndex = at;", replace: "    at = at + 1;\n  }\n  LITERAL.lastIndex = at;" },
  { label: "a second name in a type is not read (as unknown as string)", find: "        named = past(TYPE_NAME, source, at);\n", replace: "        named = -1;\n" },
  { label: "the word after a loader need not end there (importer, required)", find: LOADER_LINE, replace: String.raw`const LOADER = /(?:(?:(?<![\w$.])|(?<=\.\.\.))import|(?<![\w$])require)/g;` },
  // Added in v3. Edits 01 to 44 keep their numbers and intent; 11 and 16 to 20 are rewritten for the
  // scan as it stands at 3cda604, where the text they named changed.
  { label: "a backslash is allowed in a single-quoted literal", find: String.raw`'([^'\\\n]*)'`, replace: String.raw`'([^'\n]*)'` },
  { label: "a backslash is allowed in a double-quoted literal", find: String.raw`"([^"\\\n]*)"`, replace: String.raw`"([^"\n]*)"` },
  { label: "a backslash is allowed in a template", find: String.raw`$\\\r]`, replace: String.raw`$\r]` },
  { label: "a carriage return is allowed in a template", find: String.raw`$\\\r]`, replace: String.raw`$\\]` },
  { label: "a line comment ends at a line feed alone", find: String.raw`[^\n\r\u2028\u2029]*`, replace: String.raw`[^\n]*` },
  { label: "a carriage return does not end a line comment", find: String.raw`[^\n\r\u2028\u2029]*`, replace: String.raw`[^\n\u2028\u2029]*` },
  { label: "U+2028 does not end a line comment", find: String.raw`[^\n\r\u2028\u2029]*`, replace: String.raw`[^\n\r\u2029]*` },
  { label: "U+2029 does not end a line comment", find: String.raw`[^\n\r\u2028\u2029]*`, replace: String.raw`[^\n\r\u2028]*` },
  { label: "! is not read past before require's parenthesis", find: String.raw`const CALL_MARK = /!|\?\./y;`, replace: String.raw`const CALL_MARK = /\?\./y;` },
  { label: "?. is not read past before require's parenthesis", find: String.raw`const CALL_MARK = /!|\?\./y;`, replace: String.raw`const CALL_MARK = /!/y;` },
  { label: "only one mark is read past (require!!)", find: "        parenthesis = pastGap(source, mark);\n      }", replace: "        parenthesis = pastGap(source, mark);\n        break;\n      }" },
  { label: "no whitespace or comment is read past after a mark", find: "parenthesis = pastGap(source, mark);", replace: "parenthesis = mark;" },
  { label: "require with type arguments is not computed", find: "      if (source[parenthesis] === '<') computed = true;\n", replace: "" },
  { label: "import takes the marks and type arguments as well", find: "if (loader[0] === 'require') {", replace: "if (loader[0] !== '') {" },
  // Added in v4. Edits 01 to 58 keep their numbers and intent; 09, 10, 12, 13, 14, and 44 are
  // rewritten for the loader pattern as it stands at 1052cc1. 59 on are the spread rule.
  { label: "import straight after three dots is not the loader (the pattern of 109267b)", find: IMPORT_HALF, replace: String.raw`(?<![\w$.])import` },
  { label: "two dots are enough before import (1..import)", find: IMPORT_HALF, replace: String.raw`(?:(?<![\w$.])|(?<=\.\.))import` },
  { label: "four dots are needed before import", find: IMPORT_HALF, replace: String.raw`(?:(?<![\w$.])|(?<=\.\.\.\.))import` },
  { label: "one dot is enough before import (store.import)", find: IMPORT_HALF, replace: String.raw`(?:(?<![\w$.])|(?<=\.))import` },
  { label: "import counts only straight after three dots", find: IMPORT_HALF, replace: String.raw`(?<=\.\.\.)import` },
  { label: "three dots before a longer name count (...reimport)", find: IMPORT_HALF, replace: String.raw`(?:(?<![\w$.])|(?<=\.\.\.[\w$]*))import` },
  { label: "three dots before a property access count (...store.import)", find: IMPORT_HALF, replace: String.raw`(?:(?<![\w$.])|(?<=\.\.\.[\w$.]*))import` },
  { label: "require straight after three dots is not the loader", find: String.raw`(?<![\w$])require`, replace: String.raw`(?<![\w$]|\.\.\.)require` },
  { label: "four dots before import do not count (not valid source)", find: IMPORT_HALF, replace: String.raw`(?:(?<![\w$.])|(?<=(?<!\.)\.\.\.))import` },
];

const scenesFile = process.argv[2];
const scenes = (): string[] => {
  const run = Bun.spawnSync(['bun', scenesFile], { cwd: process.cwd(), stdout: 'pipe', stderr: 'pipe' });
  return run.stdout.toString().split('\n');
};
/** The scene numbers whose answer or log line differs from the unedited run. */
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
const survivors: string[] = [];
edits.forEach((edit, index) => {
  const id = String(index + 1).padStart(2, '0');
  const hits = original.split(edit.find).length - 1;
  if (hits !== 1) {
    console.log(`edit ${id}  ${edit.label}\n         NOT APPLIED: the text to replace occurs ${hits} times`);
    return;
  }
  writeFileSync(path, original.replace(edit.find, () => edit.replace));
  const run = Bun.spawnSync(['timeout', '-s', 'KILL', '120', 'bun', 'test', TEST], {
    cwd: process.cwd(),
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, NO_COLOR: '1' },
  });
  const moved = scenesFile && run.exitCode === 0 ? changedScenes(baseline, scenes()) : null;
  writeFileSync(path, original);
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
    `edit ${id}  ${edit.label}\n         ${dead ? 'caught' : 'PASSED'}: exit ${run.exitCode}, ${pass} pass, ${fail} fail${failed.length ? `\n         first failing: ${failed[0]}` : ''}${moved ? `\n         freshness scenes that change under this edit: ${moved.length ? moved.join(', ') : 'none'}` : ''}`,
  );
});
if (readFileSync(path, 'utf8') !== original) throw new Error('the file was not put back');
console.log(`${edits.length} edits: ${killed} caught by the test file, ${survived} passed it`);
for (const line of survivors) console.log(`  passed: ${line}`);
