// Freshness scenes over real git repositories: a bare remote, a lane on a branch, and a second
// clone that lands on the base. Start it from the root of a checkout; it loads that checkout's
// skills/fix-github-issue/lib/staleness.ts and calls only staleAgainstBase, behindBeyondNoise, and
// fetchBase, which exist both before and after the change, so the same file runs at either commit.
//
//   bun <this file>
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const lib = await import(join(process.cwd(), 'skills/fix-github-issue/lib/staleness.ts'));
const { staleAgainstBase, behindBeyondNoise, fetchBase } = lib;

function git(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

const made: string[] = [];

type Files = Record<string, string>;
type Scene = {
  label: string;
  /** Files on the base before the lane branches. */
  base: Files;
  /** Files the lane's own commit writes. */
  lane: Files;
  /** Files a second clone lands on the base after the proof. */
  lands: Files;
  /** Release-artifact patterns; when set the scene asks behindBeyondNoise. */
  artifacts?: string[];
};

function write(root: string, files: Files) {
  for (const [file, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), body);
  }
}

function run(scene: Scene): string {
  const root = mkdtempSync(join(tmpdir(), 'scenes-225-'));
  made.push(root);
  const remote = join(root, 'remote.git');
  const lane = join(root, 'lane');
  const other = join(root, 'other');
  git(root, 'init', '-q', '--bare', '-b', 'development', remote);
  git(root, 'clone', '-q', remote, lane);
  git(lane, 'config', 'user.email', 'test@example.com');
  git(lane, 'config', 'user.name', 'test');
  write(lane, {
    'src/shared.ts': 'export const shared = 1;\n',
    'src/feature.ts': "import { shared } from './shared';\nexport const feature = shared;\n",
    'src/unrelated.ts': 'export const unrelated = 1;\n',
    'src/locales/fr.ts': "export const hello = 'bonjour';\n",
    ...scene.base,
  });
  git(lane, 'add', '.');
  git(lane, 'commit', '-q', '-m', 'first');
  git(lane, 'push', '-q', '-u', 'origin', 'development');
  git(root, 'clone', '-q', remote, other);
  git(other, 'config', 'user.email', 'test@example.com');
  git(other, 'config', 'user.name', 'test');
  git(lane, 'switch', '-q', '-c', 'fix/feature-12');
  write(lane, scene.lane);
  git(lane, 'add', '.');
  git(lane, 'commit', '-q', '-m', 'the change');
  const proofHead = git(lane, 'rev-parse', 'HEAD');
  write(other, scene.lands);
  git(other, 'add', '.');
  git(other, 'commit', '-q', '-m', 'land on the base');
  git(other, 'push', '-q', 'origin', 'development');

  const said: string[] = [];
  const ctx = {
    repoRoot: lane,
    project: {
      repo: 'example/repo',
      remote: 'origin',
      baseBranch: 'development',
      alwaysInvalidates: ['bun.lock'],
      releaseArtifacts: scene.artifacts ?? [],
      pathAliases: [],
      sourceExtensions: ['.ts'],
    },
    log: (message: string) => said.push(message),
  };
  const answer = scene.artifacts
    ? behindBeyondNoise(ctx, lane, fetchBase(ctx, lane))
    : staleAgainstBase(ctx, lane, proofHead);
  const asked = scene.artifacts ? 'behindBeyondNoise' : 'staleAgainstBase';
  return `${asked} returned ${JSON.stringify(answer)}${said.length ? `\n      log: ${said.join(' | ')}` : ''}`;
}

const loader = (expression: string): Files => ({
  'src/feature.ts': `export const load = (name: string) => ${expression};\n`,
});
const FR: Files = { 'src/locales/fr.ts': "export const hello = 'salut';\n" };
const UNRELATED: Files = { 'src/unrelated.ts': 'export const unrelated = 2;\n' };
const TEMPLATE = 'import(`./locales/$' + '{name}.ts`)';
const CHAIN: Files = Object.fromEntries(
  Array.from({ length: 3002 }, (_, i) => [
    `src/chain/m${i}.ts`,
    i < 3001 ? `export { m${i + 1} as m${i} } from './m${i + 1}';\n` : `export const m${i} = 1;\n`,
  ]),
);

const scenes: Scene[] = [
  // The issue's Proof section: a computed target changed on the base.
  { label: 'concatenation with a quoted prefix; its target moves on the base', base: {}, lane: loader("import('./locales/' + name)"), lands: FR },
  { label: 'interpolated template; its target moves on the base', base: {}, lane: loader(TEMPLATE), lands: FR },
  { label: 'variable in require(); its target moves on the base', base: {}, lane: loader('require(name)'), lands: FR },
  { label: 'variable in import(); its target moves on the base', base: {}, lane: loader('import(name)'), lands: FR },
  // A literal dynamic import stays precise.
  { label: 'literal dynamic import; an unrelated file moves', base: {}, lane: loader("import('./locales/fr')"), lands: UNRELATED },
  { label: 'literal dynamic import; its target moves', base: {}, lane: loader("import('./locales/fr')"), lands: FR },
  { label: 'literal require(); an unrelated file moves', base: {}, lane: loader("require('./locales/fr')"), lands: UNRELATED },
  // An unreachable computed load does not poison the walk.
  {
    label: 'computed load in a module the change never reaches; the locale moves',
    base: { 'src/unrelated.ts': "export const load = (name: string) => import('./locales/' + name);\n" },
    lane: { 'src/feature.ts': "import { shared } from './shared';\nexport const feature = shared + 1;\n" },
    lands: FR,
  },
  {
    label: 'computed load in a module the change never reaches; a third file moves',
    base: { 'src/unrelated.ts': "export const load = (name: string) => import('./locales/' + name);\n", 'src/third.ts': 'export const third = 1;\n' },
    lane: { 'src/feature.ts': "import { shared } from './shared';\nexport const feature = shared + 1;\n" },
    lands: { 'src/third.ts': 'export const third = 2;\n' },
  },
  // The conservative cost, and a load the change reaches through an import.
  { label: 'concatenation; an unrelated file moves (the cost)', base: {}, lane: loader("import('./locales/' + name)"), lands: UNRELATED },
  {
    label: 'computed load in a module the change imports (not edited by it); the locale moves',
    base: { 'src/shared.ts': `export const shared = (name: string) => ${TEMPLATE};\n` },
    lane: { 'src/feature.ts': "import { shared } from './shared';\nexport const feature = shared;\n// edited\n" },
    lands: FR,
  },
  {
    label: 'computed load two imports down; the locale moves',
    base: {
      'src/shared.ts': "export { deep } from './deep';\n",
      'src/deep.ts': 'export const deep = (name: string) => require(name);\n',
    },
    lane: { 'src/feature.ts': "import { deep } from './shared';\nexport const feature = deep;\n" },
    lands: FR,
  },
  // Controls: no computed load anywhere the change reaches.
  { label: 'static import only; an unrelated file moves', base: {}, lane: { 'src/feature.ts': "import { shared } from './shared';\nexport const feature = shared + 1;\n" }, lands: UNRELATED },
  { label: 'static import only; the imported module moves', base: {}, lane: { 'src/feature.ts': "import { shared } from './shared';\nexport const feature = shared + 1;\n" }, lands: { 'src/shared.ts': 'export const shared = 2;\n' } },
  // Spellings from real projects.
  { label: 'import(/* @vite-ignore */ url); the locale moves', base: {}, lane: loader('import(/* @vite-ignore */ name)'), lands: FR },
  { label: 'lazy(() => import(path)) across lines; the locale moves', base: {}, lane: loader('lazy(() =>\n  import(\n    name,\n  ),\n)'), lands: FR },
  { label: 'await import(pathToFileURL(entry).href); the locale moves', base: {}, lane: loader('import(pathToFileURL(name).href)'), lands: FR },
  // The landing's question: may a release artifact skip the catch-up?
  {
    label: 'release artifact arrives; the work loads by a computed operand',
    base: {},
    lane: loader("import('../changelog/' + name)"),
    lands: { 'changelog/1.0.1.md': '# 1.0.1\n' },
    artifacts: ['changelog/'],
  },
  {
    label: 'release artifact arrives; the work has only a static import (control)',
    base: {},
    lane: { 'src/feature.ts': "import { shared } from './shared';\nexport const feature = shared + 1;\n" },
    lands: { 'changelog/1.0.1.md': '# 1.0.1\n' },
    artifacts: ['changelog/'],
  },
  {
    label: 'release artifact arrives; a computed load sits where the work never reaches (control)',
    base: { 'src/unrelated.ts': "export const load = (name: string) => import('./locales/' + name);\n" },
    lane: { 'src/feature.ts': "import { shared } from './shared';\nexport const feature = shared + 1;\n" },
    lands: { 'changelog/1.0.1.md': '# 1.0.1\n' },
    artifacts: ['changelog/'],
  },
  // The size cap, which the change now routes through the same answer and a new log line.
  { label: 'a chain of 3,002 modules (past the cap of 3,000); an unrelated file moves', base: CHAIN, lane: { 'src/feature.ts': "import { m0 } from './chain/m0';\nexport const feature = m0;\n" }, lands: UNRELATED },
  { label: 'a chain of 3,002 modules; release artifact arrives', base: CHAIN, lane: { 'src/feature.ts': "import { m0 } from './chain/m0';\nexport const feature = m0;\n" }, lands: { 'changelog/1.0.1.md': '# 1.0.1\n' }, artifacts: ['changelog/'] },
  // Five modules hold a computed load: what the log line names.
  {
    label: 'five imported modules each hold a computed load; an unrelated file moves',
    base: Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map((n) => [`src/holders/${n}.ts`, `export const ${n} = (name: string) => require(name);\n`])),
    lane: { 'src/feature.ts': ['a', 'b', 'c', 'd', 'e'].map((n) => `import { ${n} } from './holders/${n}';`).join('\n') + '\nexport const feature = [a, b, c, d, e];\n' },
    lands: UNRELATED,
  },
  // Added in v2 (scenes 01 to 23 are unchanged). A comment in a load call must not hide it.
  { label: "import /* locale */ ('./locales/' + name); its target moves", base: {}, lane: loader("import /* locale */ ('./locales/' + name)"), lands: FR },
  { label: 'require /* locale */ (name); its target moves', base: {}, lane: loader('require /* locale */ (name)'), lands: FR },
  { label: "import(// locale (fr) <newline> './locales/' + name); its target moves", base: {}, lane: loader("import(// locale (fr)\n  './locales/' + name)"), lands: FR },
  { label: 'import // chosen at run time <newline> (name); its target moves', base: {}, lane: loader('import // chosen at run time\n  (name)'), lands: FR },
  { label: "import(/* locale (fr) */ /* ) */ './locales/' + name); its target moves", base: {}, lane: loader("import(/* locale (fr) */ /* ) */ './locales/' + name)"), lands: FR },
  { label: "import('./locales/' /* ) */ + name); its target moves", base: {}, lane: loader("import('./locales/' /* ) */ + name)"), lands: FR },
  // One literal under a type assertion or in parentheses stays precise.
  { label: "import('./locales/fr' as string); an unrelated file moves", base: {}, lane: loader("import('./locales/fr' as string)"), lands: UNRELATED },
  { label: "import('./locales/fr' as string); its target moves", base: {}, lane: loader("import('./locales/fr' as string)"), lands: FR },
  { label: "import(('./locales/fr')); an unrelated file moves", base: {}, lane: loader("import(('./locales/fr'))"), lands: UNRELATED },
  { label: "import(('./locales/fr')); its target moves", base: {}, lane: loader("import(('./locales/fr'))"), lands: FR },
  { label: "require(('./locales/fr') as unknown as Locales.Name); an unrelated file moves", base: {}, lane: loader("require(('./locales/fr') as unknown as Locales.Name)"), lands: UNRELATED },
  { label: "import /* chunk */ ('./locales/fr' satisfies string); an unrelated file moves", base: {}, lane: loader("import /* chunk */ ('./locales/fr' satisfies string)"), lands: UNRELATED },
  // What looks like one literal and is not.
  { label: "import('./locales/' as string + name); its target moves", base: {}, lane: loader("import('./locales/' as string + name)"), lands: FR },
  { label: "import(('./locales/') + name); its target moves", base: {}, lane: loader("import(('./locales/') + name)"), lands: FR },
  { label: "import(('./shared', name)); its target moves", base: {}, lane: loader("import(('./shared', name))"), lands: FR },
  // One literal the scan does not read as one: the cost.
  { label: "import('./locales/fr' as Loadable<string>); an unrelated file moves (the cost)", base: {}, lane: loader("import('./locales/fr' as Loadable<string>)"), lands: UNRELATED },
  // The landing's question again.
  {
    label: "release artifact arrives; the work loads by import /* notes */ ('../changelog/' + name)",
    base: {},
    lane: loader("import /* notes */ ('../changelog/' + name)"),
    lands: { 'changelog/1.0.1.md': '# 1.0.1\n' },
    artifacts: ['changelog/'],
  },
  {
    label: "release artifact arrives; the work loads by import('./locales/fr' as string) (control)",
    base: {},
    lane: loader("import('./locales/fr' as string)"),
    lands: { 'changelog/1.0.1.md': '# 1.0.1\n' },
    artifacts: ['changelog/'],
  },
  // A quoted prefix that holds a quote behind a backslash, then a parenthesis or a comma. The
  // folder is named  locales')  and  locales",  so each expression loads a file that exists.
  {
    label: "import('./locales\\')/' + name); its target src/locales')/fr.ts moves",
    base: { "src/locales')/fr.ts": "export const hello = 'bonjour';\n" },
    lane: loader("import('./locales\\')/' + name)"),
    lands: { "src/locales')/fr.ts": "export const hello = 'salut';\n" },
  },
  {
    label: 'require("./locales\\",/" + name); its target src/locales",/fr.ts moves',
    base: { 'src/locales",/fr.ts': "export const hello = 'bonjour';\n" },
    lane: loader('require("./locales\\",/" + name)'),
    lands: { 'src/locales",/fr.ts': "export const hello = 'salut';\n" },
  },
  {
    label: "import(`./locales\\`)/$" + "{name}`); its target src/locales`)/fr.ts moves",
    base: { 'src/locales`)/fr.ts': "export const hello = 'bonjour';\n" },
    lane: loader('import(`./locales\\`)/$' + '{name}`)'),
    lands: { 'src/locales`)/fr.ts': "export const hello = 'salut';\n" },
  },
  { label: 'require<Locale>(name); its target moves', base: {}, lane: loader('require<Locale>(name)'), lands: FR },
  // Added in v3 (scenes 01 to 45 are unchanged). require behind `!`, `?.`, and type arguments.
  { label: 'require!(name); its target moves', base: {}, lane: loader('require!(name)'), lands: FR },
  { label: 'require?.(name); its target moves', base: {}, lane: loader('require?.(name)'), lands: FR },
  { label: 'require!<Locale>(name); its target moves', base: {}, lane: loader('require!<Locale>(name)'), lands: FR },
  { label: 'require /* a */ ?. /* b */ (name); its target moves', base: {}, lane: loader('require /* a */ ?. /* b */ (name)'), lands: FR },
  // A line comment ended by a line terminator other than a line feed.
  { label: "import(// locale <CR> './locales/' + name <LF>); its target moves", base: {}, lane: loader("import(// locale\r  './locales/' + name\n)"), lands: FR },
  { label: 'require // locale <U+2028> (name); its target moves', base: {}, lane: loader('require // locale\u2028  (name)'), lands: FR },
  // One literal whose text is not its value.
  { label: "import('.\\u002flocales/fr'); its target moves", base: {}, lane: loader("import('.\\u002flocales/fr')"), lands: FR },
  { label: "import('.\\u002flocales/fr'); an unrelated file moves (the cost)", base: {}, lane: loader("import('.\\u002flocales/fr')"), lands: UNRELATED },
  { label: "require<Locale>('./locales/fr'); an unrelated file moves (the cost)", base: {}, lane: loader("require<Locale>('./locales/fr')"), lands: UNRELATED },
  // The marks leave one literal precise.
  { label: "require!('./locales/fr'); an unrelated file moves", base: {}, lane: loader("require!('./locales/fr')"), lands: UNRELATED },
  { label: "require!('./locales/fr'); its target moves", base: {}, lane: loader("require!('./locales/fr')"), lands: FR },
  { label: "require?.('./locales/fr' as string); an unrelated file moves", base: {}, lane: loader("require?.('./locales/fr' as string)"), lands: UNRELATED },
  // Loads the scan does not read.
  { label: "({ ...import('./locales/' + name) }); its target moves", base: {}, lane: loader("({ ...import('./locales/' + name) })"), lands: FR },
  { label: "({ ...require('./locales/' + name) }); its target moves", base: {}, lane: loader("({ ...require('./locales/' + name) })"), lands: FR },
  { label: '(require)(name); its target moves', base: {}, lane: loader('(require)(name)'), lands: FR },
  { label: 'require.call(null, name); its target moves', base: {}, lane: loader('require.call(null, name)'), lands: FR },
  // Added in v4 (scenes 01 to 61 are unchanged). A load call straight after a spread, and the
  // property accesses that sit beside it.
  { label: "[...import('./locales/' + name)]; its target moves", base: {}, lane: loader("[...import('./locales/' + name)]"), lands: FR },
  { label: "Math.max(...import('./locales/' + name)); its target moves", base: {}, lane: loader("Math.max(...import('./locales/' + name))"), lands: FR },
  { label: '({ ...import(name) }); its target moves', base: {}, lane: loader('({ ...import(name) })'), lands: FR },
  { label: "({ ...import /* locale */ ('./locales/' + name) }); its target moves", base: {}, lane: loader("({ ...import /* locale */ ('./locales/' + name) })"), lands: FR },
  { label: "({ ...import('./locales/' + name) }); an unrelated file moves (the cost)", base: {}, lane: loader("({ ...import('./locales/' + name) })"), lands: UNRELATED },
  { label: "({ ...import('./locales/fr') }), one literal; an unrelated file moves", base: {}, lane: loader("({ ...import('./locales/fr') })"), lands: UNRELATED },
  { label: "({ ...import('./locales/fr') }), one literal; its target moves", base: {}, lane: loader("({ ...import('./locales/fr') })"), lands: FR },
  { label: "({ ...import(('./locales/fr' as string)) }), one literal; its target moves", base: {}, lane: loader("({ ...import(('./locales/fr' as string)) })"), lands: FR },
  {
    label: 'a spread import in a module the change imports (not edited by it); the locale moves',
    base: { 'src/shared.ts': "export const shared = (name: string) => ({ ...import('./locales/' + name) });\n" },
    lane: { 'src/feature.ts': "import { shared } from './shared';\nexport const feature = shared;\n// edited\n" },
    lands: FR,
  },
  {
    label: 'a spread import two imports down; the locale moves',
    base: {
      'src/shared.ts': "export { deep } from './deep';\n",
      'src/deep.ts': 'export const deep = (name: string) => [...import(name)];\n',
    },
    lane: { 'src/feature.ts': "import { deep } from './shared';\nexport const feature = deep;\n" },
    lands: FR,
  },
  {
    label: 'a spread import in a module the change never reaches; the locale moves',
    base: { 'src/unrelated.ts': "export const load = (name: string) => ({ ...import('./locales/' + name) });\n" },
    lane: { 'src/feature.ts': "import { shared } from './shared';\nexport const feature = shared + 1;\n" },
    lands: FR,
  },
  {
    label: "release artifact arrives; the work loads by ({ ...import('../changelog/' + name) })",
    base: {},
    lane: loader("({ ...import('../changelog/' + name) })"),
    lands: { 'changelog/1.0.1.md': '# 1.0.1\n' },
    artifacts: ['changelog/'],
  },
  {
    label: "release artifact arrives; the work loads by ({ ...import('./locales/fr') }), one literal",
    base: {},
    lane: loader("({ ...import('./locales/fr') })"),
    lands: { 'changelog/1.0.1.md': '# 1.0.1\n' },
    artifacts: ['changelog/'],
  },
  // A property named import is not the loader, with and without a spread near it.
  { label: 'store.import(name), a property; the locale moves', base: {}, lane: loader('store.import(name)'), lands: FR },
  { label: 'store?.import(name), a property; the locale moves', base: {}, lane: loader('store?.import(name)'), lands: FR },
  { label: '({ ...store.import(name) }), a property under a spread; the locale moves', base: {}, lane: loader('({ ...store.import(name) })'), lands: FR },
  { label: '({ ...store }).import(name), a property after a spread; the locale moves', base: {}, lane: loader('({ ...store }).import(name)'), lands: FR },
  { label: '1..import(name), a property of a number; the locale moves', base: {}, lane: loader('1..import(name)'), lands: FR },
  { label: '[...importRows(name)], a longer name under a spread; the locale moves', base: {}, lane: loader('[...importRows(name)]'), lands: FR },
  { label: 'release artifact arrives; the work calls store.import(name), a property', base: {}, lane: loader('store.import(name)'), lands: { 'changelog/1.0.1.md': '# 1.0.1\n' }, artifacts: ['changelog/'] },
  // Text that is not code: three dots and the word in a comment or a string.
  { label: 'a comment that says "rows...import(name)"; an unrelated file moves', base: {}, lane: loader('name /* rows...import(name) */'), lands: UNRELATED },
  { label: "a string that says 'loading...import(' + name; an unrelated file moves", base: {}, lane: loader("'loading...import(' + name"), lands: UNRELATED },
  { label: 'a comment that says "rows. import(name)" (a gap after one dot); an unrelated file moves', base: {}, lane: loader('name /* rows. import(name) */'), lands: UNRELATED },
];

scenes.forEach((scene, index) => {
  const id = String(index + 1).padStart(2, '0');
  let line: string;
  try {
    line = run(scene);
  } catch (error) {
    line = `THREW ${(error as Error).message.split('\n')[0]}`;
  }
  console.log(`scene ${id}  ${scene.label}\n      ${line}`);
});
for (const dir of made) rmSync(dir, { recursive: true, force: true });
console.log(`${scenes.length} scenes`);
