// The three tools `references/gif-optimization.md` reaches for after ffmpeg: gifsicle, gifski, and
// ImageMagick. Each is found the way that file says to get it, and a tool that is not there fails
// by naming the install that supplies it. Nothing here touches Playwright, so it is tested without
// a browser.

import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

/**
 * A tool that answered its version probe: the path to spawn, and the first line it said.
 * @typedef {{ path: string, version: string }} Tool
 */

/** Where the `gifski` package keeps its binary for each platform, below its own directory. */
const GIFSKI_BINARY = {
  linux: join('bin', 'debian', 'gifski'),
  darwin: join('bin', 'macos', 'gifski'),
  win32: join('bin', 'windows', 'gifski.exe'),
};

/**
 * The first of `candidates` that exits 0 for `probe`. None doing so throws `missing`.
 * @param {string[]} candidates
 * @param {string} probe the argument that makes the tool print its version
 * @param {Record<string, string | undefined>} env the environment whose PATH is searched
 * @param {string} missing
 * @returns {Tool}
 */
function firstThatRuns(candidates, probe, env, missing) {
  for (const path of candidates) {
    const answer = spawnSync(path, [probe], { encoding: 'utf8', env });
    if (answer.status === 0) return { path, version: answer.stdout.split('\n')[0] ?? '' };
  }
  throw new Error(missing);
}

/**
 * The gifsicle to optimize with. The `gifsicle` package is tried first, resolved from `from` the
 * way Node resolves a bare import there and read the way the reference says to read it: the
 * package is ESM, so the binary's path is on `.default`. Without the package, a `gifsicle` on the
 * PATH is used.
 * @param {string} from the directory to resolve the package from
 * @param {Record<string, string | undefined>} [env]
 * @returns {Tool}
 */
export function resolveGifsicle(from, env = process.env) {
  const candidates = ['gifsicle'];
  try {
    const packaged = createRequire(join(from, 'resolve.cjs'))('gifsicle').default;
    if (typeof packaged === 'string') candidates.unshift(packaged);
  } catch {
    // Not installed there, or a Node too old to `require` an ES module; the PATH is still to try.
  }
  return firstThatRuns(
    candidates,
    '--version',
    env,
    `no gifsicle: the gifsicle package does not resolve from ${from}, and none is on the PATH; ` +
      'run `npm i gifsicle` in the install the run was given',
  );
}

/**
 * The gifski to encode with. The `gifski` package holds only binaries, one a platform, and its
 * entry point throws on purpose, so the package is located by its `package.json` and the binary
 * taken from beside it. Without the package, a `gifski` on the PATH is used.
 * @param {string} from the directory to resolve the package from
 * @param {Record<string, string | undefined>} [env]
 * @param {string} [platform] the platform whose binary to take
 * @returns {Tool}
 */
export function resolveGifski(from, env = process.env, platform = process.platform) {
  const candidates = ['gifski'];
  const binary = GIFSKI_BINARY[/** @type {keyof typeof GIFSKI_BINARY} */ (platform)];
  try {
    const manifest = createRequire(join(from, 'resolve.cjs')).resolve('gifski/package.json');
    if (binary) candidates.unshift(join(dirname(manifest), binary));
  } catch {
    // Not installed there; the PATH is still to try.
  }
  return firstThatRuns(
    candidates,
    '--version',
    env,
    `no gifski: the gifski package does not resolve from ${from}, and none is on the PATH; ` +
      'run `npm i gifski` in the install the run was given',
  );
}

/**
 * ImageMagick's `magick`, from the PATH; it has no package to install beside playwright.
 * @param {Record<string, string | undefined>} [env]
 * @returns {Tool}
 */
export function resolveMagick(env = process.env) {
  return firstThatRuns(
    ['magick'],
    '-version',
    env,
    'no magick on the PATH: install ImageMagick 7 (`apt install imagemagick`, `brew install imagemagick`)',
  );
}

/**
 * Runs a tool and resolves to the command as a line of text, for a run's notes. A non-zero exit
 * throws with the command and the end of what the tool said, so a recipe whose flag has gone
 * stale fails by name.
 * @param {string} name what to call the tool in the command line and the error
 * @param {string} path the binary, from one of the resolvers
 * @param {string[]} args
 * @returns {string}
 */
export function runTool(name, path, args) {
  const done = spawnSync(path, args, { maxBuffer: 2 ** 30 });
  const command = `${name} ${args.join(' ')}`;
  if (done.status === 0) return command;
  const said = done.error?.message ?? done.stderr.toString().trim().split('\n').slice(-3).join(' ');
  throw new Error(`${command} failed (exit ${done.status}): ${said}`);
}
