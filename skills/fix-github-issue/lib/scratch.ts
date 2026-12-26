/**
 * An issue's scratch folder: where its seats put work that is not the change and not its proof.
 *
 * It is on disk under the worktree root, and it is the `TMPDIR` every seat on the issue is started
 * with, so `mktemp`, `os.tmpdir()`, and the tools that follow them land in it. Left to a literal
 * `/tmp` path that work sat in memory wherever `/tmp` is a tmpfs, and nothing ever removed it. The
 * folder is kept while the issue is open, a dead-lettered one included, since a later seat or a
 * person may read it; a close removes it.
 */

import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Context } from './context.ts';

/**
 * The scratch folder of one issue, or null for a turn that is on no issue (the floor's walker and
 * its diagnosis and callbacks run as issue 0): no close would ever remove a folder, so none is made.
 */
export function issueScratch(ctx: Context, issue: number): string | null {
  if (!Number.isInteger(issue) || issue <= 0) return null;
  const scratch = resolve(ctx.repoRoot, ctx.project.worktreeRoot, 'tmp', `issue-${issue}`);
  // A worktree root above the main checkout can put the checkout inside this path. It is never
  // scratch then: the folder is deleted with whatever it holds.
  const main = resolve(ctx.repoRoot);
  return main === scratch || main.startsWith(`${scratch}/`) ? null : scratch;
}

/**
 * Removes a finished issue's scratch folder with whatever it holds. Never throws: the issue is
 * closed by now, and a folder that could not be removed is not a reason to fail the close.
 */
export function removeIssueScratch(ctx: Context, issue: number): void {
  try {
    const scratch = issueScratch(ctx, issue);
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  } catch (error) {
    ctx.log(`  could not remove the scratch folder of #${issue}: ${(error as Error).message}`);
  }
}
