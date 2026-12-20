/**
 * Reads live deploy evidence through readDeployEvidence with its default `gh api` reads, and prints
 * every gh invocation, the rows GitHub returned, and the result. Read-only: the reader builds
 * `gh api -X GET` requests only, and this script refuses to pass anything else to gh.
 *
 * Run from the root of a checkout of the commit under proof:
 *   bun live-deploy-evidence-paged.ts read  '<query json>' ['<query json>' ...]
 *   bun live-deploy-evidence-paged.ts watch '<query json>' <seconds>
 *   bun live-deploy-evidence-paged.ts paged <rows per page> '<query json>' ['<query json>' ...]
 * A query is { "signal": { "workflow": "ci.yml" } | { "check": "name" }, "repo", "baseBranch", "sha" }.
 *
 * `paged` is `read` with one difference: each request the reader makes is passed to gh with the
 * given number of rows per page in place of the reader's own 100, so a list of a few results
 * spans several pages. The reader itself is not changed, and it still stops after ten pages.
 */

const { ghDeployReads, readDeployEvidence } = await import(
  `${process.cwd()}/skills/burn-down-github-issues/lib/floor/deploy-signal.ts`
);

type Row = Record<string, unknown>;
let quiet = false;
let brief = false;

function gh(args: string[]): string {
  if (args[0] !== 'api' || args[1] !== '-X' || args[2] !== 'GET')
    throw new Error(`refused: not a GET (${args.join(' ')})`);
  if (!quiet) console.log(`  gh ${args.join(' ')}`);
  const proc = Bun.spawnSync(['gh', ...args], { stderr: 'pipe', timeout: 60_000 });
  if (proc.exitCode !== 0) {
    const message = proc.stderr.toString().trim() || `gh exited ${proc.exitCode}`;
    if (!quiet) console.log(`    gh failed: ${message}`);
    throw new Error(message);
  }
  const out = proc.stdout.toString();
  if (!quiet) {
    const body = JSON.parse(out) as { total_count?: number; workflow_runs?: Row[]; check_runs?: Row[] };
    console.log(`    total_count ${body.total_count}`);
    if (brief) {
      const rows = body.workflow_runs ?? body.check_runs ?? [];
      console.log(`    ${rows.length} rows: ${rows.map((r) => `${r.id} ${r.status}/${r.conclusion}`).join(', ')}`);
      return out;
    }
    for (const r of body.workflow_runs ?? [])
      console.log(
        `    run ${r.id} attempt ${r.run_attempt} event ${r.event} branch ${r.head_branch} head ${String(r.head_sha).slice(0, 12)} ${r.status}/${r.conclusion} started ${r.run_started_at} path ${r.path}`,
      );
    for (const r of body.check_runs ?? [])
      console.log(
        `    check run ${r.id} '${r.name}' head ${String(r.head_sha).slice(0, 12)} ${r.status}/${r.conclusion}`,
      );
  }
  return out;
}

const now = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');
const [mode, ...rest] = process.argv.slice(2);
if (mode === 'read') {
  for (const text of rest) {
    console.log(`query ${text}`);
    console.log(`  => ${JSON.stringify(readDeployEvidence(JSON.parse(text), ghDeployReads(gh)))}`);
  }
} else if (mode === 'paged') {
  const perPage = Number(rest[0]);
  if (!Number.isInteger(perPage) || perPage < 1) throw new Error('rows per page must be a whole number above zero');
  brief = true;
  const live = ghDeployReads(gh);
  const reads = {
    workflowRuns: (request: Row) => live.workflowRuns({ ...request, perPage }),
    checkRuns: (request: Row) => live.checkRuns({ ...request, perPage }),
  };
  for (const text of rest.slice(1)) {
    console.log(`query ${text}  (${perPage} rows per page)`);
    console.log(`  => ${JSON.stringify(readDeployEvidence(JSON.parse(text), reads))}`);
  }
} else if (mode === 'watch') {
  const query = JSON.parse(rest[0]);
  const until = Date.now() + Number(rest[1]) * 1000;
  quiet = true;
  let last = '';
  let reads = 0;
  console.log(`watching ${rest[0]}`);
  while (Date.now() < until) {
    const result = JSON.stringify(readDeployEvidence(query, ghDeployReads(gh)));
    reads++;
    if (result !== last) {
      console.log(`${now()}  read ${reads}  ${result}`);
      last = result;
    }
    if (JSON.parse(result).state === 'success') break;
    await Bun.sleep(8000);
  }
  quiet = false;
  console.log(`${now()}  the last read again, with what GitHub returned:`);
  console.log(`  => ${JSON.stringify(readDeployEvidence(query, ghDeployReads(gh)))}`);
} else {
  console.error('usage: read <query>... | watch <query> <seconds> | paged <rows per page> <query>...');
  process.exit(2);
}
