// best-run-live-read-v2.ts <repository> <pull request> <head sha> <required check> [idle apps, comma separated]
//
// Read-only, against the real GitHub API with the gh on PATH and its own credential. Run from the
// root of a checkout; it loads that checkout's own `awaitGreenChecks` and `sh`. For one pull
// request it prints:
//   1. what `gh pr view <n> --json headRefOid,isDraft` answers (the read `approvedAtHead` makes;
//      the checkout's `sh` adds `-R <repository>`)
//   2. every node of the real `statusCheckRollup`, in the order gh lists them, and the names that
//      carry more than one node
//   3. what `awaitGreenChecks` returns for it with a zero checks timeout (one look, no wait), three
//      ways: with `bestRun` unset, with `bestRun: true`, and with `bestRun: true, skipSuites: true`
//      (v2 adds the third; a checkout whose function does not know `skipSuites` ignores the field).
//      Every read goes to the real gh through the checkout's `sh`; nothing is replaced. Each
//      read's command line is printed.
// The expectation mirrors `approvedAtHead`: `{ sha, names: [], passedAtReview: [], required }`,
// with the required check and the idle apps taken from the command line.
import { resolve } from 'node:path';

const [repo, pr, sha, required, idle] = process.argv.slice(2);
if (!repo || !pr || !sha || !required) {
  console.error('usage: best-run-live-read-v2.ts <repository> <pull request> <head sha> <required check> [idle apps]');
  process.exit(2);
}
const root = process.cwd();
const pipeline = await import(resolve(root, 'skills/fix-github-issue/lib/pipeline.ts'));
const shell = await import(resolve(root, 'skills/fix-github-issue/lib/shell.ts'));
const idleApps = (idle ?? '').split(',').filter(Boolean);

const ctx = {
  repoRoot: root,
  project: { repo, baseBranch: 'main', remote: 'origin' },
  knobs: { checksTimeoutMinutes: 0, checks: 'required', requiredChecks: [required], idleCheckSuiteApps: idleApps, maxAttempts: 3 },
  dryRun: false,
  dryRunLog: [],
  log: () => {},
};

console.log(`\n##### ${repo}, pull request ${pr}, head ${sha}`);
console.log(`required check: ${JSON.stringify(required)}; idle apps: ${JSON.stringify(idleApps)}`);

console.log(`\n--- 1. $ gh pr view ${pr} --json headRefOid,isDraft -R ${repo}`);
const view = shell.sh(ctx, ['gh', 'pr', 'view', pr, '--json', 'headRefOid,isDraft']) as string;
console.log(view);
const parsed = JSON.parse(view) as { headRefOid: string; isDraft: boolean };
console.log(`keys: ${Object.keys(parsed).sort().join(', ')}; headRefOid is ${typeof parsed.headRefOid}, ${parsed.headRefOid.length} characters, ${parsed.headRefOid === sha ? 'equal to' : 'NOT equal to'} the head named; isDraft is ${typeof parsed.isDraft}`);

console.log(`\n--- 2. $ gh pr view ${pr} --json statusCheckRollup,headRefOid -R ${repo}`);
type Node = { __typename?: string; name?: string; context?: string; status?: string; state?: string; conclusion?: string; startedAt?: string; completedAt?: string; workflowName?: string };
const rollupView = JSON.parse(shell.sh(ctx, ['gh', 'pr', 'view', pr, '--json', 'statusCheckRollup,headRefOid']) as string) as { statusCheckRollup: Node[] | null };
const nodes = rollupView.statusCheckRollup ?? [];
console.log(`${nodes.length} node(s), in the order gh lists them:`);
const nameOf = (c: Node) => c.name ?? c.context ?? 'unnamed check';
const verdictOf = (c: Node) => (c.__typename === 'StatusContext' || c.context !== undefined ? `state ${c.state}` : `${c.status}/${c.conclusion === '' ? '""' : c.conclusion}`);
nodes.forEach((c, i) => {
  console.log(`  ${String(i + 1).padStart(3, ' ')}. ${nameOf(c)} (${verdictOf(c)})${c.workflowName ? ` workflow ${JSON.stringify(c.workflowName)}` : ''}${c.startedAt ? ` started ${c.startedAt}` : ''}${c.completedAt ? ` completed ${c.completedAt}` : ''}`);
});
const byName = new Map<string, string[]>();
for (const c of nodes) byName.set(nameOf(c), [...(byName.get(nameOf(c)) ?? []), verdictOf(c)]);
const repeated = [...byName.entries()].filter(([, v]) => v.length > 1);
console.log(`names with more than one node: ${repeated.length}`);
for (const [name, verdicts] of repeated) console.log(`  ${name}: ${verdicts.join(' + ')}`);

const call = async (title: string, bestRun: boolean | undefined, skipSuites?: boolean) => {
  console.log(`\n--- 3. awaitGreenChecks, ${title}`);
  const read = (argv: string[]) => {
    const shown = argv.map((word, i) => (argv[i - 1] === '--jq' ? '<filter>' : word)).join(' ');
    const out = shell.sh(ctx, argv) as string;
    let shape = `${out.split('\n').length} line(s)`;
    try {
      const page = JSON.parse(out);
      if (Array.isArray(page))
        shape = `${page.length} page(s): ${page.map((p: { total_count: number; check_suites: Array<{ status: string; app: { slug: string } | null; latest_check_runs_count: number }> }) => `total_count ${p.total_count}; ${p.check_suites.map((s) => `${s.app?.slug ?? 'unknown app'} ${s.status} runs=${s.latest_check_runs_count}`).join(', ')}`).join(' | ')}`;
      else if (page.statusCheckRollup) shape = `${page.statusCheckRollup.length} rollup node(s)`;
    } catch {}
    console.log(`  read: ${shown}\n        ${Buffer.byteLength(out)} bytes; ${shape}`);
    return out;
  };
  const expect: Record<string, unknown> = { sha, names: [], passedAtReview: [], required: [required] };
  if (bestRun !== undefined) expect.bestRun = bestRun;
  if (skipSuites !== undefined) expect.skipSuites = skipSuites;
  console.log(`  expect: ${JSON.stringify({ ...expect, sha: `${sha.slice(0, 10)}...` })}`);
  try {
    const refusal = await pipeline.awaitGreenChecks(ctx, Number(pr), (m: string) => console.log(`  said: ${m}`), expect, {
      read,
      sleep: (ms: number) => Bun.sleep(ms),
      now: () => Date.now(),
    });
    console.log(`  returned ${refusal === null ? 'null (the checks are green)' : JSON.stringify(refusal)}`);
  } catch (error) {
    console.log(`  THREW ${(error as Error).constructor.name}: ${(error as Error).message.split('\n').join(' | ')}`);
  }
};
await call('bestRun unset', undefined);
await call('bestRun: true', true);
await call('bestRun: true, skipSuites: true', true, true);
