import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { platformExtensionsFault } from './config.ts';
import type { Context } from './context.ts';
import {
  behindBase,
  behindBeyondNoise,
  CLOSURE_CAP,
  fetchBase,
  importClosure,
  resolveSpecifier,
  resolveSpecifierOnEveryPlatform,
  staleAgainstBase,
} from './staleness.ts';

function git(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (run.exitCode !== 0)
    throw new Error(`git ${args.join(' ')} in ${cwd}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

/** Every temporary directory a test made, removed once it finishes. */
const made: string[] = [];
const scratch = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A bare remote, a lane with a branch that edits `src/feature.ts` (which imports `src/shared.ts`), and a clone that lands upstream. */
function repository() {
  const root = scratch('staleness-');
  const remote = join(root, 'remote.git');
  const lane = join(root, 'lane');
  const other = join(root, 'other');
  git(root, 'init', '--bare', '-b', 'development', remote);
  git(root, 'clone', '-q', remote, lane);
  for (const dir of [lane]) {
    git(dir, 'config', 'user.email', 'test@example.com');
    git(dir, 'config', 'user.name', 'test');
  }
  mkdirSync(join(lane, 'src'));
  writeFileSync(join(lane, 'src/shared.ts'), 'export const shared = 1;\n');
  writeFileSync(
    join(lane, 'src/feature.ts'),
    "import { shared } from './shared';\nexport const feature = shared;\n",
  );
  writeFileSync(join(lane, 'src/unrelated.ts'), 'export const unrelated = 1;\n');
  writeFileSync(join(lane, 'bun.lock'), 'lock 1\n');
  git(lane, 'add', '.');
  git(lane, 'commit', '-q', '-m', 'first');
  git(lane, 'push', '-q', '-u', 'origin', 'development');
  git(root, 'clone', '-q', remote, other);
  git(other, 'config', 'user.email', 'test@example.com');
  git(other, 'config', 'user.name', 'test');
  git(lane, 'switch', '-q', '-c', 'fix/feature-12');
  writeFileSync(
    join(lane, 'src/feature.ts'),
    "import { shared } from './shared';\nexport const feature = shared + 1;\n",
  );
  git(lane, 'commit', '-q', '-am', 'fix the feature');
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
    },
    log: () => {},
  } as unknown as Context;
  return { ctx, lane, other };
}

function landUpstream(other: string, file: string, body: string): void {
  writeFileSync(join(other, file), body);
  git(other, 'add', file);
  git(other, 'commit', '-q', '-m', `land ${file}`);
  git(other, 'push', '-q', 'origin', 'development');
}

describe('behindBase: is the lane behind at all', () => {
  it('is empty when the lane holds the current base', () => {
    const { ctx, lane } = repository();
    expect(behindBase(ctx, lane)).toEqual([]);
  });

  it('names what the base changed, even when it is nowhere near the work', () => {
    const { ctx, lane, other } = repository();
    landUpstream(other, 'src/unrelated.ts', 'export const unrelated = 2;\n');
    expect(behindBase(ctx, lane)).toEqual(['src/unrelated.ts']);
  });

  it('is empty again once the base is merged in', () => {
    const { ctx, lane, other } = repository();
    landUpstream(other, 'src/unrelated.ts', 'export const unrelated = 2;\n');
    behindBase(ctx, lane);
    git(lane, 'merge', '-q', '--no-edit', 'origin/development');
    expect(behindBase(ctx, lane)).toEqual([]);
  });
});

describe('staleAgainstBase: did the world move beneath the proof', () => {
  it('says no when the movement is outside the import closure, though the lane is behind', () => {
    const { ctx, lane, other } = repository();
    const proofHead = git(lane, 'rev-parse', 'HEAD');
    landUpstream(other, 'src/unrelated.ts', 'export const unrelated = 2;\n');
    expect(behindBase(ctx, lane).length).toBeGreaterThan(0);
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([]);
  });

  it('says yes when a module the change imports moved, though the diff never touched it', () => {
    const { ctx, lane, other } = repository();
    const proofHead = git(lane, 'rev-parse', 'HEAD');
    landUpstream(other, 'src/shared.ts', 'export const shared = 2;\n');
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/shared.ts']);
  });

  it('says yes for a global invalidator whatever the closure holds', () => {
    const { ctx, lane, other } = repository();
    const proofHead = git(lane, 'rev-parse', 'HEAD');
    landUpstream(other, 'bun.lock', 'lock 2\n');
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['bun.lock']);
  });

  it('says no when only release artifacts moved and the change does not import them', () => {
    const { ctx, lane, other } = repository();
    (ctx.project as { releaseArtifacts: string[] }).releaseArtifacts = ['changelog/'];
    const proofHead = git(lane, 'rev-parse', 'HEAD');
    mkdirSync(join(other, 'changelog'), { recursive: true });
    landUpstream(other, 'changelog/1.0.1.md', '# 1.0.1\n');
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([]);
  });

  it('says yes when a release artifact the change imports moved: the proof exercised its old contents', () => {
    const { ctx, lane, other } = repository();
    landUpstream(other, 'src/version.ts', "export const version = '1.0.0';\n");
    git(lane, 'fetch', '-q', 'origin');
    git(lane, 'merge', '-q', '--no-edit', 'origin/development');
    writeFileSync(
      join(lane, 'src/feature.ts'),
      "import { version } from './version';\nexport const feature = version;\n",
    );
    git(lane, 'commit', '-q', '-am', 'read the version');
    const proofHead = git(lane, 'rev-parse', 'HEAD');
    landUpstream(other, 'src/version.ts', "export const version = '1.0.1';\n");
    (ctx.project as { releaseArtifacts: string[] }).releaseArtifacts = ['src/version.ts'];
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/version.ts']);
  });

  it('says yes when the base renames away a module the change imports: the old path is what it reached', () => {
    const { ctx, lane, other } = repository();
    const proofHead = git(lane, 'rev-parse', 'HEAD');
    git(other, 'mv', 'src/shared.ts', 'src/common.ts');
    git(other, 'commit', '-q', '-m', 'rename shared');
    git(other, 'push', '-q', 'origin', 'development');
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/shared.ts']);
  });

  it('says yes, once the base is merged in, when the merged tree resolves an unedited import to a file the base added', () => {
    const { ctx, lane, other } = repository();
    mkdirSync(join(other, 'src/config'), { recursive: true });
    landUpstream(other, 'src/config/index.ts', 'export const config = 1;\n');
    git(lane, 'fetch', '-q', 'origin');
    git(lane, 'merge', '-q', '--no-edit', 'origin/development');
    writeFileSync(
      join(lane, 'src/feature.ts'),
      "import { config } from './config';\nexport const feature = config;\n",
    );
    git(lane, 'commit', '-q', '-am', 'read the config');
    const proofHead = git(lane, 'rev-parse', 'HEAD');
    landUpstream(other, 'src/config.ts', 'export const config = 2;\n');
    // Before the merge the import still reaches src/config/index.ts, and no closure of that tree holds the new file.
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([]);
    git(lane, 'merge', '-q', '--no-edit', 'origin/development');
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/config.ts']);
  });

  /** The lane's feature imports `./resolve-image-uri`, which has a plain file and a web variant. */
  function platformRepository() {
    const seeded = repository();
    const { lane, other } = seeded;
    writeFileSync(join(other, 'src/resolve-image-uri.ts'), "export const uri = 'native';\n");
    landUpstream(other, 'src/resolve-image-uri.web.ts', "export const uri = 'web';\n");
    git(lane, 'fetch', '-q', 'origin');
    git(lane, 'merge', '-q', '--no-edit', 'origin/development');
    writeFileSync(
      join(lane, 'src/feature.ts'),
      "import { uri } from './resolve-image-uri';\nexport const feature = uri;\n",
    );
    git(lane, 'commit', '-q', '-am', 'read the image uri');
    return { ...seeded, proofHead: git(lane, 'rev-parse', 'HEAD') };
  }

  it('says yes when a platform variant of a module the change imports moved, though the plain file did not', () => {
    const { ctx, lane, other, proofHead } = platformRepository();
    (ctx.project as { platformExtensions?: string[] }).platformExtensions = [
      '.web',
      '.native',
      '.ios',
      '.android',
    ];
    landUpstream(other, 'src/resolve-image-uri.web.ts', "export const uri = 'web 2';\n");
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/resolve-image-uri.web.ts']);
  });

  it('says no for a moved platform variant when the project declares no platforms', () => {
    const { ctx, lane, other, proofHead } = platformRepository();
    landUpstream(other, 'src/resolve-image-uri.web.ts', "export const uri = 'web 2';\n");
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([]);
  });

  it('says yes when a module the change imports has a name outside ASCII, which git quotes by default', () => {
    const { ctx, lane, other } = repository();
    landUpstream(other, 'src/café.ts', 'export const cafe = 1;\n');
    git(lane, 'fetch', '-q', 'origin');
    git(lane, 'merge', '-q', '--no-edit', 'origin/development');
    writeFileSync(
      join(lane, 'src/feature.ts'),
      "import { cafe } from './café';\nexport const feature = cafe;\n",
    );
    git(lane, 'commit', '-q', '-am', 'read the cafe');
    const proofHead = git(lane, 'rev-parse', 'HEAD');
    landUpstream(other, 'src/café.ts', 'export const cafe = 2;\n');
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/café.ts']);
  });

  it('says yes when a module the change imports has a name that begins with a space and is listed first', () => {
    const { ctx, lane, other } = repository();
    landUpstream(other, ' shared.ts', 'export const spaced = 1;\n');
    git(lane, 'fetch', '-q', 'origin');
    git(lane, 'merge', '-q', '--no-edit', 'origin/development');
    writeFileSync(
      join(lane, 'src/feature.ts'),
      "import { spaced } from '../ shared';\nexport const feature = spaced;\n",
    );
    git(lane, 'commit', '-q', '-am', 'read the spaced module');
    const proofHead = git(lane, 'rev-parse', 'HEAD');
    landUpstream(other, ' shared.ts', 'export const spaced = 2;\n');
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([' shared.ts']);
  });

  it('says yes when a module the change requires moved, with whitespace before the call parenthesis', () => {
    const { ctx, lane, other } = repository();
    writeFileSync(
      join(lane, 'src/feature.ts'),
      'const { shared } = require ("./shared");\nexport const feature = shared + 2;\n',
    );
    git(lane, 'commit', '-q', '-am', 'require the shared module');
    const proofHead = git(lane, 'rev-parse', 'HEAD');
    landUpstream(other, 'src/shared.ts', 'export const shared = 2;\n');
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/shared.ts']);
  });

  it('judges a manifest by its parsed fields: a version bump alone is noise, a field changed on its line is not', () => {
    const { ctx, lane, other } = repository();
    (ctx.project as { alwaysInvalidates: string[] }).alwaysInvalidates = [
      'bun.lock',
      'package.json',
    ];
    landUpstream(
      other,
      'package.json',
      '{ "name": "x", "version": "1.0.0", "type": "commonjs" }\n',
    );
    git(lane, 'fetch', '-q', 'origin');
    git(lane, 'merge', '-q', '--no-edit', 'origin/development');
    const proofHead = git(lane, 'rev-parse', 'HEAD');
    landUpstream(
      other,
      'package.json',
      '{ "name": "x", "version": "1.0.1", "type": "commonjs" }\n',
    );
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([]);
    landUpstream(other, 'package.json', '{ "name": "x", "version": "1.0.2", "type": "module" }\n');
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['package.json']);
  });

  it('judges a manifest that loses its version, or takes one that is not a version, as changed', () => {
    const { ctx, lane, other } = repository();
    (ctx.project as { alwaysInvalidates: string[] }).alwaysInvalidates = [
      'bun.lock',
      'package.json',
    ];
    landUpstream(
      other,
      'package.json',
      '{ "name": "x", "version": "1.0.0", "type": "commonjs" }\n',
    );
    git(lane, 'fetch', '-q', 'origin');
    git(lane, 'merge', '-q', '--no-edit', 'origin/development');
    const proofHead = git(lane, 'rev-parse', 'HEAD');
    landUpstream(other, 'package.json', '{ "name": "x", "type": "commonjs" }\n');
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['package.json']);
    landUpstream(other, 'package.json', '{ "name": "x", "version": 2, "type": "commonjs" }\n');
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['package.json']);
  });

  it('reads a numeric pre-release identifier with a leading zero as not a version, and build metadata as part of one', () => {
    const { ctx, lane, other } = repository();
    (ctx.project as { alwaysInvalidates: string[] }).alwaysInvalidates = [
      'bun.lock',
      'package.json',
    ];
    landUpstream(
      other,
      'package.json',
      '{ "name": "x", "version": "1.0.0", "type": "commonjs" }\n',
    );
    git(lane, 'fetch', '-q', 'origin');
    git(lane, 'merge', '-q', '--no-edit', 'origin/development');
    const proofHead = git(lane, 'rev-parse', 'HEAD');
    landUpstream(
      other,
      'package.json',
      '{ "name": "x", "version": "1.0.1-rc.1+rc.01", "type": "commonjs" }\n',
    );
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([]);
    landUpstream(
      other,
      'package.json',
      '{ "name": "x", "version": "1.0.1-rc.01", "type": "commonjs" }\n',
    );
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['package.json']);
  });
});

describe('staleAgainstBase: did the base change something that imports the change', () => {
  /**
   * Lands a set of files upstream in one commit; a null body removes the file, and `{ to }` makes
   * it a link to that destination.
   */
  function land(other: string, files: Record<string, string | null | { to: string }>): void {
    for (const [file, body] of Object.entries(files)) {
      if (body === null) rmSync(join(other, file));
      else if (typeof body === 'string') writeFileSync(join(other, file), body);
      else symlinkSync(body.to, join(other, file));
    }
    git(other, 'add', '-A');
    git(other, 'commit', '-q', '-m', `land ${Object.keys(files).join(', ')}`);
    git(other, 'push', '-q', 'origin', 'development');
  }
  const catchUp = (lane: string) => git(lane, 'merge', '-q', '--no-edit', 'origin/development');

  const DIRECT = "import { feature } from './feature';\nexport const direct = feature;\n";
  const TRANSITIVE = "import { middle } from './middle';\nexport const transitive = middle;\n";
  const LEAVING = "import { feature } from './feature';\nexport const leaving = feature;\n";

  /**
   * The lane edits `src/feature.ts`, the provider. The base it holds imports the provider three
   * ways: `src/direct.ts` and `src/leaving.ts` directly, `src/transitive.ts` through `src/middle.ts`.
   */
  function consumerRepository() {
    const seeded = repository();
    const { lane, other } = seeded;
    land(other, {
      'src/direct.ts': DIRECT,
      'src/middle.ts': "export { feature as middle } from './feature';\n",
      'src/transitive.ts': TRANSITIVE,
      'src/leaving.ts': LEAVING,
    });
    git(lane, 'fetch', '-q', 'origin');
    catchUp(lane);
    return { ...seeded, proofHead: git(lane, 'rev-parse', 'HEAD') };
  }

  it('names a direct consumer, a transitive consumer, and a consumer whose import the base removed, before and after the catch-up, and leaves an unrelated file out', () => {
    const { ctx, lane, other, proofHead } = consumerRepository();
    land(other, {
      'src/direct.ts': `${DIRECT}export const more = feature + 1;\n`,
      'src/transitive.ts': `${TRANSITIVE}export const more = middle + 1;\n`,
      'src/leaving.ts': 'export const leaving = 1;\n',
      'src/unrelated.ts': 'export const unrelated = 2;\n',
    });
    const consumers = ['src/direct.ts', 'src/leaving.ts', 'src/transitive.ts'];
    expect(behindBase(ctx, lane)).toEqual([...consumers, 'src/unrelated.ts']);
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(consumers);
    catchUp(lane);
    // The merged tree holds src/leaving.ts without its import; the base's prior snapshot still has it.
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(consumers);
  });

  it('says no when the base changes a file that imports only what the change imports', () => {
    const { ctx, lane, other, proofHead } = consumerRepository();
    land(other, {
      'src/sibling.ts': "import { shared } from './shared';\nexport const sibling = shared;\n",
      'src/unrelated.ts': 'export const unrelated = 2;\n',
    });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([]);
    catchUp(lane);
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([]);
  });

  it('names a consumer the base added, which the tree before the catch-up does not hold', () => {
    const { ctx, lane, other, proofHead } = consumerRepository();
    land(other, {
      'src/arriving.ts': "import { feature } from './feature';\nexport const arriving = feature;\n",
    });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/arriving.ts']);
    catchUp(lane);
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/arriving.ts']);
  });

  it('names a consumer that gains its import in the base change', () => {
    const { ctx, lane, other, proofHead } = consumerRepository();
    land(other, {
      'src/unrelated.ts': "import { middle } from './middle';\nexport const unrelated = middle;\n",
    });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/unrelated.ts']);
    catchUp(lane);
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/unrelated.ts']);
  });

  it('names a consumer the base deleted, which the tree after the catch-up does not hold', () => {
    const { ctx, lane, other, proofHead } = consumerRepository();
    land(other, { 'src/direct.ts': null });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/direct.ts']);
    catchUp(lane);
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/direct.ts']);
  });

  it('joins no path from an import one file lost and an import another gained', () => {
    const { ctx, lane, other, proofHead } = consumerRepository();
    // Before: middle imports the change and unrelated imports nothing. After: unrelated imports
    // middle, which imports nothing. In neither tree does unrelated reach the change.
    land(other, {
      'src/middle.ts': 'export const middle = 1;\n',
      'src/unrelated.ts': "import { middle } from './middle';\nexport const unrelated = middle;\n",
    });
    expect(behindBase(ctx, lane)).toEqual(['src/middle.ts', 'src/unrelated.ts']);
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/middle.ts']);
    catchUp(lane);
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/middle.ts']);
  });

  it('follows a consumer that drops its import through the file the base deleted with it', () => {
    const { ctx, lane, other, proofHead } = consumerRepository();
    land(other, { 'src/middle.ts': null, 'src/transitive.ts': 'export const transitive = 1;\n' });
    const consumers = ['src/middle.ts', 'src/transitive.ts'];
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(consumers);
    catchUp(lane);
    // The merged tree holds no src/middle.ts for the dropped import to resolve to.
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(consumers);
  });

  it('follows a consumer that gains its import through the file the base added with it', () => {
    const { ctx, lane, other, proofHead } = consumerRepository();
    land(other, {
      'src/added.ts': "export { feature as added } from './feature';\n",
      'src/unrelated.ts': "import { added } from './added';\nexport const unrelated = added;\n",
    });
    const consumers = ['src/added.ts', 'src/unrelated.ts'];
    // The tree before the catch-up holds no src/added.ts for the new import to resolve to.
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(consumers);
    catchUp(lane);
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(consumers);
  });

  it('follows a consumer through a file HEAD tracks that is missing from disk', () => {
    const { ctx, lane, other, proofHead } = consumerRepository();
    rmSync(join(lane, 'src/middle.ts'));
    land(other, { 'src/transitive.ts': `${TRANSITIVE}export const more = middle + 1;\n` });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/transitive.ts']);
    catchUp(lane);
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/transitive.ts']);
  });

  it('calls everything the base changed stale when a tracked file missing from disk cannot be read', () => {
    const { ctx, lane, other, proofHead } = consumerRepository();
    land(other, {
      'src/transitive.ts': `${TRANSITIVE}export const more = middle + 1;\n`,
      'src/unrelated.ts': 'export const unrelated = 2;\n',
    });
    const base = fetchBase(ctx, lane);
    // Neither the working tree nor the object store can say what src/middle.ts imports.
    const blob = git(lane, 'rev-parse', 'HEAD:src/middle.ts');
    rmSync(join(lane, 'src/middle.ts'));
    rmSync(join(lane, '.git/objects', blob.slice(0, 2), blob.slice(2)));
    expect(staleAgainstBase(ctx, lane, proofHead, base)).toEqual([
      'src/transitive.ts',
      'src/unrelated.ts',
    ]);
  });

  const USER = 'export const user = 1;\n';
  const VIA_ALIAS = "import { direct } from './alias';\nexport const user = direct;\n";

  /**
   * `consumerRepository` with `src/user.ts`, which imports nothing, and whatever else a test names,
   * landed and caught up before the proof.
   */
  function userRepository(files: Parameters<typeof land>[1] = {}) {
    const seeded = consumerRepository();
    land(seeded.other, { 'src/user.ts': USER, ...files });
    git(seeded.lane, 'fetch', '-q', 'origin');
    catchUp(seeded.lane);
    return { ...seeded, proofHead: git(seeded.lane, 'rev-parse', 'HEAD') };
  }

  it('follows a consumer through a link the base added to a file that imports the change', () => {
    const { ctx, lane, other, proofHead } = userRepository();
    // Git stores the link as its destination, `direct.ts`: a text with no import in it.
    land(other, { 'src/alias.ts': { to: 'direct.ts' }, 'src/user.ts': VIA_ALIAS });
    expect(git(other, 'ls-tree', 'HEAD', 'src/alias.ts')).toStartWith('120000 blob');
    const consumers = ['src/alias.ts', 'src/user.ts'];
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(consumers);
    catchUp(lane);
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(consumers);
  });

  it('says no when the base adds a link to a file that does not reach the change', () => {
    const { ctx, lane, other, proofHead } = userRepository();
    land(other, {
      'src/alias.ts': { to: 'shared.ts' },
      'src/user.ts': "import { shared } from './alias';\nexport const user = shared;\n",
    });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([]);
    catchUp(lane);
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([]);
  });

  it('follows a consumer through a link HEAD tracks that is missing from disk', () => {
    const { ctx, lane, other, proofHead } = userRepository({ 'src/alias.ts': { to: 'direct.ts' } });
    rmSync(join(lane, 'src/alias.ts'));
    land(other, { 'src/user.ts': VIA_ALIAS });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/user.ts']);
    catchUp(lane);
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/user.ts']);
  });

  it('follows a consumer through a link to a link, and through a link the base added to a directory', () => {
    const { ctx, lane, other, proofHead } = userRepository();
    mkdirSync(join(other, 'src/nested'));
    land(other, { 'src/nested/inner.ts': "export * from '../feature';\n" });
    const settled = fetchBase(ctx, lane);
    land(other, {
      'src/alias.ts': { to: 'second.ts' },
      'src/second.ts': { to: 'direct.ts' },
      'src/user.ts': VIA_ALIAS,
    });
    const chained = ['src/alias.ts', 'src/second.ts', 'src/user.ts'];
    expect(staleAgainstBase(ctx, lane, settled)).toEqual(chained);
    // src/linked/inner.ts is a path no tree lists: the link stands for the directory above it.
    land(other, {
      'src/linked': { to: 'nested' },
      'src/unrelated.ts': "import './linked/inner';\nexport const unrelated = 2;\n",
    });
    const consumers = [
      'src/alias.ts',
      'src/nested/inner.ts',
      'src/second.ts',
      'src/unrelated.ts',
      'src/user.ts',
    ];
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(consumers);
    catchUp(lane);
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(consumers);
  });

  it('ends at a link the lane changed that stands for a directory on the way to a file', () => {
    const seeded = consumerRepository();
    const { ctx, lane, other } = seeded;
    const VIA_LINKED = "import { inner } from './linked/inner';\nexport const user = inner;\n";
    for (const dir of ['src/nested', 'src/elsewhere']) mkdirSync(join(other, dir));
    land(other, {
      'src/nested/inner.ts': 'export const inner = 1;\n',
      'src/elsewhere/inner.ts': 'export const inner = 2;\n',
      'src/linked': { to: 'nested' },
      'src/user.ts': VIA_LINKED,
    });
    git(lane, 'fetch', '-q', 'origin');
    catchUp(lane);
    rmSync(join(lane, 'src/linked'));
    symlinkSync('elsewhere', join(lane, 'src/linked'));
    git(lane, 'commit', '-q', '-am', 'point the link elsewhere');
    const proofHead = git(lane, 'rev-parse', 'HEAD');
    // Neither file the link has stood for is the lane's; the link is.
    land(other, { 'src/user.ts': `${VIA_LINKED}export const more = inner + 1;\n` });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/user.ts']);
    catchUp(lane);
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/user.ts']);
  });

  it('takes a link that ends at no file for no file', () => {
    const { ctx, lane, other, proofHead } = userRepository();
    land(other, {
      'src/alias.ts': { to: 'gone.ts' },
      'src/loop.ts': { to: 'loop.ts' },
      'src/user.ts': "import './alias';\nimport './loop';\nexport const user = 2;\n",
    });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([]);
    catchUp(lane);
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([]);
  });

  it('falls through a link that never ends to the file the resolver tries next', () => {
    const { ctx, lane, other, proofHead } = userRepository();
    mkdirSync(join(other, 'src/loop'));
    // ./loop tries src/loop.ts, a link to itself, ahead of src/loop/index.ts.
    land(other, {
      'src/loop.ts': { to: 'loop.ts' },
      'src/loop/index.ts': "export * from '../feature';\n",
      'src/user.ts': "import './loop';\nexport const user = 2;\n",
    });
    const consumers = ['src/loop/index.ts', 'src/user.ts'];
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(consumers);
    catchUp(lane);
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(consumers);
  });

  it('names a consumer whose import runs through a link to a module the lane deleted', () => {
    const VIA_LINK = "import './alias';\nexport const top = 1;\n";
    const { ctx, lane, other } = userRepository({
      'src/alias.ts': { to: 'feature.ts' },
      'src/top.ts': VIA_LINK,
    });
    git(lane, 'rm', '-q', 'src/feature.ts');
    git(lane, 'commit', '-q', '-m', 'remove the feature');
    const proofHead = git(lane, 'rev-parse', 'HEAD');
    // The link is left standing and names no file; the path it leads to is the lane's.
    land(other, { 'src/top.ts': `${VIA_LINK}export const more = 2;\n` });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/top.ts']);
    catchUp(lane);
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/top.ts']);
    // A link the base adds to that link, two links from the deleted module, and a file it edits to
    // import the new one.
    const settled = git(lane, 'rev-parse', 'HEAD');
    land(other, {
      'src/second.ts': { to: 'alias.ts' },
      'src/user.ts': "import './second';\nexport const user = 2;\n",
    });
    const consumers = ['src/second.ts', 'src/user.ts'];
    expect(staleAgainstBase(ctx, lane, settled)).toEqual(consumers);
    catchUp(lane);
    expect(staleAgainstBase(ctx, lane, settled)).toEqual(consumers);
  });

  it('names a consumer whose import runs beneath a directory link the lane deleted, or pointed where the file is not', () => {
    const VIA_DIR = "import './dir/index';\nexport const user = 1;\n";
    /** `./dir/index` reaches src/real/index.ts through the link src/dir until the lane changes the link. */
    const linked = (change: (lane: string) => void) => {
      const seeded = consumerRepository();
      const { lane, other } = seeded;
      for (const dir of ['src/real', 'src/empty']) mkdirSync(join(other, dir));
      land(other, {
        'src/real/index.ts': 'export const real = 1;\n',
        'src/empty/other.ts': 'export const other = 1;\n',
        'src/dir': { to: 'real' },
        'src/user.ts': VIA_DIR,
      });
      git(lane, 'fetch', '-q', 'origin');
      catchUp(lane);
      rmSync(join(lane, 'src/dir'));
      change(lane);
      git(lane, 'add', '-A');
      git(lane, 'commit', '-q', '-m', 'change the link');
      // src/dirx is no path beneath src/dir, though its name begins the same way.
      land(other, {
        'src/user.ts': `${VIA_DIR}export const more = 2;\n`,
        'src/unrelated.ts': "import './dirx/index';\nexport const unrelated = 2;\n",
      });
      return { ...seeded, proofHead: git(lane, 'rev-parse', 'HEAD') };
    };
    for (const change of [
      () => {},
      (lane: string) => symlinkSync('empty', join(lane, 'src/dir')),
    ]) {
      const { ctx, lane, proofHead } = linked(change);
      expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/user.ts']);
      catchUp(lane);
      expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/user.ts']);
    }
  });

  it('counts a link to a module the lane deleted only where the import would have reached the link', () => {
    const USES = "import { widget } from './widget';\nexport const user = widget;\n";
    /** ./widget tries src/widget.ts ahead of src/widget/index.ts; one is a link to src/gone.ts, which the lane deletes. */
    const widgets = (link: string, file: string) => {
      const seeded = consumerRepository();
      const { lane, other } = seeded;
      mkdirSync(join(other, 'src/widget'));
      land(other, {
        'src/gone.ts': 'export const widget = 1;\n',
        [link]: { to: link === 'src/widget.ts' ? 'gone.ts' : '../gone.ts' },
        [file]: 'export const widget = 2;\n',
        'src/user.ts': USES,
      });
      git(lane, 'fetch', '-q', 'origin');
      catchUp(lane);
      git(lane, 'rm', '-q', 'src/gone.ts');
      git(lane, 'commit', '-q', '-m', 'remove what the link names');
      land(other, { 'src/user.ts': `${USES}export const more = widget + 1;\n` });
      return { ...seeded, proofHead: git(lane, 'rev-parse', 'HEAD') };
    };
    // The linked index never won the import: src/widget.ts is a file at both ends.
    const later = widgets('src/widget/index.ts', 'src/widget.ts');
    expect(staleAgainstBase(later.ctx, later.lane, later.proofHead)).toEqual([]);
    catchUp(later.lane);
    expect(staleAgainstBase(later.ctx, later.lane, later.proofHead)).toEqual([]);
    // The link is tried first, and the module it led to is the lane's.
    const first = widgets('src/widget.ts', 'src/widget/index.ts');
    expect(staleAgainstBase(first.ctx, first.lane, first.proofHead)).toEqual(['src/user.ts']);
    catchUp(first.lane);
    expect(staleAgainstBase(first.ctx, first.lane, first.proofHead)).toEqual(['src/user.ts']);
  });

  it('counts a platform variant the lane deleted, by its own path or through a link, whatever the order', () => {
    const seeded = consumerRepository();
    const { ctx, lane, other } = seeded;
    (ctx.project as { platformExtensions?: string[] }).platformExtensions = ['.ios', '.android'];
    mkdirSync(join(other, 'src/button'));
    // ./button finds src/button.ts and ./panel finds src/panel.ts; each has an iOS variant as well.
    land(other, {
      'src/button.ts': 'export const button = 1;\n',
      'src/button/index.ios.ts': 'export const button = 2;\n',
      'src/panel.ts': 'export const panel = 1;\n',
      'src/panel.ios.ts': { to: 'impl.ts' },
      'src/impl.ts': 'export const panel = 2;\n',
      'src/user.ts': "import './button';\nexport const user = 1;\n",
      'src/unrelated.ts': "import './panel';\nexport const unrelated = 1;\n",
    });
    git(lane, 'fetch', '-q', 'origin');
    catchUp(lane);
    git(lane, 'rm', '-q', 'src/button/index.ios.ts', 'src/impl.ts');
    git(lane, 'commit', '-q', '-m', 'remove the iOS files');
    const proofHead = git(lane, 'rev-parse', 'HEAD');
    land(other, {
      'src/user.ts': "import './button';\nexport const user = 2;\n",
      'src/unrelated.ts': "import './panel';\nexport const unrelated = 2;\n",
    });
    const consumers = ['src/unrelated.ts', 'src/user.ts'];
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(consumers);
    catchUp(lane);
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(consumers);
  });

  it('reads a link the lane added at HEAD, where the base has no such path', () => {
    const { ctx, lane, other } = userRepository();
    symlinkSync('unrelated.ts', join(lane, 'src/alias.ts'));
    git(lane, 'add', '-A');
    git(lane, 'commit', '-q', '-m', 'add a link');
    const proofHead = git(lane, 'rev-parse', 'HEAD');
    land(other, {
      'src/user.ts': "import './alias';\nexport const user = 2;\n",
      'src/unrelated.ts': 'export const unrelated = 2;\n',
    });
    // The link is the lane's, so its importer is named; src/unrelated.ts imports nothing.
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/user.ts']);
    catchUp(lane);
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/user.ts']);
  });

  it('follows as many links on one path as the kernel does: forty, and not forty-one', () => {
    const { ctx, lane, other } = userRepository();
    /** `<name>01.ts` to `<name>02.ts` and on, the last of them to direct.ts. */
    const chain = (name: string, length: number) => {
      const at = (hop: number) => `${name}${String(hop).padStart(2, '0')}.ts`;
      const links: Record<string, { to: string }> = {};
      for (let hop = 1; hop <= length; hop++)
        links[`src/${at(hop)}`] = { to: hop === length ? 'direct.ts' : at(hop + 1) };
      return links;
    };
    land(other, { ...chain('short', 40), ...chain('long', 41) });
    git(lane, 'fetch', '-q', 'origin');
    catchUp(lane);
    expect(readFileSync(join(lane, 'src/short01.ts'), 'utf8')).toBe(DIRECT);
    expect(() => readFileSync(join(lane, 'src/long01.ts'))).toThrow('ELOOP');
    const settled = git(lane, 'rev-parse', 'HEAD');
    land(other, {
      'src/user.ts': "import './short01';\nexport const user = 2;\n",
      'src/unrelated.ts': "import './long01';\nexport const unrelated = 2;\n",
    });
    expect(staleAgainstBase(ctx, lane, settled)).toEqual(['src/user.ts']);
    catchUp(lane);
    expect(staleAgainstBase(ctx, lane, settled)).toEqual(['src/user.ts']);
  });

  it('calls everything the base changed stale when a link leaves the repository', () => {
    // One destination climbs out of the repository; the other names a path from the root of the disk.
    for (const to of ['../../outside.ts', '/etc/hostname']) {
      const { ctx, lane, other, proofHead } = userRepository();
      land(other, {
        'src/alias.ts': { to },
        'src/unrelated.ts': 'export const unrelated = 2;\n',
      });
      const changed = ['src/alias.ts', 'src/unrelated.ts'];
      expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(changed);
      catchUp(lane);
      expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(changed);
    }
  });

  it('follows a link one name at a time: a `..` climbs out of where the link before it led', () => {
    const { ctx, lane, other, proofHead } = userRepository();
    // src/bridge is src by another name, so bridge/.. is the root of the repository, not src.
    land(other, {
      'src/bridge': { to: '../src' },
      'src/alias.ts': { to: 'bridge/../src/direct.ts' },
      'src/user.ts': VIA_ALIAS,
    });
    expect(readFileSync(join(other, 'src/alias.ts'), 'utf8')).toBe(DIRECT);
    const consumers = ['src/alias.ts', 'src/user.ts'];
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(consumers);
    catchUp(lane);
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(consumers);
  });

  it('follows a `..` to the file the disk reaches, not the one the names alone spell', () => {
    const seeded = consumerRepository();
    const { ctx, lane, other } = seeded;
    mkdirSync(join(other, 'src/nested/inner'), { recursive: true });
    const REACHING = "export * from '../feature';\n";
    // src/deep/.. is src/nested. Read as names alone, deep/../shared.ts would be src/shared.ts.
    land(other, {
      'src/nested/inner/leaf.ts': 'export const leaf = 1;\n',
      'src/nested/shared.ts': REACHING,
      'src/deep': { to: 'nested/inner' },
      'src/user.ts': USER,
    });
    git(lane, 'fetch', '-q', 'origin');
    catchUp(lane);
    const proofHead = git(lane, 'rev-parse', 'HEAD');
    land(other, { 'src/alias.ts': { to: 'deep/../shared.ts' }, 'src/user.ts': VIA_ALIAS });
    expect(readFileSync(join(other, 'src/alias.ts'), 'utf8')).toBe(REACHING);
    const consumers = ['src/alias.ts', 'src/user.ts'];
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(consumers);
    catchUp(lane);
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(consumers);
  });

  it('calls everything the base changed stale when a link cannot be followed among the tracked files', () => {
    // A `..`, a `.`, or a closing slash asks for a directory: one no tracked file stands beneath, or
    // a file. The last climbs out of the repository from where src/bridge leads.
    for (const to of [
      'absent/../direct.ts',
      'direct.ts/../direct.ts',
      'direct.ts/.',
      'direct.ts/',
      'bridge/../../outside.ts',
    ]) {
      const { ctx, lane, other, proofHead } = userRepository({ 'src/bridge': { to: '../src' } });
      land(other, {
        'src/alias.ts': { to },
        'src/unrelated.ts': 'export const unrelated = 2;\n',
      });
      expect(() => readFileSync(join(other, 'src/alias.ts'))).toThrow();
      const changed = ['src/alias.ts', 'src/unrelated.ts'];
      expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(changed);
      catchUp(lane);
      expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(changed);
    }
  });

  it('reads a file with no source ending as source through a link whose name has one', () => {
    const { ctx, lane, other, proofHead } = userRepository({ 'src/template': DIRECT });
    // ./alias finds src/alias.ts, a source name; ./template and ./plain find the same file by names
    // that are not.
    land(other, {
      'src/alias.ts': { to: 'template' },
      'src/plain': { to: 'template' },
      'src/user.ts': VIA_ALIAS,
      'src/unrelated.ts': "import './template';\nimport './plain';\nexport const unrelated = 2;\n",
    });
    const consumers = ['src/alias.ts', 'src/user.ts'];
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(consumers);
    catchUp(lane);
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(consumers);
    // The other way about: a link with no source ending to a file whose own name has one.
    const settled = git(lane, 'rev-parse', 'HEAD');
    land(other, {
      'src/current': { to: 'direct.ts' },
      'src/unrelated.ts': "import './current';\nexport const unrelated = 3;\n",
    });
    expect(staleAgainstBase(ctx, lane, settled)).toEqual(['src/unrelated.ts']);
    catchUp(lane);
    expect(staleAgainstBase(ctx, lane, settled)).toEqual(['src/unrelated.ts']);
  });

  it('ends at what the lane changed beyond a link: a file with no source ending, and a second link', () => {
    const { ctx, lane, other } = userRepository({ 'src/blank': 'export const blank = 1;\n' });
    writeFileSync(join(lane, 'src/blank'), 'export const blank = 2;\n');
    symlinkSync('shared.ts', join(lane, 'src/mine.ts'));
    git(lane, 'add', '-A');
    git(lane, 'commit', '-q', '-m', 'edit the blank and add a link');
    const proofHead = git(lane, 'rev-parse', 'HEAD');
    // Neither src/blank nor src/shared.ts imports the change; the file and the link are the lane's.
    land(other, {
      'src/first.ts': { to: 'blank' },
      'src/second.ts': { to: 'mine.ts' },
      'src/user.ts': "import './first';\nexport const user = 2;\n",
      'src/unrelated.ts': "import './second';\nexport const unrelated = 2;\n",
    });
    const consumers = ['src/first.ts', 'src/second.ts', 'src/unrelated.ts', 'src/user.ts'];
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(consumers);
    catchUp(lane);
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(consumers);
  });

  it('knows a directory a `..` climbs out of by the files each end of the base change holds', () => {
    // The base adds the directory with the link through it: there after, and the link with it. The
    // root of the repository is a directory whatever it holds: entry.ts names a path from `.` there.
    const added = userRepository();
    mkdirSync(join(added.other, 'src/fresh'));
    land(added.other, {
      'src/fresh/leaf.ts': 'export const leaf = 1;\n',
      'src/alias.ts': { to: 'fresh/../direct.ts' },
      'src/user.ts': VIA_ALIAS,
      'entry.ts': { to: './src/direct.ts' },
      'src/unrelated.ts': "import '../entry';\nexport const unrelated = 2;\n",
    });
    const consumers = ['entry.ts', 'src/alias.ts', 'src/unrelated.ts', 'src/user.ts'];
    expect(staleAgainstBase(added.ctx, added.lane, added.proofHead)).toEqual(consumers);
    catchUp(added.lane);
    expect(staleAgainstBase(added.ctx, added.lane, added.proofHead)).toEqual(consumers);

    // The base deletes the only file of a directory a standing link climbs out of: after, the link
    // can be followed nowhere, whatever the lane's tree still holds.
    const seeded = consumerRepository();
    const { ctx, lane, other } = seeded;
    mkdirSync(join(other, 'src/old'));
    land(other, {
      'src/old/leaf.ts': 'export const leaf = 1;\n',
      'src/alias.ts': { to: 'old/../direct.ts' },
      'src/user.ts': VIA_ALIAS,
    });
    git(lane, 'fetch', '-q', 'origin');
    catchUp(lane);
    const proofHead = git(lane, 'rev-parse', 'HEAD');
    land(other, {
      'src/old/leaf.ts': null,
      'src/user.ts': `${VIA_ALIAS}export const more = direct;\n`,
      'src/unrelated.ts': 'export const unrelated = 2;\n',
    });
    const changed = ['src/old/leaf.ts', 'src/unrelated.ts', 'src/user.ts'];
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(changed);
    catchUp(lane);
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(changed);
  });

  it('takes a submodule HEAD tracks for no file: the import reaches the index inside it', () => {
    const { ctx, lane, other } = consumerRepository();
    mkdirSync(join(other, 'src/vendor'));
    const commit = git(other, 'rev-parse', 'HEAD');
    git(other, 'update-index', '--add', '--cacheinfo', `160000,${commit},src/vendor`);
    land(other, { 'src/unrelated.ts': 'export const unrelated = 2;\n' });
    git(lane, 'fetch', '-q', 'origin');
    catchUp(lane);
    expect(git(lane, 'ls-tree', 'HEAD', 'src/vendor')).toStartWith('160000 commit');
    mkdirSync(join(lane, 'src/vendor'), { recursive: true });
    writeFileSync(join(lane, 'src/vendor/index.ts'), "export * from '../feature';\n");
    const proofHead = git(lane, 'rev-parse', 'HEAD');
    land(other, { 'src/unrelated.ts': "import './vendor';\nexport const unrelated = 3;\n" });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/unrelated.ts']);
  });

  it('resolves an import as each end of the base change would: a file the base deleted shadows the change only before', () => {
    const { ctx, lane, other } = consumerRepository();
    // ./thing reaches src/thing.ts ahead of src/thing/index.ts, which the lane goes on to change.
    mkdirSync(join(other, 'src/thing'));
    land(other, {
      'src/thing.ts': 'export const thing = 1;\n',
      'src/thing/index.ts': 'export const thing = 2;\n',
      'src/user.ts': "import { thing } from './thing';\nexport const user = thing;\n",
    });
    git(lane, 'fetch', '-q', 'origin');
    catchUp(lane);
    writeFileSync(join(lane, 'src/thing/index.ts'), 'export const thing = 3;\n');
    git(lane, 'commit', '-q', '-am', 'fix the thing');
    const proofHead = git(lane, 'rev-parse', 'HEAD');
    land(other, {
      'src/user.ts': "import { thing } from './thing';\nexport const user = thing + 1;\n",
    });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([]);
    // The file still shadows the change on the lane's disk; the base's tree no longer holds it.
    land(other, { 'src/thing.ts': null });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/user.ts']);
    catchUp(lane);
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/user.ts']);
  });

  it('counts a module the lane deleted only where the import would have reached it', () => {
    const USES = "import { widget } from './widget';\nexport const user = widget;\n";
    /** ./widget reaches src/widget.ts ahead of src/widget/index.ts; the lane deletes one of them. */
    const widgets = (deleted: string) => {
      const seeded = consumerRepository();
      const { lane, other } = seeded;
      mkdirSync(join(other, 'src/widget'));
      land(other, {
        'src/widget.ts': 'export const widget = 1;\n',
        'src/widget/index.ts': 'export const widget = 2;\n',
        'src/user.ts': USES,
      });
      git(lane, 'fetch', '-q', 'origin');
      catchUp(lane);
      git(lane, 'rm', '-q', deleted);
      git(lane, 'commit', '-q', '-m', `remove ${deleted}`);
      land(other, { 'src/user.ts': `${USES}export const more = widget + 1;\n` });
      return { ...seeded, proofHead: git(lane, 'rev-parse', 'HEAD') };
    };
    // The index never won the import: src/widget.ts is there at both ends of the base's change.
    const later = widgets('src/widget/index.ts');
    expect(staleAgainstBase(later.ctx, later.lane, later.proofHead)).toEqual([]);
    catchUp(later.lane);
    expect(staleAgainstBase(later.ctx, later.lane, later.proofHead)).toEqual([]);
    // Without src/widget.ts the import falls through to the index: the lane changed what it reaches.
    const first = widgets('src/widget.ts');
    expect(staleAgainstBase(first.ctx, first.lane, first.proofHead)).toEqual(['src/user.ts']);
    catchUp(first.lane);
    expect(staleAgainstBase(first.ctx, first.lane, first.proofHead)).toEqual(['src/user.ts']);
  });

  it('names a consumer of a module the lane moved away, and the old path when the base edits it', () => {
    const { ctx, lane, other } = consumerRepository();
    git(lane, 'mv', 'src/feature.ts', 'src/renamed.ts');
    for (const file of ['direct', 'middle', 'leaving'])
      writeFileSync(join(lane, `src/${file}.ts`), "export * from './renamed';\n");
    git(lane, 'commit', '-q', '-am', 'move the feature');
    const proofHead = git(lane, 'rev-parse', 'HEAD');
    land(other, {
      'src/arriving.ts': "import { feature } from './feature';\nexport const arriving = feature;\n",
    });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/arriving.ts']);
    catchUp(lane);
    // No src/feature.ts on disk for the import to resolve to: the lane's diff names the path.
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/arriving.ts']);
    land(other, { 'src/feature.ts': "export const feature = 'base';\n" });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/arriving.ts', 'src/feature.ts']);
  });

  it('ends on an import cycle, whether or not the cycle reaches the change', () => {
    const { ctx, lane, other, proofHead } = consumerRepository();
    land(other, {
      'src/ring-a.ts': "import './ring-b';\n",
      'src/ring-b.ts': "import './ring-c';\n",
      'src/ring-c.ts': "import './ring-a';\n",
    });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([]);
    catchUp(lane);
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([]);
    land(other, { 'src/ring-c.ts': "import './ring-a';\nimport './feature';\n" });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([
      'src/ring-a.ts',
      'src/ring-b.ts',
      'src/ring-c.ts',
    ]);
    catchUp(lane);
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([
      'src/ring-a.ts',
      'src/ring-b.ts',
      'src/ring-c.ts',
    ]);
    // Only one file of the ring moved this time; the other two are the path from it to the change.
    const settled = git(lane, 'rev-parse', 'HEAD');
    land(other, { 'src/ring-a.ts': "import './ring-b';\nexport const ring = 1;\n" });
    expect(staleAgainstBase(ctx, lane, settled)).toEqual(['src/ring-a.ts']);
  });

  it('leaves out a release artifact that imports the change: the work does not read it', () => {
    const { ctx, lane, other, proofHead } = consumerRepository();
    (ctx.project as { releaseArtifacts: string[] }).releaseArtifacts = ['src/direct.ts'];
    land(other, { 'src/direct.ts': `${DIRECT}export const more = feature + 1;\n` });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([]);
  });

  it('calls everything the base changed stale once the walk passes the cap', () => {
    const { ctx, lane, other } = consumerRepository();
    // A consumer of nothing the lane changed: the walk visits it and each module it imports.
    const wide = (count: number, body = '') =>
      `${Array.from({ length: count }, (_, at) => `import './wide/m${at}';`).join('\n')}\n${body}`;
    mkdirSync(join(other, 'src/wide'));
    const modules: Record<string, string> = {};
    for (let at = 0; at < CLOSURE_CAP; at++) modules[`src/wide/m${at}.ts`] = 'export {};\n';
    land(other, { ...modules, 'src/wide.ts': wide(CLOSURE_CAP - 2) });
    git(lane, 'fetch', '-q', 'origin');
    catchUp(lane);
    const settled = git(lane, 'rev-parse', 'HEAD');
    // Two changed files and the modules one of them imports: the cap exactly, and nothing reached.
    land(other, {
      'src/wide.ts': wide(CLOSURE_CAP - 2, 'export const wide = 1;\n'),
      'src/unrelated.ts': 'export const unrelated = 2;\n',
    });
    expect(staleAgainstBase(ctx, lane, settled)).toEqual([]);
    // One import more is one file past the cap.
    land(other, { 'src/wide.ts': wide(CLOSURE_CAP - 1) });
    expect(staleAgainstBase(ctx, lane, settled)).toEqual(['src/unrelated.ts', 'src/wide.ts']);
    catchUp(lane);
    expect(staleAgainstBase(ctx, lane, settled)).toEqual(['src/unrelated.ts', 'src/wide.ts']);
  });

  it('calls everything the base changed stale when a snapshot of a changed file cannot be read', () => {
    const { ctx, lane, other, proofHead } = consumerRepository();
    land(other, { 'src/unrelated.ts': 'export const unrelated = 2;\n' });
    const base = fetchBase(ctx, lane);
    expect(staleAgainstBase(ctx, lane, proofHead, base)).toEqual([]);
    // The fetch left the incoming file's contents as a loose object; without it the read fails.
    const blob = git(lane, 'rev-parse', `${base}:src/unrelated.ts`);
    rmSync(join(lane, '.git/objects', blob.slice(0, 2), blob.slice(2)));
    expect(staleAgainstBase(ctx, lane, proofHead, base)).toEqual(['src/unrelated.ts']);
  });
});

describe('behindBeyondNoise: what a landing must catch up on', () => {
  const withArtifacts = (ctx: Context) => {
    (ctx.project as { releaseArtifacts: string[] }).releaseArtifacts = ['changelog/'];
    return ctx;
  };

  it('is empty when the base moved only by release artifacts, though the lane is behind', () => {
    const { ctx, lane, other } = repository();
    mkdirSync(join(other, 'changelog'), { recursive: true });
    landUpstream(other, 'changelog/1.0.1.md', '# 1.0.1\n');
    const base = fetchBase(ctx, lane);
    expect(behindBase(ctx, lane, base)).toEqual(['changelog/1.0.1.md']);
    expect(behindBeyondNoise(withArtifacts(ctx), lane, base)).toEqual([]);
  });

  it('keeps everything else the base changed', () => {
    const { ctx, lane, other } = repository();
    mkdirSync(join(other, 'changelog'), { recursive: true });
    landUpstream(other, 'changelog/1.0.1.md', '# 1.0.1\n');
    landUpstream(other, 'src/unrelated.ts', 'export const unrelated = 2;\n');
    expect(behindBeyondNoise(withArtifacts(ctx), lane, fetchBase(ctx, lane))).toEqual([
      'src/unrelated.ts',
    ]);
  });

  it('treats no changelog as noise when no release artifacts are configured', () => {
    const { ctx, lane, other } = repository();
    mkdirSync(join(other, 'changelog'), { recursive: true });
    landUpstream(other, 'changelog/1.0.1.md', '# 1.0.1\n');
    expect(behindBeyondNoise(ctx, lane, fetchBase(ctx, lane))).toEqual(['changelog/1.0.1.md']);
  });

  it('keeps a version-only package.json bump, which code can read and no adopter declared', () => {
    const { ctx, lane, other } = repository();
    writeFileSync(join(other, 'package.json'), '{ "name": "x", "version": "1.0.0" }\n');
    git(other, 'add', 'package.json');
    git(other, 'commit', '-q', '-m', 'manifest');
    git(other, 'push', '-q', 'origin', 'development');
    git(lane, 'fetch', '-q', 'origin');
    git(lane, 'merge', '-q', '--no-edit', 'origin/development');
    landUpstream(other, 'package.json', '{ "name": "x", "version": "1.0.1" }\n');
    expect(behindBeyondNoise(withArtifacts(ctx), lane, fetchBase(ctx, lane))).toEqual([
      'package.json',
    ]);
  });

  it('keeps a release artifact the work imports: the change has to be checked with its new contents', () => {
    const { ctx, lane, other } = repository();
    writeFileSync(join(other, 'src/version.ts'), "export const version = '1.0.0';\n");
    git(other, 'add', 'src/version.ts');
    git(other, 'commit', '-q', '-m', 'version');
    git(other, 'push', '-q', 'origin', 'development');
    git(lane, 'fetch', '-q', 'origin');
    git(lane, 'merge', '-q', '--no-edit', 'origin/development');
    writeFileSync(
      join(lane, 'src/feature.ts'),
      "import { version } from './version';\nexport const feature = version;\n",
    );
    git(lane, 'commit', '-q', '-am', 'read the version');
    landUpstream(other, 'src/version.ts', "export const version = '1.0.1';\n");
    (ctx.project as { releaseArtifacts: string[] }).releaseArtifacts = ['src/version.ts'];
    expect(behindBeyondNoise(ctx, lane, fetchBase(ctx, lane))).toEqual(['src/version.ts']);
  });

  it('keeps a module the work imports that the base renamed into a release artifact path: its old path is what the work reached', () => {
    const { ctx, lane, other } = repository();
    mkdirSync(join(other, 'changelog'), { recursive: true });
    git(other, 'mv', 'src/shared.ts', 'changelog/shared.ts');
    git(other, 'commit', '-q', '-m', 'move shared');
    git(other, 'push', '-q', 'origin', 'development');
    expect(behindBeyondNoise(withArtifacts(ctx), lane, fetchBase(ctx, lane))).toEqual([
      'src/shared.ts',
    ]);
  });

  it('keeps a release artifact the base added that an import of the work would resolve to after the merge', () => {
    const { ctx, lane, other } = repository();
    mkdirSync(join(other, 'src/config'), { recursive: true });
    landUpstream(other, 'src/config/index.ts', 'export const config = 1;\n');
    git(lane, 'fetch', '-q', 'origin');
    git(lane, 'merge', '-q', '--no-edit', 'origin/development');
    writeFileSync(
      join(lane, 'src/feature.ts'),
      "import { config } from './config';\nexport const feature = config;\n",
    );
    git(lane, 'commit', '-q', '-am', 'read the config');
    landUpstream(other, 'src/config.ts', 'export const config = 2;\n');
    (ctx.project as { releaseArtifacts: string[] }).releaseArtifacts = ['src/config.ts'];
    // Before the merge './config' reaches src/config/index.ts; after it, the new src/config.ts comes first.
    expect(behindBeyondNoise(ctx, lane, fetchBase(ctx, lane))).toEqual(['src/config.ts']);
  });

  it('keeps a release artifact the base added that is a platform variant of a module the work imports', () => {
    const { ctx, lane, other } = repository();
    landUpstream(other, 'src/shared.web.ts', 'export const shared = 3;\n');
    (ctx.project as { releaseArtifacts: string[] }).releaseArtifacts = ['src/shared.web.ts'];
    // Without platforms './shared' reaches src/shared.ts alone, and the arrival is noise.
    expect(behindBeyondNoise(ctx, lane, fetchBase(ctx, lane))).toEqual([]);
    (ctx.project as { platformExtensions?: string[] }).platformExtensions = ['.web'];
    // With them, a web resolver tries src/shared.web.ts ahead of src/shared.ts once it is merged.
    expect(behindBeyondNoise(ctx, lane, fetchBase(ctx, lane))).toEqual(['src/shared.web.ts']);
  });

  it('drops a release artifact the base added that no import of the work would resolve to', () => {
    const { ctx, lane, other } = repository();
    mkdirSync(join(other, 'src/shared'), { recursive: true });
    landUpstream(other, 'src/shared/index.ts', 'export const shared = 2;\n');
    (ctx.project as { releaseArtifacts: string[] }).releaseArtifacts = ['src/shared/'];
    // './shared' reaches src/shared.ts, which the resolver tries before src/shared/index.ts.
    expect(behindBeyondNoise(ctx, lane, fetchBase(ctx, lane))).toEqual([]);
  });
});

describe('importClosure: TypeScript import specifiers', () => {
  /** A tree whose source imports its siblings the NodeNext way, by the extension tsc emits. */
  function nodeNextTree() {
    const root = scratch('closure-');
    mkdirSync(join(root, 'src/palettes'), { recursive: true });
    writeFileSync(
      join(root, 'src/index.ts'),
      "export { web } from './palettes/web.js';\nexport { Swatch } from './swatch.jsx';\n",
    );
    writeFileSync(
      join(root, 'src/palettes/web.ts'),
      "import { normalize } from './normalize.js';\nexport const web = normalize;\n",
    );
    writeFileSync(join(root, 'src/palettes/normalize.ts'), 'export const normalize = 1;\n');
    writeFileSync(join(root, 'src/swatch.tsx'), 'export const Swatch = 1;\n');
    writeFileSync(join(root, 'src/vendored.js'), 'export const vendored = 1;\n');
    writeFileSync(
      join(root, 'src/vendored.ts'),
      "import { vendored } from './vendored.js';\nexport const wrapped = vendored;\n",
    );
    const ctx = {
      project: { pathAliases: [], sourceExtensions: ['.ts', '.tsx', '.js', '.jsx'] },
    } as unknown as Context;
    return { ctx, root };
  }

  it('follows a .js specifier to the .ts file tsc compiles it from', () => {
    const { ctx, root } = nodeNextTree();
    expect([...importClosure(ctx, root, ['src/index.ts'])].sort()).toEqual([
      'src/index.ts',
      'src/palettes/normalize.ts',
      'src/palettes/web.ts',
      'src/swatch.tsx',
    ]);
  });

  it('follows a require call whatever whitespace sits before its parenthesis', () => {
    const root = scratch('require-');
    mkdirSync(join(root, 'src'));
    writeFileSync(
      join(root, 'src/index.ts'),
      [
        "const tight = require('./tight');",
        'const spaced = require ("./spaced");',
        "const broken = require\n  ('./broken');",
        '',
      ].join('\n'),
    );
    for (const name of ['tight', 'spaced', 'broken'])
      writeFileSync(join(root, `src/${name}.ts`), 'module.exports = 1;\n');
    const ctx = { project: { pathAliases: [], sourceExtensions: ['.ts'] } } as unknown as Context;
    expect([...importClosure(ctx, root, ['src/index.ts'])].sort()).toEqual([
      'src/broken.ts',
      'src/index.ts',
      'src/spaced.ts',
      'src/tight.ts',
    ]);
  });

  it('prefers a .js file that exists over its .ts twin', () => {
    const { ctx, root } = nodeNextTree();
    expect(resolveSpecifier(ctx, root, 'src/vendored.ts', './vendored.js')).toBe('src/vendored.js');
  });
});

describe('importClosure: platform variants of an import', () => {
  /** A tree in the React Native shape: one specifier, a different file on each platform. */
  function platformTree(platformExtensions?: string[]) {
    const root = scratch('platforms-');
    mkdirSync(join(root, 'src/icons'), { recursive: true });
    writeFileSync(
      join(root, 'src/screen.tsx'),
      [
        "import { uri } from './resolve-image-uri';",
        "import { Button } from './button';",
        "import { config } from './config';",
        "import { icons } from './icons';",
        "import { legacy } from './legacy.js';",
        '',
      ].join('\n'),
    );
    writeFileSync(join(root, 'src/resolve-image-uri.ts'), "export const uri = 'native';\n");
    writeFileSync(
      join(root, 'src/resolve-image-uri.web.ts'),
      "import { origin } from './origin';\nexport const uri = origin;\n",
    );
    writeFileSync(join(root, 'src/origin.ts'), "export const origin = 'web';\n");
    // No plain button: each platform has its own, in an extension tried after '.ts'.
    writeFileSync(join(root, 'src/button.ios.tsx'), 'export const Button = 1;\n');
    writeFileSync(join(root, 'src/button.android.tsx'), 'export const Button = 2;\n');
    // A variant in an extension tried after the plain file's: a resolver that lists every web
    // extension ahead of the plain ones reaches config.web.tsx before config.ts.
    writeFileSync(join(root, 'src/config.ts'), 'export const config = 1;\n');
    writeFileSync(join(root, 'src/config.web.tsx'), 'export const config = 2;\n');
    writeFileSync(join(root, 'src/icons/index.ts'), 'export const icons = 1;\n');
    writeFileSync(join(root, 'src/icons/index.native.ts'), 'export const icons = 2;\n');
    writeFileSync(join(root, 'src/legacy.ts'), 'export const legacy = 1;\n');
    writeFileSync(join(root, 'src/legacy.web.ts'), 'export const legacy = 2;\n');
    const ctx = {
      project: { pathAliases: [], sourceExtensions: ['.ts', '.tsx'], platformExtensions },
    } as unknown as Context;
    return { ctx, root };
  }
  const PLATFORMS = ['.web', '.native', '.ios', '.android'];

  it('follows an import to every platform variant on disk, and on through what each variant imports', () => {
    const { ctx, root } = platformTree(PLATFORMS);
    expect([...importClosure(ctx, root, ['src/screen.tsx'])].sort()).toEqual([
      'src/button.android.tsx',
      'src/button.ios.tsx',
      'src/config.ts',
      'src/config.web.tsx',
      'src/icons/index.native.ts',
      'src/icons/index.ts',
      'src/legacy.ts',
      'src/legacy.web.ts',
      'src/origin.ts',
      'src/resolve-image-uri.ts',
      'src/resolve-image-uri.web.ts',
      'src/screen.tsx',
    ]);
  });

  it('follows only the plain file when the project declares no platforms', () => {
    const { ctx, root } = platformTree();
    expect([...importClosure(ctx, root, ['src/screen.tsx'])].sort()).toEqual([
      'src/config.ts',
      'src/icons/index.ts',
      'src/legacy.ts',
      'src/resolve-image-uri.ts',
      'src/screen.tsx',
    ]);
  });

  it('lists the variants on disk, then the plain file', () => {
    const { ctx, root } = platformTree(PLATFORMS);
    expect(
      resolveSpecifierOnEveryPlatform(ctx, root, 'src/screen.tsx', './resolve-image-uri'),
    ).toEqual(['src/resolve-image-uri.web.ts', 'src/resolve-image-uri.ts']);
    expect(resolveSpecifier(ctx, root, 'src/screen.tsx', './resolve-image-uri')).toBe(
      'src/resolve-image-uri.ts',
    );
  });

  it('reaches nothing for a bare package, with or without platforms', () => {
    const { ctx, root } = platformTree(PLATFORMS);
    expect(resolveSpecifierOnEveryPlatform(ctx, root, 'src/screen.tsx', 'react-native')).toEqual(
      [],
    );
  });

  it('accepts an omitted platform list and rejects entries that would match no file', () => {
    expect(platformExtensionsFault(undefined)).toBeNull();
    expect(platformExtensionsFault([])).toBeNull();
    expect(platformExtensionsFault(PLATFORMS)).toBeNull();
    for (const value of ['.web', ['web'], ['.web.ts'], ['.'], ['./web'], [1], null, {}])
      expect(platformExtensionsFault(value)).toContain('project.platformExtensions');
  });
});
