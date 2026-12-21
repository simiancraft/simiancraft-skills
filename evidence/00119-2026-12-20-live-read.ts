// Read-only check of the two tracker reads the startup walk makes, against the live repository.
// Run from the root of a checkout of the commit under proof: bun <this file> <owner/repo> <issue>
// It runs the walk's own `gh pr list` (with -R added, since this is not run from the loop), applies
// the checkout's issueRefs in `owning` mode as the walk does, and then reads the chosen pull request
// with the walk's own `gh pr view`. It prints no pull request text.
import { resolve } from 'node:path';

const [repo, issueArg] = process.argv.slice(2);
if (!repo || !issueArg) throw new Error('usage: live-read.ts <owner/repo> <issue>');
const issue = Number(issueArg);
const { issueRefs } = (await import(
  resolve(process.cwd(), 'skills/burn-down-github-issues/lib/refs.ts')
)) as typeof import('../../skills/burn-down-github-issues/lib/refs.ts');

function gh(args: string[]): string {
  console.log(`$ gh ${args.join(' ')}`);
  const run = Bun.spawnSync(['gh', ...args], { stdout: 'pipe', stderr: 'pipe' });
  if (run.exitCode !== 0) throw new Error(`gh exited ${run.exitCode}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

type Pull = { body: string; title: string; headRefName: string; headRefOid: string };
const walkFields = 'body,title,headRefName,headRefOid';
const pulls = JSON.parse(
  gh(['pr', 'list', '--state', 'open', '--limit', '5000', '--json', walkFields, '-R', repo]),
) as Pull[];
console.log(`open pull requests: ${pulls.length}`);
console.log(`keys of each row: ${[...new Set(pulls.flatMap((p) => Object.keys(p)))].sort().join(', ')}`);
console.log(
  `every headRefOid is a 40-character commit: ${pulls.every((p) => /^[0-9a-f]{40}$/.test(p.headRefOid))}`,
);

const labelled = JSON.parse(
  gh(['pr', 'list', '--state', 'open', '--limit', '5000', '--json', 'number,createdAt,headRefOid', '-R', repo]),
) as Array<{ number: number; createdAt: string; headRefOid: string }>;
const sameOrder =
  labelled.length === pulls.length && labelled.every((p, i) => p.headRefOid === pulls[i]?.headRefOid);
console.log(`second read (numbers and dates) lists the same heads in the same order: ${sameOrder}`);
const newestFirst = labelled.every(
  (p, i) => i === 0 || Date.parse((labelled[i - 1] as { createdAt: string }).createdAt) >= Date.parse(p.createdAt),
);
console.log(`listed newest first by creation date: ${newestFirst}`);
console.log(`numbers in list order: ${labelled.map((p) => p.number).join(' ')}`);

const owners = pulls
  .map((p, i) => ({ p, number: labelled[i]?.number }))
  .filter(({ p }) => issueRefs([p], 'owning').includes(issue));
const mentions = pulls.filter((p) => issueRefs([p], 'any').includes(issue)).length;
console.log(`\nissue #${issue}: ${mentions} open pull request(s) mention it; ${owners.length} own it`);
for (const { p, number } of owners) console.log(`  owner in list order: #${number} ${p.headRefName} ${p.headRefOid}`);
const first = owners[0];
if (first) {
  console.log(`the walk's choice (first owner): #${first.number}, head ${first.p.headRefOid}`);
  const view = gh(['pr', 'view', String(first.number), '--json', 'state,headRefOid', '-R', repo]);
  console.log(view);
  const parsed = JSON.parse(view) as { state: string; headRefOid: string };
  console.log(`list head equals view head: ${parsed.headRefOid === first.p.headRefOid}`);
  const local = Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { stdout: 'pipe' }).stdout.toString().trim();
  console.log(`this checkout's HEAD: ${local}`);
  console.log(`a clean lane here would be judged: ${local === parsed.headRefOid ? 'clean-at-head' : 'off-head'}`);
}

const byIssue = new Map<number, number>();
for (const p of pulls) for (const n of new Set(issueRefs([p], 'owning'))) byIssue.set(n, (byIssue.get(n) ?? 0) + 1);
const several = [...byIssue].filter(([, count]) => count > 1);
console.log(
  `\nissues owned by more than one open pull request (where "first" decides): ${several.length}${several.length ? ` (${several.map(([n, c]) => `#${n}: ${c}`).join(', ')})` : ''}`,
);
