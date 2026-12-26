// What the carve command's call of `loadProjectConfig` returns for this repository's own config,
// at the checkout named on the command line. Run it once a checkout and compare the lines:
//
//   bun 00313-2026-12-25-config-load-probe.ts <checkout>
//
// The call repeats the arguments of skills/carve-github-issue/carve.ts (its `CONFIG`), with the
// checkout as both roots. Nothing is written and nothing leaves the machine. The checkout's
// absolute path is printed as <checkout>; the result is printed as a hash of its JSON, key by key.
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';

const checkout = realpathSync(process.argv[2]);
const config = await import(join(checkout, 'skills/fix-github-issue/lib/config.ts'));
const carve = await import(join(checkout, 'skills/carve-github-issue/lib/carve.ts'));
const loaded = await config.loadProjectConfig({
  invokeRoot: checkout,
  repoRoot: checkout,
  fileName: 'burn-down-github-issues.config.ts',
  defaults: {
    ...config.PIPELINE_DEFAULTS,
    maxPoints: 2,
    callbacksDir: '<worktreeRoot>/appraisal-callbacks',
    carve: carve.CARVE_DEFAULTS,
  },
  positiveIntegers: [
    'maxPoints',
    'maxReviewRounds',
    'checksTimeoutMinutes',
    'smokeTimeoutMinutes',
    'maxWorkerAttempts',
    'carve.maxDepth',
    'carve.maxChildren',
    'carve.maxCarveRounds',
    'carve.maxCarveAttempts',
    'carve.maxGenerations',
    'carve.maxRevisitsPerGeneration',
  ],
  blocks: ['carve'],
  help: [],
});
const text = (value: unknown) =>
  JSON.stringify(value, (_k, v) => (typeof v === 'function' ? `function ${v.name}` : v)).replaceAll(checkout, '<checkout>');
const hash = (value: unknown) => createHash('sha256').update(text(value) ?? 'undefined').digest('hex').slice(0, 16);
console.log(`top-level keys: ${Object.keys(loaded).sort().join(', ')}`);
for (const key of Object.keys(loaded).sort()) console.log(`  ${key}: ${hash(loaded[key])}`);
console.log(`project keys: ${Object.keys(loaded.project).sort().join(', ')}`);
console.log(`project.ciEnvironment: ${loaded.project.ciEnvironment === undefined ? 'absent' : 'present'}`);
console.log(`project.ciCommand: ${loaded.project.ciCommand === undefined ? 'absent' : 'present'}`);
console.log(`whole result: ${hash(loaded)}`);
console.log(`exports of config.ts whose name holds "ciEnvironment": ${Object.keys(config).filter((k) => /ciEnvironment/.test(k)).sort().join(', ') || '(none)'}`);
