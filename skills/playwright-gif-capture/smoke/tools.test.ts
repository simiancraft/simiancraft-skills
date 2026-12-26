import { afterAll, describe, expect, it } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { resolveGifsicle, resolveGifski, resolveMagick, runTool } from './tools.mjs';

const scratch = mkdtempSync(join(tmpdir(), 'pw-gif-tools-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** An executable at `path` that prints `said` for any arguments and exits 0. */
function fakeTool(path: string, said: string): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/bin/sh\necho "${said}"\necho "and a second line"\n`);
  chmodSync(path, 0o755);
  return path;
}

// A PATH holding all three tools, one holding none, and a directory with no install above it.
const onPath = join(scratch, 'bin');
fakeTool(join(onPath, 'gifsicle'), 'LCDF Gifsicle from-the-path');
fakeTool(join(onPath, 'gifski'), 'gifski from-the-path');
fakeTool(join(onPath, 'magick'), 'Version: ImageMagick from-the-path');
const nowhere = join(scratch, 'empty-bin');
mkdirSync(nowhere);
const bare = join(scratch, 'bare');
mkdirSync(bare);

// An install as `npm i gifsicle gifski` leaves it, and a case's scratch directory below it.
const install = join(scratch, 'install');
const below = join(install, 'some-skill', 'smoke', 'a-case');
mkdirSync(below, { recursive: true });

describe('resolveGifsicle', () => {
  // The package is an ES module whose default export is the binary's path.
  const packaged = fakeTool(
    join(install, 'node_modules', 'gifsicle', 'vendor', 'gifsicle'),
    'LCDF Gifsicle packaged',
  );
  writeFileSync(
    join(install, 'node_modules', 'gifsicle', 'package.json'),
    JSON.stringify({ name: 'gifsicle', type: 'module', exports: './index.js' }),
  );
  writeFileSync(
    join(install, 'node_modules', 'gifsicle', 'index.js'),
    `export default ${JSON.stringify(packaged)};\n`,
  );

  it('reads the binary path off the package default export, from below the install', () => {
    expect(resolveGifsicle(below, { PATH: onPath })).toEqual({
      path: packaged,
      version: 'LCDF Gifsicle packaged',
    });
  });

  it('uses the gifsicle on the PATH when the package is not installed', () => {
    expect(resolveGifsicle(bare, { PATH: onPath })).toEqual({
      path: 'gifsicle',
      version: 'LCDF Gifsicle from-the-path',
    });
  });

  it('refuses, naming the install to make, when there is no gifsicle either way', () => {
    expect(() => resolveGifsicle(bare, { PATH: nowhere })).toThrow(
      `no gifsicle: the gifsicle package does not resolve from ${bare}, and none is on the PATH; run \`npm i gifsicle\``,
    );
  });
});

describe('resolveGifski', () => {
  // The package holds a binary a platform, and an entry point that throws when it is loaded.
  const home = join(install, 'node_modules', 'gifski');
  const debian = fakeTool(join(home, 'bin', 'debian', 'gifski'), 'gifski packaged-for-linux');
  const macos = fakeTool(join(home, 'bin', 'macos', 'gifski'), 'gifski packaged-for-macos');
  writeFileSync(join(home, 'package.json'), JSON.stringify({ name: 'gifski', main: 'index.js' }));
  writeFileSync(join(home, 'index.js'), 'throw Error("This is not a JS package.");\n');

  it("takes the platform's binary from beside the package, without loading the package", () => {
    expect(resolveGifski(below, { PATH: onPath }, 'linux')).toEqual({
      path: debian,
      version: 'gifski packaged-for-linux',
    });
    expect(resolveGifski(below, { PATH: onPath }, 'darwin').path).toBe(macos);
  });

  it('uses the gifski on the PATH when the package has no binary for the platform', () => {
    expect(resolveGifski(below, { PATH: onPath }, 'freebsd')).toEqual({
      path: 'gifski',
      version: 'gifski from-the-path',
    });
  });

  it('uses the gifski on the PATH when the package is not installed', () => {
    expect(resolveGifski(bare, { PATH: onPath }, 'linux').path).toBe('gifski');
  });

  it('refuses, naming the install to make, when there is no gifski either way', () => {
    expect(() => resolveGifski(bare, { PATH: nowhere }, 'linux')).toThrow(
      `no gifski: the gifski package does not resolve from ${bare}, and none is on the PATH; run \`npm i gifski\``,
    );
  });
});

describe('resolveMagick', () => {
  it('uses the magick on the PATH', () => {
    expect(resolveMagick({ PATH: onPath })).toEqual({
      path: 'magick',
      version: 'Version: ImageMagick from-the-path',
    });
  });

  it('refuses, naming ImageMagick, when none is on the PATH', () => {
    expect(() => resolveMagick({ PATH: nowhere })).toThrow(
      'no magick on the PATH: install ImageMagick 7',
    );
  });
});

describe('runTool', () => {
  const failing = join(scratch, 'failing');
  writeFileSync(
    failing,
    '#!/bin/sh\necho "one" >&2\necho "two" >&2\necho "three" >&2\necho "bad flag: $1" >&2\nexit 3\n',
  );
  chmodSync(failing, 0o755);

  it('resolves to the command as a line of text', () => {
    expect(runTool('gifsicle', join(onPath, 'gifsicle'), ['-O3', 'in.gif', '-o', 'out.gif'])).toBe(
      'gifsicle -O3 in.gif -o out.gif',
    );
  });

  it('throws the command, the exit code, and the end of what the tool said', () => {
    expect(() => runTool('gifsicle', failing, ['--lossy=80', 'in.gif'])).toThrow(
      'gifsicle --lossy=80 in.gif failed (exit 3): two three bad flag: --lossy=80',
    );
  });

  it('throws when the binary cannot be started at all', () => {
    expect(() => runTool('gifski', join(nowhere, 'gifski'), ['--version'])).toThrow(
      'gifski --version failed (exit null)',
    );
  });
});
