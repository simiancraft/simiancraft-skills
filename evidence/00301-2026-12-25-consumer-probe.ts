/**
 * Asks `staleAgainstBase` of whatever checkout this is started from, on temporary git histories,
 * and prints its answer before and after the lane merges the base in.
 *
 * Start it from the root of a checkout: `bun <this file>`. It imports only
 * `skills/fix-github-issue/lib/staleness.ts` from the working directory and names nothing the
 * change adds, so the same file runs at two commits and the two outputs diff line by line.
 *
 * Every scene starts the same way: a base with `src/shared.ts`, `src/feature.ts` (imports shared),
 * `src/unrelated.ts`, and the consumers a scene names; a lane whose one commit edits
 * `src/feature.ts` (the provider) unless the scene says otherwise. Then the base moves, the answer
 * is printed, the lane merges the base, and the answer is printed again.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const lib = await import(join(process.cwd(), 'skills/fix-github-issue/lib/staleness.ts'));
const staleAgainstBase: (ctx: unknown, cwd: string, since: string, base?: string) => string[] =
  lib.staleAgainstBase;

function git(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

type Files = Record<string, string | null>;
type Project = {
  alwaysInvalidates?: string[];
  releaseArtifacts?: string[];
  pathAliases?: { prefix: string; dir: string }[];
  sourceExtensions?: string[];
  platformExtensions?: string[];
};
type Scene = {
  label: string;
  /** Files the base holds beside the standard three, before the lane branches. */
  seed?: Files;
  /** What the lane's commit does; the default edits `src/feature.ts`. */
  lane?: Files;
  /** What the base lands after the proof. */
  base: Files;
  project?: Project;
};

const made: string[] = [];

function write(root: string, files: Files): void {
  for (const [file, body] of Object.entries(files)) {
    const abs = join(root, file);
    if (body === null) rmSync(abs);
    else {
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, body);
    }
  }
}

function ask(scene: Scene): { before: string; after: string } {
  const root = mkdtempSync(join(tmpdir(), 'consumer-probe-'));
  made.push(root);
  const remote = join(root, 'remote.git');
  const lane = join(root, 'lane');
  const other = join(root, 'other');
  git(root, 'init', '-q', '--bare', '-b', 'development', remote);
  git(root, 'clone', '-q', remote, lane);
  git(lane, 'config', 'user.email', 'probe@example.com');
  git(lane, 'config', 'user.name', 'probe');
  git(lane, 'config', 'core.quotepath', 'true');
  write(lane, {
    'src/shared.ts': 'export const shared = 1;\n',
    'src/feature.ts': "import { shared } from './shared';\nexport const feature = shared;\n",
    'src/unrelated.ts': 'export const unrelated = 1;\n',
    'bun.lock': 'lock 1\n',
    ...scene.seed,
  });
  git(lane, 'add', '-A');
  git(lane, 'commit', '-q', '-m', 'first');
  git(lane, 'push', '-q', '-u', 'origin', 'development');
  git(root, 'clone', '-q', remote, other);
  git(other, 'config', 'user.email', 'probe@example.com');
  git(other, 'config', 'user.name', 'probe');
  git(lane, 'switch', '-q', '-c', 'fix/feature-12');
  write(
    lane,
    scene.lane ?? {
      'src/feature.ts': "import { shared } from './shared';\nexport const feature = shared + 1;\n",
    },
  );
  git(lane, 'add', '-A');
  git(lane, 'commit', '-q', '--allow-empty', '-m', 'the lane');
  const proofHead = git(lane, 'rev-parse', 'HEAD');
  const ctx = {
    repoRoot: lane,
    project: {
      repo: 'example/repo',
      remote: 'origin',
      baseBranch: 'development',
      alwaysInvalidates: ['bun.lock'],
      releaseArtifacts: [],
      pathAliases: [],
      sourceExtensions: ['.ts'],
      ...scene.project,
    },
    log: () => {},
  };
  write(other, scene.base);
  git(other, 'add', '-A');
  git(other, 'commit', '-q', '-m', 'the base moves');
  git(other, 'push', '-q', 'origin', 'development');
  const answer = () => {
    try {
      return JSON.stringify(staleAgainstBase(ctx, lane, proofHead));
    } catch (error) {
      return `THREW ${(error as Error).message.split('\n')[0].slice(0, 80)}`;
    }
  };
  const before = answer();
  let after: string;
  try {
    git(lane, 'merge', '-q', '--no-edit', 'origin/development');
    after = answer();
  } catch {
    after = 'the merge conflicts';
  }
  return { before, after };
}

const DIRECT = "import { feature } from './feature';\nexport const direct = feature;\n";
const MIDDLE = "export { feature as middle } from './feature';\n";
const TRANSITIVE = "import { middle } from './middle';\nexport const transitive = middle;\n";
const CONSUMERS = {
  'src/direct.ts': DIRECT,
  'src/middle.ts': MIDDLE,
  'src/transitive.ts': TRANSITIVE,
  'src/leaving.ts': DIRECT,
};
const chain = (length: number): Files => {
  const files: Files = { 'src/link0.ts': "import './feature';\n" };
  for (let at = 1; at < length; at++) files[`src/link${at}.ts`] = `import './link${at - 1}';\n`;
  return files;
};

const scenes: Scene[] = [
  // The issue's Proof section, one base change at a time and then together.
  {
    label: 'a direct consumer is edited',
    seed: CONSUMERS,
    base: { 'src/direct.ts': `${DIRECT}export const more = 1;\n` },
  },
  {
    label: 'a transitive consumer is edited (through an unchanged middle file)',
    seed: CONSUMERS,
    base: { 'src/transitive.ts': `${TRANSITIVE}export const more = 1;\n` },
  },
  {
    label: 'a consumer drops its import of the provider (removed edge)',
    seed: CONSUMERS,
    base: { 'src/leaving.ts': 'export const leaving = 1;\n' },
  },
  {
    label: 'an unrelated file is edited',
    seed: CONSUMERS,
    base: { 'src/unrelated.ts': 'export const unrelated = 2;\n' },
  },
  {
    label: 'all four at once',
    seed: CONSUMERS,
    base: {
      'src/direct.ts': `${DIRECT}export const more = 1;\n`,
      'src/transitive.ts': `${TRANSITIVE}export const more = 1;\n`,
      'src/leaving.ts': 'export const leaving = 1;\n',
      'src/unrelated.ts': 'export const unrelated = 2;\n',
    },
  },
  // The forward checks and the global invalidators, which must answer as before.
  {
    label: 'forward: the base edits a file the provider imports',
    seed: CONSUMERS,
    base: { 'src/shared.ts': 'export const shared = 2;\n' },
  },
  {
    label: 'forward: the base edits the lockfile and a direct consumer',
    seed: CONSUMERS,
    base: { 'bun.lock': 'lock 2\n', 'src/direct.ts': `${DIRECT}export const more = 1;\n` },
  },
  {
    label: 'the base adds a file that imports only what the provider imports',
    seed: CONSUMERS,
    base: { 'src/sibling.ts': "import { shared } from './shared';\nexport const s = shared;\n" },
  },
  // Other ways an edge appears, disappears, or is written.
  {
    label: 'the base adds a consumer',
    base: { 'src/arriving.ts': DIRECT },
  },
  {
    label: 'an unrelated file gains an import of the provider',
    base: { 'src/unrelated.ts': DIRECT },
  },
  {
    label: 'the base deletes a direct consumer',
    seed: CONSUMERS,
    base: { 'src/direct.ts': null },
  },
  {
    label: 'the base edits the middle file and the transitive consumer',
    seed: CONSUMERS,
    base: {
      'src/middle.ts': `${MIDDLE}export const more = 1;\n`,
      'src/transitive.ts': `${TRANSITIVE}export const more = 1;\n`,
    },
  },
  {
    label: 'the consumer sits forty imports away from the provider',
    seed: chain(40),
    base: { 'src/link39.ts': "import './link38';\nexport const more = 1;\n" },
  },
  {
    label: 'a cycle of three that does not reach the provider',
    base: {
      'src/ring-a.ts': "import './ring-b';\n",
      'src/ring-b.ts': "import './ring-c';\n",
      'src/ring-c.ts': "import './ring-a';\n",
    },
  },
  {
    label: 'a cycle of three where one file imports the provider',
    base: {
      'src/ring-a.ts': "import './ring-b';\n",
      'src/ring-b.ts': "import './ring-c';\n",
      'src/ring-c.ts': "import './ring-a';\nimport './feature';\n",
    },
  },
  {
    label: 'the consumer and the provider import each other',
    seed: { 'src/direct.ts': DIRECT },
    lane: { 'src/feature.ts': "import './direct';\nexport const feature = 2;\n" },
    base: { 'src/direct.ts': `${DIRECT}export const more = 1;\n` },
  },
  {
    label: 'the specifier is written ./feature.js',
    seed: { 'src/direct.ts': "import { feature } from './feature.js';\nexport const d = feature;\n" },
    base: {
      'src/direct.ts': "import { feature } from './feature.js';\nexport const d = feature + 1;\n",
    },
  },
  {
    label: 'the specifier uses a path alias (~/feature)',
    seed: { 'app/direct.ts': "import { feature } from '~/feature';\nexport const d = feature;\n" },
    base: { 'app/direct.ts': "import { feature } from '~/feature';\nexport const d = feature + 1;\n" },
    project: { pathAliases: [{ prefix: '~/', dir: 'src' }] },
  },
  {
    label: 'a dynamic import with a literal specifier',
    seed: { 'src/direct.ts': "export const d = () => import('./feature');\n" },
    base: { 'src/direct.ts': "export const d = () => import('./feature');\nexport const e = 1;\n" },
  },
  {
    label: 'a require call',
    seed: { 'src/direct.ts': "const feature = require('./feature');\n" },
    base: { 'src/direct.ts': "const feature = require('./feature');\nexport const e = 1;\n" },
  },
  {
    label: 'a type-only import',
    seed: { 'src/direct.ts': "import type { feature } from './feature';\nexport type D = typeof feature;\n" },
    base: {
      'src/direct.ts': "import type { feature } from './feature';\nexport type D = typeof feature | 1;\n",
    },
  },
  {
    label: 'the provider is a directory index (./widget reaching src/widget/index.ts)',
    seed: {
      'src/widget/index.ts': 'export const widget = 1;\n',
      'src/direct.ts': "import { widget } from './widget';\nexport const d = widget;\n",
    },
    lane: { 'src/widget/index.ts': 'export const widget = 2;\n' },
    base: { 'src/direct.ts': "import { widget } from './widget';\nexport const d = widget + 1;\n" },
  },
  {
    label: 'the provider is a platform variant (./button reaching src/button.ios.ts)',
    seed: {
      'src/button.ios.ts': 'export const button = 1;\n',
      'src/button.android.ts': 'export const button = 1;\n',
      'src/direct.ts': "import { button } from './button';\nexport const d = button;\n",
    },
    lane: { 'src/button.ios.ts': 'export const button = 2;\n' },
    base: { 'src/direct.ts': "import { button } from './button';\nexport const d = button + 1;\n" },
    project: { platformExtensions: ['.ios', '.android'] },
  },
  {
    label: 'the provider is a JSON file the lane edited',
    seed: {
      'src/data.json': '{"a":1}\n',
      'src/direct.ts': "import data from './data.json';\nexport const d = data;\n",
    },
    lane: { 'src/data.json': '{"a":2}\n' },
    base: { 'src/direct.ts': "import data from './data.json';\nexport const d = [data];\n" },
  },
  {
    label: 'the consumer has a space and a non-ASCII letter in its name',
    seed: { 'src/caf\u00e9 menu.ts': DIRECT },
    base: { 'src/caf\u00e9 menu.ts': `${DIRECT}export const more = 1;\n` },
  },
  {
    label: 'the consumer is a Markdown file that quotes an import',
    seed: { 'docs/guide.md': "```ts\nimport { feature } from '../src/feature';\n```\n" },
    base: { 'docs/guide.md': "```ts\nimport { feature } from '../src/feature';\n```\nMore.\n" },
  },
  {
    label: 'the import of the provider is inside a comment',
    seed: { 'src/direct.ts': "// import { feature } from './feature';\nexport const d = 1;\n" },
    base: { 'src/direct.ts': "// import { feature } from './feature';\nexport const d = 2;\n" },
  },
  // What the lane did to the provider.
  {
    label: 'the lane deleted the provider; the base edits a file that still imports it',
    seed: { 'src/direct.ts': DIRECT },
    lane: { 'src/feature.ts': null },
    base: { 'src/direct.ts': `${DIRECT}export const more = 1;\n` },
  },
  {
    label: 'the lane moved the provider; the base adds a file that imports the old path',
    lane: {
      'src/feature.ts': null,
      'src/renamed.ts': "import { shared } from './shared';\nexport const feature = shared;\n",
    },
    base: { 'src/arriving.ts': DIRECT },
  },
  {
    label: 'the lane changed nothing (an empty commit); the base edits a consumer',
    seed: { 'src/direct.ts': DIRECT },
    lane: {},
    base: { 'src/direct.ts': `${DIRECT}export const more = 1;\n` },
  },
  // Release artifacts.
  {
    label: 'a release artifact imports the provider and is edited',
    seed: { 'src/direct.ts': DIRECT },
    base: { 'src/direct.ts': `${DIRECT}export const more = 1;\n` },
    project: { releaseArtifacts: ['src/direct.ts'] },
  },
  {
    label: 'a consumer edited by the base reaches the provider through a release artifact',
    seed: CONSUMERS,
    base: {
      'src/middle.ts': `${MIDDLE}export const more = 1;\n`,
      'src/transitive.ts': `${TRANSITIVE}export const more = 1;\n`,
    },
    project: { releaseArtifacts: ['src/middle.ts'] },
  },
  // Limits the hand-off states.
  {
    label: 'limit: an edited file reaches the provider only through a file the base adds',
    seed: { 'src/top.ts': 'export const top = 1;\n' },
    base: {
      'src/added.ts': DIRECT,
      'src/top.ts': "import './added';\nexport const top = 1;\n",
    },
  },
  {
    label: 'limit: the base deletes a file that shadowed the provider (src/thing.ts ahead of src/thing/index.ts)',
    seed: {
      'src/thing.ts': 'export const thing = 0;\n',
      'src/thing/index.ts': 'export const thing = 1;\n',
      'src/direct.ts': "import { thing } from './thing';\nexport const d = thing;\n",
    },
    lane: { 'src/thing/index.ts': 'export const thing = 2;\n' },
    base: {
      'src/thing.ts': null,
      'src/direct.ts': "import { thing } from './thing';\nexport const d = thing + 1;\n",
    },
  },
  // Base movements that bring more than one kind of change.
  {
    label: 'the base deletes a direct consumer and edits an unrelated file',
    seed: CONSUMERS,
    base: { 'src/direct.ts': null, 'src/unrelated.ts': 'export const unrelated = 2;\n' },
  },
  {
    label: 'the base renames an unrelated file and a consumer drops its import',
    seed: { ...CONSUMERS, 'src/aaa.ts': 'export const a = 1;\nexport const b = 2;\n' },
    base: {
      'src/aaa.ts': null,
      'src/aab.ts': 'export const a = 1;\nexport const b = 2;\n',
      'src/leaving.ts': 'export const leaving = 1;\n',
    },
  },
  {
    label: 'the consumer reaches the provider only through a file without a source extension (./legacy.js)',
    seed: {
      'src/legacy.js': "export { feature } from './feature';\n",
      'src/direct.ts': "import { feature } from './legacy.js';\nexport const d = feature;\n",
    },
    base: { 'src/direct.ts': "import { feature } from './legacy.js';\nexport const d = feature + 1;\n" },
  },
];

console.log(`scenes: ${scenes.length}`);
scenes.forEach((scene, at) => {
  const id = String(at + 1).padStart(2, '0');
  const { before, after } = ask(scene);
  console.log(`${id} ${scene.label}`);
  console.log(`${id}   before the catch-up: ${before}`);
  console.log(`${id}   after the catch-up:  ${after}`);
});
for (const dir of made) rmSync(dir, { recursive: true, force: true });
