// suites-live-read.ts <repository> <pull request> <head sha> <required check> <idle apps, comma separated>
//
// Read-only, against the real GitHub API with the gh on PATH and its own credential. Run from the
// root of a checkout. Calls the checkout's own `awaitGreenChecks` for a pull request whose checks
// have finished, with every read made by the checkout's `sh`; each read's command line, the size of
// what gh returned, and (when it is a JSON array of pages) each page's `total_count` and number of
// suites are printed. Three cases:
//   1. as the landing reads it: the idle apps named are passed over
//   2. no app named idle, and a six second checks timeout: the queued suites are waited on by name
//   3. as case 1, but `per_page=100` in the check-suites read is rewritten to `per_page=1` on its way
//      to `sh`, so the real answer spans one page per suite. Nothing else is replaced.
// Two reads per pass: `gh pr view <n> --json statusCheckRollup,headRefOid` and the check-suites read.
import { resolve } from 'node:path';

const [repo, pr, sha, required, idle] = process.argv.slice(2);
const root = process.cwd();
const pipeline = await import(resolve(root, 'skills/fix-github-issue/lib/pipeline.ts'));
const shell = await import(resolve(root, 'skills/fix-github-issue/lib/shell.ts'));
const head = Bun.spawnSync(['git', 'rev-parse', 'HEAD']).stdout.toString().trim();
console.log(`suites-live-read: the checkout's awaitGreenChecks against ${repo}, pull request ${pr}, head ${sha}`);
console.log(`checkout commit: ${head}`);
console.log(Bun.spawnSync(['gh', '--version']).stdout.toString().split('\n')[0]);

const run = async (title: string, idleApps: string[], timeoutMinutes: number, perPage: string | null) => {
  console.log(`\n=== ${title}`);
  const started = Date.now();
  const at = () => `+${String(Math.round((Date.now() - started) / 1000)).padStart(2, ' ')}s`;
  const ctx = {
    repoRoot: root,
    project: { repo, baseBranch: 'main', remote: 'origin' },
    knobs: { checksTimeoutMinutes: timeoutMinutes, checks: 'required', requiredChecks: [required], idleCheckSuiteApps: idleApps, maxAttempts: 3 },
    dryRun: false,
    dryRunLog: [],
    log: () => {},
  };
  const read = (argv: string[]) => {
    const sent = perPage === null ? argv : argv.map((word) => word.replace('per_page=100', `per_page=${perPage}`));
    const shown = sent.map((word, i) => (sent[i - 1] === '--jq' ? '<filter>' : word)).join(' ');
    const out = shell.sh(ctx, sent) as string;
    let shape = `${out.split('\n').length} line(s)`;
    try {
      const parsed = JSON.parse(out);
      if (Array.isArray(parsed))
        shape = `${parsed.length} page(s): ${parsed.map((p: { total_count: number; check_suites: unknown[] }) => `total_count ${p.total_count}, ${p.check_suites.length} suite(s)`).join(' | ')}`;
      else if (parsed.statusCheckRollup)
        shape = `rollup: ${parsed.statusCheckRollup.map((c: { name: string; conclusion: string }) => `${c.name} (${c.conclusion})`).join(', ')}`;
    } catch {}
    console.log(`  [${at()}] read: ${shown}\n          ${Buffer.byteLength(out)} bytes; ${shape}`);
    return out;
  };
  try {
    const refusal = await pipeline.awaitGreenChecks(ctx, Number(pr), (m: string) => console.log(`  [${at()}] ${m}`), { sha, required: [required] }, {
      read,
      sleep: (ms: number) => Bun.sleep(ms),
      now: () => Date.now(),
    });
    console.log(`  [${at()}] returned ${refusal === null ? 'null (the checks are green)' : JSON.stringify(refusal)}`);
  } catch (error) {
    console.log(`  [${at()}] THREW ${(error as Error).constructor.name}: ${(error as Error).message.split('\n').join(' | ')}`);
  }
};
const idleApps = (idle ?? '').split(',').filter(Boolean);
await run(`1. as the landing reads it (idle apps: ${idleApps.join(', ')})`, idleApps, 0.1, null);
await run('2. no app named idle, checks timeout six seconds', [], 0.1, null);
await run(`3. as case 1, with per_page=1 in the check-suites read`, idleApps, 0.1, '1');
