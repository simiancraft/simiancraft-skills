/**
 * Probe for issue #183: does a base change to a platform variant of an imported module make a
 * proof stale?
 *
 *   bun 00183-2026-12-20-platform-variant-staleness-probe.ts <checkout>
 *
 * Loads `staleAgainstBase`, `behindBeyondNoise`, and `fetchBase` from the given checkout's
 * `skills/fix-github-issue/lib/staleness.ts` and asks them about repositories cut by real git in a
 * temporary directory: a bare remote, a lane whose branch edits `src/feature.ts`, and a second
 * clone that lands the base's later movement. Nothing outside the temporary directory is written,
 * and no network is contacted.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const checkout = resolve(process.argv[2] ?? '');
if (!process.argv[2]) {
  console.error('usage: bun <probe> <checkout>');
  process.exit(2);
}

function git(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (run.exitCode !== 0)
    throw new Error(`git ${args.join(' ')} in ${cwd}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

const MODULE = 'skills/fix-github-issue/lib/staleness.ts';
const { staleAgainstBase, behindBeyondNoise, fetchBase } = await import(join(checkout, MODULE));

type Movement = { path: string; content: string | null };
type Case = {
  name: string;
  /** `project.platformExtensions`; the key is left out of the config when this is undefined. */
  platforms?: string[];
  aliases?: Array<{ prefix: string; dir: string }>;
  releaseArtifacts?: string[];
  /** Files on the base before the lane branches. */
  seed: Record<string, string>;
  /** `src/feature.ts` as the lane's change leaves it. */
  feature: string;
  /** Other files the lane's change edits. */
  lane?: Record<string, string>;
  /** What the base lands after the proof was captured; null content deletes the file. */
  upstream: Movement[];
  ask: 'stale' | 'stale-before-and-after-merge' | 'behind-beyond-noise';
};

const PLATFORMS = ['.web', '.native', '.ios', '.android'];
const URI = {
  'src/resolve-image-uri.ts': "export const uri = 'native';\n",
  'src/resolve-image-uri.web.ts': "export const uri = 'web';\n",
};
const IMPORT_URI = "import { uri } from './resolve-image-uri';\nexport const feature = uri;\n";

const cases: Case[] = [
  {
    name: "the issue's reproduction: plain file and web variant on disk, base edits the web variant",
    platforms: PLATFORMS,
    seed: URI,
    feature: IMPORT_URI,
    upstream: [{ path: 'src/resolve-image-uri.web.ts', content: "export const uri = 'web 2';\n" }],
    ask: 'stale',
  },
  {
    name: 'the same movement, config with no platformExtensions key',
    seed: URI,
    feature: IMPORT_URI,
    upstream: [{ path: 'src/resolve-image-uri.web.ts', content: "export const uri = 'web 2';\n" }],
    ask: 'stale',
  },
  {
    name: 'the same movement, platformExtensions: [] (present and empty)',
    platforms: [],
    seed: URI,
    feature: IMPORT_URI,
    upstream: [{ path: 'src/resolve-image-uri.web.ts', content: "export const uri = 'web 2';\n" }],
    ask: 'stale',
  },
  {
    name: 'base edits the plain file, not the variant',
    platforms: PLATFORMS,
    seed: URI,
    feature: IMPORT_URI,
    upstream: [{ path: 'src/resolve-image-uri.ts', content: "export const uri = 'native 2';\n" }],
    ask: 'stale',
  },
  {
    name: 'no plain file: button.ios.tsx beside button.android.tsx, base edits the ios one',
    platforms: PLATFORMS,
    seed: {
      'src/button.ios.tsx': 'export const Button = 1;\n',
      'src/button.android.tsx': 'export const Button = 2;\n',
    },
    feature: "import { Button } from './button';\nexport const feature = Button;\n",
    upstream: [{ path: 'src/button.ios.tsx', content: 'export const Button = 3;\n' }],
    ask: 'stale',
  },
  {
    name: 'base edits a module only the web variant imports',
    platforms: PLATFORMS,
    seed: {
      'src/resolve-image-uri.ts': "export const uri = 'native';\n",
      'src/resolve-image-uri.web.ts': "import { origin } from './origin';\nexport const uri = origin;\n",
      'src/origin.ts': "export const origin = 'web';\n",
    },
    feature: IMPORT_URI,
    upstream: [{ path: 'src/origin.ts', content: "export const origin = 'web 2';\n" }],
    ask: 'stale',
  },
  {
    name: 'index file variant: icons/index.native.ts beside icons/index.ts',
    platforms: PLATFORMS,
    seed: {
      'src/icons/index.ts': 'export const icons = 1;\n',
      'src/icons/index.native.ts': 'export const icons = 2;\n',
    },
    feature: "import { icons } from './icons';\nexport const feature = icons;\n",
    upstream: [{ path: 'src/icons/index.native.ts', content: 'export const icons = 3;\n' }],
    ask: 'stale',
  },
  {
    name: 'aliased specifier (~/lib/uri) with a web variant',
    platforms: PLATFORMS,
    aliases: [{ prefix: '~/', dir: '.' }],
    seed: {
      'lib/uri.ts': "export const uri = 'native';\n",
      'lib/uri.web.ts': "export const uri = 'web';\n",
    },
    feature: "import { uri } from '~/lib/uri';\nexport const feature = uri;\n",
    upstream: [{ path: 'lib/uri.web.ts', content: "export const uri = 'web 2';\n" }],
    ask: 'stale',
  },
  {
    name: 'emitted-extension specifier (./legacy.js) whose TypeScript twin has a web variant',
    platforms: PLATFORMS,
    seed: {
      'src/legacy.ts': 'export const legacy = 1;\n',
      'src/legacy.web.ts': 'export const legacy = 2;\n',
    },
    feature: "import { legacy } from './legacy.js';\nexport const feature = legacy;\n",
    upstream: [{ path: 'src/legacy.web.ts', content: 'export const legacy = 3;\n' }],
    ask: 'stale',
  },
  {
    name: 'asset required with its extension (./logo.png), base edits logo.ios.png',
    platforms: PLATFORMS,
    seed: { 'src/logo.png': 'png 1\n', 'src/logo.ios.png': 'ios png 1\n' },
    feature: "export const feature = require('./logo.png');\n",
    upstream: [{ path: 'src/logo.ios.png', content: 'ios png 2\n' }],
    ask: 'stale',
  },
  {
    name: 'dynamic import with a literal specifier',
    platforms: PLATFORMS,
    seed: URI,
    feature: "export const feature = () => import('./resolve-image-uri');\n",
    upstream: [{ path: 'src/resolve-image-uri.web.ts', content: "export const uri = 'web 2';\n" }],
    ask: 'stale',
  },
  {
    name: 'base deletes the web variant',
    platforms: PLATFORMS,
    seed: URI,
    feature: IMPORT_URI,
    upstream: [{ path: 'src/resolve-image-uri.web.ts', content: null }],
    ask: 'stale',
  },
  {
    name: 'base adds a web variant the lane has never held (asked before the merge, then after)',
    platforms: PLATFORMS,
    seed: { 'src/resolve-image-uri.ts': "export const uri = 'native';\n" },
    feature: IMPORT_URI,
    upstream: [{ path: 'src/resolve-image-uri.web.ts', content: "export const uri = 'web';\n" }],
    ask: 'stale-before-and-after-merge',
  },
  {
    name: 'control: base edits a web variant of a module the change does not import',
    platforms: PLATFORMS,
    seed: { ...URI, 'src/other.ts': 'export const other = 1;\n', 'src/other.web.ts': 'export const other = 2;\n' },
    feature: IMPORT_URI,
    upstream: [{ path: 'src/other.web.ts', content: 'export const other = 3;\n' }],
    ask: 'stale',
  },
  {
    name: 'control: base edits resolve-image-uri.webview.ts, which no listed platform names',
    platforms: PLATFORMS,
    seed: { ...URI, 'src/resolve-image-uri.webview.ts': "export const uri = 'webview';\n" },
    feature: IMPORT_URI,
    upstream: [{ path: 'src/resolve-image-uri.webview.ts', content: "export const uri = 'webview 2';\n" }],
    ask: 'stale',
  },
  {
    name: 'control: only .web is listed, base edits the .ios variant',
    platforms: ['.web'],
    seed: { ...URI, 'src/resolve-image-uri.ios.ts': "export const uri = 'ios';\n" },
    feature: IMPORT_URI,
    upstream: [{ path: 'src/resolve-image-uri.ios.ts', content: "export const uri = 'ios 2';\n" }],
    ask: 'stale',
  },
  {
    name: 'over-inclusion: config.ts wins the import, base edits config/index.web.ts',
    platforms: PLATFORMS,
    seed: {
      'src/config.ts': 'export const config = 1;\n',
      'src/config/index.web.ts': 'export const config = 2;\n',
    },
    feature: "import { config } from './config';\nexport const feature = config;\n",
    upstream: [{ path: 'src/config/index.web.ts', content: 'export const config = 3;\n' }],
    ask: 'stale',
  },
  {
    name: 'boundary: the change edits resolve-image-uri.ts itself and imports nothing; base edits its web sibling',
    platforms: PLATFORMS,
    seed: URI,
    feature: 'export const feature = 1;\n',
    lane: { 'src/resolve-image-uri.ts': "export const uri = 'native 2';\n" },
    upstream: [{ path: 'src/resolve-image-uri.web.ts', content: "export const uri = 'web 2';\n" }],
    ask: 'stale',
  },
  {
    name: 'landing: base adds a release artifact that is a web variant of an imported module',
    platforms: PLATFORMS,
    releaseArtifacts: ['src/shared.web.ts'],
    seed: { 'src/shared.ts': 'export const shared = 1;\n' },
    feature: "import { shared } from './shared';\nexport const feature = shared + 1;\n",
    upstream: [{ path: 'src/shared.web.ts', content: 'export const shared = 3;\n' }],
    ask: 'behind-beyond-noise',
  },
  {
    name: 'landing: the same arrival, config with no platformExtensions key',
    releaseArtifacts: ['src/shared.web.ts'],
    seed: { 'src/shared.ts': 'export const shared = 1;\n' },
    feature: "import { shared } from './shared';\nexport const feature = shared + 1;\n",
    upstream: [{ path: 'src/shared.web.ts', content: 'export const shared = 3;\n' }],
    ask: 'behind-beyond-noise',
  },
];

function write(root: string, path: string, content: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

function run(one: Case): string[] {
  const root = mkdtempSync(join(tmpdir(), 'probe-183-'));
  try {
    const remote = join(root, 'remote.git');
    const lane = join(root, 'lane');
    const other = join(root, 'other');
    git(root, 'init', '-q', '--bare', '-b', 'main', remote);
    git(root, 'clone', '-q', remote, lane);
    git(lane, 'config', 'user.email', 'probe@example.com');
    git(lane, 'config', 'user.name', 'probe');
    for (const [path, content] of Object.entries(one.seed)) write(lane, path, content);
    write(lane, 'src/feature.ts', 'export const feature = 0;\n');
    write(lane, 'bun.lock', 'lock 1\n');
    git(lane, 'add', '.');
    git(lane, 'commit', '-q', '-m', 'first');
    git(lane, 'push', '-q', '-u', 'origin', 'main');
    git(root, 'clone', '-q', remote, other);
    git(other, 'config', 'user.email', 'probe@example.com');
    git(other, 'config', 'user.name', 'probe');
    git(lane, 'switch', '-q', '-c', 'fix/feature');
    write(lane, 'src/feature.ts', one.feature);
    for (const [path, content] of Object.entries(one.lane ?? {})) write(lane, path, content);
    git(lane, 'commit', '-q', '-am', 'the change');
    const proofHead = git(lane, 'rev-parse', 'HEAD');
    for (const move of one.upstream) {
      if (move.content === null) git(other, 'rm', '-q', move.path);
      else write(other, move.path, move.content);
    }
    git(other, 'add', '-A');
    git(other, 'commit', '-q', '-m', 'the base moves');
    git(other, 'push', '-q', 'origin', 'main');

    const project: Record<string, unknown> = {
      repo: 'example/repo',
      remote: 'origin',
      baseBranch: 'main',
      alwaysInvalidates: ['bun.lock'],
      releaseArtifacts: one.releaseArtifacts ?? [],
      pathAliases: one.aliases ?? [],
      sourceExtensions: ['.ts', '.tsx'],
    };
    if (one.platforms !== undefined) project.platformExtensions = one.platforms;
    const ctx = { repoRoot: lane, project, log: () => {} };

    const show = (files: string[]) => JSON.stringify(files);
    switch (one.ask) {
      case 'stale':
        return [`staleAgainstBase: ${show(staleAgainstBase(ctx, lane, proofHead))}`];
      case 'stale-before-and-after-merge': {
        const before = show(staleAgainstBase(ctx, lane, proofHead));
        git(lane, 'merge', '-q', '--no-edit', 'origin/main');
        return [
          `staleAgainstBase, lane not yet merged: ${before}`,
          `staleAgainstBase, base merged into the lane: ${show(staleAgainstBase(ctx, lane, proofHead))}`,
        ];
      }
      case 'behind-beyond-noise':
        return [`behindBeyondNoise: ${show(behindBeyondNoise(ctx, lane, fetchBase(ctx, lane)))}`];
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

console.log(`checkout HEAD: ${git(checkout, 'rev-parse', 'HEAD')}`);
console.log(`${MODULE} blob at HEAD: ${git(checkout, 'rev-parse', `HEAD:${MODULE}`)}`);
console.log(`${MODULE} blob on disk: ${git(checkout, 'hash-object', MODULE)}`);
console.log(`bun ${Bun.version}; ${git(checkout, '--version')}`);
console.log('');
cases.forEach((one, index) => {
  console.log(`${String(index + 1).padStart(2, '0')}  ${one.name}`);
  console.log(
    `    platformExtensions: ${one.platforms === undefined ? '(key absent)' : JSON.stringify(one.platforms)}`,
  );
  console.log(
    `    base movement: ${one.upstream.map((move) => `${move.content === null ? 'delete' : move.path in one.seed ? 'edit' : 'add'} ${move.path}`).join(', ')}`,
  );
  for (const line of run(one)) console.log(`    ${line}`);
});
