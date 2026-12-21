// gh-live-classify-v3.ts <rollup|suites> <label>
//
// Run from the root of a checkout. Calls the checkout's own `sh` (skills/fix-github-issue/lib/shell.ts)
// once with one of the two reads the checks wait makes, so the real `gh` on PATH runs under whatever
// fault the environment arranges, and prints what was thrown: its class, and the text gh wrote.
//   rollup   gh pr view 1 --json statusCheckRollup,headRefOid
//   suites   the check-suites read, with the argv this checkout's `awaitGreenChecks` builds. v3 no
//            longer carries a copy of that argv: it calls the checkout's `awaitGreenChecks` with a
//            read that answers the pull request read with a green check and takes down the argv
//            of the next read, and a sleep that ends the wait. The argv taken is then given to `sh`.
// Nothing else is replaced.
import { resolve } from 'node:path';

const root = process.cwd();
const shell = await import(resolve(root, 'skills/fix-github-issue/lib/shell.ts'));
const which = process.argv[2] ?? 'rollup';
const label = process.argv[3] ?? '';
const ctx = {
  repoRoot: root,
  project: { repo: 'example-owner/example-repo', baseBranch: 'main', remote: 'origin' },
  knobs: { checksTimeoutMinutes: 1, checks: 'required', requiredChecks: ['build'], idleCheckSuiteApps: [], maxAttempts: 3 },
  dryRun: false,
  dryRunLog: [],
  log: () => {},
};
const SHA = '1111111111111111111111111111111111111111';
let argv = ['gh', 'pr', 'view', '1', '--json', 'statusCheckRollup,headRefOid'];
if (which === 'suites') {
  const pipeline = await import(resolve(root, 'skills/fix-github-issue/lib/pipeline.ts'));
  class Taken extends Error {}
  let taken: string[] | null = null;
  try {
    await pipeline.awaitGreenChecks(ctx, 1, () => {}, { sha: SHA, required: ['build'] }, {
      read: (asked: string[]) => {
        if (asked[1] === 'pr')
          return JSON.stringify({ headRefOid: SHA, statusCheckRollup: [{ __typename: 'CheckRun', name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS' }] });
        taken = asked;
        throw new Taken();
      },
      sleep: async () => {
        throw new Taken();
      },
      now: () => Date.now(),
    });
  } catch (error) {
    if (!(error instanceof Taken)) throw error;
  }
  if (taken === null) throw new Error('the checkout made no read after the pull request read');
  argv = taken;
}
const shown = argv.map((word, i) => (argv[i - 1] === '--jq' ? '<filter>' : word)).join(' ');
const started = Date.now();
try {
  const out = shell.sh(ctx, argv);
  console.log(`${label}\n  command: ${shown}\n  returned: ${out.slice(0, 300)}`);
} catch (error) {
  const e = error as Error;
  const kind = shell.TransportFailure && e instanceof shell.TransportFailure ? 'TransportFailure' : e.constructor.name;
  const lines = e.message.split('\n');
  console.log(label);
  console.log(`  thrown: ${kind}   (gh ran for about ${Math.round((Date.now() - started) / 1000)} s)`);
  console.log(`  command: ${shown}`);
  for (const line of lines.slice(1)) console.log(`  gh stderr | ${line}`);
}
