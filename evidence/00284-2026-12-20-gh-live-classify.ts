// gh-live-classify.ts <label>
//
// Run from the root of a checkout. Calls the checkout's own `sh` (skills/fix-github-issue/lib/shell.ts)
// once with the read the checks wait makes, `gh pr view 1 --json statusCheckRollup,headRefOid`, so
// the real `gh` on PATH runs under whatever fault the environment arranges, and prints what was
// thrown: its class, and the text gh wrote. Nothing is stubbed in this file.
import { resolve } from 'node:path';

const shell = await import(resolve(process.cwd(), 'skills/fix-github-issue/lib/shell.ts'));
const label = process.argv[2] ?? '';
const ctx = { repoRoot: process.cwd(), project: { repo: 'example-owner/example-repo' } };
const started = Date.now();
try {
  const out = shell.sh(ctx, ['gh', 'pr', 'view', '1', '--json', 'statusCheckRollup,headRefOid']);
  console.log(`${label}\n  returned: ${out.slice(0, 200)}`);
} catch (error) {
  const e = error as Error;
  const kind =
    shell.TransportFailure && e instanceof shell.TransportFailure
      ? 'TransportFailure'
      : e.constructor.name;
  const lines = e.message.split('\n');
  console.log(label);
  console.log(`  thrown: ${kind}   (gh ran for about ${Math.round((Date.now() - started) / 1000)} s)`);
  console.log(`  command line in the message: ${lines[0]}`);
  for (const line of lines.slice(1)) console.log(`  gh stderr | ${line}`);
}
