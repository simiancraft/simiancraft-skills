// live-gate-probe.ts
//
// Run from the root of a checkout, with a wrapper `gh` first on PATH (live-gate-run.sh arranges
// it). Makes the two calls a landing makes at its last read before the merge, with nothing
// replaced inside the checkout: the checkout's own `liveGate` over its own production tracker
// (`trackerIo(ctx)` with no stand-in, which is `ghIo`), every read going through the checkout's
// `sh` to a `gh` process; and, when that throws, the checkout's own `recordThrow` with the card in
// lane F5 and a known pull request, as the landing's caller does. The landing itself (`land`) is
// not exported and is not run here.
import { resolve } from 'node:path';

const root = process.cwd();
const pipeline = await import(resolve(root, 'skills/fix-github-issue/lib/pipeline.ts'));
const claims = await import(resolve(root, 'skills/carve-github-issue/lib/claims.ts'));
const shell = await import(resolve(root, 'skills/fix-github-issue/lib/shell.ts'));

const number = Number(process.env.ISSUE ?? '7');
const say = (message: string) => console.log(`  said: ${message}`);
const ctx = {
  repoRoot: root,
  project: { repo: 'example-owner/example-repo', baseBranch: 'main', remote: 'origin' },
  knobs: { checksTimeoutMinutes: 45, checks: 'required', requiredChecks: ['build'], idleCheckSuiteApps: [], maxAttempts: 3 },
  botLogin: 'the-bot',
  runId: 'probe-run',
  dryRun: false,
  dryRunLog: [],
  log: (message: string) => console.log(`  log: ${message.trim().split('\n').join(' | ')}`),
};
const issue = { number, title: 'an approved landing', labels: [] };
pipeline.move(ctx, issue, 'F5');

console.log(`liveGate(the production tracker, issue #${number}):`);
try {
  const gate = claims.liveGate(ctx, claims.trackerIo(ctx), number, 5);
  console.log(gate.ok ? '  returned ok: the landing goes on to the merge' : `  returned a refusal (${gate.outcome}): ${gate.why}`);
} catch (error) {
  const e = error as Error;
  const kind = shell.TransportFailure && e instanceof shell.TransportFailure ? 'TransportFailure' : e.constructor.name;
  console.log(`  THREW ${kind}: ${e.message.split('\n').join(' | ')}`);
  console.log(`recordThrow(the error, card in F5, pull request 9):`);
  const recorded = pipeline.recordThrow(ctx, issue, e, say, 9);
  console.log(`  outcome: ${recorded.outcome.outcome}`);
  console.log(`  reason: ${recorded.outcome.reason}`);
  console.log(`  keepLane: ${recorded.keepLane}`);
}
