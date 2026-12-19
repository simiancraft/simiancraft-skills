/**
 * The lane: one issue's worktree, its lifecycle, and the locks and guards around it.
 *
 * A lane is created detached at the base, reset when an attempt is discarded, brought up to date
 * only at the front of the merge queue, and removed with the scratch siblings an agent left beside
 * it. The main checkout is never one.
 */

import { type Dirent, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import type { Context } from './context.ts';
import { CONTROL_FILES } from './control-files.ts';
import { acquirePidLock } from './pid-lock.ts';
import { sh } from './shell.ts';

/** Porcelain status of a worktree, minus the loop's own control files. */
export function dirtyPaths(ctx: Context, cwd: string): string[] {
  return sh(ctx, ['git', 'status', '--porcelain'], cwd)
    .split('\n')
    .filter(Boolean)
    .filter((line) => !CONTROL_FILES.has(line.slice(3).trim()));
}

/**
 * Returns a lane to what a fresh worker expects: detached at the base, no branch, no scratch.
 *
 * A worker that dies partway has usually already cut its branch and may have committed to it, so
 * retrying in place would fail at `git switch -c` and cascade into a second, confusing failure.
 * The discarded work is the work whose answer the driver already refuses to trust.
 */
export function resetLane(ctx: Context, issue: number, cwd: string): void {
  stillOurs(ctx, cwd, 'reset');
  const remote = ctx.project.remote;
  const base = ctx.project.baseBranch;
  try {
    const branch = sh(ctx, ['git', 'rev-parse', '--abbrev-ref', 'HEAD'], cwd);
    // A lane kept from an earlier, stopped run can hold commits that run never pushed; the reset
    // below discards this attempt's work, never theirs, so they keep a ref of their own.
    if (Number(sh(ctx, ['git', 'rev-list', '--count', 'HEAD', '--not', '--remotes'], cwd)) > 0) {
      const sha = sh(ctx, ['git', 'rev-parse', 'HEAD'], cwd);
      sh(ctx, ['git', 'update-ref', `refs/loop/rescued/issue-${issue}/${sha.slice(0, 12)}`, sha], cwd);
    }
    sh(ctx, ['git', 'fetch', remote, base]);
    sh(ctx, ['git', 'checkout', '--detach', `${remote}/${base}`], cwd);
    sh(ctx, ['git', 'reset', '--hard', `${remote}/${base}`], cwd);
    // Ignored files go too, so a half-written artifact cannot be read as this attempt's, but the
    // installed dependencies stay: reinstalling them is minutes of nothing.
    sh(ctx, ['git', 'clean', '-fdx', '-e', 'node_modules'], cwd);
    if (branch && branch !== 'HEAD') {
      try {
        sh(ctx, ['git', 'branch', '-D', branch], cwd);
      } catch {
        // the branch was never created, or is already gone
      }
    }
  } catch (error) {
    ctx.log(`  #${issue}  could not reset the lane before retrying: ${error}`);
  }
}

export function worktreeFor(ctx: Context, issue: number): string {
  const dir = resolve(ctx.repoRoot, ctx.project.worktreeRoot, `issue-${issue}`);
  if (existsSync(dir)) {
    refuseKeptOut(ctx, issue, dir);
    // Reconcile leaves a dirty no-PR worktree in place for inspection; handing it to a fresh
    // worker would make the new fix inherit another run's uncommitted state.
    if (dirtyPaths(ctx, dir).length > 0) {
      throw new Error(`worktree for #${issue} is dirty from an earlier run; inspect or remove ${dir}`);
    }
    return dir;
  }

  forgetMissingLane(ctx, issue, dir);
  mkdirSync(dirname(dir), { recursive: true });
  sh(ctx, ['git', 'fetch', ctx.project.remote, ctx.project.baseBranch]);
  sh(ctx, ['git', 'worktree', 'add', '--detach', dir, `${ctx.project.remote}/${ctx.project.baseBranch}`]);
  return dir;
}

/**
 * An existing lane the loop may not touch (git has it locked, it is the main checkout, or git
 * cannot vouch it is this repository's worktree) is never handed to an agent, reset, pushed from,
 * or replaced: a foreign repository at the path would otherwise push to its own remote.
 */
function refuseKeptOut(ctx: Context, issue: number, dir: string): void {
  if (keepsOut(ctx, dir)) throw new Error(`worktree for #${issue} at ${dir} is locked, the main checkout, a link, or not verifiably this repository's worktree; unlock, inspect, or remove it to let the loop use it`);
}

/**
 * A lane whose directory is gone but which git still has registered (a deleted directory, a cleaned
 * disk) makes `git worktree add` refuse its path. The registration is dropped, unless git has it
 * locked: a lock is a person saying the directory is away on purpose.
 */
function forgetMissingLane(ctx: Context, issue: number, dir: string): void {
  // Only a registration whose directory is gone; a lane still there was kept for a reason.
  if (existsSync(dir)) throw new Error(`worktree for #${issue} is still at ${dir}; inspect or remove it to let the loop replace it`);
  const entries = worktreeEntries(ctx);
  const stale = entries.find((w) => w.dir === canonicalPath(dir));
  if (!stale) return;
  if (lockedAt(entries, dir)) throw new Error(`worktree for #${issue} is registered and locked at ${dir}, whose directory is gone; unlock or prune it`);
  // A detached HEAD is referenced by the registration alone; dropping it would leave the commit
  // unreachable. It is safe only inside a local ref or the base branch: a remote-tracking ref for a
  // branch since deleted upstream goes with the next prune.
  if (stale.head && !probeGit(ctx.repoRoot, ['for-each-ref', '--count=1', '--contains', stale.head, 'refs/heads/', 'refs/tags/', 'refs/loop/']) && !inFreshBase(ctx, stale.head)) {
    rescue(ctx, issue, stale.head, `the HEAD of ${dir}, whose directory is gone`);
  }
  sh(ctx, ['git', 'worktree', 'remove', '--force', dir]);
  ctx.log(`  #${issue}  dropped the registration of ${dir}, a lane whose directory is gone`);
}

/** Whether the base branch, fetched now, contains a commit. A cached base can predate a rewrite; a failed fetch proves nothing. */
function inFreshBase(ctx: Context, sha: string): boolean {
  const { remote, baseBranch } = ctx.project;
  const fetched = probeGit(ctx.repoRoot, ['fetch', '--quiet', remote, `+refs/heads/${baseBranch}:refs/remotes/${remote}/${baseBranch}`]) !== null;
  return fetched && probeGit(ctx.repoRoot, ['merge-base', '--is-ancestor', sha, `${remote}/${baseBranch}`]) !== null;
}

export type WorktreeEntry = { dir: string; head: string | null; branch: string | null; locked: boolean };

/** Every worktree git has registered, from `git worktree list --porcelain`. */
export function worktreeEntries(ctx: Context, cwd = ctx.repoRoot): WorktreeEntry[] {
  const entries: WorktreeEntry[] = [];
  for (const entry of sh(ctx, ['git', 'worktree', 'list', '--porcelain'], cwd).split('\n\n')) {
    const lines = entry.split('\n');
    const dir = lines.find((line) => line.startsWith('worktree '))?.slice('worktree '.length).trim();
    if (!dir) continue;
    const branch = lines.find((line) => line.startsWith('branch refs/heads/'))?.slice('branch refs/heads/'.length) ?? null;
    const head = lines.find((line) => line.startsWith('HEAD '))?.slice('HEAD '.length).trim() ?? null;
    entries.push({ dir: canonicalPath(dir), head, branch, locked: lines.some((line) => line === 'locked' || line.startsWith('locked ')) });
  }
  return entries;
}

/**
 * The issue a directory under the loop's worktree root belongs to. A name starting `issue-<n>` is
 * issue n's, whatever follows (`issue-99-before-18` is 99's). Agents name scratch siblings freely,
 * so any other name belongs to the one number standing alone in it, never a digit run inside a
 * larger one (issue 234 never claims a directory made for 1234). A name with two numbers, or none,
 * is nobody's: an ambiguous owner is no owner. The main checkout is nobody's.
 */
export function laneOwner(ctx: Context, path: string): number | null {
  const managed = canonicalPath(resolve(ctx.repoRoot, ctx.project.worktreeRoot));
  const dir = canonicalPath(path);
  // A worktree root of '..' puts the main checkout among the lanes; it is never one.
  // A lane sits directly under the root; a checkout nested deeper is someone's, not a lane.
  if (dir === canonicalPath(ctx.repoRoot) || dirname(dir) !== managed) return null;
  const name = dir.slice(managed.length + 1);
  // Only a number written as the issue is written counts: `release-0018` is not #18's.
  const canonical = (digits: string) => (String(Number(digits)) === digits ? Number(digits) : null);
  const named = /^issue-(\d+)(?:-|$)/.exec(name);
  if (named) return canonical(named[1]);
  const numbers = new Set(name.match(/\d+/g) ?? []);
  return numbers.size === 1 ? canonical([...numbers][0]) : null;
}

export function isLaneOf(ctx: Context, dir: string, issue: number): boolean {
  return laneOwner(ctx, dir) === issue;
}

/** A git command's output, or null when it exits non-zero: for questions git answers by exit code. */
export function probeGit(cwd: string, args: string[]): string | null {
  const proc = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
  return proc.exitCode === 0 ? proc.stdout.toString().trim() : null;
}

/** Keeps a commit under refs/loop/rescued, where no lane cleanup reaches it. */
function rescue(ctx: Context, issue: number, sha: string, what: string): void {
  const ref = `refs/loop/rescued/issue-${issue}/${sha.slice(0, 12)}`;
  sh(ctx, ['git', 'update-ref', ref, sha]);
  ctx.log(`  #${issue}  kept ${sha.slice(0, 12)}, ${what}, as ${ref}`);
}

/**
 * Before a lane resets a local branch to its remote head (`checkout -B`, `worktree add -B`), keeps
 * a local tip the freshly fetched remote head does not contain. Another remote-tracking ref naming
 * it proves nothing: it can be stale.
 */
export function keepUnfetchedTip(ctx: Context, issue: number, branch: string, target: string): void {
  const tip = probeGit(ctx.repoRoot, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
  if (tip && probeGit(ctx.repoRoot, ['merge-base', '--is-ancestor', tip, target]) === null) rescue(ctx, issue, tip, `which ${target} does not contain`);
}

/** The checkout a directory holds, as git sees it from there, or null where git finds none. */
export function checkoutAt(dir: string): { top: string; common: string; gitDir: string } | null {
  if (!existsSync(dir)) return null;
  let out: string;
  try {
    // A directory removed after it was seen, or a file in its place, is one git finds no checkout in.
    const proc = Bun.spawnSync(['git', 'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir', '--git-dir'], { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
    if (proc.exitCode !== 0) return null;
    out = proc.stdout.toString();
  } catch {
    return null;
  }
  const [top, common, gitDir] = out.trim().split('\n');
  return top && common && gitDir ? { top: canonicalPath(top), common: canonicalPath(common), gitDir: canonicalPath(gitDir) } : null;
}

/**
 * A path with its symlinks resolved, through its nearest existing ancestor when it is gone, so a
 * worktree root reached through a link names the same lanes git registered at the real path.
 */
export function canonicalPath(path: string, real: (path: string) => string = realpathSync): string {
  let head = resolve(path);
  const rest: string[] = [];
  // Resolved, not checked then resolved: another lane may remove a directory between the two, and a
  // part that vanishes, or cannot be resolved, is carried by name like one that was never there.
  for (;;) {
    try {
      return join(real(head), ...rest);
    } catch {
      const parent = dirname(head);
      if (parent === head) return resolve(path);
      rest.unshift(basename(head));
      head = parent;
    }
  }
}

/**
 * Whether a directory is, as git reads it from there, a worktree of this repository rooted at that
 * directory. Anything git cannot vouch for is not: another repository put at a registered path, a
 * bare one, or one git refuses to inspect for its ownership.
 */
export function isOwnWorktree(ctx: Context, dir: string): boolean {
  const there = checkoutAt(dir);
  const ours = checkoutAt(ctx.repoRoot);
  if (there === null || ours === null || there.top !== canonicalPath(dir) || there.common !== ours.common) return false;
  // Only the main checkout works in the common git dir; anything else pointing there shares its HEAD
  // and index, so a reset in the lane would move the person's checkout.
  if (there.gitDir === there.common) return there.top === ours.top;
  // A linked worktree's own registration must name this directory. One moved by hand keeps the
  // registration, and any lock, of where it was until `git worktree repair`; it is not vouched for.
  try {
    const registered = readFileSync(join(there.gitDir, 'gitdir'), 'utf8').trim();
    return canonicalPath(dirname(resolve(there.gitDir, registered))) === there.top;
  } catch {
    return false;
  }
}

/*
 * Deliberately NOT sharing `node_modules` with the main checkout.
 *
 * A symlink looks like free speed: a fresh worktree has none, so every agent installs before it can
 * type-check. The install command is typically a frozen-lockfile `bun install` under another name,
 * and both prompts require running it before a push. Through a symlink that install writes into the
 * main checkout's dependencies, from several lanes at once, while a human may be working there.
 * Each worktree therefore installs its own; bun hardlinks from its global cache, so the cost is
 * disk-cheap and the blast radius is one throwaway directory.
 */

/**
 * A lane checked out on an existing pull request's branch, for a redrive that continues the pull
 * request rather than opening a second one. The branch is checked out by name (not detached) so
 * the pushes that follow reach the same remote branch, and it is reset to the remote head so the
 * lane holds exactly what the pull request holds.
 */
export function worktreeAtPullRequest(ctx: Context, issue: number, branch: string): string {
  const dir = resolve(ctx.repoRoot, ctx.project.worktreeRoot, `issue-${issue}`);
  if (existsSync(dir)) {
    refuseKeptOut(ctx, issue, dir);
    if (dirtyPaths(ctx, dir).length > 0) {
      throw new Error(`worktree for #${issue} is dirty from an earlier run; inspect or remove ${dir}`);
    }
    // A run stopped mid-revision can leave commits here that never reached the remote; the reset
    // below would orphan them. On the pull request's own branch they are pushed, and the review that
    // follows reads them; anywhere else they get a ref of their own and the lane is left for a person.
    if (Number(sh(ctx, ['git', 'rev-list', '--count', 'HEAD', '--not', '--remotes'], dir)) > 0) {
      const head = sh(ctx, ['git', 'rev-parse', '--abbrev-ref', 'HEAD'], dir);
      if (head !== branch) {
        const sha = sh(ctx, ['git', 'rev-parse', 'HEAD'], dir);
        const rescued = `refs/loop/rescued/issue-${issue}/${sha.slice(0, 12)}`;
        sh(ctx, ['git', 'update-ref', rescued, sha], dir);
        throw new Error(`worktree for #${issue} holds commits no remote has, on ${head} rather than ${branch}; saved as ${rescued}, inspect or remove ${dir}`);
      }
      try {
        sh(ctx, ['git', 'push', ctx.project.remote, `HEAD:refs/heads/${branch}`], dir);
        ctx.log(`#${issue}  pushed ${branch}: the lane held commits from an earlier run that were on no remote`);
      } catch (error) {
        throw new Error(`worktree for #${issue} holds commits no remote has and ${branch} would not take them (${(error as Error).message.split('\n')[0]}); inspect or remove ${dir}`);
      }
    }
    removeWorktree(ctx, issue);
    if (existsSync(dir)) throw new Error(`worktree for #${issue} at ${dir} could not be removed to make way for the pull request; inspect or remove it`);
  }
  forgetMissingLane(ctx, issue, dir);
  mkdirSync(dirname(dir), { recursive: true });
  sh(ctx, ['git', 'fetch', ctx.project.remote, `${branch}:refs/remotes/${ctx.project.remote}/${branch}`]);
  keepUnfetchedTip(ctx, issue, branch, `${ctx.project.remote}/${branch}`);
  sh(ctx, ['git', 'worktree', 'add', '-B', branch, dir, `${ctx.project.remote}/${branch}`]);
  sh(ctx, ['git', 'branch', `--set-upstream-to=${ctx.project.remote}/${branch}`, branch], dir);
  return dir;
}

/** How many lanes this call removed: the issue's primary lane and its scratch siblings. */
export function removeWorktree(ctx: Context, issue: number): number {
  const dir = resolve(ctx.repoRoot, ctx.project.worktreeRoot, `issue-${issue}`);
  const removed = existsSync(dir) && !keepsOut(ctx, dir) && removeRegistered(ctx, dir) ? 1 : 0;
  return removed + removeStrayWorktrees(ctx, issue);
}

/**
 * Agents make their own worktrees (an evidence checkout, a before-state revert) and do not always
 * clean them up. Only ones the agent was told to create, inside this loop's own directory, are
 * removed.
 *
 * An earlier version did the opposite: it removed any registered worktree OUTSIDE the managed
 * directory whose path contained the issue number, force-removing it and then recursively deleting
 * the directory if git refused. A human's checkout kept at a path like `worktrees/fix-1234-typo`
 * would be destroyed, with any uncommitted work in it, the moment the loop worked issue 1234.
 * Path substring is not ownership. Nothing outside `worktreeRoot` is ever touched.
 *
 * A scratch sibling is removed with whatever it holds, uncommitted files included: the review and
 * prove prompts tell agents to create it and remove it before they finish, so one left behind is a
 * stopped agent's throwaway, not work. A sibling git has locked, or a path now holding another
 * repository, is left alone (keepsOut).
 */
export function removeStrayWorktrees(ctx: Context, issue: number): number {
  let removed = 0;
  const own = canonicalPath(resolve(ctx.repoRoot, ctx.project.worktreeRoot, `issue-${issue}`));
  const main = canonicalPath(ctx.repoRoot);

  const entries = worktreeEntries(ctx);
  for (const { dir } of entries) {
    if (dir === main || dir === own) continue;
    // A scratch sibling sits beside the lane, directly under the root (`laneOwner`'s rule).
    if (!isLaneOf(ctx, dir, issue)) continue;
    if (keepsOut(ctx, dir, entries)) continue;
    if ([...inFlight.entries()].some(([other, lane]) => other !== issue && canonicalPath(lane.dir) === dir)) {
      ctx.log(`  leaving ${dir}: another issue's lane is working in it`);
      continue;
    }
    ctx.log(`  removing scratch worktree left by an agent: ${dir}`);
    if (removeRegistered(ctx, dir)) removed++;
  }
  return removed;
}

/**
 * Worktrees currently in use, for cleanup and for refusing to hand one to two agents at once.
 *
 * Nothing else touches a worktree while its agent owns it. A `git merge` under a running agent
 * either fails on its uncommitted edits or, worse, succeeds and changes files beneath it, so its
 * next commit carries a merge it never saw. Bringing a branch up to date happens only at the front
 * of the integration queue, where no agent is running in it.
 */
export const inFlight = new Map<number, { dir: string; busy: boolean }>();

/**
 * One driver per repository per lock name. Selection reads the tracker and claims what it finds, so
 * a second process started while the first is mid-run picks the same issues and two agents fix them
 * in parallel. The lock records a pid; a lock whose process is gone is stale and gets taken. The
 * name is the caller's, so two drivers sharing a run directory hold distinct locks.
 */
export function claimLock(ctx: Context, name: string): () => void {
  mkdirSync(ctx.runDir, { recursive: true });
  const lockPath = join(ctx.runDir, name);
  return acquirePidLock(
    lockPath,
    {
      held: (pid) => `another burn-down loop is running (pid ${pid}); wait for it or kill it`,
      lost: 'another burn-down loop claimed the lock first; run again once it finishes',
    },
    ctx.log,
  );
}

/**
 * Pulls the base branch into a worktree's branch and pushes the result. Returns false on conflict,
 * leaving the tree clean, since a conflicted catch-up is a human's problem and not the loop's.
 */
export function updateFromBase(ctx: Context, cwd: string, baseSha?: string): boolean {
  stillOurs(ctx, cwd, 'merge the base into or push from');
  // A caller that judged freshness against a pinned commit merges exactly that commit; fetching
  // again here could bring in a newer tip than the one the overlap was computed for.
  if (!baseSha) sh(ctx, ['git', 'fetch', ctx.project.remote, ctx.project.baseBranch], cwd);
  try {
    sh(ctx, ['git', 'merge', '--no-edit', baseSha ?? `${ctx.project.remote}/${ctx.project.baseBranch}`], cwd);
  } catch {
    try {
      sh(ctx, ['git', 'merge', '--abort'], cwd);
    } catch {
      // nothing to abort
    }
    return false;
  }
  sh(ctx, ['git', 'push', ctx.project.remote, 'HEAD'], cwd);
  return true;
}

/**
 * The main checkout is never an agent's working directory. It holds the user's own branch and
 * uncommitted work, and an agent told to `git switch` in it would take that hostage.
 */
export function assertNotMainCheckout(ctx: Context, cwd: string, role: string): void {
  if (resolve(cwd) === resolve(ctx.repoRoot)) {
    throw new Error(`refusing to run ${role} in the main checkout (${ctx.repoRoot}); it must run in a worktree`);
  }
}

/**
 * Throws when a lane the loop already holds has since become one it may not touch: a person locked
 * it, or the path no longer holds this repository's worktree. Read at the moment of the write, since
 * a lane can wait behind other work between acquiring it and resetting, merging into, or pushing from it.
 */
export function stillOurs(ctx: Context, cwd: string, what: string): void {
  if (keepsOut(ctx, cwd)) throw new Error(`will not ${what} ${cwd}: it is locked, or not verifiably this repository's worktree`);
}

/**
 * The first directory below `dir` that holds a `.git` (a worktree, clone, or submodule checkout), or
 * one that cannot be read, so cannot be vouched empty of one; null when there is none. Links are
 * not followed. A lane of tens of thousands of files reads in well under a second.
 */
export function nestedCheckout(dir: string): string | null {
  if (!existsSync(dir)) return null;
  const pending: string[] = [];
  let top: Dirent[];
  try {
    top = readdirSync(dir, { withFileTypes: true });
  } catch {
    return dir;
  }
  for (const entry of top) if (entry.isDirectory() && entry.name !== '.git') pending.push(join(dir, entry.name));
  while (pending.length > 0) {
    const here = pending.pop() as string;
    let entries: Dirent[];
    try {
      entries = readdirSync(here, { withFileTypes: true });
    } catch {
      return here;
    }
    for (const entry of entries) {
      if (entry.name === '.git') return here;
      if (entry.isDirectory()) pending.push(join(here, entry.name));
    }
  }
  return null;
}

/**
 * Removes a worktree through git alone. When git refuses (a lock taken since the check, a nested
 * worktree, anything else), the directory stays and the refusal is logged: git's own check at the
 * moment of removal is the last word, and a refusal is never license to delete the tree by hand.
 */
export function removeRegistered(ctx: Context, dir: string): boolean {
  // Git checks the lock on the worktree it is asked to remove, then deletes its directory
  // recursively, nested checkouts and their locks included; so a lane holding another is kept. The
  // directory is read, not the registrations: a worktree moved in by hand is registered elsewhere.
  // Both readings: a worktree moved in by hand is registered elsewhere, and one whose .git file was
  // lost is still registered here.
  const at = canonicalPath(dir);
  const nested = nestedCheckout(dir) ?? worktreeEntries(ctx).find((w) => w.dir.startsWith(`${at}/`))?.dir;
  if (nested) {
    ctx.log(`  leaving ${dir}: it holds the checkout ${nested}`);
    return false;
  }
  try {
    sh(ctx, ['git', 'worktree', 'remove', '--force', dir]);
    return true;
  } catch (error) {
    ctx.log(`  leaving ${dir}: git would not remove it (${(error as Error).message.split('\n').slice(-1)[0]})`);
    return false;
  }
}

/**
 * Whether any registration at a path, compared canonically, is locked. Two registrations can share
 * one directory (an old path made a link to another lane), and an unlocked one listed first must
 * not hide the lock.
 */
export function lockedAt(entries: WorktreeEntry[], dir: string): boolean {
  const at = canonicalPath(dir);
  return entries.some((w) => w.dir === at && w.locked);
}

/**
 * Whether cleanup must leave a directory alone: it is the main checkout (a worktree root of '..',
 * or one reached through a link, can list it among the lanes); git has it locked under any
 * registration (`--force` once does not pass a lock, and the recursive delete that follows a
 * refusal would); or it is there and git cannot vouch that it is this repository's worktree. A
 * registration whose directory is gone stays eligible. A lane path that is itself a link is kept out:
 * it would name another issue's checkout, or a person's, under this issue's number. Says why when it
 * keeps one out.
 *
 * The contract is per operation: a lock, or a change of what is at the path, is honored from the next
 * operation that reads it. Git's lock is advisory and only `worktree remove`, `move`, and `prune`
 * consult it, so no check here can be atomic with a person locking a lane mid-operation.
 */
export function keepsOut(ctx: Context, dir: string, entries: WorktreeEntry[] = worktreeEntries(ctx)): boolean {
  if (canonicalPath(dir) === canonicalPath(ctx.repoRoot)) {
    ctx.log(`  leaving ${dir}: it is the main checkout`);
    return true;
  }
  if (lockedAt(entries, dir)) {
    ctx.log(`  leaving ${dir}: git has it locked`);
    return true;
  }
  // Read once, without following it: a dangling link is still a link, and a path gone since is not one.
  if (lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) {
    ctx.log(`  leaving ${dir}: it is a link, not a lane of its own`);
    return true;
  }
  if (existsSync(dir) && !isOwnWorktree(ctx, dir)) {
    ctx.log(`  leaving ${dir}: git cannot vouch that it is this repository's worktree`);
    return true;
  }
  return false;
}
