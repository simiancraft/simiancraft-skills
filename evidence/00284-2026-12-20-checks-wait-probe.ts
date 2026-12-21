// checks-wait-probe.ts
//
// Run from the root of a checkout, with a stand-in `gh` first on PATH (checks-wait-run.sh arranges
// it). Calls the checkout's own `awaitGreenChecks` with its default reads and sleeps, so every
// tracker read goes through the checkout's `sh` to a `gh` process and every wait is a real wait.
// When the wait throws, the error is handed to the checkout's own `recordThrow`, as the landing's
// caller does, with the card in landing lane F3. Prints what was said, returned, thrown, and
// settled; times are seconds since the start, rounded.
import { resolve } from 'node:path';

const root = process.cwd();
const pipeline = await import(resolve(root, 'skills/fix-github-issue/lib/pipeline.ts'));
const shell = await import(resolve(root, 'skills/fix-github-issue/lib/shell.ts'));

const started = Date.now();
const at = () => `+${String(Math.round((Date.now() - started) / 1000)).padStart(2, ' ')}s`;
const say = (message: string) => console.log(`  [${at()}] ${message}`);
const ctx = {
  repoRoot: root,
  project: { repo: 'example-owner/example-repo', baseBranch: 'main', remote: 'origin' },
  knobs: {
    checksTimeoutMinutes: Number(process.env.CHECKS_TIMEOUT_MINUTES ?? '45'),
    checks: 'required',
    requiredChecks: ['build'],
    idleCheckSuiteApps: [],
    maxAttempts: 3,
  },
  dryRun: false,
  dryRunLog: [],
  log: (message: string) => console.log(`  [${at()}] log: ${message.trim()}`),
};
const issue = { number: 7, title: 'an approved landing', labels: [] };
pipeline.move(ctx, issue, 'F3');

console.log(`checks timeout: ${ctx.knobs.checksTimeoutMinutes} minute(s)`);
console.log('awaitGreenChecks(pull request 9, landing head 1111111, required: build):');
try {
  const refusal = await pipeline.awaitGreenChecks(ctx, 9, say, {
    sha: '1111111111111111111111111111111111111111',
    required: ['build'],
  });
  console.log(`  [${at()}] returned ${refusal === null ? 'null (the checks are green)' : JSON.stringify(refusal)}`);
} catch (error) {
  const e = error as Error;
  const kind =
    shell.TransportFailure && e instanceof shell.TransportFailure
      ? 'TransportFailure'
      : e.constructor.name;
  console.log(`  [${at()}] THREW ${kind}: ${e.message.split('\n').join(' | ')}`);
  console.log('recordThrow(the error, card in F3, pull request 9):');
  const recorded = pipeline.recordThrow(ctx, issue, e, say, 9);
  console.log(`  outcome: ${recorded.outcome.outcome}`);
  console.log(`  reason: ${recorded.outcome.reason}`);
  console.log(`  keepLane: ${recorded.keepLane}`);
}
