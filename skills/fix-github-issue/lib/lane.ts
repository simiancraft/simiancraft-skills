/**
 * The lane: one issue's worktree, its lifecycle, and the locks and guards around it.
 *
 * A lane is created detached at the base, reset when an attempt is discarded, brought up to date
 * only at the front of the merge queue, and removed with the scratch siblings an agent left beside
 * it. The main checkout is never one.
 */

import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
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
  // The reset below detaches, cleans ignored files, and deletes the branch: done anywhere but this
  // issue's own worktree (the main checkout through a symlink, a locked lane), it destroys.
  const refusal = present(cwd) ? reuseRefusal(ctx, issue, cwd) : 'nothing is there';
  if (refusal) throw new Error(`refusing to reset the lane for #${issue} at ${cwd}: ${refusal}`);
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

/**
 * The issue's lane, cut detached at the base when nothing is at its path. Something already there
 * is reused only once it is proven the issue's own worktree (`reuseRefusal`) and clean; anything
 * else, including a directory cleanup kept as unproven, is refused rather than handed to a worker.
 */
export function worktreeFor(ctx: Context, issue: number): string {
  const dir = resolve(ctx.repoRoot, ctx.project.worktreeRoot, `issue-${issue}`);
  if (present(dir)) {
    const refusal = reuseRefusal(ctx, issue, dir);
    if (refusal) throw new Error(`worktree for #${issue} cannot be reused: ${refusal}; inspect or remove ${dir}`);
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
 * A lane whose directory is gone but which git still has registered (a deleted directory, a cleaned
 * disk) makes `git worktree add` refuse its path. The registration is dropped, unless git has it
 * locked: a lock is a person saying the directory is away on purpose. Gone means nothing at all is
 * at the path: a symlink, dangling or not, is something, and the registration it resolves to may be
 * another lane's, so nothing is dropped for it and `git worktree add` refuses the path instead.
 */
function forgetMissingLane(ctx: Context, issue: number, dir: string): void {
  if (present(dir)) return;
  const matching = worktreeEntries(ctx).filter((w) => w.dir === physicalPath(dir));
  if (matching.length > 1) throw new Error(`worktree for #${issue}: ${matching.length} registrations resolve to ${dir}; prune them by hand`);
  const stale = matching[0];
  if (!stale) return;
  if (stale.locked) throw new Error(`worktree for #${issue} is registered and locked at ${dir}, whose directory is gone; unlock or prune it`);
  // A detached HEAD is referenced by the registration alone; dropping it would leave the commit
  // unreachable. It is safe only inside a local ref or the base branch: a remote-tracking ref for a
  // branch since deleted upstream goes with the next prune.
  if (stale.head && !probeGit(ctx.repoRoot, ['for-each-ref', '--count=1', '--contains', stale.head, 'refs/heads/', 'refs/tags/', 'refs/loop/']) && !inFreshBase(ctx, stale.head)) {
    rescue(ctx, issue, stale.head, `the HEAD of ${dir}, whose directory is gone`);
  }
  sh(ctx, ['git', 'worktree', 'remove', '--force', stale.dir]);
  ctx.log(`  #${issue}  dropped the registration of ${dir}, a lane whose directory is gone`);
}

/**
 * Why whatever is at an issue's lane path must not be reused or reset, or null when it is proven the
 * issue's own worktree by the rule removal uses (`keepReason`): registered once and unlocked, owned
 * by the issue, its checkout's top this very directory and not the main checkout, its common
 * directory the main checkout's. The path itself must be the directory git cut, not a symlink to one.
 */
function reuseRefusal(ctx: Context, issue: number, dir: string): string | null {
  if (lstatSync(dir).isSymbolicLink()) return 'the lane path is a symlink, not a worktree git made there';
  return keepReason(ctx, issue, physicalPath(dir));
}

/** Whether anything at all is at a path, a dangling symlink included; only ENOENT is absence. */
function present(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/** Whether the base branch, fetched now, contains a commit. A cached base can predate a rewrite; a failed fetch proves nothing. */
function inFreshBase(ctx: Context, sha: string): boolean {
  const { remote, baseBranch } = ctx.project;
  const fetched = probeGit(ctx.repoRoot, ['fetch', '--quiet', remote, `+refs/heads/${baseBranch}:refs/remotes/${remote}/${baseBranch}`]) !== null;
  return fetched && probeGit(ctx.repoRoot, ['merge-base', '--is-ancestor', sha, `${remote}/${baseBranch}`]) !== null;
}

/**
 * A path as git records a worktree's: absolute, with every symlink resolved. Git lists a lane cut
 * under a symlinked root by its real path, so a configured path compared as written misses it, and
 * with it the lock its registration carries. A tail that does not exist is kept as written under its
 * nearest existing parent, so a registration whose directory is gone still matches.
 */
export function physicalPath(path: string): string {
  const absolute = resolve(path);
  try {
    return realpathSync(absolute);
  } catch {
    const parent = dirname(absolute);
    return parent === absolute ? absolute : join(physicalPath(parent), basename(absolute));
  }
}

export type WorktreeEntry = { dir: string; head: string | null; branch: string | null; locked: boolean };

/** Every worktree git has registered, from `git worktree list --porcelain`, each by its physical path. */
export function worktreeEntries(ctx: Context, cwd = ctx.repoRoot): WorktreeEntry[] {
  const entries: WorktreeEntry[] = [];
  for (const entry of sh(ctx, ['git', 'worktree', 'list', '--porcelain'], cwd).split('\n\n')) {
    const lines = entry.split('\n');
    const dir = lines.find((line) => line.startsWith('worktree '))?.slice('worktree '.length).trim();
    if (!dir) continue;
    const branch = lines.find((line) => line.startsWith('branch refs/heads/'))?.slice('branch refs/heads/'.length) ?? null;
    const head = lines.find((line) => line.startsWith('HEAD '))?.slice('HEAD '.length).trim() ?? null;
    entries.push({ dir: physicalPath(dir), head, branch, locked: lines.some((line) => line === 'locked' || line.startsWith('locked ')) });
  }
  return entries;
}

/**
 * The issue a directory directly under the loop's worktree root belongs to. A name starting
 * `issue-<n>` is issue n's, whatever follows (`issue-99-before-18` is 99's). Agents name scratch
 * siblings freely, so any other name belongs to the one number standing alone in it, never a digit
 * run inside a larger one (issue 234 never claims a directory made for 1234). A name with two
 * numbers, or none, is nobody's: an ambiguous owner is no owner. The main checkout is nobody's, and
 * so is anything deeper than one level below the root: `issue-30-before/issue-31` sits inside #30's
 * scratch lane, and its name would give it to #30, but it may be #31's worktree.
 */
export function laneOwner(ctx: Context, dir: string): number | null {
  const managed = physicalPath(resolve(ctx.repoRoot, ctx.project.worktreeRoot));
  const path = physicalPath(dir);
  // A worktree root of '..' puts the main checkout among the lanes; it is never one.
  if (path === physicalPath(ctx.repoRoot) || !path.startsWith(`${managed}/`)) return null;
  const name = path.slice(managed.length + 1);
  if (name.includes('/')) return null;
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

/**
 * Settles every other worktree that holds the branch before a lane at `here` takes it, whatever git
 * is installed. Git refuses `worktree add -B` onto a branch checked out elsewhere, and 2.44 and later
 * refuse `checkout -B` too; earlier git allows that one, leaving two worktrees on one branch.
 * A holder is released only on evidence that it is an abandoned lane of this issue: its lane by the
 * rule cleanup uses (`laneOwner`), not locked by git, not in flight in this run, and either gone or
 * still this repository's worktree on the branch. A live one is detached where it stands, its files
 * and commits untouched; a registration whose directory is gone is removed. Any other holder is
 * refused, naming where it is, and cleanup leaves it alone too. The issue's claim, taken before
 * placement, keeps other runs out of its lanes.
 */
export function releaseBranch(ctx: Context, issue: number, branch: string, here: string): void {
  const lane = physicalPath(here);
  const busy = new Set([...inFlight.values()].map((held) => physicalPath(held.dir)));
  const ours = checkoutAt(ctx.repoRoot)?.common;
  for (const holder of worktreeEntries(ctx)) {
    if (holder.branch !== branch || holder.dir === lane) continue;
    const gone = !existsSync(holder.dir);
    const there = checkoutAt(holder.dir);
    const intact = there?.top === holder.dir && there.common === ours && probeGit(holder.dir, ['symbolic-ref', '-q', 'HEAD']) === `refs/heads/${branch}`;
    const abandoned = isLaneOf(ctx, holder.dir, issue) && !holder.locked && !busy.has(holder.dir) && (gone || intact);
    if (!abandoned) throw new Error(`${branch} is checked out at ${holder.dir}, which is not an abandoned lane of #${issue}; inspect or remove it`);
    if (gone) {
      sh(ctx, ['git', 'worktree', 'remove', '--force', holder.dir]);
      ctx.log(`  #${issue}  removed the registration of ${holder.dir}, a lane whose directory is gone`);
    } else {
      sh(ctx, ['git', 'checkout', '--detach'], holder.dir);
      ctx.log(`  #${issue}  detached ${holder.dir}, a dead lane holding ${branch}`);
    }
  }
}

/** The checkout a directory holds, as git sees it from there, or null where git finds none. */
export function checkoutAt(dir: string): { top: string; common: string; gitDir: string } | null {
  if (!existsSync(dir)) return null;
  const proc = Bun.spawnSync(['git', 'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir', '--git-dir'], { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
  if (proc.exitCode !== 0) return null;
  const [top, common, gitDir] = proc.stdout.toString().trim().split('\n');
  return top && common && gitDir ? { top: physicalPath(top), common: physicalPath(common), gitDir: physicalPath(gitDir) } : null;
}

/**
 * The admin directories (`<common>/worktrees/<name>`) whose registration names a path, read from
 * each one's `gitdir` file, which git's porcelain list does not print. Read from the registration's
 * side, not from the checkout's own `.git` file: that file is the claim being checked.
 */
function adminDirsNaming(common: string, path: string): string[] {
  const root = join(common, 'worktrees');
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return [];
  }
  return names
    .map((name) => join(root, name))
    .filter((admin) => {
      try {
        const gitdir = readFileSync(join(admin, 'gitdir'), 'utf8').trim();
        return physicalPath(dirname(resolve(admin, gitdir))) === path;
      } catch {
        return false;
      }
    });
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
  if (present(dir)) {
    // Everything below runs git in this directory, a push included: it must be the issue's own worktree.
    const refusal = reuseRefusal(ctx, issue, dir);
    if (refusal) throw new Error(`worktree for #${issue} cannot be redriven: ${refusal}; inspect or remove ${dir}`);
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
    // A lane cleanup refused to remove is not gone: nothing below may treat its path as free.
    if (!removeLane(ctx, issue, dir)) throw new Error(`worktree for #${issue} at ${dir} is not one cleanup may remove, so no lane is cut there; inspect or remove it`);
    removeStrayWorktrees(ctx, issue);
  }
  forgetMissingLane(ctx, issue, dir);
  mkdirSync(dirname(dir), { recursive: true });
  sh(ctx, ['git', 'fetch', ctx.project.remote, `${branch}:refs/remotes/${ctx.project.remote}/${branch}`]);
  keepUnfetchedTip(ctx, issue, branch, `${ctx.project.remote}/${branch}`);
  // An abandoned scratch lane of this issue can still hold the branch, and git refuses to add a
  // worktree on a branch another one has checked out.
  releaseBranch(ctx, issue, branch, dir);
  sh(ctx, ['git', 'worktree', 'add', '-B', branch, dir, `${ctx.project.remote}/${branch}`]);
  sh(ctx, ['git', 'branch', `--set-upstream-to=${ctx.project.remote}/${branch}`, branch], dir);
  return dir;
}

export function removeWorktree(ctx: Context, issue: number): void {
  const dir = resolve(ctx.repoRoot, ctx.project.worktreeRoot, `issue-${issue}`);
  if (existsSync(dir)) removeLane(ctx, issue, dir);
  removeStrayWorktrees(ctx, issue);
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
 */
export function removeStrayWorktrees(ctx: Context, issue: number): void {
  const own = physicalPath(resolve(ctx.repoRoot, ctx.project.worktreeRoot, `issue-${issue}`));

  for (const entry of worktreeEntries(ctx)) {
    if (entry.dir === own || !isLaneOf(ctx, entry.dir, issue)) continue;
    removeLane(ctx, issue, entry.dir, 'scratch worktree left by an agent');
  }
}

/**
 * Removes one of an issue's lanes, through git, and says whether it went. The recursive delete is
 * the last resort and fails closed: it runs only after git refuses, and only on a directory
 * positively proven, as it stands after the refusal, to be this repository's own linked worktree for
 * this issue (`keepReason` finds nothing). Anything unproven (a directory git sees no checkout in,
 * another repository, a lock, the main checkout) is kept and logged, never deleted.
 */
export function removeLane(ctx: Context, issue: number, dir: string, what?: string): boolean {
  const path = physicalPath(dir);
  const kept = keepReason(ctx, issue, path);
  if (kept) {
    ctx.log(`  leaving ${path}: ${kept}`);
    return false;
  }
  if (what) ctx.log(`  removing ${what}: ${path}`);
  try {
    sh(ctx, ['git', 'worktree', 'remove', '--force', path]);
    return true;
  } catch {
    // Git's refusal is news about the directory, so it is judged again before anything is deleted.
    const unproven = existsSync(path) ? keepReason(ctx, issue, path) : 'its directory is gone';
    if (unproven) {
      ctx.log(`  leaving ${path}: git would not remove it, and ${unproven}`);
      return false;
    }
    rmSync(path, { recursive: true, force: true });
    ctx.log(`  deleted ${path}: git would not remove it, and it is #${issue}'s own unlocked worktree`);
    return true;
  }
}

/** The main checkout, by every path git or the driver knows it by. */
function mainCheckouts(ctx: Context): Set<string> {
  const paths = [physicalPath(ctx.repoRoot), checkoutAt(ctx.repoRoot)?.top, worktreeEntries(ctx)[0]?.dir];
  return new Set(paths.filter((path): path is string => Boolean(path)));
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
 * Why cleanup must leave a physical path alone, or null when it is one of this issue's lanes that
 * may go. It is never the main checkout, never another issue's, and never one git has locked
 * (`--force` once does not pass a lock, and a recursive delete would). Two registrations can resolve
 * to one directory (a stale one whose path is now a symlink to another worktree); an ambiguous owner
 * is no owner, so that directory is kept whatever either says. A directory that is gone
 * leaves only a registration for git to drop. One that exists is kept while another worktree or the
 * main checkout lies beneath it, and otherwise must be proven this repository's own
 * linked worktree: registered, and seen by git from inside as a checkout whose top is the directory
 * itself, whose common directory is the main checkout's, and whose own git directory is the admin
 * directory that registration names (a worktree moved into another's path is not that worktree).
 * Where git sees no checkout at all (a bare repository, a plain directory) nothing is proven, so it
 * is kept.
 */
function keepReason(ctx: Context, issue: number, path: string): string | null {
  if (mainCheckouts(ctx).has(path)) return 'it is the main checkout';
  if (laneOwner(ctx, path) !== issue) return `it is not a lane of #${issue}`;
  const entries = worktreeEntries(ctx);
  const registered = entries.filter((w) => w.dir === path);
  if (registered.length > 1) return `${registered.length} registrations resolve to it, so whose it is is ambiguous`;
  const entry = registered[0];
  if (entry?.locked) return 'git has it locked';
  if (!existsSync(path)) return null;
  // Removing a directory removes everything under it, git's own `worktree remove --force` included.
  const inside = [...entries.map((w) => w.dir), ...mainCheckouts(ctx)].find((other) => other.startsWith(`${path}/`));
  if (inside) return `${inside} lies inside it, and would go with it`;
  if (!entry) return 'git has no worktree registered there';
  const there = checkoutAt(path);
  if (!there) return 'git sees no checkout there, so nothing proves it is a worktree of this repository';
  if (there.common !== checkoutAt(ctx.repoRoot)?.common) return 'it holds another repository now, not a worktree of this one';
  if (mainCheckouts(ctx).has(there.top)) return 'it lies inside the main checkout';
  if (there.top !== path) return `it lies inside ${there.top}, not a worktree of its own`;
  // A worktree moved into another registration's directory passes everything above. Git's own
  // removal refuses it as not pointing back, and the delete after that refusal must refuse it too.
  const admins = adminDirsNaming(there.common, path);
  if (admins.length !== 1 || physicalPath(admins[0]) !== there.gitDir) return `its git directory ${there.gitDir} is not the one its registration names, so it is another worktree moved here`;
  return null;
}
