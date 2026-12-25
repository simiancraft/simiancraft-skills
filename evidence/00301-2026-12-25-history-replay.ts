/**
 * Replays the catch-up merges in this repository's own history through `staleAgainstBase`.
 *
 * A catch-up merge is a commit off the release branch's first-parent line whose second parent is
 * on that line: a lane merging the base in. For each one, the lane's head before the merge, the
 * base commit it merged, and the merged tree are all in history, so the two questions a catch-up
 * asks can be asked again: before the merge (the lane's tree) and after it (the merged tree), both
 * with `since` at the lane's head before the merge.
 *
 * Start it from the root of the checkout whose `staleness.ts` should answer:
 * `bun <this file> <scratch checkout> <release tip>`. The scratch checkout is a detached worktree
 * this script moves from commit to commit; it reads the freshness fields of
 * `burn-down-github-issues.config.ts` from the checkout it is started in. Nothing is fetched.
 */
import { join } from 'node:path';

const here = process.cwd();
const [scratch, tip] = process.argv.slice(2);
if (!scratch || !tip) throw new Error('usage: bun history-replay.ts <scratch checkout> <release tip>');
const { staleAgainstBase } = await import(join(here, 'skills/fix-github-issue/lib/staleness.ts'));
const config = (await import(join(here, 'burn-down-github-issues.config.ts'))).default;

function git(...args: string[]): string {
  const run = Bun.spawnSync(['git', ...args], { cwd: scratch, stdout: 'pipe', stderr: 'pipe' });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

const ctx = { repoRoot: scratch, project: config.project, log: () => {} };
const project = config.project;
console.log(`sourceExtensions: ${JSON.stringify(project.sourceExtensions)}; pathAliases: ${project.pathAliases.length}; alwaysInvalidates: ${project.alwaysInvalidates.length} patterns; releaseArtifacts: ${JSON.stringify(project.releaseArtifacts ?? [])}`);

const line = new Set(git('rev-list', '--first-parent', tip).split('\n'));
const merges = git('rev-list', '--merges', '--reverse', '--parents', tip)
  .split('\n')
  .map((row) => row.split(' '))
  .filter(([commit, , second, third]) => !line.has(commit) && third === undefined && line.has(second));
console.log(`release tip: ${tip}`);
console.log(`catch-up merges in its history: ${merges.length}`);
console.log('');

const tally = { fresh: 0, stale: 0 };
for (const [merge, laneHead, base] of merges) {
  const moved = git('diff', '--name-only', '--no-renames', `${laneHead}...${base}`).split('\n').filter(Boolean);
  const mine = git('diff', '--name-only', '--no-renames', `${base}...${laneHead}`).split('\n').filter(Boolean);
  const ask = (tree: string): string[] => {
    git('checkout', '-q', '--detach', tree);
    return staleAgainstBase(ctx, scratch, laneHead, base);
  };
  let before: string[];
  let after: string[];
  try {
    before = ask(laneHead);
    after = ask(merge);
  } catch (error) {
    console.log(`${merge.slice(0, 12)} THREW ${(error as Error).message.split('\n')[0]}`);
    continue;
  }
  const overlap = [...new Set([...before, ...after])].sort();
  tally[overlap.length === 0 ? 'fresh' : 'stale']++;
  console.log(
    `${merge.slice(0, 12)} lane ${laneHead.slice(0, 12)} merged base ${base.slice(0, 12)}: the lane changed ${mine.length} files, the base ${moved.length}; stale before ${before.length}, after ${after.length}, either ${overlap.length}`,
  );
  for (const file of overlap) console.log(`${merge.slice(0, 12)}   ${file}`);
}
console.log('');
console.log(`catch-ups answered: ${tally.fresh + tally.stale}; nothing stale: ${tally.fresh}; something stale: ${tally.stale}`);
