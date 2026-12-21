// gh-live-classify-v2.ts <rollup|suites> <label>
//
// Run from the root of a checkout. Calls the checkout's own `sh` (skills/fix-github-issue/lib/shell.ts)
// once with one of the two reads the checks wait makes, so the real `gh` on PATH runs under whatever
// fault the environment arranges, and prints what was thrown: its class, and the text gh wrote.
//   rollup   gh pr view 1 --json statusCheckRollup,headRefOid
//   suites   gh api --paginate repos/<repo>/commits/<sha>/check-suites?per_page=100 --jq <filter>
//            (the argv and the filter are the ones `openSuites` in pipeline.ts builds)
// Nothing is stubbed in this file.
import { resolve } from 'node:path';

const shell = await import(resolve(process.cwd(), 'skills/fix-github-issue/lib/shell.ts'));
const which = process.argv[2] ?? 'rollup';
const label = process.argv[3] ?? '';
const ctx = { repoRoot: process.cwd(), project: { repo: 'example-owner/example-repo' } };
const jq =
  '{total: .total_count, seen: (.check_suites | length)}, (.check_suites[] | select(.status != "completed") | {app: (.app.slug // "unknown app"), runs: .latest_check_runs_count})';
const argv =
  which === 'suites'
    ? [
        'gh',
        'api',
        '--paginate',
        `repos/${ctx.project.repo}/commits/1111111111111111111111111111111111111111/check-suites?per_page=100`,
        '--jq',
        jq,
      ]
    : ['gh', 'pr', 'view', '1', '--json', 'statusCheckRollup,headRefOid'];
const started = Date.now();
try {
  const out = shell.sh(ctx, argv);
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
  console.log(`  command: ${which === 'suites' ? 'gh api --paginate .../check-suites?per_page=100 --jq <filter>' : lines[0]}`);
  for (const line of lines.slice(1)) console.log(`  gh stderr | ${line}`);
}
