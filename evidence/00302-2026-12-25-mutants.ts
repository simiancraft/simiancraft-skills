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
const edits: Edit[] = [
  { label: 'a computed operand is never flagged', find: 'if (!NO_OPERAND.test(source)) computed = true;', replace: 'NO_OPERAND.test(source);' },
  { label: 'the walk does not record the file that holds the load', find: 'if (computed) unresolved.push(file);', replace: '' },
  { label: 'a computed load is no coverage gap', find: 'if (walk.unresolved.length === 0) return null;', replace: 'if (walk.unresolved.length >= 0) return null;' },
  { label: 'the cap is no coverage gap', find: "if (walk.files.size > CLOSURE_CAP) return `more than ${CLOSURE_CAP} modules`;", replace: '' },
  { label: 'staleAgainstBase ignores the gap', find: "    ctx.log(`import closure incomplete (${gap}); every base change counts as inside it`);\n    return changed;", replace: "    ctx.log(`import closure incomplete (${gap}); every base change counts as inside it`);" },
  { label: 'behindBeyondNoise ignores the gap', find: "    ctx.log(`import closure incomplete (${gap}); keeping the catch-up`);\n    return behind;", replace: "    ctx.log(`import closure incomplete (${gap}); keeping the catch-up`);" },
  { label: 'staleAgainstBase writes no log line', find: "    ctx.log(`import closure incomplete (${gap}); every base change counts as inside it`);\n", replace: '' },
  { label: 'behindBeyondNoise writes no log line', find: "    ctx.log(`import closure incomplete (${gap}); keeping the catch-up`);\n", replace: '' },
  { label: 'require() is not a load call', find: '(?:(?<![\\w$.])import|(?<![\\w$])require)\\s*\\(/g', replace: '(?:(?<![\\w$.])import)\\s*\\(/g' },
  { label: 'import() is not a load call', find: '(?:(?<![\\w$.])import|(?<![\\w$])require)\\s*\\(/g', replace: '(?:(?<![\\w$])require)\\s*\\(/g' },
  { label: 'no whitespace allowed before the parenthesis', find: '(?<![\\w$])require)\\s*\\(/g', replace: '(?<![\\w$])require)\\(/g' },
  { label: 'a longer identifier ending in import or require counts', find: '(?:(?<![\\w$.])import|(?<![\\w$])require)', replace: '(?:(?<![.])import|require)' },
  { label: 'a property named import counts', find: '(?<![\\w$.])import', replace: '(?<![\\w$])import' },
  { label: 'a dot before require does not count (module.require)', find: '(?<![\\w$])require', replace: '(?<![\\w$.])require' },
  { label: 'a quoted prefix that goes on is read as one literal', find: "\\`)${GAP}[,)]`,", replace: "\\`)`," },
  { label: 'an interpolated template is read as one literal', find: '\\`((?:[^\\`$]|\\\\$(?!\\\\{))*)\\`', replace: '\\`([^\\`]*)\\`' },
  { label: 'a template with no interpolation is not a literal', find: "|\\`((?:[^\\`$]|\\\\$(?!\\\\{))*)\\`)", replace: ')' },
  { label: 'a comment may not sit between the parenthesis and the operand', find: 'const GAP = String.raw`(?:\\s|/\\*(?:[^*]|\\*(?!/))*\\*/|//[^\\n]*)*`;', replace: 'const GAP = String.raw`(?:\\s)*`;' },
  { label: 'a block comment may not sit there', find: '(?:\\s|/\\*(?:[^*]|\\*(?!/))*\\*/|//[^\\n]*)*', replace: '(?:\\s|//[^\\n]*)*' },
  { label: 'a line comment may not sit there', find: '(?:\\s|/\\*(?:[^*]|\\*(?!/))*\\*/|//[^\\n]*)*', replace: '(?:\\s|/\\*(?:[^*]|\\*(?!/))*\\*/)*' },
  { label: 'a call with no operand counts as computed', find: 'if (!NO_OPERAND.test(source)) computed = true;', replace: 'computed = true;' },
  { label: 'a literal the second pass finds is not followed', find: "      specifiers.push(literal[1] ?? literal[2] ?? literal[3] ?? '');\n", replace: '' },
  { label: 'a literal operand still marks the file computed', find: "      specifiers.push(literal[1] ?? literal[2] ?? literal[3] ?? '');\n      continue;", replace: "      specifiers.push(literal[1] ?? literal[2] ?? literal[3] ?? '');" },
  { label: 'importClosure returns nothing for a tree with a computed load', find: 'return walkImports(ctx, cwd, entries).files;', replace: 'const walk = walkImports(ctx, cwd, entries);\n  return walk.unresolved.length > 0 ? new Set<string>() : walk.files;' },
  { label: 'the log names one file, not up to three', find: 'walk.unresolved.slice(0, 3)', replace: 'walk.unresolved.slice(0, 1)' },
  { label: 'the log never says how many more', find: "const more = walk.unresolved.length > 3 ? `, and ${walk.unresolved.length - 3} more` : '';", replace: "const more = '';" },
  { label: 'the literal pattern of the first pass is dropped', find: "...source.matchAll(/(?:from|import\\s*\\(|import|require\\s*\\()\\s*['\"]([^'\"]+)['\"]/g),", replace: '' },
  { label: 'shadowingArrivals reads no specifiers', find: 'for (const specifier of sourceLoads(cwd, file).specifiers) {', replace: 'for (const specifier of [] as string[]) {' },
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
