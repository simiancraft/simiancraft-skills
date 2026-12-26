import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { platformExtensionsFault } from './config.ts';
import type { Context } from './context.ts';
import {
  behindBase,
  behindBeyondNoise,
  fetchBase,
  importClosure,
  resolveSpecifier,
  resolveSpecifierOnEveryPlatform,
  staleAgainstBase,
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
