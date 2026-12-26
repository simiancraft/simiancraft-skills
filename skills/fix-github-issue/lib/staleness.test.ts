import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { platformExtensionsFault, sharedTablesFault } from './config.ts';
import type { Context } from './context.ts';
import {
  behindBase,
  behindBeyondNoise,
  fetchBase,
  importClosure,
  resolveSpecifier,
  resolveSpecifierOnEveryPlatform,
  SQL_READ_FACTOR,
  staleAgainstBase,
  TABLE_SCAN_BYTE_CAP,
  TABLE_SCAN_FILE_CAP,
  TYPE_ARGUMENTS_REACH,
  tablesDeclaredIn,
  undiscoveredTablesFault,
  walkImports,
} from './staleness.ts';

function git(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (run.exitCode !== 0)
    throw new Error(`git ${args.join(' ')} in ${cwd}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

// biome-ignore lint/suspicious/noTemplateCurlyInString: fixture source text, placeholder included.
const INTERPOLATED_LOAD = 'import(`./locales/${name}.ts`)';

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

  /** The base holds `src/<folder>/fr.ts`, and the lane's feature loads a locale by `loader`. */
  function localeRepository(loader: string, folder = 'locales') {
    const seeded = repository();
    const { lane, other } = seeded;
    mkdirSync(join(other, 'src', folder), { recursive: true });
    landUpstream(other, `src/${folder}/fr.ts`, "export const hello = 'bonjour';\n");
    git(lane, 'fetch', '-q', 'origin');
    git(lane, 'merge', '-q', '--no-edit', 'origin/development');
    writeFileSync(
      join(lane, 'src/feature.ts'),
      `export const load = (name: string) => ${loader};\n`,
    );
    git(lane, 'commit', '-q', '-am', 'load a locale');
    return { ...seeded, proofHead: git(lane, 'rev-parse', 'HEAD') };
  }

  it.each([
    ['a concatenation with a quoted prefix', "import('./locales/' + name)"],
    ['an interpolated template', INTERPOLATED_LOAD],
    ['a variable', 'require(name)'],
  ])('says yes when the base changed a module the change loads by %s', (_form, loader) => {
    const { ctx, lane, other, proofHead } = localeRepository(loader);
    landUpstream(other, 'src/locales/fr.ts', "export const hello = 'salut';\n");
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/locales/fr.ts']);
  });

  it.each([
    [
      'an import with a comment before its parenthesis',
      "import /* locale */ ('./locales/' + name)",
    ],
    ['a require with a comment before its parenthesis', 'require /* locale */ (name)'],
    [
      'an import whose comment holds a closing parenthesis',
      "import(// locale (fr)\n'./locales/' + name)",
    ],
  ])('says yes when the base changed a module the change loads by %s', (_form, loader) => {
    const { ctx, lane, other, proofHead } = localeRepository(loader);
    landUpstream(other, 'src/locales/fr.ts', "export const hello = 'salut';\n");
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/locales/fr.ts']);
  });

  // Each prefix holds a quote behind a backslash and then a parenthesis or a comma, so the literal
  // goes on past what looks like its end; the folder is named so that the load reaches a real file.
  it.each([
    ['a single-quoted prefix', "import('./locales\\')/' + name)", "locales')"],
    ['a double-quoted prefix', 'require("./locales\\",/" + name)', 'locales",'],
    ['a template', INTERPOLATED_LOAD.replace('/locales/', '/locales\\`)/'), 'locales`)'],
  ])(
    'says yes when the base changed a module the change loads by %s with an escaped quote in it',
    (_form, loader, folder) => {
      const { ctx, lane, other, proofHead } = localeRepository(loader, folder);
      landUpstream(other, `src/${folder}/fr.ts`, "export const hello = 'salut';\n");
      expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([`src/${folder}/fr.ts`]);
    },
  );

  it.each([
    ['a require with type arguments', 'require<Locale>(name)'],
    ['a require under a non-null assertion', 'require!(name)'],
    ['an optional call of require', 'require?.(name)'],
    ['an import whose line comment ends at a carriage return', 'import(// locale\r  name\n)'],
  ])('says yes when the base changed a module the change loads by %s', (_form, loader) => {
    const { ctx, lane, other, proofHead } = localeRepository(loader);
    landUpstream(other, 'src/locales/fr.ts', "export const hello = 'salut';\n");
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/locales/fr.ts']);
  });

  // Three dots before the word are a spread, where one dot would make it a property's name.
  it.each([
    ['an import straight after a spread', "({ ...import('./locales/' + name) })"],
    ['an import of a variable straight after a spread', '[...import(name)]'],
    ['a require straight after a spread', '({ ...require(name) })'],
  ])('says yes when the base changed a module the change loads by %s', (_form, loader) => {
    const { ctx, lane, other, proofHead } = localeRepository(loader);
    landUpstream(other, 'src/locales/fr.ts', "export const hello = 'salut';\n");
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/locales/fr.ts']);
  });

  it('says no when a property named import is called straight after a dot', () => {
    const { ctx, lane, other, proofHead } = localeRepository('store.import(name)');
    landUpstream(other, 'src/locales/fr.ts', "export const hello = 'salut';\n");
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([]);
  });

  it('says yes for any movement once the change loads by a computed operand: the target could be any file', () => {
    const { ctx, lane, other, proofHead } = localeRepository("import('./locales/' + name)");
    landUpstream(other, 'src/unrelated.ts', 'export const unrelated = 2;\n');
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/unrelated.ts']);
  });

  it('says yes when the computed load sits in a module the change imports, not in the change', () => {
    const { ctx, lane, other } = repository();
    mkdirSync(join(other, 'src/locales'), { recursive: true });
    writeFileSync(join(other, 'src/locales/fr.ts'), "export const hello = 'bonjour';\n");
    git(other, 'add', 'src/locales/fr.ts');
    landUpstream(
      other,
      'src/shared.ts',
      `export const shared = (name: string) => ${INTERPOLATED_LOAD};\n`,
    );
    git(lane, 'fetch', '-q', 'origin');
    git(lane, 'merge', '-q', '--no-edit', 'origin/development');
    const proofHead = git(lane, 'rev-parse', 'HEAD');
    landUpstream(other, 'src/locales/fr.ts', "export const hello = 'salut';\n");
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/locales/fr.ts']);
  });

  it('says which file holds the computed load', () => {
    const { ctx, lane, other, proofHead } = localeRepository('require(name)');
    const said: string[] = [];
    (ctx as { log: (message: string) => void }).log = (message) => said.push(message);
    landUpstream(other, 'src/unrelated.ts', 'export const unrelated = 2;\n');
    staleAgainstBase(ctx, lane, proofHead);
    expect(said).toEqual([
      'import closure incomplete (a computed import() or require() in src/feature.ts); every base change counts as inside it',
    ]);
  });

  it('still follows a dynamic import with a literal specifier, and no further', () => {
    const { ctx, lane, other, proofHead } = localeRepository("import('./locales/fr')");
    landUpstream(other, 'src/unrelated.ts', 'export const unrelated = 2;\n');
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([]);
    landUpstream(other, 'src/locales/fr.ts', "export const hello = 'salut';\n");
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/locales/fr.ts']);
  });

  it.each([
    ['under a type assertion', "import('./locales/fr' as string)"],
    ['in parentheses', "import(('./locales/fr'))"],
  ])(
    'still follows a dynamic import with a literal specifier %s, and no further',
    (_form, loader) => {
      const { ctx, lane, other, proofHead } = localeRepository(loader);
      landUpstream(other, 'src/unrelated.ts', 'export const unrelated = 2;\n');
      expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([]);
      landUpstream(other, 'src/locales/fr.ts', "export const hello = 'salut';\n");
      expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/locales/fr.ts']);
    },
  );

  it('says no when the computed load is in a module the change never reaches', () => {
    const { ctx, lane, other } = repository();
    mkdirSync(join(other, 'src/locales'), { recursive: true });
    writeFileSync(join(other, 'src/locales/fr.ts'), "export const hello = 'bonjour';\n");
    git(other, 'add', 'src/locales/fr.ts');
    landUpstream(
      other,
      'src/unrelated.ts',
      "export const load = (name: string) => import('./locales/' + name);\n",
    );
    git(lane, 'fetch', '-q', 'origin');
    git(lane, 'merge', '-q', '--no-edit', 'origin/development');
    const proofHead = git(lane, 'rev-parse', 'HEAD');
    landUpstream(other, 'src/locales/fr.ts', "export const hello = 'salut';\n");
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([]);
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

  it('keeps a release artifact when the work loads a module by a computed operand: the load could read it', () => {
    const { ctx, lane, other } = repository();
    writeFileSync(
      join(lane, 'src/feature.ts'),
      "export const load = (name: string) => import('../changelog/' + name);\n",
    );
    git(lane, 'commit', '-q', '-am', 'load a changelog entry');
    mkdirSync(join(other, 'changelog'), { recursive: true });
    landUpstream(other, 'changelog/1.0.1.md', '# 1.0.1\n');
    expect(behindBeyondNoise(withArtifacts(ctx), lane, fetchBase(ctx, lane))).toEqual([
      'changelog/1.0.1.md',
    ]);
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

describe('walkImports: computed module loads', () => {
  /** `src/index.ts` holding `body`, beside the modules a literal in it could name. */
  function tree(body: string) {
    const root = scratch('loads-');
    mkdirSync(join(root, 'src/locales'), { recursive: true });
    writeFileSync(join(root, 'src/index.ts'), `${body}\n`);
    writeFileSync(join(root, 'src/shared.ts'), 'export const shared = 1;\n');
    writeFileSync(join(root, 'src/locales/fr.ts'), "export const hello = 'bonjour';\n");
    const ctx = { project: { pathAliases: [], sourceExtensions: ['.ts'] } } as unknown as Context;
    return { ctx, root };
  }
  const walk = (body: string) => {
    const { ctx, root } = tree(body);
    const { files, unresolved } = walkImports(ctx, root, ['src/index.ts']);
    return { files: [...files].sort(), unresolved };
  };

  it.each([
    ["import('./locales/' + name)"],
    ['import("./locales/" + name + ".ts")'],
    [INTERPOLATED_LOAD],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: fixture source text, placeholder included.
    ['require(`${root}/shared`)'],
    ['import(name)'],
    ['require(name)'],
    ['require (name)'],
    ['require\n  (name)'],
    ["require(wide ? './shared' : './locales/fr')"],
    ["import('./shared'.concat(suffix))"],
    [INTERPOLATED_LOAD.replace('(', '(/* webpackChunkName: "locale" */ ')],
    ['module.require(name)'],
    ['await import(pathToFileURL(entry).href)'],
    ["import /* locale */ ('./locales/' + name)"],
    ['require /* locale */ (name)'],
    ['require // the locale (fr)\n  (name)'],
    ["import(// locale (fr)\n'./locales/' + name)"],
    ["import(/* locale (fr) */ './locales/' + name)"],
    ['import(/* (fr) */ name)'],
    ["import(('./locales/' + name))"],
    ["import(('./shared') + name)"],
    ["import(('./shared', name))"],
    ["import('./shared' as string + name)"],
    ["import(('./shared' as string) + name)"],
    ["import('./shared' as string in loaders)"],
    ["import('./shared' as string instanceof Loader)"],
    ["import('./shared' as Loadable<string>)"],
    ["import('./locales\\')/' + name)"],
    ['require("./locales\\",/" + name)'],
    [INTERPOLATED_LOAD.replace('/locales/', '/locales\\`)/')],
    ["require('./it\\'s/' + name)"],
    ["import('./shared\\\\' + name)"],
    ["import('.\\u002fshared')"],
    ['import(`./locales\r\n/fr`)'],
    ['require<Locale>(name)'],
    ["require<Locale>('./shared')"],
    ['require /* typed */ <Locale>(name)'],
    ['require!(name)'],
    ['require!<Locale>(name)'],
    ['require?.(name)'],
    ['require /* (lazy) */ ?. /* (lazy) */ (name)'],
    ['module.require!(name)'],
    ['import(// locale\r  name\n)'],
    ['import(// locale\u2028  name\n)'],
    ['import(// locale\u2029  name\n)'],
    ['require // locale (fr)\r  (name)'],
    ["({ ...import('./locales/' + name) })"],
    ['[...import(name)]'],
    ['load(...import(name))'],
    ['({ ... import(name) })'],
    ['({ .../* locale */ import(name) })'],
    ['({ ...import /* locale */ (name) })'],
    ['({ ...require(name) })'],
  ])('reports the file for a computed operand: %s', (body) => {
    expect(walk(body).unresolved).toEqual(['src/index.ts']);
  });

  it.each([
    ["import('./shared')"],
    ['require("./shared")'],
    ['import(`./shared`)'],
    ['import(/* webpackChunkName: "shared" */ \'./shared\')'],
    ["import(\n  // the shared chunk\n  './shared',\n)"],
    ["import('./shared', { with: { type: 'json' } })"],
    ["import('./shared' /* the shared chunk */)"],
    ["import /* the shared chunk */ ('./shared')"],
    ["require // the shared chunk (lazy)\n  ('./shared')"],
    ["import(/* the shared chunk) */ './shared')"],
    ["import('./shared' as string)"],
    ["import('./shared' /* (lazy) */ as /* (lazy) */ string /* (lazy) */)"],
    ["import('./shared' as unknown as Specifiers.Shared)"],
    ["import('./shared' satisfies string)"],
    ["import(('./shared'))"],
    ["import((\n  // the shared chunk (lazy)\n  './shared'\n))"],
    ["import(('./shared' as const) as string)"],
    ["import(('./shared'), { with: { type: 'json' } })"],
    ['import((`./shared`))'],
    ["require!('./shared')"],
    ["require?.('./shared')"],
    ["require!! /* (lazy) */ ?.('./shared')"],
    ["import(// the shared chunk (lazy)\r'./shared')"],
    ["import(// the shared chunk (lazy)\u2028'./shared')"],
    ["({ ...import('./shared') })"],
    ["({ ...import(('./shared' as string)) })"],
    ['({ ...import(`./shared`) })'],
  ])('follows a literal operand and reports nothing: %s', (body) => {
    expect(walk(body)).toEqual({ files: ['src/index.ts', 'src/shared.ts'], unresolved: [] });
  });

  it.each([
    ['// a dynamic import() is followed when its specifier is a literal'],
    ['store.import(rows)'],
    ['store?.import(rows)'],
    ['stores[0].import(rows)'],
    ['1..import(rows)'],
    ['({ ...store.import(rows) })'],
    ['({ ...importRows(rows) })'],
    ['({ ...reimport(rows) })'],
    ['reimport(rows)'],
    ['$require(rows)'],
    ['requireAuth(user)'],
    ['require.resolve(name)'],
    ['import.meta.resolve(name)'],
    ['import /* (name) */ .meta.resolve(name)'],
    ['require /* (name) */ .resolve(name)'],
    ['require?.resolve(name)'],
    ["typeof require !== 'undefined' && (name)"],
    ['require ? (name) : null'],
    ['import<Locale>(name)'],
    ['import!(name)'],
    ['import?.(name)'],
  ])('does not take for a load: %s', (body) => {
    expect(walk(body)).toEqual({ files: ['src/index.ts'], unresolved: [] });
  });

  it('reports the module that holds the load, wherever the walk reaches it', () => {
    const { ctx, root } = tree("import { load } from './loader';");
    writeFileSync(
      join(root, 'src/loader.ts'),
      "export const load = (name: string) => import('./locales/' + name);\n",
    );
    expect(walkImports(ctx, root, ['src/index.ts']).unresolved).toEqual(['src/loader.ts']);
  });

  it('reports nothing for a computed load in a module the entries never reach', () => {
    const { ctx, root } = tree("import { shared } from './shared';");
    writeFileSync(
      join(root, 'src/loader.ts'),
      "export const load = (name: string) => import('./locales/' + name);\n",
    );
    expect(walkImports(ctx, root, ['src/index.ts'])).toEqual({
      files: new Set(['src/index.ts', 'src/shared.ts']),
      unresolved: [],
    });
  });

  it('leaves importClosure the files alone', () => {
    const { ctx, root } = tree("import('./locales/' + name);\nimport('./shared');");
    expect([...importClosure(ctx, root, ['src/index.ts'])].sort()).toEqual([
      'src/index.ts',
      'src/shared.ts',
    ]);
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

/** How the fixture's schema files spell a table: the symbol code names, then the SQL name. */
const DECLARATION = String.raw`export const (?<symbol>\w+)\s*=\s*pgTable\(\s*['"](?<name>[^'"]+)['"]`;

const READER = 'db/glyphs/query.ts';
const WRITER = 'db/glyphs/mutation.ts';
const OTHER_TABLE = 'db/prompts/mutation.ts';
const NO_TABLE = 'src/unrelated.ts';

/**
 * A bare remote, a lane, and a clone that lands upstream, over a tree with two declared tables
 * (`glyphs` and `prompts`), a reader and a writer of `glyphs` that import the schema and never each
 * other, a writer of `prompts`, and a module that names no table. The lane's branch makes the
 * edits in `branch`: by default it edits the reader alone. The log is kept.
 */
function tableRepository(
  branch: Record<string, string> = {
    [READER]:
      "import { glyphs_table } from '../glyphs.sql';\nexport const glyphs = () => from(glyphs_table).limit(1);\n",
  },
) {
  const root = scratch('staleness-tables-');
  const remote = join(root, 'remote.git');
  const lane = join(root, 'lane');
  const other = join(root, 'other');
  git(root, 'init', '--bare', '-b', 'development', remote);
  git(root, 'clone', '-q', remote, lane);
  git(lane, 'config', 'user.email', 'test@example.com');
  git(lane, 'config', 'user.name', 'test');
  const write = (dir: string, files: Record<string, string>) => {
    for (const [file, body] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), body);
    }
    git(dir, 'add', '.');
  };
  write(lane, {
    'db/glyphs.sql.ts': "export const glyphs_table = pgTable('glyphs', {});\n",
    'db/prompts.sql.ts': "export const prompts_table = pgTable('prompts', {});\n",
    [READER]:
      "import { glyphs_table } from '../glyphs.sql';\nexport const glyphs = () => from(glyphs_table);\n",
    [WRITER]:
      "import { glyphs_table } from '../glyphs.sql';\nexport const updateGlyph = () => update(glyphs_table);\n",
    [OTHER_TABLE]:
      "import { prompts_table } from '../prompts.sql';\nexport const updatePrompt = () => update(prompts_table);\n",
    [NO_TABLE]: 'export const unrelated = 1;\n',
    'docs/notes.md': 'notes\n',
    'bun.lock': 'lock 1\n',
  });
  git(lane, 'commit', '-q', '-m', 'first');
  git(lane, 'push', '-q', '-u', 'origin', 'development');
  git(root, 'clone', '-q', remote, other);
  git(other, 'config', 'user.email', 'test@example.com');
  git(other, 'config', 'user.name', 'test');
  git(lane, 'switch', '-q', '-c', 'fix/glyphs-12');
  write(lane, branch);
  git(lane, 'commit', '-q', '-m', 'fix the glyphs');
  const logged: string[] = [];
  const ctx = {
    repoRoot: lane,
    project: {
      repo: 'example/repo',
      remote: 'origin',
      baseBranch: 'development',
      alwaysInvalidates: ['bun.lock', 'db/migrations/'],
      releaseArtifacts: [],
      pathAliases: [],
      sourceExtensions: ['.ts'],
      sharedTables: { declaredIn: ['.sql.ts'], declaration: DECLARATION },
    },
    log: (line: string) => logged.push(line),
  } as unknown as Context;
  return { ctx, lane, other, logged, proofHead: git(lane, 'rev-parse', 'HEAD') };
}

/** Lands one commit upstream: each file written with its body, or removed where the body is null. */
function land(other: string, files: Record<string, string | null>): void {
  for (const [file, body] of Object.entries(files)) {
    if (body === null) {
      git(other, 'rm', '-q', file);
      continue;
    }
    mkdirSync(dirname(join(other, file)), { recursive: true });
    writeFileSync(join(other, file), body);
    git(other, '--literal-pathspecs', 'add', '--', file);
  }
  git(other, 'commit', '-q', '-m', 'land upstream');
  git(other, 'push', '-q', 'origin', 'development');
}

/** A branch that edits only the module that names no table. */
const NAMES_NO_TABLE = { [NO_TABLE]: 'export const unrelated = 2;\n' };

const WRITER_EDITED =
  "import { glyphs_table } from '../glyphs.sql';\nexport const updateGlyph = () => update(glyphs_table).returning();\n";

const RUNTIME_NAME = 'export const all = (relation) => sql.identifier(relation);\n';

describe('staleAgainstBase: modules that share a database table', () => {
  it('says yes when the base changed a writer of the table the change reads, with no import between them', () => {
    const { ctx, lane, other, logged, proofHead } = tableRepository();
    expect([...importClosure(ctx, lane, [READER])].sort()).toEqual(['db/glyphs.sql.ts', READER]);
    land(other, { [WRITER]: WRITER_EDITED });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([WRITER]);
    expect(logged).toEqual([`the base reached a table this change names: ${WRITER} names glyphs`]);
  });

  it('says no for the same pair when the config declares no shared tables', () => {
    const { ctx, lane, other, logged, proofHead } = tableRepository();
    delete (ctx.project as { sharedTables?: unknown }).sharedTables;
    land(other, { [WRITER]: WRITER_EDITED });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([]);
    expect(logged).toEqual([]);
  });

  it('says no when the base changed a module that names another table, or names none', () => {
    const { ctx, lane, other, logged, proofHead } = tableRepository();
    land(other, {
      [OTHER_TABLE]:
        "import { prompts_table } from '../prompts.sql';\nexport const updatePrompt = () => update(prompts_table).returning();\n",
    });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([]);
    land(other, { [NO_TABLE]: 'export const unrelated = 2;\n' });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([]);
    expect(logged).toEqual([]);
  });

  it('says no when the change itself names no table, whatever the base changed', () => {
    const { ctx, lane, other, proofHead } = tableRepository(NAMES_NO_TABLE);
    land(other, { [WRITER]: WRITER_EDITED, 'db/dynamic.ts': RUNTIME_NAME });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([]);
  });

  it('matches the symbol as a whole word, not inside a longer identifier', () => {
    const { ctx, lane, other, proofHead } = tableRepository();
    land(other, {
      'src/longer.ts':
        'export const archived_glyphs_table = 1;\nexport const glyphs_tables = $glyphs_table;\n',
    });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([]);
    land(other, {
      'src/member.ts': 'export const rows = () => db.query.glyphs_table.findMany();\n',
    });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/member.ts']);
    // The symbol inside a longer identifier first, and whole further on.
    land(other, {
      'src/later.ts':
        'export const archived_glyphs_table = 1;\nexport const rows = () => from(glyphs_table);\n',
    });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['src/later.ts', 'src/member.ts']);
  });

  it('reads the SQL name inside SQL text, in any case, and nowhere else', () => {
    const { ctx, lane, other, proofHead } = tableRepository();
    // The word alone, in code, a comment, and a plain string, is not the table.
    land(other, { 'src/glyphs.ts': "// glyphs\nexport const glyphs = 'glyphs';\n" });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([]);
    land(other, {
      'db/report.ts': 'export const count = () => sql`select count(*) from Glyphs`;\n',
    });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['db/report.ts']);
    land(other, { 'scripts/backfill.sql': 'UPDATE "glyphs" SET label = upper(label);\n' });
    land(other, { 'scripts/prompts.sql': 'UPDATE prompts SET label = upper(label);\n' });
    land(other, { 'scripts/REPORT.SQL': 'SELECT count(*) FROM glyphs;\n' });
    // A longer tag that ends in sql is another tag.
    land(other, { 'db/mysql.ts': 'export const count = mysql`select count(*) from glyphs`;\n' });
    land(other, {
      'db/typed.ts': 'export const total = sql<number> `select 1 from public.glyphs`;\n',
    });
    land(other, { 'db/literal.ts': "export const rows = sql.raw('select id from glyphs');\n" });
    land(other, {
      'db/other-literal.ts': "export const rows = sql.raw('select id from prompts');\n",
    });
    land(other, {
      'db/nested.ts':
        // biome-ignore lint/suspicious/noTemplateCurlyInString: fixture source text, placeholder included.
        'export const pick = (all) => sql`select ${all ? sql`*` : sql`id`} from ${"}"} glyphs`;\n',
    });
    // A template that closed before the word leaves the word outside SQL.
    land(other, { 'db/after.ts': 'export const one = sql`select 1`;\nexport const glyphs = 1;\n' });
    expect(staleAgainstBase(ctx, lane, proofHead).sort()).toEqual([
      'db/literal.ts',
      'db/nested.ts',
      'db/report.ts',
      'db/typed.ts',
      'scripts/REPORT.SQL',
      'scripts/backfill.sql',
    ]);
  });

  it('reads a branch file that names the table in SQL text alone', () => {
    const { ctx, lane, other, proofHead } = tableRepository({
      'db/report.ts': 'export const count = () => sql`select count(*) from glyphs`;\n',
    });
    land(other, { [WRITER]: WRITER_EDITED, [OTHER_TABLE]: '// rewritten\n' });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([WRITER]);
  });

  it('says yes when the base stopped naming the table, or removed the file that named it', () => {
    const { ctx, lane, other, proofHead } = tableRepository();
    land(other, { [WRITER]: 'export const updateGlyph = () => undefined;\n' });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([WRITER]);
    const removed = tableRepository();
    land(removed.other, { [WRITER]: null });
    expect(staleAgainstBase(removed.ctx, removed.lane, removed.proofHead)).toEqual([WRITER]);
  });

  it('reads an incoming file whose name git would take for pathspec magic', () => {
    const { ctx, lane, other, proofHead } = tableRepository();
    land(other, { ':(top) *.ts': 'export const rows = () => from(glyphs_table);\n' });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([':(top) *.ts']);
  });

  it('takes a relation name built at run time on the base for every table', () => {
    const { ctx, lane, other, logged, proofHead } = tableRepository();
    // One literal is a name the source spells, not one built at run time.
    land(other, { 'db/fixed.ts': "export const prompts = sql.identifier('prompts');\n" });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([]);
    land(other, { 'db/dynamic.ts': RUNTIME_NAME });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['db/dynamic.ts']);
    expect(logged.at(-1)).toContain('db/dynamic.ts builds a relation name at run time');
  });

  it('takes a relation name built at run time in the change for every table', () => {
    const { ctx, lane, other, proofHead } = tableRepository({
      'db/dynamic.ts': "export const run = (query) => sql.raw('select ' + query);\n",
    });
    land(other, { [NO_TABLE]: 'export const unrelated = 2;\n' });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([]);
    land(other, { [OTHER_TABLE]: '// prompts_table is written elsewhere now\n' });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([OTHER_TABLE]);
  });

  it('leaves the global invalidators as they were: they answer alone, before any table is read', () => {
    const { ctx, lane, other, logged, proofHead } = tableRepository();
    land(other, { [WRITER]: WRITER_EDITED, 'bun.lock': 'lock 2\n' });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['bun.lock']);
    const migrated = tableRepository(NAMES_NO_TABLE);
    land(migrated.other, {
      'db/migrations/0002.sql': 'ALTER TABLE glyphs ADD COLUMN label text;\n',
    });
    expect(staleAgainstBase(migrated.ctx, migrated.lane, migrated.proofHead)).toEqual([
      'db/migrations/0002.sql',
    ]);
    expect([...logged, ...migrated.logged]).toEqual([]);
  });

  it('does not count a release artifact that names the table', () => {
    const { ctx, lane, other, proofHead } = tableRepository();
    (ctx.project as { releaseArtifacts: string[] }).releaseArtifacts = ['changelog/'];
    land(other, { 'changelog/next.md': 'glyphs_table gained a column\n' });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([]);
  });

  it('keeps the old proof stale across a catch-up and calls a proof made after it fresh', () => {
    const { ctx, lane, other, proofHead } = tableRepository();
    land(other, { [WRITER]: WRITER_EDITED });
    const base = fetchBase(ctx, lane);
    expect(staleAgainstBase(ctx, lane, proofHead, base)).toEqual([WRITER]);
    git(lane, 'merge', '-q', '--no-edit', base);
    expect(staleAgainstBase(ctx, lane, proofHead, base)).toEqual([WRITER]);
    expect(staleAgainstBase(ctx, lane, git(lane, 'rev-parse', 'HEAD'), base)).toEqual([]);
  });

  it('does not follow a symbolic link the change adds to the text it points at', () => {
    const { ctx, lane, other, proofHead } = tableRepository(NAMES_NO_TABLE);
    writeFileSync(
      join(lane, '..', 'outside.ts'),
      'export const rows = () => from(glyphs_table);\n',
    );
    symlinkSync('../../outside.ts', join(lane, 'src/link.ts'));
    git(lane, 'add', 'src/link.ts');
    git(lane, 'commit', '-q', '-m', 'add a link');
    land(other, { [WRITER]: WRITER_EDITED });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([]);
  });

  it('counts every incoming file when a file the change edited cannot be read as one', () => {
    // Not a source file, so the closure walk never opens it and the table scan is what meets it.
    const notes = 'db/notes.md';
    const { ctx, lane, other, logged, proofHead } = tableRepository({ [notes]: 'glyphs_table\n' });
    rmSync(join(lane, notes));
    mkdirSync(join(lane, notes));
    land(other, { [NO_TABLE]: 'export const unrelated = 2;\n' });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([NO_TABLE]);
    expect(logged).toEqual([
      `shared tables not judged (${notes} is not a file); every base change counts as reaching one`,
    ]);
  });

  it('reads past a path that a directory replaced, in the change and on the base', () => {
    const notes = 'docs/notes.md';
    const { ctx, lane, other, logged } = tableRepository(NAMES_NO_TABLE);
    git(lane, 'rm', '-q', notes);
    mkdirSync(join(lane, notes), { recursive: true });
    writeFileSync(join(lane, notes, 'part.md'), 'glyphs_table\n');
    git(lane, 'add', '.');
    git(lane, 'commit', '-q', '-m', 'split the notes');
    const proofHead = git(lane, 'rev-parse', 'HEAD');
    // The directory's own file is release noise, so the path it replaced is all that comes in.
    (ctx.project as { releaseArtifacts: string[] }).releaseArtifacts = [`${OTHER_TABLE}/`];
    land(other, { [OTHER_TABLE]: null, [`${OTHER_TABLE}/generated.ts`]: 'export {};\n' });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([]);
    land(other, { [WRITER]: WRITER_EDITED });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([WRITER]);
    expect(logged).toEqual([`the base reached a table this change names: ${WRITER} names glyphs`]);
  });

  it('counts every incoming file when one of them is a submodule, which holds no text', () => {
    const { ctx, lane, other, logged, proofHead } = tableRepository();
    writeFileSync(join(other, NO_TABLE), 'export const unrelated = 2;\n');
    git(other, 'add', NO_TABLE);
    git(other, 'update-index', '--add', '--cacheinfo', `160000,${proofHead},vendor/lib`);
    git(other, 'commit', '-q', '-m', 'add a submodule');
    git(other, 'push', '-q', 'origin', 'development');
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([NO_TABLE, 'vendor/lib']);
    expect(logged.at(-1)).toContain('shared tables not judged (vendor/lib is not a file at ');
  });

  it('counts every incoming file when the scan would pass its byte cap, and only when it has to scan', () => {
    const { ctx, lane, other, logged, proofHead } = tableRepository();
    land(other, { 'assets/large.txt': 'x'.repeat(TABLE_SCAN_BYTE_CAP + 1) });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['assets/large.txt']);
    expect(logged.at(-1)).toContain(`more than ${TABLE_SCAN_BYTE_CAP} bytes`);
    const unnamed = tableRepository(NAMES_NO_TABLE);
    land(unnamed.other, { 'assets/large.txt': 'x'.repeat(TABLE_SCAN_BYTE_CAP + 1) });
    expect(staleAgainstBase(unnamed.ctx, unnamed.lane, unnamed.proofHead)).toEqual([]);
  });

  it('counts every incoming file when the declaration files derive no table in the lane', () => {
    const { ctx, lane, other, logged, proofHead } = tableRepository();
    (ctx.project as { sharedTables: { declaration: string } }).sharedTables.declaration =
      'model (?<symbol>\\w+) as (?<name>\\w+)';
    land(other, { [NO_TABLE]: 'export const unrelated = 2;\n' });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([NO_TABLE]);
    expect(logged.at(-1)).toContain('sharedTables derives no table in this tree');
  });

  it('reads a template past the gap before it, an escaped backtick, and a missing end', () => {
    const { ctx, lane, other, proofHead } = tableRepository();
    const named: Record<string, string> = {
      'db/spaced.ts':
        'export const one = sql\n  // the count\n  /* of rows */ `select 1 from glyphs`;\n',
      'db/asserted.ts': 'export const one = sql!`select 1 from glyphs`;\n',
      'db/escaped.ts': "export const one = sql`select '\\`' from glyphs`;\n",
      // A template that never closes is SQL to the file's end.
      'db/unclosed.ts': 'export const one = sql`select 1\nfrom glyphs;\n',
    };
    // A line comment ends at each of the four line terminators, and the template follows it.
    for (const [index, end] of ['\n', '\r', '\u2028', '\u2029'].entries())
      named[`db/line-end-${index}.ts`] =
        `export const one = sql // counted${end}\`select 1 from glyphs\`;\n`;
    land(other, {
      ...named,
      // An escaped backslash escapes nothing after it: the template ends at its backtick.
      'db/backslash.ts': "export const one = sql`select '\\\\`;\nexport const glyphs = 1;\n",
    });
    expect(staleAgainstBase(ctx, lane, proofHead).sort()).toEqual(Object.keys(named).sort());
  });

  // biome-ignore-start lint/suspicious/noTemplateCurlyInString: fixture source text, placeholders included.
  it('reads an interpolation past the comments, strings, templates, and braces inside it', () => {
    const { ctx, lane, other, proofHead } = tableRepository();
    const named: Record<string, string> = {
      'db/block-comment.ts': 'export const one = (x) => sql`select ${x /* } ` */} from glyphs`;\n',
      'db/line-comment.ts': 'export const one = (x) => sql`select ${x // } `\n} from glyphs`;\n',
      'db/apostrophe.ts': "export const one = (x) => sql`select ${x /* don't */} from glyphs`;\n",
      // A block comment that never closes runs to the file's end, and so does the template.
      'db/open-comment.ts': 'export const one = (x) => sql`select ${x /* } ` from glyphs\n',
      'db/nested-template.ts':
        'export const pick = (all) => sql`select ${all ? sql`a } b` : sql``} from glyphs`;\n',
      'db/strings.ts': 'export const one = (f) => sql`select ${f(\'}\', "`")} from glyphs`;\n',
      'db/object.ts': 'export const one = (f) => sql`select ${f({ a: 1 }, sql`x`)} from glyphs`;\n',
    };
    land(other, {
      ...named,
      // Past the template's own end the word is not SQL.
      'db/closed.ts':
        'export const one = (x) => sql`select ${x /* } */} from prompts`;\nexport const glyphs = 1;\n',
    });
    expect(staleAgainstBase(ctx, lane, proofHead).sort()).toEqual(Object.keys(named).sort());
  });

  const SEMICOLON_TYPE =
    'export const rows = sql<{ id: number; label: string }[]>`select json_agg(g) from glyphs g`;\n';

  it('reads a template past type arguments that hold a semicolon, an arrow, a string, or a comment', () => {
    const { ctx, lane, other, proofHead } = tableRepository();
    const named: Record<string, string> = {
      'db/semicolon.ts': SEMICOLON_TYPE,
      'db/lines.ts':
        'export const rows = sql<{\n  id: number;\n  label: string;\n}>`select row_to_json(g) from glyphs g`;\n',
      'db/arrow.ts': 'export const rows = sql<() => number>`select 1 from glyphs`;\n',
      'db/generic.ts':
        'export const rows = sql<Array<Record<string, number>>>`select 1 from glyphs`;\n',
      'db/single-quoted.ts': "export const rows = sql<'>' | 'a'>`select 1 from glyphs`;\n",
      'db/double-quoted.ts': 'export const rows = sql<">" | "a">`select 1 from glyphs`;\n',
      'db/block-in-type.ts': 'export const rows = sql<number /* > */>`select 1 from glyphs`;\n',
      'db/line-in-type.ts': 'export const rows = sql<number // > ;\n> `select 1 from glyphs`;\n',
      'db/template-type.ts': 'export const rows = sql<`a>${string}`>`select 1 from glyphs`;\n',
      'db/comment-first.ts':
        'export const rows = sql /* typed */ <number> /* rows */ `select 1 from glyphs`;\n',
    };
    land(other, {
      ...named,
      'db/other-typed.ts':
        'export const rows = sql<{ id: number; label: string }[]>`select 1 from prompts`;\n',
      // Type arguments with no template after them are not SQL.
      'db/instantiated.ts': 'export const typed = sql<Row>;\nexport const glyphs = 1;\n',
    });
    expect(staleAgainstBase(ctx, lane, proofHead).sort()).toEqual(Object.keys(named).sort());
  });
  // biome-ignore-end lint/suspicious/noTemplateCurlyInString: fixture source text, placeholders included.

  it('reads a change that names the table only under type arguments that hold a semicolon', () => {
    const { ctx, lane, other, proofHead } = tableRepository({ 'db/report.ts': SEMICOLON_TYPE });
    land(other, { [WRITER]: WRITER_EDITED, [OTHER_TABLE]: '// rewritten\n' });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([WRITER]);
  });

  it('counts every table for type arguments it cannot read to their end', () => {
    const typed = (length: number) =>
      `export const rows = sql<${'a'.repeat(length)}>\`select 1 from prompts\`;\n`;
    const { ctx, lane, other, logged, proofHead } = tableRepository();
    // The closing mark inside the reach: the template is read, and it names another table.
    land(other, { 'db/reached.ts': typed(TYPE_ARGUMENTS_REACH - 2) });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([]);
    land(other, { 'db/long.ts': typed(TYPE_ARGUMENTS_REACH - 1) });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['db/long.ts']);
    expect(logged.at(-1)).toBe(
      'the base reached a table this change names: db/long.ts holds type arguments on the sql tag that the scan cannot read past',
    );
    land(other, { 'db/compared.ts': 'export const less = (sql, limit) => sql < limit;\n' });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['db/compared.ts', 'db/long.ts']);
    // In the change, the same spelling makes every table one the change names.
    const compared = tableRepository({
      'db/compared.ts': 'export const less = (sql, limit) => sql < limit;\n',
    });
    land(compared.other, { [OTHER_TABLE]: '// prompts_table is written elsewhere now\n' });
    expect(staleAgainstBase(compared.ctx, compared.lane, compared.proofHead)).toEqual([
      OTHER_TABLE,
    ]);
  });

  it('counts every table for a file whose SQL costs more to read than the scan allows', () => {
    // Each tag reads to the file's end: `repeats` tags of six characters read three times the
    // square of `repeats` between them, which passes the allowance one past twice the factor.
    const nested = (repeats: number) => 'sql`${'.repeat(repeats);
    const { ctx, lane, other, logged, proofHead } = tableRepository();
    land(other, { 'db/nested.txt': nested(2 * SQL_READ_FACTOR) });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([]);
    land(other, { 'db/deeper.txt': nested(2 * SQL_READ_FACTOR + 1) });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['db/deeper.txt']);
    expect(logged.at(-1)).toBe(
      'the base reached a table this change names: db/deeper.txt holds SQL that costs more to read than the scan allows',
    );
    // Nesting far past any call depth is read on the scan's own stack, and costs no more.
    land(other, { 'db/deepest.txt': nested(200_000) });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(['db/deeper.txt', 'db/deepest.txt']);
  });

  it('reads every literal handed to sql.raw or sql.identifier, however the member is reached', () => {
    const { ctx, lane, other, logged, proofHead } = tableRepository();
    land(other, {
      'db/qualified.ts': "export const name = sql.identifier('public', 'glyphs');\n",
      'db/optional.ts': "export const rows = sql?.raw('select id from glyphs');\n",
      'db/asserted-member.ts': "export const rows = sql!.raw('select id from glyphs');\n",
      'db/spaced-member.ts':
        "export const rows = sql . /* the member */ raw ( 'select id from glyphs' );\n",
      // Literals that name another table, a trailing comma, no operand, and other members.
      'db/qualified-other.ts': "export const name = sql.identifier('glyphs_archive', 'prompts');\n",
      'db/trailing.ts': "export const rows = sql.raw('select id from prompts',);\n",
      'db/spaced-other.ts': "export const rows = sql . raw ( 'select id from prompts' );\n",
      'db/members.ts':
        'export const list = (parts) => sql.join(parts);\nexport const none = sql.raw();\nexport const rawer = sql.rawer(parts);\n',
    });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([
      'db/asserted-member.ts',
      'db/optional.ts',
      'db/qualified.ts',
      'db/spaced-member.ts',
    ]);
    expect(logged).toEqual([
      'the base reached a table this change names: db/asserted-member.ts names glyphs; db/optional.ts names glyphs; db/qualified.ts names glyphs, and 1 more',
    ]);
  });

  it('takes any other use of sql.raw or sql.identifier for a name built at run time', () => {
    const { ctx, lane, other, logged, proofHead } = tableRepository();
    const uses = [
      'sql?.raw(query)',
      'sql.raw?.(query)',
      'sql.raw<Row>(query)',
      'sql!.identifier(query)',
      "sql.identifier('public', query)",
      'names.map(sql.identifier)',
    ];
    const files = Object.fromEntries(
      uses.map((use, index) => [
        `db/dynamic-${index}.ts`,
        `export const run = (query, names) => ${use};\n`,
      ]),
    );
    land(other, files);
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual(Object.keys(files));
    expect(logged.at(-1)).toContain('db/dynamic-0.ts builds a relation name at run time');
  });

  it('keeps the bounds the references state', () => {
    expect([
      TYPE_ARGUMENTS_REACH,
      SQL_READ_FACTOR,
      TABLE_SCAN_FILE_CAP,
      TABLE_SCAN_BYTE_CAP,
    ]).toEqual([4096, 16, 2000, 16 * 1024 * 1024]);
  });

  it('counts every incoming file when the scan would read more files than its cap', () => {
    const { ctx, lane, other, logged, proofHead } = tableRepository();
    mkdirSync(join(other, 'notes'));
    const names = Array.from({ length: TABLE_SCAN_FILE_CAP }, (_, index) => `notes/${index}.md`);
    for (const name of names) writeFileSync(join(other, name), 'a note\n');
    git(other, 'add', 'notes');
    git(other, 'commit', '-q', '-m', 'land the notes');
    git(other, 'push', '-q', 'origin', 'development');
    expect(staleAgainstBase(ctx, lane, proofHead).sort()).toEqual([...names].sort());
    expect(logged).toEqual([
      `shared tables not judged (the scan would read more than ${TABLE_SCAN_FILE_CAP} files); every base change counts as reaching one`,
    ]);
  });

  it('reads a tracked file the change edited and the lane no longer holds as naming nothing', () => {
    const notes = 'docs/notes.md';
    const { ctx, lane, other, logged, proofHead } = tableRepository({
      [READER]:
        "import { glyphs_table } from '../glyphs.sql';\nexport const glyphs = () => from(glyphs_table).limit(1);\n",
      [notes]: 'notes on prompts_table\n',
    });
    rmSync(join(lane, notes));
    land(other, { [WRITER]: WRITER_EDITED, [OTHER_TABLE]: '// rewritten\n' });
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([WRITER]);
    expect(logged).toEqual([`the base reached a table this change names: ${WRITER} names glyphs`]);
    // The same where a file now stands at the path's parent.
    rmSync(join(lane, 'docs'), { recursive: true });
    writeFileSync(join(lane, 'docs'), 'a file now\n');
    expect(staleAgainstBase(ctx, lane, proofHead)).toEqual([WRITER]);
    expect(logged).toHaveLength(2);
  });
});

describe('sharedTables: the config key and what it finds at startup', () => {
  it('reads each declaration the pattern matches, and skips one that fills only one group', () => {
    const text =
      'export const glyphs_table = pgTable(\'glyphs\', {});\nexport const prompts_table =\n  pgTable(\n    "prompts", {});\n';
    expect(tablesDeclaredIn(text, DECLARATION)).toEqual([
      { symbol: 'glyphs_table', name: 'glyphs' },
      { symbol: 'prompts_table', name: 'prompts' },
    ]);
    expect(
      tablesDeclaredIn(
        'model Glyph\nmodel Prompt as prompts\n',
        '^model (?<symbol>\\w+)(?: as (?<name>\\w+))?$',
      ),
    ).toEqual([{ symbol: 'Prompt', name: 'prompts' }]);
  });

  it('accepts an omitted key and a well-formed one, and rejects every other shape', () => {
    expect(sharedTablesFault(undefined)).toBeNull();
    expect(sharedTablesFault({ declaredIn: ['.sql.ts'], declaration: DECLARATION })).toBeNull();
    for (const value of [
      null,
      [],
      'db/',
      {},
      { declaredIn: ['.sql.ts'] },
      { declaration: DECLARATION },
      { declaredIn: [], declaration: DECLARATION },
      { declaredIn: '.sql.ts', declaration: DECLARATION },
      { declaredIn: [''], declaration: DECLARATION },
      { declaredIn: [1], declaration: DECLARATION },
      { declaredIn: ['.sql.ts'], declaration: '' },
      { declaredIn: ['.sql.ts'], declaration: /pgTable/ },
    ])
      expect(sharedTablesFault(value), JSON.stringify(value)).toContain(
        'project.sharedTables must carry declaredIn',
      );
    expect(sharedTablesFault({ declaredIn: ['.sql.ts'], declaration: 'pgTable(' })).toContain(
      'project.sharedTables.declaration is not a regular expression',
    );
    for (const declaration of ['pgTable', '(?<symbol>\\w+) = pgTable', "pgTable\\('(?<name>\\w+)'"])
      expect(sharedTablesFault({ declaredIn: ['.sql.ts'], declaration }), declaration).toContain(
        'must hold the named groups',
      );
  });

  it('refuses a key that finds no declaration file, or derives no table from those it finds', () => {
    const { lane } = tableRepository();
    const found = { declaredIn: ['.sql.ts'], declaration: DECLARATION };
    expect(undiscoveredTablesFault(lane, found)).toBeNull();
    expect(undiscoveredTablesFault(lane, { ...found, declaredIn: ['schema/'] })).toBe(
      'project.sharedTables.declaredIn matches no tracked file',
    );
    // A file nobody tracks declares nothing the base holds.
    writeFileSync(
      join(lane, 'draft.schema.ts'),
      "export const drafts_table = pgTable('drafts', {});\n",
    );
    expect(undiscoveredTablesFault(lane, { ...found, declaredIn: ['.schema.ts'] })).toBe(
      'project.sharedTables.declaredIn matches no tracked file',
    );
    expect(
      undiscoveredTablesFault(lane, {
        ...found,
        declaration: 'model (?<symbol>\\w+) as (?<name>\\w+)',
      }),
    ).toBe(
      'project.sharedTables.declaration derives no table from the 2 tracked file(s) declaredIn matches',
    );
    // One declaring file among several is enough: a schema file may hold no table of its own.
    expect(undiscoveredTablesFault(lane, { ...found, declaredIn: ['db/'] })).toBeNull();
    expect(undiscoveredTablesFault(scratch('not-a-repository-'), found)).toContain(
      'the tracked files could not be listed',
    );
    // A declaration path that is a directory in the checkout cannot be read as a file.
    rmSync(join(lane, 'db/prompts.sql.ts'));
    mkdirSync(join(lane, 'db/prompts.sql.ts'));
    expect(undiscoveredTablesFault(lane, found)).toBe(
      'project.sharedTables.declaredIn matches a path that cannot be read (db/prompts.sql.ts is not a file)',
    );
  });

  it('refuses startup through loadProjectConfig, and starts on a key that finds its tables', () => {
    const { lane } = tableRepository();
    const start = (sharedTables: unknown) => {
      const project = {
        name: 'x',
        repo: 'example/repo',
        remote: 'origin',
        baseBranch: 'development',
        evidenceBranch: 'evidence',
        checkCommand: 'true',
        installCommand: 'true',
        conventionDocs: [],
        sizingScale: 'none',
        sharedServices: [],
        portBase: 41000,
        portSpan: 1000,
        pathAliases: [],
        sourceExtensions: ['.ts'],
        alwaysInvalidates: [],
        touchPaths: { migration: [], ci: [] },
        worktreeRoot: '../loop-lanes',
        sharedTables,
      };
      writeFileSync(
        join(lane, 'loop.config.ts'),
        `export default { project: ${JSON.stringify(project)} };\n`,
      );
      const options = {
        invokeRoot: lane,
        repoRoot: lane,
        fileName: 'loop.config.ts',
        positiveIntegers: [],
        help: [],
      };
      const run = Bun.spawnSync(
        [
          process.execPath,
          '-e',
          `import { loadProjectConfig, PIPELINE_DEFAULTS } from ${JSON.stringify(join(import.meta.dir, 'config.ts'))};
           await loadProjectConfig({ ...${JSON.stringify(options)}, defaults: PIPELINE_DEFAULTS });`,
        ],
        { stdout: 'pipe', stderr: 'pipe' },
      );
      return { exitCode: run.exitCode, stderr: run.stderr.toString() };
    };
    expect(start({ declaredIn: ['.sql.ts'], declaration: DECLARATION })).toEqual({
      exitCode: 0,
      stderr: '',
    });
    const none = start({ declaredIn: ['schema/'], declaration: DECLARATION });
    expect(none.exitCode).toBe(1);
    expect(none.stderr).toContain('  - project.sharedTables.declaredIn matches no tracked file');
    const malformed = start({ declaredIn: ['.sql.ts'] });
    expect(malformed.exitCode).toBe(1);
    expect(malformed.stderr).toContain('  - project.sharedTables must carry declaredIn');
  });
});
