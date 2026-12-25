// queued-beside-pass-replay.ts <data.jsonl>...   (run from the root of a checkout)
//
// Offline; no call to GitHub. The data files are the real `gh pr view --json
// headRefOid,statusCheckRollup,url` answers kept by rerun-in-the-wild.sh on 2026-12-21, one pull
// request per line. This looks in them for a head that carries, under one check name, a check run
// that passed and a check run that is QUEUED, prints those nodes as GitHub gave them, and replays
// the head's rollup through the checkout's own `awaitGreenChecks`.
//
// The replay answers every rollup read with the stored rollup, unchanged from poll to poll, and
// every check-suites read with no suite open. Time is the replay's own: a sleep advances a clock
// and nothing waits. The knobs: checksTimeoutMinutes 30, stuckCheckMinutes 5, the name found as
// the one required check. Each rollup is replayed twice, with `bestRun` unset and with
// `bestRun: true`:
//   1. as stored;
//   2. with every unfinished node under another name left out (said so in the output), so the
//      queued run beside the pass is the only unfinished thing on the head.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

type Node = { __typename?: string; name?: string; context?: string; status?: string; state?: string; conclusion?: string; detailsUrl?: string; startedAt?: string };
type Row = { repo: string; number: number; headRefOid: string; url: string; statusCheckRollup: Node[] | null };
const files = process.argv.slice(2);
if (files.length === 0) {
  console.error('usage: queued-beside-pass-replay.ts <data.jsonl>...');
  process.exit(2);
}
const root = process.cwd();
const pipeline = await import(resolve(root, 'skills/fix-github-issue/lib/pipeline.ts'));
const rows: Row[] = files.flatMap((f) => readFileSync(f, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Row));
const nameOf = (c: Node) => c.name ?? c.context ?? 'unnamed check';
const passed = (c: Node) => c.status === 'COMPLETED' && (c.conclusion === 'SUCCESS' || c.conclusion === 'NEUTRAL');
const queued = (c: Node) => c.status === 'QUEUED' && !c.conclusion;
const unfinished = (c: Node) => (c.__typename === 'CheckRun' ? c.status !== 'COMPLETED' : c.state === 'PENDING' || c.state === 'EXPECTED');

console.log(`pull request heads in the data: ${rows.length}`);
console.log(`check run nodes: ${rows.reduce((n, r) => n + (r.statusCheckRollup ?? []).filter((c) => c.__typename === 'CheckRun').length, 0)}; of them QUEUED: ${rows.reduce((n, r) => n + (r.statusCheckRollup ?? []).filter(queued).length, 0)}`);
const hits = rows.flatMap((row) => {
  const nodes = row.statusCheckRollup ?? [];
  const names = [...new Set(nodes.filter(queued).map(nameOf))].filter((name) => nodes.some((c) => nameOf(c) === name && passed(c)));
  return names.map((name) => ({ row, name }));
});
console.log(`heads with a passing run and a QUEUED run under one check name: ${new Set(hits.map((h) => h.row.url)).size}`);

const replay = async (title: string, nodes: Node[], sha: string, name: string, bestRun: boolean | undefined) => {
  let clock = 0;
  let rollupReads = 0;
  let suiteReads = 0;
  const said: string[] = [];
  const ctx = {
    repoRoot: root,
    project: { repo: 'replayed/replayed', baseBranch: 'main', remote: 'origin' },
    knobs: { checksTimeoutMinutes: 30, stuckCheckMinutes: 5, checks: 'required', requiredChecks: [name], idleCheckSuiteApps: [], maxAttempts: 3 },
    dryRun: false,
    dryRunLog: [],
    log: () => {},
  };
  const io = {
    read: (argv: string[]) => {
      if (argv[1] === 'api') {
        suiteReads += 1;
        return JSON.stringify([{ total_count: 0, check_suites: [] }]);
      }
      rollupReads += 1;
      return JSON.stringify({ statusCheckRollup: nodes, headRefOid: sha });
    },
    sleep: async (ms: number) => {
      clock += ms;
    },
    now: () => clock,
  };
  const expect: Record<string, unknown> = { sha, names: [], passedAtReview: [], required: [name] };
  if (bestRun !== undefined) expect.bestRun = bestRun;
  let answer: string;
  try {
    const refusal = await pipeline.awaitGreenChecks(ctx, 1, (m: string) => said.push(m), expect, io);
    answer = refusal === null ? 'null (the checks are green)' : JSON.stringify(refusal);
  } catch (error) {
    answer = `THREW ${(error as Error).constructor.name}: ${(error as Error).message.split('\n').join(' | ')}`;
  }
  console.log(`  ${title}, ${bestRun === undefined ? 'bestRun unset' : `bestRun: ${bestRun}`}`);
  console.log(`    returned ${answer.length > 420 ? `${answer.slice(0, 420)}... (${answer.length} characters)` : answer}`);
  console.log(`    replay clock at the answer: ${clock / 60_000} minutes; rollup reads ${rollupReads}; check-suites reads ${suiteReads}; the wait named the check ${JSON.stringify(name)} as unfinished: ${said.some((m) => m.startsWith('checks still unfinished') && m.replace('checks still unfinished: ', '').replace('; waiting', '').split(', ').includes(name))}`);
};

for (const { row, name } of hits) {
  const nodes = row.statusCheckRollup ?? [];
  console.log(`\n##### ${row.url}`);
  console.log(`head ${row.headRefOid}; ${nodes.length} node(s) in the rollup; check name ${JSON.stringify(name)}`);
  console.log('the nodes under that name, as GitHub listed them:');
  for (const c of nodes.filter((c) => nameOf(c) === name)) console.log(`  ${JSON.stringify(c)}`);
  const others = nodes.filter((c) => nameOf(c) !== name);
  console.log(`the other nodes: ${others.length}; unfinished among them: ${others.filter(unfinished).length} (${[...new Set(others.filter(unfinished).map((c) => `${nameOf(c)} ${c.status ?? c.state}`))].join(', ')})`);
  console.log('\n1. the rollup as stored');
  await replay('as stored', nodes, row.headRefOid, name, undefined);
  await replay('as stored', nodes, row.headRefOid, name, true);
  const alone = nodes.filter((c) => nameOf(c) === name || !unfinished(c));
  console.log(`\n2. the rollup with the ${nodes.length - alone.length} unfinished node(s) under other names left out (${alone.length} nodes left)`);
  await replay('others left out', alone, row.headRefOid, name, undefined);
  await replay('others left out', alone, row.headRefOid, name, true);
}
