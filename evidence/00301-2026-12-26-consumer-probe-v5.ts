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
 *
 * Version 2: scenes 01 to 37 are the first version's, unchanged and in the same order; scenes from
 * 38 on are new. A scene can now also leave the lane's working tree different from its commit
 * (`missing`, `unreadable`, `uncommitted`), applied after the lane commits and before either answer.
 *
 * Version 3: scenes 01 to 51 are the second version's, unchanged and in the same order; scenes from
 * 52 on are new (88 and 89 were appended after the break-it pass, which ran over 01 to 87). A scene can now make symbolic links in the lane's commit (`laneLinks`), in the
 * base's movement (`baseLinks`), or untracked on the lane's disk (`looseLinks`); check the lane out
 * with `core.symlinks=false`, so a tracked link is a plain file holding the link text (`plainLinks`);
 * and name paths to read from the lane's disk after the last answer (`disk`), printed as readable
 * or as the error code the read gave.
 *
 * Version 4: scenes 01 to 89 are the third version's, unchanged and in the same order; scenes from
 * 90 on are new. They cross a link with a module the lane deleted, with resolver order, with
 * platform variants, with a path alias, and with the paths beneath a path the lane changed. A scene
 * can now hold a submodule from the first commit that the lane moves to a new commit (`submodule`).
 * Scene numbers from 100 on are three digits wide.
 *
 * Version 5: scenes 01 to 120 are the fourth version's, unchanged and in the same order; scenes
 * from 121 on are new. They follow a link whose destination climbs with `..` out of another link,
 * read a file with no source ending through a link whose name has one, and cross both with a
 * deleted provider, a chain, a directory elsewhere, links that cannot be followed among the tracked
 * files, and the two ends of the base's change. A scene can now name files to start
 * `importClosure` from after the last answer (`forward`); the row lists which paths of the lane's
 * own change that walk holds, read from the lane's disk as it then stands.
 */
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const lib = await import(join(process.cwd(), 'skills/fix-github-issue/lib/staleness.ts'));
const staleAgainstBase: (ctx: unknown, cwd: string, since: string, base?: string) => string[] =
  lib.staleAgainstBase;
const importClosure: (ctx: unknown, cwd: string, entries: string[]) => Set<string> = lib.importClosure;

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
  /** Files HEAD tracks that are removed from the lane's disk and left uncommitted. */
  missing?: string[];
  /** Symbolic links the base holds from the first commit: link path to link text. */
  symlinks?: Record<string, string>;
  /** As `missing`, and the file's loose object is removed from the lane's object store as well. */
  unreadable?: string[];
  /** Edits left in the lane's working tree, never committed. */
  uncommitted?: Files;
  /** Symbolic links the lane's commit makes, replacing whatever is at the path. */
  laneLinks?: Record<string, string>;
  /** Symbolic links the base's movement makes, replacing whatever is at the path. */
  baseLinks?: Record<string, string>;
  /** Symbolic links left in the lane's working tree, never committed. */
  looseLinks?: Record<string, string>;
  /** The lane has `core.symlinks=false`: each tracked link on its disk is a file of the link text. */
  plainLinks?: boolean;
  /** Paths read from the lane's disk after the last answer. */
  disk?: string[];
  /** A submodule from the first commit; the lane's commit writes `bump` into it and commits there. */
  submodule?: { path: string; files: Files; bump: Files };
  /** Files `importClosure` is started from after the last answer. */
  forward?: string[];
};

const made: string[] = [];

function write(root: string, files: Files): void {
  for (const [file, body] of Object.entries(files)) {
    const abs = join(root, file);
    if (body === null) rmSync(abs, { recursive: true });
    else {
      mkdirSync(dirname(abs), { recursive: true });
      // Never write through a link that is already there.
      if (lstatSync(abs, { throwIfNoEntry: false })?.isSymbolicLink()) rmSync(abs);
      writeFileSync(abs, body);
    }
  }
}

function link(root: string, links: Record<string, string> | undefined): void {
  for (const [file, to] of Object.entries(links ?? {})) {
    const abs = join(root, file);
    rmSync(abs, { recursive: true, force: true });
    mkdirSync(dirname(abs), { recursive: true });
    symlinkSync(to, abs);
  }
}

function ask(scene: Scene): { before: string; after: string; disk: string[]; forward: string[] } {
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
  for (const [link, to] of Object.entries(scene.symlinks ?? {})) symlinkSync(to, join(lane, link));
  const who = ['-c', 'user.email=probe@example.com', '-c', 'user.name=probe'];
  if (scene.submodule) {
    const sub = join(root, 'sub');
    mkdirSync(sub);
    git(sub, 'init', '-q', '-b', 'main');
    write(sub, scene.submodule.files);
    git(sub, 'add', '-A');
    git(sub, ...who, 'commit', '-q', '-m', 'the submodule');
    git(lane, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', sub, scene.submodule.path);
  }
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
  link(lane, scene.laneLinks);
  if (scene.submodule) {
    const inside = join(lane, scene.submodule.path);
    write(inside, scene.submodule.bump);
    git(inside, 'add', '-A');
    git(inside, ...who, 'commit', '-q', '-m', 'the submodule moves');
  }
  git(lane, 'add', '-A');
  git(lane, 'commit', '-q', '--allow-empty', '-m', 'the lane');
  if (scene.plainLinks) {
    git(lane, 'config', 'core.symlinks', 'false');
    for (const file of git(lane, 'ls-files', '-s').split('\n')) {
      if (!file.startsWith('120000')) continue;
      const path = file.slice(file.indexOf('\t') + 1);
      rmSync(join(lane, path));
      git(lane, 'checkout', '--', path);
    }
  }
  const proofHead = git(lane, 'rev-parse', 'HEAD');
  for (const file of scene.unreadable ?? []) {
    const blob = git(lane, 'rev-parse', `HEAD:${file}`);
    rmSync(join(lane, '.git', 'objects', blob.slice(0, 2), blob.slice(2)), { force: true });
  }
  for (const file of [...(scene.missing ?? []), ...(scene.unreadable ?? [])]) rmSync(join(lane, file));
  write(lane, scene.uncommitted ?? {});
  link(lane, scene.looseLinks);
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
  link(other, scene.baseLinks);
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
  } catch (error) {
    const said = (error as Error).message.split('\n').find((row) => /^(error|fatal|CONFLICT)/.test(row.trim()));
    after = `no merge was made (${(said ?? 'git merge failed').trim().slice(0, 60)})`;
  }
  const disk = (scene.disk ?? []).map((file) => {
    try {
      readFileSync(join(lane, file));
      return `${file} is readable`;
    } catch (error) {
      return `${file} gives ${(error as { code?: string }).code}`;
    }
  });
  const laneChanged = git(lane, 'diff', '--name-only', '--no-renames', `origin/development...${proofHead}`)
    .split('\n')
    .filter(Boolean);
  const forward = (scene.forward ?? []).map((file) => {
    try {
      const closure = importClosure(ctx, lane, [file]);
      return `${file} holds ${JSON.stringify(laneChanged.filter((path) => closure.has(path)))} of the lane's change`;
    } catch (error) {
      return `${file} THREW ${(error as Error).message.split('\n')[0].slice(0, 80)}`;
    }
  });
  return { before, after, disk, forward };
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

const hops = (length: number, end = 'direct.ts'): Record<string, string> => {
  const name = (at: number) => `hop${String(at).padStart(2, '0')}.ts`;
  const links: Record<string, string> = {};
  for (let at = 1; at <= length; at++) links[`src/${name(at)}`] = at === length ? end : name(at + 1);
  return links;
};

const USER = 'export const user = 1;\n';
const VIA_ALIAS = "import { direct } from './alias';\nexport const user = direct;\n";
const TOP = (value: number) => `import './alias';\nexport const top = ${value};\n`;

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
  // Version 2. Two edges that change together.
  {
    label: 'the middle file drops its import of the provider as an unrelated file starts importing the middle file',
    seed: CONSUMERS,
    base: {
      'src/middle.ts': 'export const middle = 1;\n',
      'src/unrelated.ts': "import { middle } from './middle';\nexport const unrelated = middle;\n",
    },
  },
  {
    label: 'the base deletes the middle file as the transitive consumer drops its import of it',
    seed: CONSUMERS,
    base: { 'src/middle.ts': null, 'src/transitive.ts': 'export const transitive = 1;\n' },
  },
  {
    label: 'one file drops its import of a second as the second gains an import of the provider',
    seed: {
      'src/second.ts': 'export const second = 1;\n',
      'src/first.ts': "import { second } from './second';\nexport const first = second;\n",
    },
    base: {
      'src/second.ts': "import { feature } from './feature';\nexport const second = feature;\n",
      'src/first.ts': 'export const first = 1;\n',
    },
  },
  {
    label: 'the base renames the middle file and the transitive consumer follows the new name',
    seed: CONSUMERS,
    base: {
      'src/middle.ts': null,
      'src/middle2.ts': MIDDLE,
      'src/transitive.ts': "import { middle } from './middle2';\nexport const transitive = middle;\n",
    },
  },
  {
    label: 'the base adds a file that shadows the provider (src/thing.ts ahead of src/thing/index.ts) and edits the consumer',
    seed: {
      'src/thing/index.ts': 'export const thing = 1;\n',
      'src/direct.ts': "import { thing } from './thing';\nexport const d = thing;\n",
    },
    lane: { 'src/thing/index.ts': 'export const thing = 2;\n' },
    base: {
      'src/thing.ts': 'export const thing = 0;\n',
      'src/direct.ts': "import { thing } from './thing';\nexport const d = thing + 1;\n",
    },
  },
  {
    label: 'an edited file reaches the provider only through an index file the base adds, by a path alias (~/pkg)',
    seed: { 'app/top.ts': 'export const top = 1;\n' },
    base: {
      'src/pkg/index.ts': DIRECT.replace('./feature', '../feature'),
      'app/top.ts': "import '~/pkg';\nexport const top = 1;\n",
    },
    project: { pathAliases: [{ prefix: '~/', dir: 'src' }] },
  },
  {
    label: 'the base deletes two files of a chain as the consumer above them drops its import (top, upper, lower, provider)',
    seed: {
      'src/lower.ts': DIRECT,
      'src/upper.ts': "import './lower';\n",
      'src/top.ts': "import './upper';\nexport const top = 1;\n",
    },
    base: { 'src/lower.ts': null, 'src/upper.ts': null, 'src/top.ts': 'export const top = 1;\n' },
  },
  // Version 2. The lane's working tree differs from its commit.
  {
    label: 'the middle file is tracked, unchanged, and missing from disk; the base edits the transitive consumer',
    seed: CONSUMERS,
    base: { 'src/transitive.ts': `${TRANSITIVE}export const more = 1;\n` },
    missing: ['src/middle.ts'],
  },
  {
    label: 'the same, and the middle file cannot be read from git either',
    seed: CONSUMERS,
    base: {
      'src/transitive.ts': `${TRANSITIVE}export const more = 1;\n`,
      'src/unrelated.ts': 'export const unrelated = 2;\n',
    },
    unreadable: ['src/middle.ts'],
  },
  {
    label: 'the middle file is on disk with an uncommitted edit that drops its import of the provider',
    seed: CONSUMERS,
    base: { 'src/transitive.ts': `${TRANSITIVE}export const more = 1;\n` },
    uncommitted: { 'src/middle.ts': 'export const middle = 1;\n' },
  },
  {
    label: 'an untracked file on disk stands between an edited file and the provider',
    seed: { 'src/top.ts': "import './loose';\nexport const top = 1;\n" },
    base: { 'src/top.ts': "import './loose';\nexport const top = 2;\n" },
    uncommitted: { 'src/loose.ts': DIRECT },
  },
  {
    label: 'forward: the provider imports a tracked file missing from disk, and the base edits what that file imports',
    seed: {
      'src/deep.ts': 'export const deep = 1;\n',
      'src/helper.ts': "import { deep } from './deep';\nexport const helper = deep;\n",
      'src/feature.ts': "import { helper } from './helper';\nexport const feature = helper;\n",
    },
    lane: { 'src/feature.ts': "import { helper } from './helper';\nexport const feature = helper + 1;\n" },
    base: { 'src/deep.ts': 'export const deep = 2;\n' },
    missing: ['src/helper.ts'],
  },
  {
    label: 'a symbolic link HEAD tracks stands between an edited file and the provider (src/alias.ts linking to direct.ts)',
    seed: { 'src/direct.ts': DIRECT, 'src/top.ts': "import './alias';\nexport const top = 1;\n" },
    base: { 'src/top.ts': "import './alias';\nexport const top = 2;\n" },
    symlinks: { 'src/alias.ts': 'direct.ts' },
  },
  {
    label: 'the same symbolic link, missing from disk',
    seed: { 'src/direct.ts': DIRECT, 'src/top.ts': "import './alias';\nexport const top = 1;\n" },
    base: { 'src/top.ts': "import './alias';\nexport const top = 2;\n" },
    symlinks: { 'src/alias.ts': 'direct.ts' },
    missing: ['src/alias.ts'],
  },
  // Version 3. Symbolic links git tracks.
  {
    label: 'the base adds a link (src/alias.ts to direct.ts) and edits a file to import it; direct.ts imports the provider',
    seed: { 'src/direct.ts': DIRECT, 'src/user.ts': 'export const user = 1;\n' },
    base: { 'src/user.ts': "import './alias';\nexport const user = 1;\n" },
    baseLinks: { 'src/alias.ts': 'direct.ts' },
  },
  {
    label: 'the base adds a link to a file that does not reach the provider, and edits a file to import it',
    seed: { 'src/direct.ts': DIRECT, 'src/user.ts': 'export const user = 1;\n' },
    base: { 'src/user.ts': "import './alias';\nexport const user = 1;\n" },
    baseLinks: { 'src/alias.ts': 'unrelated.ts' },
  },
  {
    label: 'a tracked link to a tracked link to a consumer (alias.ts to ./second.ts to direct.ts); the base edits the file that imports the first',
    seed: { 'src/direct.ts': DIRECT, 'src/top.ts': "import './alias';\nexport const top = 1;\n" },
    base: { 'src/top.ts': "import './alias';\nexport const top = 2;\n" },
    symlinks: { 'src/alias.ts': './second.ts', 'src/second.ts': 'direct.ts' },
  },
  {
    label: 'the base adds a link to a directory (src/dir to real) and edits a file to import ./dir; real/index.ts imports the provider',
    seed: { 'src/real/index.ts': "import '../feature';\n", 'src/user.ts': 'export const user = 1;\n' },
    base: { 'src/user.ts': "import './dir';\nexport const user = 1;\n" },
    baseLinks: { 'src/dir': 'real' },
  },
  {
    label: 'a tracked link to a directory elsewhere (src/impl to ../lib/deep/impl); the file beneath it imports the provider relative to where it really is',
    seed: {
      'lib/deep/impl/mod.ts': "import '../../../src/feature';\n",
      'src/top.ts': "import './impl/mod';\nexport const top = 1;\n",
    },
    base: { 'src/top.ts': "import './impl/mod';\nexport const top = 2;\n" },
    symlinks: { 'src/impl': '../lib/deep/impl' },
  },
  {
    label: 'a tracked link to a file elsewhere (src/alias.ts to ../lib/deep/direct.ts), which imports the provider relative to where it really is',
    seed: {
      'lib/deep/direct.ts': "import '../../src/feature';\n",
      'src/top.ts': "import './alias';\nexport const top = 1;\n",
    },
    base: { 'src/top.ts': "import './alias';\nexport const top = 2;\n" },
    symlinks: { 'src/alias.ts': '../lib/deep/direct.ts' },
  },
  {
    label: 'a path through a directory link to a link that climbs with .. (src/dir/up.ts, dir to ../lib/deep/impl, up.ts to ../../direct.ts)',
    seed: {
      'lib/direct.ts': "import '../src/feature';\n",
      'lib/deep/impl/keep.ts': 'export const keep = 1;\n',
      'src/top.ts': "import './dir/up';\nexport const top = 1;\n",
    },
    base: { 'src/top.ts': "import './dir/up';\nexport const top = 2;\n" },
    symlinks: { 'src/dir': '../lib/deep/impl', 'lib/deep/impl/up.ts': '../../direct.ts' },
    disk: ['src/dir/up.ts'],
  },
  {
    label: 'the base points a link at a consumer that pointed at an unrelated file (alias.ts: unrelated.ts to direct.ts), and changes nothing else',
    seed: { 'src/direct.ts': DIRECT },
    base: {},
    symlinks: { 'src/alias.ts': 'unrelated.ts' },
    baseLinks: { 'src/alias.ts': 'direct.ts' },
  },
  {
    label: 'the base points a link away from a consumer (alias.ts: direct.ts to unrelated.ts), and changes nothing else',
    seed: { 'src/direct.ts': DIRECT },
    base: {},
    symlinks: { 'src/alias.ts': 'direct.ts' },
    baseLinks: { 'src/alias.ts': 'unrelated.ts' },
  },
  {
    label: 'the base replaces a consumer with a link to an unrelated file (src/direct.ts becomes a link)',
    seed: { 'src/direct.ts': DIRECT },
    base: {},
    baseLinks: { 'src/direct.ts': 'unrelated.ts' },
  },
  {
    label: 'the base replaces a link to an unrelated file with a file that imports the provider',
    base: { 'src/alias.ts': DIRECT },
    symlinks: { 'src/alias.ts': 'unrelated.ts' },
  },
  {
    label: 'the base deletes a link to a consumer as the file above it drops its import of the link',
    seed: { 'src/direct.ts': DIRECT, 'src/top.ts': "import './alias';\nexport const top = 1;\n" },
    base: { 'src/alias.ts': null, 'src/top.ts': 'export const top = 1;\n' },
    symlinks: { 'src/alias.ts': 'direct.ts' },
  },
  {
    label: 'limit: the base points a directory link at a directory whose index imports the provider (src/dir: other to real); an untouched file imports ./dir',
    seed: {
      'src/real/index.ts': "import '../feature';\n",
      'src/other/index.ts': 'export const other = 1;\n',
      'src/user.ts': "import './dir';\nexport const user = 1;\n",
    },
    base: {},
    symlinks: { 'src/dir': 'other' },
    baseLinks: { 'src/dir': 'real' },
  },
  {
    label: 'the lane adds a link (src/alias.ts to unrelated.ts); the base edits a file to import it, and edits an unrelated file',
    seed: { 'src/top.ts': 'export const top = 1;\n', 'src/aside.ts': 'export const aside = 1;\n' },
    lane: {},
    laneLinks: { 'src/alias.ts': 'unrelated.ts' },
    base: { 'src/top.ts': "import './alias';\nexport const top = 1;\n", 'src/aside.ts': 'export const aside = 2;\n' },
  },
  {
    label: 'the lane points a directory link elsewhere (src/dir: other to real) and changes nothing else; the base edits a file that imports ./dir/index',
    seed: {
      'src/real/index.ts': 'export const real = 1;\n',
      'src/other/index.ts': 'export const other = 1;\n',
      'src/user.ts': "import './dir/index';\nexport const user = 1;\n",
      'src/aside.ts': 'export const aside = 1;\n',
    },
    lane: {},
    laneLinks: { 'src/dir': 'real' },
    base: { 'src/user.ts': "import './dir/index';\nexport const user = 2;\n", 'src/aside.ts': 'export const aside = 2;\n' },
    symlinks: { 'src/dir': 'other' },
  },
  {
    label: 'the lane deletes a directory link (src/dir) and changes nothing else; the base edits a file that imports ./dir',
    seed: { 'src/real/index.ts': 'export const real = 1;\n', 'src/user.ts': "import './dir';\nexport const user = 1;\n" },
    lane: { 'src/dir': null },
    base: { 'src/user.ts': "import './dir';\nexport const user = 2;\n" },
    symlinks: { 'src/dir': 'real' },
  },
  {
    label: 'the same, and the file imports ./dir/index',
    seed: { 'src/real/index.ts': 'export const real = 1;\n', 'src/user.ts': "import './dir/index';\nexport const user = 1;\n" },
    lane: { 'src/dir': null },
    base: { 'src/user.ts': "import './dir/index';\nexport const user = 2;\n" },
    symlinks: { 'src/dir': 'real' },
  },
  {
    label: 'the base adds a link that names no file (alias.ts to nowhere.ts) and edits a file to import it',
    seed: { 'src/direct.ts': DIRECT, 'src/user.ts': 'export const user = 1;\n' },
    base: { 'src/user.ts': "import './alias';\nexport const user = 1;\n" },
    baseLinks: { 'src/alias.ts': 'nowhere.ts' },
  },
  {
    label: 'the base adds a link that names itself (alias.ts to alias.ts) and edits a file to import it',
    seed: { 'src/direct.ts': DIRECT, 'src/user.ts': 'export const user = 1;\n' },
    base: { 'src/user.ts': "import './alias';\nexport const user = 1;\n" },
    baseLinks: { 'src/alias.ts': 'alias.ts' },
  },
  {
    label: 'the base adds a link with an absolute destination (alias.ts to /etc/hostname), edits a file to import it, and edits an unrelated file',
    seed: { 'src/user.ts': 'export const user = 1;\n' },
    base: { 'src/user.ts': "import './alias';\nexport const user = 1;\n", 'src/unrelated.ts': 'export const unrelated = 2;\n' },
    baseLinks: { 'src/alias.ts': '/etc/hostname' },
  },
  {
    label: 'a tracked link climbs out of the repository (src/out.ts to ../../elsewhere.ts); the base edits a file that imports it, and an unrelated file',
    seed: { 'src/top.ts': "import './out';\nexport const top = 1;\n" },
    base: { 'src/top.ts': "import './out';\nexport const top = 2;\n", 'src/unrelated.ts': 'export const unrelated = 2;\n' },
    symlinks: { 'src/out.ts': '../../elsewhere.ts' },
  },
  {
    label: 'a tracked link with an absolute destination that nothing imports; the base edits a direct consumer and an unrelated file',
    seed: { 'src/direct.ts': DIRECT },
    base: { 'src/direct.ts': `${DIRECT}export const more = 1;\n`, 'src/unrelated.ts': 'export const unrelated = 2;\n' },
    symlinks: { 'src/out.ts': '/etc/hostname' },
  },
  {
    label: 'the base adds a link with an absolute destination that nothing imports, and edits an unrelated file',
    base: { 'src/unrelated.ts': 'export const unrelated = 2;\n' },
    baseLinks: { 'src/out.ts': '/etc/hostname' },
  },
  // Version 3. The order the resolver tries candidates in.
  {
    label: 'src/widget.ts and src/widget/index.ts both there; the lane deletes the index; the base edits a file that imports ./widget',
    seed: {
      'src/widget.ts': 'export const widget = 1;\n',
      'src/widget/index.ts': 'export const widget = 2;\n',
      'src/user.ts': "import './widget';\nexport const user = 1;\n",
    },
    lane: { 'src/widget/index.ts': null },
    base: { 'src/user.ts': "import './widget';\nexport const user = 2;\n" },
  },
  {
    label: 'the same, and the lane deletes src/widget.ts instead',
    seed: {
      'src/widget.ts': 'export const widget = 1;\n',
      'src/widget/index.ts': 'export const widget = 2;\n',
      'src/user.ts': "import './widget';\nexport const user = 1;\n",
    },
    lane: { 'src/widget.ts': null },
    base: { 'src/user.ts': "import './widget';\nexport const user = 2;\n" },
  },
  {
    label: 'src/button.ts and src/button/index.ios.ts both there; the lane deletes the platform index; the base edits a file that imports ./button',
    seed: {
      'src/button.ts': 'export const button = 1;\n',
      'src/button/index.ios.ts': 'export const button = 2;\n',
      'src/user.ts': "import './button';\nexport const user = 1;\n",
    },
    lane: { 'src/button/index.ios.ts': null },
    base: { 'src/user.ts': "import './button';\nexport const user = 2;\n" },
    project: { platformExtensions: ['.ios', '.android'] },
  },
  {
    label: 'src/widget.js and src/widget.ts both there; the lane deletes widget.js; the base edits a file that imports ./widget.js',
    seed: {
      'src/widget.js': 'export const widget = 1;\n',
      'src/widget.ts': 'export const widget = 2;\n',
      'src/user.ts': "import './widget.js';\nexport const user = 1;\n",
    },
    lane: { 'src/widget.js': null },
    base: { 'src/user.ts': "import './widget.js';\nexport const user = 2;\n" },
  },
  {
    label: 'the same two files; the lane deletes widget.ts; the base edits a file that imports ./widget.js',
    seed: {
      'src/widget.js': 'export const widget = 1;\n',
      'src/widget.ts': 'export const widget = 2;\n',
      'src/user.ts': "import './widget.js';\nexport const user = 1;\n",
    },
    lane: { 'src/widget.ts': null },
    base: { 'src/user.ts': "import './widget.js';\nexport const user = 2;\n" },
  },
  // Version 3. Where the lane's disk and git disagree about a link.
  {
    label: 'scene 50 with core.symlinks=false: the tracked link is a plain file on disk holding the text direct.ts',
    seed: { 'src/direct.ts': DIRECT, 'src/top.ts': "import './alias';\nexport const top = 1;\n" },
    base: { 'src/top.ts': "import './alias';\nexport const top = 2;\n" },
    symlinks: { 'src/alias.ts': 'direct.ts' },
    plainLinks: true,
  },
  {
    label: 'an untracked link on disk stands between an edited file and the provider (src/loose.ts to direct.ts)',
    seed: { 'src/direct.ts': DIRECT, 'src/top.ts': "import './loose';\nexport const top = 1;\n" },
    base: { 'src/top.ts': "import './loose';\nexport const top = 2;\n" },
    looseLinks: { 'src/loose.ts': 'direct.ts' },
  },
  {
    label: 'scene 50 with the tracked link pointed at an unrelated file on disk and never committed',
    seed: { 'src/direct.ts': DIRECT, 'src/top.ts': "import './alias';\nexport const top = 1;\n" },
    base: { 'src/top.ts': "import './alias';\nexport const top = 2;\n" },
    symlinks: { 'src/alias.ts': 'direct.ts' },
    looseLinks: { 'src/alias.ts': 'unrelated.ts' },
  },
  {
    label: 'limit: a file imports ./dir/index, which no file answers; the base adds the link src/dir to real (real/index.ts imports the provider) and the file drops the import',
    seed: { 'src/real/index.ts': "import '../feature';\n", 'src/user.ts': "import './dir/index';\nexport const user = 1;\n" },
    base: { 'src/user.ts': 'export const user = 1;\n' },
    baseLinks: { 'src/dir': 'real' },
  },
  // Version 3. How many links one path may run through.
  {
    label: 'a chain of 40 tracked links ends at a consumer (hop01.ts to hop02.ts ... hop40.ts to direct.ts); the base edits the file that imports hop01',
    seed: { 'src/direct.ts': DIRECT, 'src/top.ts': "import './hop01';\nexport const top = 1;\n" },
    base: { 'src/top.ts': "import './hop01';\nexport const top = 2;\n" },
    symlinks: hops(40),
    disk: ['src/hop01.ts'],
  },
  {
    label: 'the same with 41 links',
    seed: { 'src/direct.ts': DIRECT, 'src/top.ts': "import './hop01';\nexport const top = 1;\n" },
    base: { 'src/top.ts': "import './hop01';\nexport const top = 2;\n" },
    symlinks: hops(41),
    disk: ['src/hop01.ts'],
  },
  // Version 3. Two more links.
  {
    label: 'a tracked link to the provider itself (src/alias.ts to feature.ts); the base edits a file that imports the link',
    seed: { 'src/top.ts': "import './alias';\nexport const top = 1;\n" },
    base: { 'src/top.ts': "import './alias';\nexport const top = 2;\n" },
    symlinks: { 'src/alias.ts': 'feature.ts' },
  },
  {
    label: 'limit: the base points a link whose name has no source ending at a consumer (src/current: unrelated.ts to direct.ts); an untouched file imports ./current',
    seed: { 'src/direct.ts': DIRECT, 'src/user.ts': "import './current';\nexport const user = 1;\n" },
    base: {},
    symlinks: { 'src/current': 'unrelated.ts' },
    baseLinks: { 'src/current': 'direct.ts' },
  },
  {
    label: 'a tracked link to the provider (src/alias.ts to feature.ts); the lane deletes the provider and leaves the link; the base edits a file that imports the link',
    seed: { 'src/top.ts': "import './alias';\nexport const top = 1;\n" },
    lane: { 'src/feature.ts': null },
    base: { 'src/top.ts': "import './alias';\nexport const top = 2;\n" },
    symlinks: { 'src/alias.ts': 'feature.ts' },
  },
  {
    label: 'the same link; the lane moves the provider to src/renamed.ts and points the link there; the base edits a file that imports the link',
    seed: { 'src/top.ts': "import './alias';\nexport const top = 1;\n" },
    lane: {
      'src/feature.ts': null,
      'src/renamed.ts': "import { shared } from './shared';\nexport const feature = shared;\n",
    },
    laneLinks: { 'src/alias.ts': 'renamed.ts' },
    base: { 'src/top.ts': "import './alias';\nexport const top = 2;\n" },
    symlinks: { 'src/alias.ts': 'feature.ts' },
  },
  // Version 4. A link, or a chain of them, to a module the lane deleted or moved.
  {
    label: 'a tracked link to a tracked link to the provider (alias.ts to second.ts to feature.ts); the lane deletes the provider; the base edits a file that imports the first link',
    seed: { 'src/top.ts': TOP(1) },
    lane: { 'src/feature.ts': null },
    base: { 'src/top.ts': TOP(2) },
    symlinks: { 'src/alias.ts': 'second.ts', 'src/second.ts': 'feature.ts' },
  },
  {
    label: 'a tracked directory link (src/dir to real); the lane deletes real/index.ts; the base edits a file that imports ./dir',
    seed: { 'src/real/index.ts': 'export const real = 1;\n', 'src/real/keep.ts': 'export const keep = 1;\n', 'src/user.ts': "import './dir';\nexport const user = 1;\n" },
    lane: { 'src/real/index.ts': null },
    base: { 'src/user.ts': "import './dir';\nexport const user = 2;\n" },
    symlinks: { 'src/dir': 'real' },
  },
  {
    label: 'the same, and the file imports ./dir/index',
    seed: { 'src/real/index.ts': 'export const real = 1;\n', 'src/real/keep.ts': 'export const keep = 1;\n', 'src/user.ts': "import './dir/index';\nexport const user = 1;\n" },
    lane: { 'src/real/index.ts': null },
    base: { 'src/user.ts': "import './dir/index';\nexport const user = 2;\n" },
    symlinks: { 'src/dir': 'real' },
  },
  {
    label: 'a tracked link to a path beneath a directory link (alias.ts to dir/x.ts, src/dir to real); the lane deletes the directory link; the base edits a file that imports ./alias',
    seed: { 'src/real/x.ts': 'export const x = 1;\n', 'src/top.ts': TOP(1) },
    lane: { 'src/dir': null },
    base: { 'src/top.ts': TOP(2) },
    symlinks: { 'src/dir': 'real', 'src/alias.ts': 'dir/x.ts' },
  },
  {
    label: 'a directory link to a directory link (src/outer to dir, src/dir to real); the lane deletes src/dir; the base edits a file that imports ./outer/index',
    seed: { 'src/real/index.ts': 'export const real = 1;\n', 'src/user.ts': "import './outer/index';\nexport const user = 1;\n" },
    lane: { 'src/dir': null },
    base: { 'src/user.ts': "import './outer/index';\nexport const user = 2;\n" },
    symlinks: { 'src/dir': 'real', 'src/outer': 'dir' },
  },
  // Version 4. The link rule crossed with resolver order, platform variants, and a path alias.
  {
    label: 'src/widget.ts a file and src/widget/index.ts a link to the provider; the lane deletes the provider; the base edits a file that imports ./widget',
    seed: { 'src/widget.ts': 'export const widget = 1;\n', 'src/widget/keep.ts': 'export const keep = 1;\n', 'src/user.ts': "import './widget';\nexport const user = 1;\n" },
    lane: { 'src/feature.ts': null },
    base: { 'src/user.ts': "import './widget';\nexport const user = 2;\n" },
    symlinks: { 'src/widget/index.ts': '../feature.ts' },
  },
  {
    label: 'the other way: src/widget.ts a link to the provider and src/widget/index.ts a file; the lane deletes the provider; the base edits a file that imports ./widget',
    seed: { 'src/widget/index.ts': 'export const widget = 1;\n', 'src/user.ts': "import './widget';\nexport const user = 1;\n" },
    lane: { 'src/feature.ts': null },
    base: { 'src/user.ts': "import './widget';\nexport const user = 2;\n" },
    symlinks: { 'src/widget.ts': 'feature.ts' },
  },
  {
    label: 'platforms .ios and .android: src/button.ts a file and src/button.ios.ts a link to the provider; the lane deletes the provider; the base edits a file that imports ./button',
    seed: { 'src/button.ts': 'export const button = 1;\n', 'src/user.ts': "import './button';\nexport const user = 1;\n" },
    lane: { 'src/feature.ts': null },
    base: { 'src/user.ts': "import './button';\nexport const user = 2;\n" },
    symlinks: { 'src/button.ios.ts': 'feature.ts' },
    project: { platformExtensions: ['.ios', '.android'] },
  },
  {
    label: 'a path alias (@/ to src): a tracked link to the provider (src/alias.ts); the lane deletes the provider; the base edits a file that imports @/alias',
    seed: { 'src/user.ts': "import '@/alias';\nexport const user = 1;\n" },
    lane: { 'src/feature.ts': null },
    base: { 'src/user.ts': "import '@/alias';\nexport const user = 2;\n" },
    symlinks: { 'src/alias.ts': 'feature.ts' },
    project: { pathAliases: [{ prefix: '@/', dir: 'src' }] },
  },
  {
    label: 'a transitive consumer: the base edits top.ts, which imports an untouched file, which imports ./alias, a tracked link to the provider; the lane deletes the provider',
    seed: { 'src/between.ts': "import './alias';\nexport const between = 1;\n", 'src/top.ts': "import './between';\nexport const top = 1;\n" },
    lane: { 'src/feature.ts': null },
    base: { 'src/top.ts': "import './between';\nexport const top = 2;\n" },
    symlinks: { 'src/alias.ts': 'feature.ts' },
  },
  {
    label: 'a link whose name has no source ending (src/current to feature.ts); the lane deletes the provider; the base edits a file that imports ./current',
    seed: { 'src/user.ts': "import './current';\nexport const user = 1;\n" },
    lane: { 'src/feature.ts': null },
    base: { 'src/user.ts': "import './current';\nexport const user = 2;\n" },
    symlinks: { 'src/current': 'feature.ts' },
  },
  {
    label: 'a link in another directory that climbs with .. (lib/deep/alias.ts to ../../src/feature.ts); the lane deletes the provider; the base edits a file beside the link that imports it',
    seed: { 'lib/deep/user.ts': "import './alias';\nexport const user = 1;\n" },
    lane: { 'src/feature.ts': null },
    base: { 'lib/deep/user.ts': "import './alias';\nexport const user = 2;\n" },
    symlinks: { 'lib/deep/alias.ts': '../../src/feature.ts' },
  },
  {
    label: 'a link written with a leading ./ (alias.ts to ./feature.ts); the lane moves the provider to src/renamed.ts and leaves the link; the base edits a file that imports the link',
    seed: { 'src/top.ts': TOP(1) },
    lane: { 'src/feature.ts': null, 'src/renamed.ts': "import { shared } from './shared';\nexport const feature = shared;\n" },
    base: { 'src/top.ts': TOP(2) },
    symlinks: { 'src/alias.ts': './feature.ts' },
  },
  {
    label: 'control: the lane deletes the provider; a tracked link leads to an unrelated file (alias.ts to unrelated.ts); the base edits a file that imports the link',
    seed: { 'src/top.ts': TOP(1) },
    lane: { 'src/feature.ts': null },
    base: { 'src/top.ts': TOP(2) },
    symlinks: { 'src/alias.ts': 'unrelated.ts' },
  },
  // Version 4. The base's own links to a module the lane deleted or added.
  {
    label: 'the lane deletes the provider; the base adds a link to it (alias.ts to feature.ts) and edits a file to import the link',
    seed: { 'src/top.ts': 'export const top = 1;\n' },
    lane: { 'src/feature.ts': null },
    base: { 'src/top.ts': TOP(2) },
    baseLinks: { 'src/alias.ts': 'feature.ts' },
  },
  {
    label: 'the lane deletes the provider; the base points a link at it (alias.ts: unrelated.ts to feature.ts) and changes nothing else',
    lane: { 'src/feature.ts': null },
    base: {},
    symlinks: { 'src/alias.ts': 'unrelated.ts' },
    baseLinks: { 'src/alias.ts': 'feature.ts' },
  },
  {
    label: 'the lane deletes the provider; the base deletes a link to it (alias.ts) and changes nothing else',
    lane: { 'src/feature.ts': null },
    base: { 'src/alias.ts': null },
    symlinks: { 'src/alias.ts': 'feature.ts' },
  },
  {
    label: 'the lane adds a module (src/added.ts); the base adds a link to that path (alias.ts to added.ts) and edits a file to import the link',
    seed: { 'src/top.ts': 'export const top = 1;\n' },
    lane: { 'src/added.ts': 'export const added = 1;\n' },
    base: { 'src/top.ts': TOP(2) },
    baseLinks: { 'src/alias.ts': 'added.ts' },
  },
  // Version 4. Paths beneath a path the lane changed.
  {
    label: 'the lane edits a file with no source ending (src/data); the base edits a file that imports ./data/thing, which no tree holds',
    seed: { 'src/data': 'one\n', 'src/user.ts': "import './data/thing';\nexport const user = 1;\n" },
    lane: { 'src/data': 'two\n' },
    base: { 'src/user.ts': "import './data/thing';\nexport const user = 2;\n" },
  },
  {
    label: 'control: the lane deletes a directory link (src/dir) and changes nothing else; the base edits a file that imports ./dir.config, a file beside where the link was',
    seed: { 'src/real/index.ts': 'export const real = 1;\n', 'src/dir.config.ts': 'export const config = 1;\n', 'src/user.ts': "import './dir.config';\nexport const user = 1;\n" },
    lane: { 'src/dir': null },
    base: { 'src/user.ts': "import './dir.config';\nexport const user = 2;\n" },
    symlinks: { 'src/dir': 'real' },
  },
  {
    label: 'a submodule (vendor/lib) the lane moves to a new commit, checked out on the lane\'s disk; the base edits a file that imports ../vendor/lib/index',
    seed: { 'src/user.ts': "import '../vendor/lib/index';\nexport const user = 1;\n" },
    lane: {},
    base: { 'src/user.ts': "import '../vendor/lib/index';\nexport const user = 2;\n" },
    submodule: { path: 'vendor/lib', files: { 'index.ts': 'export const lib = 1;\n' }, bump: { 'index.ts': 'export const lib = 2;\n' } },
  },
  {
    label: 'the lane replaces a directory with a link (src/dir, once a directory, to real); the base adds src/dir/new.ts and edits a file to import it',
    seed: { 'src/dir/index.ts': 'export const dir = 1;\n', 'src/real/index.ts': 'export const real = 1;\n', 'src/user.ts': 'export const user = 1;\n' },
    lane: { 'src/dir': null },
    laneLinks: { 'src/dir': 'real' },
    base: { 'src/dir/new.ts': 'export const fresh = 1;\n', 'src/user.ts': "import './dir/new';\nexport const user = 2;\n" },
  },
  // Version 4. The 40-link bound crossed with a module the lane deleted.
  {
    label: 'a chain of 40 tracked links ends at the provider (hop01.ts ... hop40.ts to feature.ts); the lane deletes the provider; the base edits the file that imports hop01',
    seed: { 'src/top.ts': "import './hop01';\nexport const top = 1;\n" },
    lane: { 'src/feature.ts': null },
    base: { 'src/top.ts': "import './hop01';\nexport const top = 2;\n" },
    symlinks: hops(40, 'feature.ts'),
  },
  {
    label: 'the same with 41 links',
    seed: { 'src/top.ts': "import './hop01';\nexport const top = 1;\n" },
    lane: { 'src/feature.ts': null },
    base: { 'src/top.ts': "import './hop01';\nexport const top = 2;\n" },
    symlinks: hops(41, 'feature.ts'),
  },
  // Version 4. Two levels beneath a path the lane changed, and a link the lane changed on a path with too many links.
  {
    label: 'the lane deletes a directory link (src/dir to real) and changes nothing else; the base edits a file that imports ./dir/deep/x, two levels beneath it',
    seed: { 'src/real/deep/x.ts': 'export const x = 1;\n', 'src/user.ts': "import './dir/deep/x';\nexport const user = 1;\n" },
    lane: { 'src/dir': null },
    base: { 'src/user.ts': "import './dir/deep/x';\nexport const user = 2;\n" },
    symlinks: { 'src/dir': 'real' },
  },
  {
    label: 'a chain of 41 tracked links ends at an unrelated file; the lane points the 20th link at the provider; the base edits the file that imports hop01',
    seed: { 'src/top.ts': "import './hop01';\nexport const top = 1;\n" },
    laneLinks: { 'src/hop20.ts': 'feature.ts' },
    lane: {},
    base: { 'src/top.ts': "import './hop01';\nexport const top = 2;\n" },
    symlinks: hops(41, 'unrelated.ts'),
  },
  // Version 4. The same link to a deleted provider, read other ways.
  {
    label: 'a tracked link to the provider (src/alias.ts); the lane deletes the provider; the base edits a file that imports ./alias.js, the name the compiler will emit',
    seed: { 'src/user.ts': "import './alias.js';\nexport const user = 1;\n" },
    lane: { 'src/feature.ts': null },
    base: { 'src/user.ts': "import './alias.js';\nexport const user = 2;\n" },
    symlinks: { 'src/alias.ts': 'feature.ts' },
  },
  {
    label: 'a tracked directory link (src/dir to real); the lane edits real/index.ts and deletes nothing; the base edits a file that imports ./dir',
    seed: { 'src/real/index.ts': 'export const real = 1;\n', 'src/user.ts': "import './dir';\nexport const user = 1;\n" },
    lane: { 'src/real/index.ts': 'export const real = 2;\n' },
    base: { 'src/user.ts': "import './dir';\nexport const user = 2;\n" },
    symlinks: { 'src/dir': 'real' },
  },
  {
    label: 'an index that is a link to the provider (src/widget/index.ts to ../feature.ts) and no src/widget.ts; the lane deletes the provider; the base edits a file that imports ./widget',
    seed: { 'src/widget/keep.ts': 'export const keep = 1;\n', 'src/user.ts': "import './widget';\nexport const user = 1;\n" },
    lane: { 'src/feature.ts': null },
    base: { 'src/user.ts': "import './widget';\nexport const user = 2;\n" },
    symlinks: { 'src/widget/index.ts': '../feature.ts' },
  },
  {
    label: 'scene 88 with core.symlinks=false: the link to the deleted provider is a plain file on disk',
    seed: { 'src/top.ts': TOP(1) },
    lane: { 'src/feature.ts': null },
    base: { 'src/top.ts': TOP(2) },
    symlinks: { 'src/alias.ts': 'feature.ts' },
    plainLinks: true,
  },
  {
    label: 'scene 88 with the link missing from the lane\'s disk and never committed',
    seed: { 'src/top.ts': TOP(1) },
    lane: { 'src/feature.ts': null },
    base: { 'src/top.ts': TOP(2) },
    symlinks: { 'src/alias.ts': 'feature.ts' },
    missing: ['src/alias.ts'],
  },
  // Version 5. The review of ec757b4, point 1: a `..` after a link in a link's destination.
  {
    label: 'review point 1: the base adds a directory link (src/bridge to ../src) and a link through it (src/alias.ts to bridge/../src/direct.ts), and a file starts importing ./alias',
    seed: { 'src/direct.ts': DIRECT, 'src/user.ts': USER },
    base: { 'src/user.ts': VIA_ALIAS },
    baseLinks: { 'src/bridge': '../src', 'src/alias.ts': 'bridge/../src/direct.ts' },
    disk: ['src/alias.ts'],
    forward: ['src/user.ts'],
  },
  {
    label: 'point 1 with both links standing from the first commit; the base only makes the file import ./alias',
    seed: { 'src/direct.ts': DIRECT, 'src/user.ts': USER },
    base: { 'src/user.ts': VIA_ALIAS },
    symlinks: { 'src/bridge': '../src', 'src/alias.ts': 'bridge/../src/direct.ts' },
    forward: ['src/user.ts'],
  },
  {
    label: 'point 1 with core.symlinks=false on the lane: each link is a plain file on its disk',
    seed: { 'src/direct.ts': DIRECT, 'src/user.ts': USER },
    base: { 'src/user.ts': VIA_ALIAS },
    baseLinks: { 'src/bridge': '../src', 'src/alias.ts': 'bridge/../src/direct.ts' },
    plainLinks: true,
  },
  {
    label: 'point 1 straight to the provider (src/alias.ts to bridge/../src/feature.ts); the base adds the links and a file that imports ./alias',
    base: { 'src/user.ts': VIA_ALIAS },
    baseLinks: { 'src/bridge': '../src', 'src/alias.ts': 'bridge/../src/feature.ts' },
    forward: ['src/user.ts'],
  },
  {
    label: 'the same, and the lane deletes the provider',
    lane: { 'src/feature.ts': null },
    base: { 'src/user.ts': VIA_ALIAS },
    baseLinks: { 'src/bridge': '../src', 'src/alias.ts': 'bridge/../src/feature.ts' },
  },
  {
    label: 'a `..` the disk and the names read differently: src/deep is a link to nested/inner and src/alias.ts to deep/../where.ts; src/nested/where.ts imports the provider, src/where.ts does not; the base makes a file import ./alias',
    seed: {
      'src/nested/inner/keep.ts': 'export const keep = 1;\n',
      'src/nested/where.ts': "import { feature } from '../feature';\nexport const direct = feature;\n",
      'src/where.ts': 'export const direct = 1;\n',
      'src/user.ts': USER,
    },
    base: { 'src/user.ts': VIA_ALIAS },
    symlinks: { 'src/deep': 'nested/inner', 'src/alias.ts': 'deep/../where.ts' },
    forward: ['src/user.ts'],
  },
  {
    label: 'the other way round: src/where.ts imports the provider and src/nested/where.ts, where the disk arrives, does not',
    seed: {
      'src/nested/inner/keep.ts': 'export const keep = 1;\n',
      'src/nested/where.ts': 'export const direct = 1;\n',
      'src/where.ts': DIRECT,
      'src/user.ts': USER,
    },
    base: { 'src/user.ts': VIA_ALIAS },
    symlinks: { 'src/deep': 'nested/inner', 'src/alias.ts': 'deep/../where.ts' },
    forward: ['src/user.ts'],
  },
  {
    label: 'a link that sits beneath a directory link and climbs out of it (src/dir to real, src/real/alias.ts to ../direct.ts); the base makes a file import ./dir/alias',
    seed: { 'src/direct.ts': DIRECT, 'src/real/keep.ts': 'export const keep = 1;\n', 'src/user.ts': USER },
    base: { 'src/user.ts': "import { direct } from './dir/alias';\nexport const user = direct;\n" },
    symlinks: { 'src/dir': 'real', 'src/real/alias.ts': '../direct.ts' },
    forward: ['src/user.ts'],
  },
  // Version 5. The review of ec757b4, point 2: a file with no source ending behind a link that has one.
  {
    label: 'review point 2: src/template holds a consumer\'s text; the base adds a link to it (src/alias.ts to template) and a file starts importing ./alias',
    seed: { 'src/template': DIRECT, 'src/user.ts': USER, 'src/direct.ts': DIRECT },
    base: { 'src/user.ts': VIA_ALIAS },
    baseLinks: { 'src/alias.ts': 'template' },
    forward: ['src/user.ts'],
  },
  {
    label: 'point 2 with the link standing from the first commit; the base only makes the file import ./alias',
    seed: { 'src/template': DIRECT, 'src/user.ts': USER, 'src/direct.ts': DIRECT },
    base: { 'src/user.ts': VIA_ALIAS },
    symlinks: { 'src/alias.ts': 'template' },
    forward: ['src/user.ts'],
  },
  {
    label: 'point 2, and the lane deletes the provider',
    seed: { 'src/template': DIRECT, 'src/user.ts': USER, 'src/direct.ts': DIRECT },
    lane: { 'src/feature.ts': null },
    base: { 'src/user.ts': VIA_ALIAS },
    baseLinks: { 'src/alias.ts': 'template' },
  },
  {
    label: 'point 2 through two links (src/alias.ts to mid, src/mid to template), both added by the base',
    seed: { 'src/template': DIRECT, 'src/user.ts': USER, 'src/direct.ts': DIRECT },
    base: { 'src/user.ts': VIA_ALIAS },
    baseLinks: { 'src/alias.ts': 'mid', 'src/mid': 'template' },
    forward: ['src/user.ts'],
  },
  {
    label: 'only a link in the middle has a source ending (src/plain to mid.ts, src/mid.ts to template); the base makes a file import ./plain',
    seed: { 'src/template': DIRECT, 'src/user.ts': USER, 'src/direct.ts': DIRECT },
    base: { 'src/user.ts': "import { direct } from './plain';\nexport const user = direct;\n" },
    baseLinks: { 'src/plain': 'mid.ts', 'src/mid.ts': 'template' },
    forward: ['src/user.ts'],
  },
  {
    label: 'point 2 by the name the compiler will emit: the file imports ./alias.js',
    seed: { 'src/template': DIRECT, 'src/user.ts': USER, 'src/direct.ts': DIRECT },
    base: { 'src/user.ts': "import { direct } from './alias.js';\nexport const user = direct;\n" },
    baseLinks: { 'src/alias.ts': 'template' },
    forward: ['src/user.ts'],
  },
  {
    label: 'point 2 with the file in another directory, its import written from there (lib/template imports ../src/feature; src/alias.ts to ../lib/template)',
    seed: { 'lib/template': "import { feature } from '../src/feature';\nexport const direct = feature;\n", 'src/user.ts': USER, 'src/direct.ts': DIRECT },
    base: { 'src/user.ts': VIA_ALIAS },
    baseLinks: { 'src/alias.ts': '../lib/template' },
    forward: ['src/user.ts'],
  },
  {
    label: 'the same with the import written as from the link\'s directory (lib/template imports ./feature, and there is no lib/feature.ts)',
    seed: { 'lib/template': DIRECT, 'src/user.ts': USER, 'src/direct.ts': DIRECT },
    base: { 'src/user.ts': VIA_ALIAS },
    baseLinks: { 'src/alias.ts': '../lib/template' },
    forward: ['src/user.ts'],
  },
  {
    label: 'the base points a standing link with a source ending from one file with none to another (src/alias.ts: plain to template); an untouched file imports ./alias',
    seed: { 'src/template': DIRECT, 'src/plain': 'export const direct = 1;\n', 'src/user.ts': VIA_ALIAS },
    base: {},
    symlinks: { 'src/alias.ts': 'plain' },
    baseLinks: { 'src/alias.ts': 'template' },
    forward: ['src/user.ts'],
  },
  {
    label: 'the base deletes a link with a source ending that led to a consumer\'s text (src/alias.ts to template)',
    seed: { 'src/template': DIRECT, 'src/user.ts': USER, 'src/direct.ts': DIRECT },
    base: { 'src/alias.ts': null },
    symlinks: { 'src/alias.ts': 'template' },
  },
  {
    label: 'the base rewrites src/template to import the provider and edits a file that imports ./alias; the link (src/alias.ts to template) is untouched',
    seed: { 'src/template': 'export const direct = 1;\n', 'src/user.ts': VIA_ALIAS },
    base: { 'src/template': DIRECT, 'src/user.ts': `${VIA_ALIAS}export const more = 1;\n` },
    symlinks: { 'src/alias.ts': 'template' },
    forward: ['src/user.ts'],
  },
  {
    label: 'limit: the base rewrites src/template to import the provider and changes nothing else; the link and the file that imports ./alias are untouched',
    seed: { 'src/template': 'export const direct = 1;\n', 'src/user.ts': VIA_ALIAS },
    base: { 'src/template': DIRECT },
    symlinks: { 'src/alias.ts': 'template' },
    forward: ['src/user.ts', 'src/template'],
  },
  // Version 5. A link the snapshot cannot follow among the tracked files; the base also edits an unrelated file.
  {
    label: 'the base adds src/alias.ts to absent/../direct.ts (no such directory), a file that imports ./alias, and an edit to an unrelated file',
    seed: { 'src/direct.ts': DIRECT, 'src/user.ts': USER },
    base: { 'src/user.ts': VIA_ALIAS, 'src/unrelated.ts': 'export const unrelated = 2;\n' },
    baseLinks: { 'src/alias.ts': 'absent/../direct.ts' },
    disk: ['src/alias.ts'],
  },
  {
    label: 'the same with direct.ts/../direct.ts (a `..` out of a file)',
    seed: { 'src/direct.ts': DIRECT, 'src/user.ts': USER },
    base: { 'src/user.ts': VIA_ALIAS, 'src/unrelated.ts': 'export const unrelated = 2;\n' },
    baseLinks: { 'src/alias.ts': 'direct.ts/../direct.ts' },
    disk: ['src/alias.ts'],
  },
  {
    label: 'the same with direct.ts/ (a closing slash after a file)',
    seed: { 'src/direct.ts': DIRECT, 'src/user.ts': USER },
    base: { 'src/user.ts': VIA_ALIAS, 'src/unrelated.ts': 'export const unrelated = 2;\n' },
    baseLinks: { 'src/alias.ts': 'direct.ts/' },
    disk: ['src/alias.ts'],
  },
  {
    label: 'the same with bridge/../../outside.ts, src/bridge a link to ../src (leaves the repository)',
    seed: { 'src/direct.ts': DIRECT, 'src/user.ts': USER },
    base: { 'src/user.ts': VIA_ALIAS, 'src/unrelated.ts': 'export const unrelated = 2;\n' },
    baseLinks: { 'src/bridge': '../src', 'src/alias.ts': 'bridge/../../outside.ts' },
    disk: ['src/alias.ts'],
  },
  {
    label: 'the same with loose/../direct.ts, src/loose a directory of untracked files on the lane\'s disk',
    seed: { 'src/direct.ts': DIRECT, 'src/user.ts': USER },
    base: { 'src/user.ts': VIA_ALIAS, 'src/unrelated.ts': 'export const unrelated = 2;\n' },
    baseLinks: { 'src/alias.ts': 'loose/../direct.ts' },
    uncommitted: { 'src/loose/keep.txt': 'kept\n' },
    disk: ['src/alias.ts'],
  },
  {
    label: 'a standing link that cannot be followed (src/broken.ts to absent/../direct.ts) that nothing imports; the base edits a direct consumer and an unrelated file',
    seed: { 'src/direct.ts': DIRECT },
    base: { 'src/direct.ts': `${DIRECT}export const more = 1;\n`, 'src/unrelated.ts': 'export const unrelated = 2;\n' },
    symlinks: { 'src/broken.ts': 'absent/../direct.ts' },
  },
  {
    label: 'the same standing link; the base makes the unrelated file import ./broken and edits src/shared.ts, which the provider imports',
    seed: { 'src/direct.ts': DIRECT, 'src/other.ts': 'export const other = 1;\n' },
    base: { 'src/unrelated.ts': "import './broken';\nexport const unrelated = 2;\n", 'src/other.ts': 'export const other = 2;\n' },
    symlinks: { 'src/broken.ts': 'absent/../direct.ts' },
  },
  // Version 5. Which directories a `..` may climb out of.
  {
    label: 'a directory that holds nothing but a link (src/only/inner to ../direct.ts); the base adds it with src/alias.ts to only/../direct.ts and a file that imports ./alias, and edits an unrelated file',
    seed: { 'src/direct.ts': DIRECT, 'src/user.ts': USER },
    base: { 'src/unrelated.ts': 'export const unrelated = 2;\n', 'src/user.ts': VIA_ALIAS },
    baseLinks: { 'src/only/inner': '../direct.ts', 'src/alias.ts': 'only/../direct.ts' },
    disk: ['src/alias.ts'],
  },
  {
    label: 'a directory the lane adds (src/added/new.ts); the base adds src/alias.ts to added/../direct.ts and a file that imports ./alias, and edits an unrelated file',
    seed: { 'src/direct.ts': DIRECT, 'src/user.ts': USER },
    lane: { 'src/feature.ts': "import { shared } from './shared';\nexport const feature = shared + 1;\n", 'src/added/new.ts': 'export const added = 1;\n' },
    base: { 'src/unrelated.ts': 'export const unrelated = 2;\n', 'src/user.ts': VIA_ALIAS },
    baseLinks: { 'src/alias.ts': 'added/../direct.ts' },
    disk: ['src/alias.ts'],
  },
  {
    label: 'a directory whose only file the lane deletes (src/old/gone.ts); the base adds src/alias.ts to old/../direct.ts and a file that imports ./alias, and edits an unrelated file; the emptied directory is still on its disk',
    seed: { 'src/direct.ts': DIRECT, 'src/user.ts': USER, 'src/old/gone.ts': 'export const gone = 1;\n' },
    lane: { 'src/feature.ts': "import { shared } from './shared';\nexport const feature = shared + 1;\n", 'src/old/gone.ts': null },
    base: { 'src/unrelated.ts': 'export const unrelated = 2;\n', 'src/user.ts': VIA_ALIAS },
    baseLinks: { 'src/alias.ts': 'old/../direct.ts' },
    disk: ['src/alias.ts'],
  },
  {
    label: 'a directory whose only file the base deletes (src/old/gone.ts) while it adds src/alias.ts to old/../direct.ts and a file that imports ./alias, and edits an unrelated file',
    seed: { 'src/direct.ts': DIRECT, 'src/user.ts': USER, 'src/old/gone.ts': 'export const gone = 1;\n' },
    base: { 'src/unrelated.ts': 'export const unrelated = 2;\n', 'src/user.ts': VIA_ALIAS, 'src/old/gone.ts': null },
    baseLinks: { 'src/alias.ts': 'old/../direct.ts' },
    disk: ['src/alias.ts'],
  },
  {
    label: 'a destination a file system also follows (src/alias.ts to .//direct.ts); the base adds it, a file that imports ./alias, and an edit to an unrelated file',
    seed: { 'src/direct.ts': DIRECT, 'src/user.ts': USER },
    base: { 'src/unrelated.ts': 'export const unrelated = 2;\n', 'src/user.ts': VIA_ALIAS },
    baseLinks: { 'src/alias.ts': './/direct.ts' },
    disk: ['src/alias.ts'],
  },
  {
    label: 'a directory link with a closing slash (src/dir to real/); the base makes a file import ./dir, whose index imports the provider',
    seed: { 'src/real/index.ts': "import { feature } from '../feature';\nexport const direct = feature;\n", 'src/user.ts': USER, 'src/direct.ts': DIRECT },
    base: { 'src/user.ts': "import { direct } from './dir';\nexport const user = direct;\n" },
    baseLinks: { 'src/dir': 'real/' },
    forward: ['src/user.ts'],
  },
  {
    label: 'a link at the root that climbs into a directory and back (entry.ts to src/../src/direct.ts); the base adds it and a root file that imports ./entry',
    seed: { 'src/direct.ts': DIRECT },
    base: { 'main.ts': "import './entry';\nexport const main = 1;\n" },
    baseLinks: { 'entry.ts': 'src/../src/direct.ts' },
    forward: ['main.ts'],
  },
];

console.log(`scenes: ${scenes.length}`);
scenes.forEach((scene, at) => {
  const id = String(at + 1).padStart(2, '0');
  const { before, after, disk, forward } = ask(scene);
  console.log(`${id} ${scene.label}`);
  console.log(`${id}   before the catch-up: ${before}`);
  console.log(`${id}   after the catch-up:  ${after}`);
  for (const row of disk) console.log(`${id}   on the lane's disk:  ${row}`);
  for (const row of forward) console.log(`${id}   the forward walk from ${row}`);
});
for (const dir of made) rmSync(dir, { recursive: true, force: true });
