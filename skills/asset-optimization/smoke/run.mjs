// The smoke batch: every registered case, in fresh scratch space, against the real tools.
//
//   node run.mjs [--no-record] [case file or directory ...]
//
// With no paths it runs every `smoke/*.case.mjs` of this skill; paths select cases instead. Each
// case runs one cookbook recipe on one fixture. A case is verified only when the recipe exits 0,
// its output decodes, and the output has strictly fewer bytes than the source; only then is its
// row written to `executors/<kind>/expectations.md`. `--no-record` judges without writing. It
// exits 0 only when every case was verified; a failed or a skipped case exits 1, after the cases
// that follow it have run.
// The case contract and what the batch gates are in ../smoke.md.

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { casesAt, discoverCases, runBatch } from './kit.mjs';

const SKILL_ROOT = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const flags = args.filter((arg) => arg.startsWith('--'));
const paths = args.filter((arg) => !arg.startsWith('--'));

const unknown = flags.filter((flag) => flag !== '--no-record');
if (unknown.length > 0) {
  console.log(`FAIL  unknown option ${unknown.join(', ')}`);
  console.log('      node run.mjs [--no-record] [case file or directory ...]');
  process.exit(1);
}

// Which cases: the ones the arguments name, or every one registered. Naming a path that holds no
// case, or finding none registered, fails before anything is run.
let files;
try {
  files = paths.length > 0 ? paths.flatMap(casesAt) : discoverCases(SKILL_ROOT);
  if (files.length === 0) throw new Error(`no cases found under ${join(SKILL_ROOT, 'smoke')}`);
} catch (error) {
  console.log(`FAIL  ${error.message}`);
  process.exit(1);
}

// The scratch directory is left in place: its outputs are what the recorded bytes were read from.
const scratch = mkdtempSync(join(tmpdir(), 'asset-smoke-'));
console.log(`scratch: ${scratch}`);

const { results, verified } = await runBatch({
  skillRoot: SKILL_ROOT,
  files,
  scratch,
  record: !flags.includes('--no-record'),
  log: console.log,
});
process.exit(verified === results.length ? 0 : 1);
