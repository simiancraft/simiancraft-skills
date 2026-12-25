// One text edit at a time to the change's production files, then the two focused test files.
//
//   bun 00123-2026-12-25-mutants.ts               (from the root of a scratch checkout of the head)
//
// Each edit is applied, the focused files are run, and the file is restored. A row prints `caught`
// with the failing cases, or `passed` when every case still passes with the edit in place. Run it
// only in a scratch checkout: it edits tracked files.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const TESTS = [
  'skills/fix-github-issue/lib/skill-commit.test.ts',
  'skills/burn-down-github-issues/loop.source.test.ts',
];
const HELPER = 'skills/fix-github-issue/lib/skill-commit.ts';
const CONTEXT = 'skills/fix-github-issue/lib/context.ts';
const LOOP = 'skills/burn-down-github-issues/loop.ts';
const FIX = 'skills/fix-github-issue/fix.ts';

type Edit = {
  id: string;
  what: string;
  file: string;
  find: string;
  replace: string;
  also?: { find: string; replace: string };
};
const HEADER =
  '  if (ctx.skillCommit) {\n' +
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the text of a template literal in loop.ts.
  '    log(`skill commit ${ctx.skillCommit.commit} | checkout ${ctx.skillCommit.root}`);\n' +
  '  } else {\n' +
  "    log('skill commit unknown; a moved checkout cannot be detected here');\n" +
  '  }\n';
const EDITS: Edit[] = [
  { id: 'm01', what: 'helper: drop the tracked-files check', file: HELPER,
    find: "if (!root || !git(directory, ['ls-files', '--error-unmatch', '--', '.'])) return null;",
    replace: 'if (!root) return null;' },
  { id: 'm02', what: 'helper: answer a record when HEAD cannot be read', file: HELPER,
    find: 'return commit ? { root, commit } : null;',
    replace: "return { root, commit: commit ?? '' };" },
  { id: 'm03', what: 'helper: answer the abbreviated commit', file: HELPER,
    find: "['rev-parse', '--verify', 'HEAD^{commit}']",
    replace: "['rev-parse', '--short', 'HEAD']" },
  { id: 'm04', what: 'helper: answer the directory itself as the root', file: HELPER,
    find: 'return commit ? { root, commit } : null;',
    replace: 'return commit ? { root: directory, commit } : null;' },
  { id: 'm05', what: 'helper: check tracked files at the top level, not in the directory', file: HELPER,
    find: "!git(directory, ['ls-files', '--error-unmatch', '--', '.'])",
    replace: "!git(root, ['ls-files', '--error-unmatch', '--', '.'])" },
  { id: 'm06', what: 'helper: run a failing git command four times', file: HELPER,
    find: "    const run = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });",
    replace: "    let run = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });\n    for (let i = 0; i < 3 && run.exitCode !== 0; i++)\n      run = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });" },
  { id: 'm07', what: 'helper: list tracked files without --error-unmatch', file: HELPER,
    find: "['ls-files', '--error-unmatch', '--', '.']",
    replace: "['ls-files', '--', '.']" },
  { id: 'm08', what: 'context: createContext does not copy the option', file: CONTEXT,
    find: '    skillCommit: options.skillCommit,\n', replace: '' },
  { id: 'm09', what: 'context: createContext turns null into an absent field', file: CONTEXT,
    find: '    skillCommit: options.skillCommit,', replace: '    skillCommit: options.skillCommit ?? undefined,' },
  { id: 'm10', what: 'driver: the context is built without the record', file: LOOP,
    find: '  skillCommit: readSkillCommit(HERE),\n', replace: '' },
  { id: 'm11', what: 'driver: the record is read for the working directory, not the skill directory', file: LOOP,
    find: 'skillCommit: readSkillCommit(HERE),', replace: 'skillCommit: readSkillCommit(process.cwd()),' },
  { id: 'm12', what: 'driver: the floor is given a context without the record', file: LOOP,
    find: 'ctx: { ...ctx, integrationQueue: Promise.resolve(), landingLine: [] },',
    replace: 'ctx: { ...ctx, skillCommit: undefined, integrationQueue: Promise.resolve(), landingLine: [] },' },
  { id: 'm13', what: 'driver: the header does not log the recorded commit', file: LOOP,
    find: '    log(`skill commit ${ctx.skillCommit.commit} | checkout ${ctx.skillCommit.root}`);\n', replace: '    void 0;\n' },
  { id: 'm14', what: 'driver: the header logs the commit without the checkout', file: LOOP,
    find: 'log(`skill commit ${ctx.skillCommit.commit} | checkout ${ctx.skillCommit.root}`);',
    replace: 'log(`skill commit ${ctx.skillCommit.commit}`);' },
  { id: 'm15', what: 'driver: the header says nothing when there is no record', file: LOOP,
    find: "    log('skill commit unknown; a moved checkout cannot be detected here');\n", replace: '    void 0;\n' },
  { id: 'm16', what: 'driver: the unknown line is logged twice', file: LOOP,
    find: "    log('skill commit unknown; a moved checkout cannot be detected here');\n",
    replace: "    log('skill commit unknown; a moved checkout cannot be detected here');\n    log('skill commit unknown; a moved checkout cannot be detected here');\n" },
  { id: 'm17', what: 'driver: the two header branches are swapped', file: LOOP,
    find: '  if (ctx.skillCommit) {\n    log(`skill commit', replace: '  if (!ctx.skillCommit) {\n    log(`skill commit' },
  { id: 'm18', what: 'driver: both header lines move below the lock claim', file: LOOP,
    find: HEADER, replace: '',
    also: { find: "    process.exitCode = 1;\n    return;\n  }\n  // A polite kill", replace: `    process.exitCode = 1;\n    return;\n  }\n${HEADER}  // A polite kill` } },
  { id: 'm19', what: 'fix.ts sets a record', file: FIX,
    find: 'const ctx = createContext({\n', replace: 'const ctx = createContext({\n  skillCommit: null,\n' },
];

const names = (out: string) => [...new Set([...out.matchAll(/^\(fail\) (.+?)(?: \[[\d.]+ms\])?$/gm)].map((m) => m[1]))];
let caught = 0;
const passed: string[] = [];
console.log(`checkout HEAD ${Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { cwd: root }).stdout.toString().trim()}`);
const clean = Bun.spawnSync(['bun', 'test', ...TESTS], { cwd: root, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, NO_COLOR: '1' } });
console.log(`unedited: exit ${clean.exitCode}; ${/(\d+ pass)/.exec(clean.stderr.toString())?.[1]}, ${/(\d+ fail)/.exec(clean.stderr.toString())?.[1]}`);
for (const edit of EDITS) {
  const path = join(root, edit.file);
  const original = readFileSync(path, 'utf8');
  const count = original.split(edit.find).length - 1;
  const alsoCount = edit.also ? original.split(edit.also.find).length - 1 : 1;
  if (count !== 1 || alsoCount !== 1) {
    console.log(`${edit.id}  NOT APPLIED (target text found ${count} times)  ${edit.what}`);
    continue;
  }
  const once = original.replace(edit.find, edit.replace);
  writeFileSync(path, edit.also ? once.replace(edit.also.find, edit.also.replace) : once);
  let out = '';
  let exit: number | null = null;
  try {
    const run = Bun.spawnSync(['timeout', '-s', 'KILL', '60', 'bun', 'test', ...TESTS], {
      cwd: root, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, NO_COLOR: '1' },
    });
    out = run.stdout.toString() + run.stderr.toString();
    exit = run.exitCode;
  } finally {
    writeFileSync(path, original);
  }
  const failing = names(out);
  if (exit === 0) {
    passed.push(edit.id);
    console.log(`${edit.id}  passed   ${edit.what}`);
  } else {
    caught += 1;
    console.log(`${edit.id}  caught   ${edit.what}  [exit ${exit}; ${failing.length} failing]`);
    for (const name of failing) console.log(`       fails: ${name}`);
    if (failing.length === 0) console.log(`       no failing case was named; last lines: ${out.trim().split('\n').slice(-3).join(' / ')}`);
  }
}
console.log(`${EDITS.length} edits: ${caught} caught, ${passed.length} passed (${passed.join(', ') || 'none'})`);
const dirty = Bun.spawnSync(['git', 'status', '--porcelain', '--', 'skills'], { cwd: root }).stdout.toString().trim();
console.log(`tracked files after the pass: ${dirty === '' ? 'all restored' : dirty}`);
