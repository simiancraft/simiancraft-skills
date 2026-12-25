// One text edit at a time to the change's production files, then the two focused test files.
// Second version: m01 to m19 keep their numbers (m06 follows the helper's new text), and m20 to
// m36 edit the environment the helper hands git.
//
//   bun 00123-2026-12-25-mutants-v2.ts              (from the root of a scratch checkout of the head)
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
    find: "    const run = Bun.spawnSync(['git', ...args], {\n      cwd,\n      env: discoveryEnv(),\n      stdout: 'pipe',\n      stderr: 'pipe',\n    });",
    replace: "    const options = { cwd, env: discoveryEnv(), stdout: 'pipe', stderr: 'pipe' } as const;\n    let run = Bun.spawnSync(['git', ...args], options);\n    for (let i = 0; i < 3 && run.exitCode !== 0; i++) run = Bun.spawnSync(['git', ...args], options);" },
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
  { id: 'm20', what: 'helper: git inherits the whole environment again', file: HELPER,
    find: '      env: discoveryEnv(),\n', replace: '' },
  { id: 'm21', what: 'helper: the variables are removed from the process\'s own environment', file: HELPER,
    find: '  return Object.fromEntries(\n    Object.entries(process.env).filter(([name]) => !REPOSITORY_OVERRIDES.has(name)),\n  );',
    replace: '  for (const name of REPOSITORY_OVERRIDES) delete process.env[name];\n  return { ...process.env };' },
  { id: 'm22', what: 'helper: GIT_CEILING_DIRECTORIES is removed as well', file: HELPER,
    find: "  'GIT_COMMON_DIR',\n", replace: "  'GIT_COMMON_DIR',\n  'GIT_CEILING_DIRECTORIES',\n" },
  { id: 'm23', what: 'helper: the two names that carry -c configuration are removed as well', file: HELPER,
    find: "  'GIT_COMMON_DIR',\n", replace: "  'GIT_COMMON_DIR',\n  'GIT_CONFIG_PARAMETERS',\n  'GIT_CONFIG_COUNT',\n" },
  { id: 'm24', what: 'helper: GIT_ALTERNATE_OBJECT_DIRECTORIES is left in the environment', file: HELPER,
    find: "  'GIT_ALTERNATE_OBJECT_DIRECTORIES',\n", replace: '' },
  { id: 'm25', what: 'helper: GIT_CONFIG is left in the environment', file: HELPER,
    find: "  'GIT_CONFIG',\n", replace: '' },
  { id: 'm26', what: 'helper: GIT_OBJECT_DIRECTORY is left in the environment', file: HELPER,
    find: "  'GIT_OBJECT_DIRECTORY',\n", replace: '' },
  { id: 'm27', what: 'helper: GIT_DIR is left in the environment', file: HELPER,
    find: "  'GIT_DIR',\n", replace: '' },
  { id: 'm28', what: 'helper: GIT_WORK_TREE is left in the environment', file: HELPER,
    find: "  'GIT_WORK_TREE',\n", replace: '' },
  { id: 'm29', what: 'helper: GIT_IMPLICIT_WORK_TREE is left in the environment', file: HELPER,
    find: "  'GIT_IMPLICIT_WORK_TREE',\n", replace: '' },
  { id: 'm30', what: 'helper: GIT_GRAFT_FILE is left in the environment', file: HELPER,
    find: "  'GIT_GRAFT_FILE',\n", replace: '' },
  { id: 'm31', what: 'helper: GIT_INDEX_FILE is left in the environment', file: HELPER,
    find: "  'GIT_INDEX_FILE',\n", replace: '' },
  { id: 'm32', what: 'helper: GIT_NO_REPLACE_OBJECTS is left in the environment', file: HELPER,
    find: "  'GIT_NO_REPLACE_OBJECTS',\n", replace: '' },
  { id: 'm33', what: 'helper: GIT_REPLACE_REF_BASE is left in the environment', file: HELPER,
    find: "  'GIT_REPLACE_REF_BASE',\n", replace: '' },
  { id: 'm34', what: 'helper: GIT_PREFIX is left in the environment', file: HELPER,
    find: "  'GIT_PREFIX',\n", replace: '' },
  { id: 'm35', what: 'helper: GIT_SHALLOW_FILE is left in the environment', file: HELPER,
    find: "  'GIT_SHALLOW_FILE',\n", replace: '' },
  { id: 'm36', what: 'helper: GIT_COMMON_DIR is left in the environment', file: HELPER,
    find: "  'GIT_COMMON_DIR',\n", replace: '' },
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
