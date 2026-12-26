/**
 * An issue's scratch folder: where its seats put work that is not the change and not its proof.
 *
 * It is on disk under the worktree root, and it is the `TMPDIR` every seat on the issue is started
 * with, so `mktemp`, `os.tmpdir()`, and the tools that follow them land in it. Left to a literal
 * `/tmp` path that work sat in memory wherever `/tmp` is a tmpfs, and nothing ever removed it. The
 * folder is kept while the issue is open, a dead-lettered one included, since a later seat or a
 * person may read it; a close removes it.
 *
 * The folder is deleted with whatever it holds, so it is made and removed only where it is what it
 * is named: the directory `tmp/issue-<n>` of the worktree root itself, holding no checkout
 * (`scratchRefusal`). A path that a link sends anywhere else is refused, never followed.
 */

import { lstatSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import type { Context } from './context.ts';

const worktreeRoot = (ctx: Context) => resolve(ctx.repoRoot, ctx.project.worktreeRoot);

/**
 * The scratch folder of one issue as the configuration names it, or null for a turn that is on no
 * issue (the floor's walker and its diagnosis and callbacks run as issue 0): no close would ever
 * remove a folder, so none is made. The path is not checked here; `makeIssueScratch` and
 * `removeIssueScratch` are the two that act on it, and both ask `scratchRefusal` first.
 */
export function issueScratch(ctx: Context, issue: number): string | null {
  if (!Number.isInteger(issue) || issue <= 0) return null;
  return join(worktreeRoot(ctx), 'tmp', `issue-${issue}`);
}

/**
 * A path with every link in it resolved. A tail that does not exist is kept as written under its
 * nearest existing parent, so a folder not made yet still has a place to compare.
 */
function physical(path: string): string {
  let head = resolve(path);
  const rest: string[] = [];
  for (;;) {
    try {
      return join(realpathSync(head), ...rest);
    } catch {
      const parent = dirname(head);
      if (parent === head) return resolve(path);
      rest.unshift(basename(head));
      head = parent;
    }
  }
}

/**
 * Why an issue's scratch folder may be neither made nor removed, or null when it may. Null also for
 * a turn on no issue, which has no folder to refuse.
 *
 * The worktree root may itself be reached through a link; that is the operator's to choose. Beneath
 * it, `tmp` and `issue-<n>` must each be a directory or absent: a link at either would send a seat's
 * files, and then the removal, to wherever it points. And the main checkout must not sit in the
 * folder, by its real path and the folder's: a root above the checkout, or a checkout reached
 * through a link, can put it there while the two paths as written look apart.
 */
export function scratchRefusal(ctx: Context, issue: number): string | null {
  const scratch = issueScratch(ctx, issue);
  if (!scratch) return null;
  for (const part of [dirname(scratch), scratch]) {
    try {
      const at = lstatSync(part, { throwIfNoEntry: false });
      if (at?.isSymbolicLink()) return `${part} is a link`;
      if (at && !at.isDirectory()) return `${part} is not a directory`;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? String(error);
      return `${part} cannot be inspected (${code})`;
    }
  }
  // Neither part is a link, so the folder's real place is this, made yet or not.
  const place = join(physical(worktreeRoot(ctx)), 'tmp', `issue-${issue}`);
  const main = physical(ctx.repoRoot);
  if (main === place || main.startsWith(`${place}${sep}`))
    return `the main checkout (${ctx.repoRoot}) is inside ${scratch}`;
  return null;
}

/**
 * Makes an issue's scratch folder and returns it, for the `TMPDIR` of a seat about to start. Null
 * when the turn is on no issue, and when the folder is refused: the reason is logged, nothing is
 * made, and the seat keeps the temporary directory it inherits.
 */
export function makeIssueScratch(ctx: Context, issue: number): string | null {
  const scratch = issueScratch(ctx, issue);
  if (!scratch) return null;
  const refusal = scratchRefusal(ctx, issue);
  if (refusal) {
    ctx.log(
      `  no scratch folder for #${issue}: ${refusal}; the turn keeps the temporary directory it inherits`,
    );
    return null;
  }
  mkdirSync(scratch, { recursive: true });
  return scratch;
}

/**
 * Removes a finished issue's scratch folder with whatever it holds; a refused one is left as it is,
 * and the reason is logged. Never throws: the issue is closed by now, and a folder that could not
 * be removed is not a reason to fail the close.
 */
export function removeIssueScratch(ctx: Context, issue: number): void {
  try {
    const scratch = issueScratch(ctx, issue);
    if (!scratch) return;
    const refusal = scratchRefusal(ctx, issue);
    if (refusal) ctx.log(`  left the scratch folder of #${issue} as it is: ${refusal}`);
    else rmSync(scratch, { recursive: true, force: true });
  } catch (error) {
    ctx.log(`  could not remove the scratch folder of #${issue}: ${(error as Error).message}`);
  }
}
