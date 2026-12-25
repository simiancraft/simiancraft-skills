/**
 * Three scenes for one question: does a link the lane changed count when the path it stands on runs
 * through more links than one path may? Built on the harness of `00301-2026-12-25-consumer-probe-v4.ts`
 * (everything outside the scene list is that file's text). `bun <this file>` from the root of a checkout.
 *
 * The lane rewrites the text of the twentieth link (`hop21.ts` to `./hop21.ts`): the link's blob
 * changes and the place it leads to does not, so the chain keeps its length.
 */
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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

function ask(scene: Scene): { before: string; after: string; disk: string[] } {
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
  return { before, after, disk };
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

const TOP = (value: number) => `import './alias';\nexport const top = ${value};\n`;

const scenes: Scene[] = [
  {
    label: 'a chain of 41 tracked links ends at an unrelated file; the lane rewrites the 20th link to the same destination (./hop21.ts); the base edits the file that imports hop01',
    seed: { 'src/top.ts': "import './hop01';\nexport const top = 1;\n" },
    laneLinks: { 'src/hop20.ts': './hop21.ts' },
    lane: {},
    base: { 'src/top.ts': "import './hop01';\nexport const top = 2;\n" },
    symlinks: hops(41, 'unrelated.ts'),
    disk: ['src/hop01.ts'],
  },
  {
    label: 'the same with 40 links',
    seed: { 'src/top.ts': "import './hop01';\nexport const top = 1;\n" },
    laneLinks: { 'src/hop20.ts': './hop21.ts' },
    lane: {},
    base: { 'src/top.ts': "import './hop01';\nexport const top = 2;\n" },
    symlinks: hops(40, 'unrelated.ts'),
    disk: ['src/hop01.ts'],
  },
  {
    label: 'control: the chain of 41 links with no link changed; the lane edits the provider',
    seed: { 'src/top.ts': "import './hop01';\nexport const top = 1;\n" },
    base: { 'src/top.ts': "import './hop01';\nexport const top = 2;\n" },
    symlinks: hops(41, 'unrelated.ts'),
    disk: ['src/hop01.ts'],
  },
];

console.log(`scenes: ${scenes.length}`);
scenes.forEach((scene, at) => {
  const id = String(at + 1).padStart(2, '0');
  const { before, after, disk } = ask(scene);
  console.log(`${id} ${scene.label}`);
  console.log(`${id}   before the catch-up: ${before}`);
  console.log(`${id}   after the catch-up:  ${after}`);
  for (const row of disk) console.log(`${id}   on the lane's disk:  ${row}`);
});
for (const dir of made) rmSync(dir, { recursive: true, force: true });
