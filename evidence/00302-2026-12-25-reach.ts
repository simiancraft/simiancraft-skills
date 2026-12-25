// What the rule costs in this repository, read from the checkout it is started in, with the
// repository's own burn-down-github-issues.config.ts (sourceExtensions, pathAliases).
//
//   part 1  from each tracked source file alone: does the walk reach a computed load, and in which file
//   part 2  for each of the last 40 pull requests merged to the default branch: from the files it
//           changed, does the walk reach one (the walk reads the tree of this checkout, not the tree
//           each pull request was proved on, so this says what would happen to the same work today)
//   part 3  how long the walk takes from every tracked source file, three passes
//
// Parts 1 and 2 need walkImports and are skipped in a checkout that has none.
//
//   bun <this file>
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const lib = await import(join(root, 'skills/fix-github-issue/lib/staleness.ts'));
const config = (await import(join(root, 'burn-down-github-issues.config.ts'))).default;
const project = config.project as { sourceExtensions: string[]; pathAliases: unknown[] };
const ctx = { project };

const git = (...args: string[]) =>
  Bun.spawnSync(['git', ...args], { cwd: root, stdout: 'pipe', stderr: 'pipe' }).stdout.toString().trim();
const isSource = (file: string) => project.sourceExtensions.some((ext) => file.endsWith(ext));
const tracked = git('ls-files').split('\n').filter(Boolean);
const sources = tracked.filter(isSource);

console.log(`commit ${git('rev-parse', 'HEAD')}`);
console.log(`sourceExtensions ${JSON.stringify(project.sourceExtensions)}; ${tracked.length} tracked files, ${sources.length} of them source`);

if (lib.walkImports) {
  console.log('\npart 1: from each tracked source file alone');
  const holders = new Map<string, number>();
  let gapped = 0;
  for (const file of sources) {
    const { unresolved } = lib.walkImports(ctx, root, [file]);
    if (unresolved.length > 0) gapped++;
    for (const holder of unresolved) holders.set(holder, (holders.get(holder) ?? 0) + 1);
  }
  console.log(`${gapped} of ${sources.length} reach a computed load`);
  for (const [file, n] of [...holders].sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(3)} reach it in ${file}`);

  console.log('\npart 2: the last 40 merged pull requests, walked from the files each changed');
  const merges = git('log', '--first-parent', '--merges', '-40', '--format=%H %s', 'origin/main')
    .split('\n')
    .filter(Boolean);
  let incomplete = 0;
  let withSource = 0;
  for (const line of merges) {
    const sha = line.slice(0, 40);
    const number = /#(\d+)/.exec(line)?.[1] ?? '?';
    const changed = git('diff', '--name-only', `${sha}^1...${sha}^2`).split('\n').filter(Boolean);
    const present = changed.filter((file) => existsSync(join(root, file)));
    const sourceCount = present.filter(isSource).length;
    if (sourceCount > 0) withSource++;
    const { unresolved } = lib.walkImports(ctx, root, present);
    if (unresolved.length > 0) incomplete++;
    console.log(
      `  pull request ${number.padStart(3)}  ${String(changed.length).padStart(3)} files, ${String(sourceCount).padStart(2)} source  ${unresolved.length > 0 ? `incomplete (${unresolved[0]}${unresolved.length > 1 ? `, and ${unresolved.length - 1} more` : ''})` : 'complete'}`,
    );
  }
  console.log(`${incomplete} of ${merges.length} would have an incomplete closure; ${withSource} of ${merges.length} changed a source file`);
} else {
  console.log('\nparts 1 and 2 skipped: this checkout has no walkImports');
}

console.log('\npart 3: time to walk from every tracked source file, one walk per file');
for (let pass = 1; pass <= 3; pass++) {
  const started = performance.now();
  let reached = 0;
  for (const file of sources) reached += lib.importClosure(ctx, root, [file]).size;
  console.log(`  pass ${pass}: ${(performance.now() - started).toFixed(0)} ms for ${sources.length} walks, ${reached} files reached in all`);
}
