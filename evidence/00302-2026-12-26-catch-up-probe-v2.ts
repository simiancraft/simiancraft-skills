// The pipeline's own catchUp over a real lane: a repository, a bare remote, and a linked worktree
// on the lane's branch, as stop.test.ts builds one. The base then moves, and catchUp is asked what
// the movement reached since the proved commit. Start it from the root of a checkout; it loads that
// checkout's pipeline.ts, fake tracker, and claims, and calls nothing the change adds, so the same
// file runs at either commit. Nothing leaves the temporary directory: the remote is a local bare
// repository and the tracker is the repository's in-memory fake.
//
//   bun <this file>
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const here = (file: string) => join(process.cwd(), 'skills', file);
const { FakeTracker, fakeIssue } = await import(here('carve-github-issue/lib/fake-tracker.ts'));
const { claim } = await import(here('carve-github-issue/lib/claims.ts'));
const { catchUp } = await import(here('fix-github-issue/lib/pipeline.ts'));

type Files = Record<string, string>;
type Scene = { label: string; base: Files; lane: Files; lands: Files; artifacts?: string[]; skipNoise?: boolean };

const made: string[] = [];

async function run(scene: Scene, number: number): Promise<string[]> {
  const root = mkdtempSync(join(tmpdir(), 'catch-up-225-'));
  made.push(root);
  const cwd = join(root, 'wt', `issue-${number}`);
  // The remote sits outside the repository, so `git add .` there never picks it up.
  const remoteRoot = mkdtempSync(join(tmpdir(), 'catch-up-225-remote-'));
  made.push(remoteRoot);
  const remote = join(remoteRoot, 'remote.git');
  let at = root;
  const git = (...args: string[]) => {
    const result = Bun.spawnSync(['git', ...args], { cwd: at, stdout: 'pipe', stderr: 'pipe' });
    if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr.toString()}`);
    return result.stdout.toString().trim();
  };
  const write = (files: Files) => {
    for (const [file, body] of Object.entries(files)) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), body);
    }
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  write({
    'src/shared.ts': 'export const shared = 1;\n',
    'src/feature.ts': "import { shared } from './shared';\nexport const feature = shared;\n",
    'src/unrelated.ts': 'export const unrelated = 1;\n',
    'src/locales/fr.ts': "export const hello = 'bonjour';\n",
    ...scene.base,
  });
  git('add', '.');
  git('commit', '-q', '-m', 'initial');
  git('init', '-q', '--bare', remote);
  git('remote', 'add', 'origin', remote);
  git('push', '-q', 'origin', 'main');
  git('switch', '-q', '-c', 'fix/test');
  write(scene.lane);
  git('add', '.');
  git('commit', '-q', '-m', 'lane');
  git('push', '-q', 'origin', 'HEAD');
  const head = git('rev-parse', 'HEAD');
  git('switch', '-q', 'main');
  write(scene.lands);
  git('add', '.');
  git('commit', '-q', '-m', 'base');
  git('push', '-q', 'origin', 'main');
  git('worktree', 'add', '-q', cwd, 'fix/test');
  at = cwd;

  const lines: string[] = [];
  const io = new FakeTracker('loop-bot', [fakeIssue(number)]);
  const ctx = {
    botLogin: 'loop-bot',
    runId: 'host-1-1',
    dryRun: false,
    dryRunLog: [],
    repoRoot: root,
    project: {
      repo: 'o/r',
      remote: 'origin',
      baseBranch: 'main',
      worktreeRoot: 'wt',
      alwaysInvalidates: [],
      releaseArtifacts: scene.artifacts ?? [],
      pathAliases: [],
      sourceExtensions: ['.ts'],
    },
    log: (message: string) => {
      if (message.includes('import closure')) lines.push(`log: ${message}`);
    },
    io,
  } as never;
  const handle = await claim(ctx, io, number, 'working');
  if (handle === 'busy') throw new Error('busy');
  try {
    const result = await catchUp(
      ctx,
      { number, title: 'test', labels: [] },
      cwd,
      head,
      (message: string) => lines.push(`said: ${message}`),
      'before the review',
      { skipNoise: scene.skipNoise ?? false },
    );
    if (result === null || result === 'conflict') lines.push(`catchUp returned ${result}`);
    else
      lines.push(
        `catchUp returned overlap=${JSON.stringify(result.overlap)} netChangeIntact=${result.netChangeIntact} merged=${result.before !== result.after}`,
      );
    lines.push(`lane head ${git('rev-parse', 'HEAD') === head ? 'unchanged' : 'moved by the merge'}; remote branch ${git('--git-dir', remote, 'rev-parse', 'refs/heads/fix/test') === head ? 'unchanged' : 'pushed'}`);
  } finally {
    handle.release();
  }
  return lines;
}

const loader = (expression: string): Files => ({
  'src/feature.ts': `export const load = (name: string) => ${expression};\n`,
});
const FR: Files = { 'src/locales/fr.ts': "export const hello = 'salut';\n" };
const UNRELATED: Files = { 'src/unrelated.ts': 'export const unrelated = 2;\n' };
const TEMPLATE = 'import(`./locales/$' + '{name}.ts`)';
const STATIC: Files = { 'src/feature.ts': "import { shared } from './shared';\nexport const feature = shared + 1;\n" };
const CHANGELOG: Files = { 'changelog/1.0.1.md': '# 1.0.1\n' };

const scenes: Scene[] = [
  { label: 'concatenation with a quoted prefix; its target moves on the base', base: {}, lane: loader("import('./locales/' + name)"), lands: FR },
  { label: 'interpolated template; its target moves on the base', base: {}, lane: loader(TEMPLATE), lands: FR },
  { label: 'variable in require(); its target moves on the base', base: {}, lane: loader('require(name)'), lands: FR },
  { label: 'concatenation; an unrelated file moves (the cost)', base: {}, lane: loader("import('./locales/' + name)"), lands: UNRELATED },
  { label: 'literal dynamic import; an unrelated file moves', base: {}, lane: loader("import('./locales/fr')"), lands: UNRELATED },
  { label: 'literal dynamic import; its target moves', base: {}, lane: loader("import('./locales/fr')"), lands: FR },
  {
    label: 'computed load in a module the change never reaches; the locale moves',
    base: { 'src/unrelated.ts': "export const load = (name: string) => import('./locales/' + name);\n" },
    lane: STATIC,
    lands: FR,
  },
  { label: 'static import only; an unrelated file moves', base: {}, lane: STATIC, lands: UNRELATED },
  { label: 'landing, release noise only; the work loads by a computed operand', base: {}, lane: loader("import('../changelog/' + name)"), lands: CHANGELOG, artifacts: ['changelog/'], skipNoise: true },
  { label: 'landing, release noise only; the work has only a static import', base: {}, lane: STATIC, lands: CHANGELOG, artifacts: ['changelog/'], skipNoise: true },
  // Added in v2 (scenes 01 to 10 are unchanged). A load call straight after a spread.
  { label: "({ ...import('./locales/' + name) }); its target moves on the base", base: {}, lane: loader("({ ...import('./locales/' + name) })"), lands: FR },
  { label: '[...import(name)]; its target moves on the base', base: {}, lane: loader('[...import(name)]'), lands: FR },
  { label: "({ ...import('./locales/' + name) }); an unrelated file moves (the cost)", base: {}, lane: loader("({ ...import('./locales/' + name) })"), lands: UNRELATED },
  { label: "({ ...import('./locales/fr') }), one literal; an unrelated file moves", base: {}, lane: loader("({ ...import('./locales/fr') })"), lands: UNRELATED },
  { label: 'store.import(name), a property; the locale moves', base: {}, lane: loader('store.import(name)'), lands: FR },
  { label: "landing, release noise only; the work loads by ({ ...import('../changelog/' + name) })", base: {}, lane: loader("({ ...import('../changelog/' + name) })"), lands: CHANGELOG, artifacts: ['changelog/'], skipNoise: true },
  { label: 'landing, release noise only; the work calls store.import(name), a property', base: {}, lane: loader('store.import(name)'), lands: CHANGELOG, artifacts: ['changelog/'], skipNoise: true },
];

let index = 0;
for (const scene of scenes) {
  index++;
  const id = String(index).padStart(2, '0');
  let lines: string[];
  try {
    lines = await run(scene, index);
  } catch (error) {
    lines = [`THREW ${(error as Error).message.split('\n')[0]}`];
  }
  console.log(`scene ${id}  ${scene.label}`);
  for (const line of lines) console.log(`      ${line}`);
}
for (const dir of made) rmSync(dir, { recursive: true, force: true });
console.log(`${scenes.length} scenes`);
