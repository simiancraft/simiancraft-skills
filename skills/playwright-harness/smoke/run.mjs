// The smoke run: every installed case, in fresh scratch space, against real headless Chromium.
//
//   node run.mjs /path/to/an-install/node_modules [case file or directory ...]
//
// The first argument is the node_modules of an install that has playwright; the run links it into
// its scratch directory and requires the skill's documented import check to resolve through that
// link. With no further arguments it runs every `<skill>/smoke/*.case.mjs` installed beside this
// skill; paths select cases instead. It exits 0 only when every case passed.
// The case contract and what the run gates are in ../references/smoke-suite.md.

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  caseId,
  casesAt,
  decodePng,
  diagnoseLink,
  discoverCases,
  judgeCase,
  serveDirectory,
} from './kit.mjs';

const SKILLS_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const IMPORT_CHECK = "import('playwright').then(() => console.log('resolves'))";
const CASE_TIMEOUT_MS = 120_000;
const [install, ...selected] = process.argv.slice(2);

// An interrupted run exits through the 'exit' event, which stops any fixture server still up.
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(1));

// Which cases: the ones the arguments name, or every one installed. Naming a path that holds no
// case, or finding none installed, fails before anything is launched.
let files;
try {
  files = selected.length > 0 ? selected.flatMap(casesAt) : discoverCases(SKILLS_ROOT);
  if (files.length === 0) throw new Error(`no cases found under ${SKILLS_ROOT}`);
} catch (error) {
  console.log(`FAIL  ${error.message}`);
  process.exit(1);
}

const scratch = mkdtempSync(join(tmpdir(), 'pw-smoke-'));
console.log(`scratch: ${scratch}`);

// Resolve playwright the way the skill documents: a node_modules link in the scratch directory,
// then the dynamic import run from that directory. The import is bounded so a bad link fails
// promptly, and it must resolve through the link, not through some node_modules further up.
const link = join(scratch, 'node_modules');
if (install) symlinkSync(resolve(install), link, 'dir');
const probe = spawnSync(process.execPath, ['-e', IMPORT_CHECK], {
  cwd: scratch,
  encoding: 'utf8',
  timeout: 30_000,
});
const imported =
  probe.stdout?.trim() === 'resolves'
    ? 'resolves'
    : (probe.error?.message ?? /^\w*Error\b.*$/m.exec(probe.stderr)?.[0] ?? `exit ${probe.status}`);
const linked = diagnoseLink(link);
console.log(`link: ${linked.detail}`);
console.log(`import('playwright'): ${imported}`);
if (imported !== 'resolves' || linked.state !== 'linked') {
  console.log(`FAIL  playwright does not resolve through the scratch link (${linked.state})`);
  console.log('      name the node_modules of an install that has playwright:');
  console.log('      node run.mjs /path/to/an-install/node_modules');
  process.exit(1);
}

// A bare import resolves from the importing script's own directory, so the scratch directory gets
// a script that imports playwright through the link, and the run loads playwright from there.
const entry = join(scratch, 'playwright.mjs');
writeFileSync(entry, "export * from 'playwright';\n");
const playwright = await import(pathToFileURL(entry).href);
const { version } = JSON.parse(readFileSync(join(link, 'playwright', 'package.json'), 'utf8'));
let chromiumVersion = 'never launched';

/** Rejects when `work` has not settled within `ms`, so a hung case fails and the run goes on. */
function within(ms, work) {
  let timer;
  const expiry = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
  });
  return Promise.race([work, expiry]).finally(() => clearTimeout(timer));
}

async function runCase(file) {
  const id = caseId(SKILLS_ROOT, file);
  const dir = join(scratch, id);
  mkdirSync(dir, { recursive: true });
  const [observed, notes, shots, servers] = [[], [], [], []];
  const started = Date.now();
  let [expected, thrown, browser] = [[], undefined, undefined];

  // The error gate: every page of every context the case opens reports here.
  const watch = (page) => {
    page.on('pageerror', (error) => observed.push(`pageerror: ${error.message}`));
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      // A failed load names its resource only in the message's location, so that is kept.
      const { url } = message.location();
      observed.push(`console: ${message.text()}${url?.startsWith('http') ? ` (${url})` : ''}`);
    });
  };

  const context = {
    scratch: dir,
    playwright,
    errors: observed,
    note: (text) => notes.push(String(text)),
    async newContext(options) {
      const made = await browser.newContext(options);
      made.on('page', watch);
      return made;
    },
    async serve(directory) {
      const server = await serveDirectory(directory);
      servers.push(server);
      return server.url;
    },
    async screenshot(target, name = `shot-${shots.length + 1}`, options = {}) {
      const path = join(dir, `${name}.png`);
      await target.screenshot({ ...options, path });
      const image = decodePng(readFileSync(path));
      shots.push(path);
      return {
        path,
        ...image,
        expectPixel(x, y, rgb, tolerance = 8) {
          const [r, g, b] = image.pixel(x, y);
          const read = `${name}.png (${image.width}x${image.height}) pixel (${x}, ${y}) is rgb(${r}, ${g}, ${b})`;
          if ([r, g, b].some((value, channel) => Math.abs(value - rgb[channel]) > tolerance))
            throw new Error(`${read}; expected rgb(${rgb.join(', ')}) within ${tolerance}`);
          notes.push(read);
        },
      };
    },
  };

  try {
    const { default: spec } = await import(pathToFileURL(file).href);
    expected = spec.expectErrors ?? [];
    browser = await playwright.chromium.launch({ ...spec.launch, headless: true });
    chromiumVersion = browser.version();
    context.context = await context.newContext(spec.context);
    context.page = await context.context.newPage();
    await within(spec.timeoutMs ?? CASE_TIMEOUT_MS, spec.run(context));
  } catch (error) {
    thrown = error ?? new Error(`threw ${error}`);
  } finally {
    await Promise.all(servers.map((server) => server.stop()));
    await browser?.close().catch(() => {});
  }

  const failures = judgeCase({ thrown, observed, expected, screenshots: shots.length });
  return { id, failures, notes, shots, ms: Date.now() - started };
}

let failed = 0;
for (const file of files) {
  const { id, failures, notes, shots, ms } = await runCase(file);
  if (failures.length > 0) failed += 1;
  console.log(`${failures.length > 0 ? 'FAIL' : 'ok  '}  ${id} (${ms} ms)`);
  for (const line of [...failures, ...notes, ...shots.map((path) => `screenshot: ${path}`)])
    console.log(`      ${line}`);
}

console.log(
  `${files.length} case${files.length === 1 ? '' : 's'}: ${files.length - failed} passed, ${failed} failed ` +
    `(playwright ${version}, headless chromium ${chromiumVersion})`,
);
process.exit(failed > 0 ? 1 : 0);
