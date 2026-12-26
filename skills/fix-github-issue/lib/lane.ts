/**
 * The lane: one issue's worktree, its lifecycle, and the locks and guards around it.
 *
 * A lane is created detached at the base, reset when an attempt is discarded, brought up to date
 * only at the front of the merge queue, and removed with the scratch siblings an agent left beside
 * it. The main checkout is never one.
 */

import {
  copyFileSync,
  type Dirent,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  type Stats,
  statSync,
  utimesSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { deadOnThisHost } from '../../carve-github-issue/lib/tree.ts';
import type { Context } from './context.ts';
import { CONTROL_FILES } from './control-files.ts';
import { acquirePidLock } from './pid-lock.ts';
import { sh, shUntrimmed } from './shell.ts';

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
 *
 * A reset that fails is logged and the retry goes on in the lane as it stands, with one exception:
 * a detached HEAD that no local ref or base holds, and whose rescue ref could not be written, is
 * held by this checkout alone, and the next attempt's first checkout would leave it held by
 * nothing. That failure is thrown, so the caller starts no attempt and the lane stays on the commit.
 */
export function resetLane(ctx: Context, issue: number, cwd: string): void {
  // The reset below detaches, cleans ignored files, and deletes the branch: done anywhere but this
  // issue's own worktree (the main checkout through a symlink, a locked lane), it destroys. The
  // clean also takes what removal keeps a lane for (`nestedRefusal`): git spares a nested checkout
  // only where it recognizes one by its `.git`, and a bare repository below the lane has none.
  const refusal = present(cwd)
    ? (reuseRefusal(ctx, issue, cwd) ?? nestedRefusal(canonicalPath(cwd)))
    : 'nothing is there';
  if (refusal) throw new Error(`refusing to reset the lane for #${issue} at ${cwd}: ${refusal}`);
  const remote = ctx.project.remote;
  const base = ctx.project.baseBranch;
  // A detached commit nothing else holds, while its rescue ref is being written; null otherwise.
  let unsaved: string | null = null;
  try {
    const branch = sh(ctx, ['git', 'rev-parse', '--abbrev-ref', 'HEAD'], cwd);
    const sha = sh(ctx, ['git', 'rev-parse', 'HEAD'], cwd);
    // A lane kept from an earlier, stopped run can hold commits that run never pushed; the reset
    // below discards this attempt's work, never theirs, so they keep a ref of their own. A detached
    // HEAD is held by this checkout alone, so a remote-tracking ref naming it does not excuse it.
    const lone = branch === 'HEAD' && !outlivesItsLane(ctx, sha);
    if (
      lone ||
      Number(sh(ctx, ['git', 'rev-list', '--count', 'HEAD', '--not', '--remotes'], cwd)) > 0
    ) {
      if (lone) unsaved = sha;
      sh(
        ctx,
        ['git', 'update-ref', `refs/loop/rescued/issue-${issue}/${sha.slice(0, 12)}`, sha],
        cwd,
      );
      unsaved = null;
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
    if (unsaved)
      throw new Error(
        `the lane for #${issue} at ${cwd} is detached on ${unsaved.slice(0, 12)}, which no local ref or base holds and which could not be saved under a ref, so no retry starts in it: ${(error as Error).message}`,
      );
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
    if (refusal)
      throw new Error(
        `worktree for #${issue} cannot be reused: ${refusal}; inspect or remove ${dir}`,
      );
    // Reconcile leaves a dirty no-PR worktree in place for inspection; handing it to a fresh
    // worker would make the new fix inherit another run's uncommitted state.
    if (dirtyPaths(ctx, dir).length > 0) {
      throw new Error(
        `worktree for #${issue} is dirty from an earlier run; inspect or remove ${dir}`,
      );
    }
    return dir;
  }

  forgetMissingLane(ctx, issue, dir);
  mkdirSync(dirname(dir), { recursive: true });
  sh(ctx, ['git', 'fetch', ctx.project.remote, ctx.project.baseBranch]);
  sh(ctx, [
    'git',
    'worktree',
    'add',
    '--detach',
    dir,
    `${ctx.project.remote}/${ctx.project.baseBranch}`,
  ]);
  return dir;
}

/**
 * A lane whose directory is gone but which git still has registered (a deleted directory, a cleaned
 * disk) makes `git worktree add` refuse its path. The registration is dropped, unless git has it
 * locked under anything but the loop's own reason (`lockHolder`): such a lock is a person saying
 * the directory is away on purpose. Gone means nothing at all is
 * at the path: a symlink, dangling or not, is something, and the registration it resolves to may be
 * another lane's, so nothing is dropped for it and `git worktree add` refuses the path instead.
 */
function forgetMissingLane(ctx: Context, issue: number, dir: string): void {
  if (present(dir)) return;
  const matching = worktreeEntries(ctx).filter((w) => w.dir === canonicalPath(dir));
  if (matching.length > 1)
    throw new Error(
      `worktree for #${issue}: ${matching.length} registrations resolve to ${dir}; prune them by hand`,
    );
  const stale = matching[0];
  if (!stale) return;
  if (lockHolder(ctx, stale) === 'foreign')
    throw new Error(
      `worktree for #${issue} is registered and locked at ${dir}, whose directory is gone; unlock or prune it`,
    );
  rescueLoneHead(ctx, issue, stale.head, dir);
  unlockForRemoval(ctx, stale.dir, matching);
  sh(ctx, ['git', 'worktree', 'remove', '--force', stale.dir]);
  ctx.log(`  #${issue}  dropped the registration of ${dir}, a lane whose directory is gone`);
}

/**
 * Before the registration of a lane whose directory is gone is dropped, keeps the HEAD it recorded.
 * A detached HEAD is referenced by the registration alone; dropping it would leave the commit
 * unreachable. It is safe only inside a local ref or the base branch: a remote-tracking ref for a
 * branch since deleted upstream goes with the next prune. Throws when the ref cannot be written.
 */
function rescueLoneHead(ctx: Context, issue: number, head: string | null, dir: string): void {
  if (
    head &&
    !probeGit(ctx.repoRoot, [
      'for-each-ref',
      '--count=1',
      '--contains',
      head,
      'refs/heads/',
      'refs/tags/',
      'refs/loop/',
    ]) &&
    !inFreshBase(ctx, head)
  ) {
    rescue(ctx, issue, head, `the HEAD of ${dir}, whose directory is gone`);
  }
}

/**
 * Why whatever is at an issue's lane path must not be reused, reset, merged into, pushed from, or
 * removed, or null when it is proven the issue's own worktree by the one rule every lane operation
 * uses (`keepReason`). The path itself must be the directory git cut, not a link to one: a link,
 * dangling or not, would name another issue's checkout, or a person's, under this issue's number.
 */
function reuseRefusal(
  ctx: Context,
  issue: number | null,
  dir: string,
  entries?: WorktreeEntry[],
): string | null {
  const at = lookAt(dir);
  if (typeof at === 'string') return at;
  if (at?.isSymbolicLink()) return 'the lane path is a link, not a worktree git made there';
  return keepReason(ctx, issue, canonicalPath(dir), entries);
}

/**
 * What is at a path, read without following it: its stat, null when nothing is there (ENOENT alone
 * is absence), or why it could not be read (a directory above it that cannot be searched). A path
 * that cannot be inspected is kept, and the pass reading it goes on to the next.
 */
function lookAt(path: string): Stats | null | string {
  try {
    return lstatSync(path, { throwIfNoEntry: false }) ?? null;
  } catch (error) {
    return `it cannot be inspected (${(error as NodeJS.ErrnoException).code ?? String(error)})`;
  }
}

/**
 * Whether the loop must leave a lane alone, judged by the rule cleanup uses for the issue whose lane
 * the path is (`laneOwner`); logs why when it does. A registration whose directory is gone stays
 * eligible, for git to drop.
 *
 * The contract is per operation: a lock, or a change of what is at the path, is honored from the next
 * operation that reads it. Git's lock is advisory and only `worktree remove`, `move`, and `prune`
 * consult it, so no check here can be atomic with a person locking a lane mid-operation. A lane the
 * loop is working carries the loop's own lock instead (`lockLane`), which keeps nothing out of it
 * here and makes a person's `git worktree lock` fail for as long as it is held.
 */
export function keepsOut(ctx: Context, dir: string, entries?: WorktreeEntry[]): boolean {
  const why = reuseRefusal(ctx, laneOwner(ctx, dir), dir, entries);
  if (why) ctx.log(`  leaving ${dir}: ${why}`);
  return why !== null;
}

/**
 * Throws when a lane the loop already holds has since become one it may not touch: a person locked
 * it, or the path no longer holds this repository's worktree. Read at the moment of the write, since
 * a lane can wait behind other work between acquiring it and resetting, merging into, or pushing from it.
 */
export function stillOurs(ctx: Context, cwd: string, what: string): void {
  const why = reuseRefusal(ctx, laneOwner(ctx, cwd), cwd);
  if (why) throw new Error(`will not ${what} ${cwd}: ${why}`);
}

/** The reason the loop locks a lane under. It names the run, as a claim does, so a lock can be judged as a claim is. */
const lockReason = (ctx: Context): string => `loop ${ctx.runId}`;

/**
 * Whose lock a registration carries, or null when git has none on it. `own` is this run's: its
 * reason names this run. `orphaned` is a dead run's, judged by the host and pid its reason names, as
 * a claim is (`deadOnThisHost`): the loop's to reclaim or to drop. `foreign` is anyone else's: a
 * person's (any other reason, or none), or a run that is alive, or whose host cannot be read from
 * here. A foreign lock means hands off.
 */
function lockHolder(ctx: Context, entry: WorktreeEntry): 'own' | 'orphaned' | 'foreign' | null {
  if (!entry.locked) return null;
  const run = /^loop (\S+)$/.exec(entry.lockReason ?? '')?.[1];
  if (!run) return 'foreign';
  if (run === ctx.runId) return 'own';
  return deadOnThisHost(run) ? 'orphaned' : 'foreign';
}

/** Why a foreign lock keeps the loop out, naming the run when a run holds it. */
function lockRefusal(entry: WorktreeEntry): string {
  const run = /^loop (\S+)$/.exec(entry.lockReason ?? '')?.[1];
  return run ? `git has it locked for another run (${run})` : 'git has it locked';
}

/** The lane locks this process holds, each with the context that took it; a stop that exits early releases them. */
const heldLocks = new Map<string, Context>();

/**
 * Takes git's lock on a lane for this run, held for the span the loop writes there: from the moment
 * the lane is acquired until it is retired or let go (`unlockLane`). Checks alone only narrow the
 * window in which a person locks a lane under an operation in flight; the lock closes it, since git
 * refuses a second lock. While the loop holds the lane a person's `git worktree lock` fails and
 * names the run, and a lock found here under any other reason means hands off: this throws, a lock
 * taken a moment ago included. A dead run's lock is reclaimed. Other runs are kept out before this,
 * by the issue's claim.
 *
 * Returns whether this call took the lock: false when the run already held it. A step that writes in
 * a lane, or publishes from one, outside a span that holds it (a redrive settling a leftover lane,
 * the retirement of an abandoned one) takes the lock for itself and releases it only when this says
 * the lock is its own to release, so it never ends a lock the span around it still needs.
 */
export function lockLane(ctx: Context, dir: string): boolean {
  const path = canonicalPath(dir);
  const locked = worktreeEntries(ctx).filter((w) => w.dir === path && w.locked);
  const foreign = locked.find((w) => lockHolder(ctx, w) === 'foreign');
  if (foreign) throw new Error(`will not work in ${dir}: ${lockRefusal(foreign)}`);
  if (locked.some((w) => lockHolder(ctx, w) === 'own')) return false;
  if (locked.length > 0) {
    sh(ctx, ['git', 'worktree', 'unlock', path]);
    ctx.log(`  reclaimed ${dir} from the lock a dead run left on it (${locked[0].lockReason})`);
  }
  sh(ctx, ['git', 'worktree', 'lock', '--reason', lockReason(ctx), path]);
  heldLocks.set(path, ctx);
  return true;
}

/**
 * Releases this run's lock on a lane, where it holds one; never anyone else's. Every exit from the
 * span `lockLane` opened comes through here, so it does not throw: a lock that could not be released
 * is logged, and the next run reclaims it as a dead run's once this process is gone.
 */
export function unlockLane(ctx: Context, dir: string): void {
  const path = canonicalPath(dir);
  try {
    if (worktreeEntries(ctx).some((w) => w.dir === path && lockHolder(ctx, w) === 'own'))
      sh(ctx, ['git', 'worktree', 'unlock', path]);
    heldLocks.delete(path);
  } catch (error) {
    ctx.log(
      `  could not release the lock on ${dir}: ${(error as Error).message.split('\n').slice(-1)[0]}`,
    );
  }
}

/**
 * For a stopping run about to exit with lanes that never unwound: releases every lane lock this
 * process still holds, which no lane's `finally` will now reach. Returns how many it released.
 */
export function releaseLaneLocks(): number {
  const held = [...heldLocks];
  for (const [path, ctx] of held) unlockLane(ctx, path);
  return held.length - heldLocks.size;
}

/**
 * Immediately before git drops a registration: the loop's own lock on it goes first, this run's or a
 * dead run's, since one `--force` does not pass a lock. A foreign lock stays, for git to refuse on.
 */
function unlockForRemoval(ctx: Context, path: string, entries = worktreeEntries(ctx)): void {
  const holders = entries.filter((w) => w.dir === path).map((w) => lockHolder(ctx, w));
  if (!holders.some((holder) => holder === 'own' || holder === 'orphaned')) return;
  sh(ctx, ['git', 'worktree', 'unlock', path]);
  heldLocks.delete(path);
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
  const fetched =
    probeGit(ctx.repoRoot, [
      'fetch',
      '--quiet',
      remote,
      `+refs/heads/${baseBranch}:refs/remotes/${remote}/${baseBranch}`,
    ]) !== null;
  return (
    fetched &&
    probeGit(ctx.repoRoot, ['merge-base', '--is-ancestor', sha, `${remote}/${baseBranch}`]) !== null
  );
}

/**
 * A path as git records a worktree's: absolute, with every symlink resolved. Git lists a lane cut
 * under a symlinked root by its real path, so a configured path compared as written misses it, and
 * with it the lock its registration carries. A tail that does not exist is kept as written under its
 * nearest existing parent, so a registration whose directory is gone still matches.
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
/** A registration: `dir` canonical, for comparing; `listed` as git printed it, the path git cut it at. */
export type WorktreeEntry = {
  dir: string;
  listed: string;
  head: string | null;
  branch: string | null;
  locked: boolean;
  /** The reason git prints beside the lock; absent when unlocked, or locked with none given. */
  lockReason?: string;
};

/** Every worktree git has registered, from `git worktree list --porcelain`, each by its physical path. */
export function worktreeEntries(ctx: Context, cwd = ctx.repoRoot): WorktreeEntry[] {
  const entries: WorktreeEntry[] = [];
  for (const entry of sh(ctx, ['git', 'worktree', 'list', '--porcelain'], cwd).split('\n\n')) {
    const lines = entry.split('\n');
    const dir = lines
      .find((line) => line.startsWith('worktree '))
      ?.slice('worktree '.length)
      .trim();
    if (!dir) continue;
    const branch =
      lines
        .find((line) => line.startsWith('branch refs/heads/'))
        ?.slice('branch refs/heads/'.length) ?? null;
    const head =
      lines
        .find((line) => line.startsWith('HEAD '))
        ?.slice('HEAD '.length)
        .trim() ?? null;
    entries.push({
      dir: canonicalPath(dir),
      listed: resolve(dir),
      head,
      branch,
      locked: lines.some((line) => line === 'locked' || line.startsWith('locked ')),
      lockReason: lines.find((line) => line.startsWith('locked '))?.slice('locked '.length),
    });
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
  const managed = canonicalPath(resolve(ctx.repoRoot, ctx.project.worktreeRoot));
  const path = canonicalPath(dir);
  // A worktree root of '..' puts the main checkout among the lanes; it is never one.
  if (path === canonicalPath(ctx.repoRoot) || !path.startsWith(`${managed}/`)) return null;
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
 * Whether a detached HEAD's commit stays reachable once the lane holding it is reset or removed: a
 * local ref contains it, or the base branch, fetched now, does. A remote-tracking ref proves
 * nothing: one for a branch since deleted upstream goes with the next prune.
 */
function outlivesItsLane(ctx: Context, sha: string): boolean {
  const held = probeGit(ctx.repoRoot, [
    'for-each-ref',
    '--count=1',
    '--contains',
    sha,
    'refs/heads/',
    'refs/tags/',
    'refs/loop/',
  ]);
  return Boolean(held) || inFreshBase(ctx, sha);
}

/**
 * Before a lane is replaced or removed: a detached HEAD that would not outlive it gets a rescue ref.
 * A lane on a branch is left to its caller. Throws when the ref cannot be written; the caller then
 * keeps the lane, which is all that still holds the commit.
 */
export function keepDetachedTip(ctx: Context, issue: number, dir: string): void {
  if (sh(ctx, ['git', 'rev-parse', '--abbrev-ref', 'HEAD'], dir) !== 'HEAD') return;
  const sha = sh(ctx, ['git', 'rev-parse', 'HEAD'], dir);
  if (!outlivesItsLane(ctx, sha))
    rescue(ctx, issue, sha, `the detached HEAD of ${dir}, which no local ref or base holds`);
}

/**
 * Before a lane resets a local branch to its remote head (`checkout -B`, `worktree add -B`), keeps
 * a local tip the freshly fetched remote head does not contain. Another remote-tracking ref naming
 * it proves nothing: it can be stale.
 */
export function keepUnfetchedTip(
  ctx: Context,
  issue: number,
  branch: string,
  target: string,
): void {
  const tip = probeGit(ctx.repoRoot, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
  if (tip && probeGit(ctx.repoRoot, ['merge-base', '--is-ancestor', tip, target]) === null)
    rescue(ctx, issue, tip, `which ${target} does not contain`);
}

/**
 * Settles every other worktree that holds the branch before a lane at `here` takes it, whatever git
 * is installed. Git refuses `worktree add -B` onto a branch checked out elsewhere, and 2.44 and later
 * refuse `checkout -B` too; earlier git allows that one, leaving two worktrees on one branch.
 * A holder is released only on evidence that it is an abandoned lane of this issue: its lane by the
 * rule cleanup uses (`laneOwner`), not kept out by that rule (`keepsOut`: locked under any
 * registration, a link, or unproven), not in flight in this run, and either gone or still this
 * repository's worktree on the branch. A live one is detached where it stands, its files
 * and commits untouched; a registration whose directory is gone is removed. Any other holder is
 * refused, naming where it is, and cleanup leaves it alone too. The issue's claim, taken before
 * placement, keeps other runs out of its lanes.
 */
export function releaseBranch(ctx: Context, issue: number, branch: string, here: string): void {
  const lane = canonicalPath(here);
  const busy = new Set([...inFlight.values()].map((held) => canonicalPath(held.dir)));
  const ours = checkoutAt(ctx.repoRoot)?.common;
  const entries = worktreeEntries(ctx);
  for (const holder of entries) {
    if (holder.branch !== branch || holder.dir === lane) continue;
    const gone = !existsSync(holder.dir);
    const there = checkoutAt(holder.dir);
    const intact =
      there?.top === holder.dir &&
      there.common === ours &&
      probeGit(holder.dir, ['symbolic-ref', '-q', 'HEAD']) === `refs/heads/${branch}`;
    const abandoned =
      isLaneOf(ctx, holder.dir, issue) &&
      !keepsOut(ctx, holder.dir, entries) &&
      !busy.has(holder.dir) &&
      (gone || intact);
    if (!abandoned)
      throw new Error(
        `${branch} is checked out at ${holder.dir}, which is not an abandoned lane of #${issue}; inspect or remove it`,
      );
    if (gone) {
      unlockForRemoval(ctx, holder.dir, entries);
      sh(ctx, ['git', 'worktree', 'remove', '--force', holder.dir]);
      ctx.log(
        `  #${issue}  removed the registration of ${holder.dir}, a lane whose directory is gone`,
      );
    } else {
      // Under the run's lock: `entries` was read before the loop began, and a lock a person has
      // taken on this lane since then is a throw here, before anything is checked out in it.
      const taken = lockLane(ctx, holder.dir);
      try {
        sh(ctx, ['git', 'checkout', '--detach'], holder.dir);
      } finally {
        if (taken) unlockLane(ctx, holder.dir);
      }
      ctx.log(`  #${issue}  detached ${holder.dir}, a dead lane holding ${branch}`);
    }
  }
}

/** The checkout a directory holds, as git sees it from there, or null where git finds none. */
export function checkoutAt(dir: string): { top: string; common: string; gitDir: string } | null {
  if (!existsSync(dir)) return null;
  let out: string;
  try {
    // A directory removed after it was seen, or a file in its place, is one git finds no checkout in.
    const proc = Bun.spawnSync(
      [
        'git',
        'rev-parse',
        '--path-format=absolute',
        '--show-toplevel',
        '--git-common-dir',
        '--git-dir',
      ],
      { cwd: dir, stdout: 'pipe', stderr: 'pipe' },
    );
    if (proc.exitCode !== 0) return null;
    out = proc.stdout.toString();
  } catch {
    return null;
  }
  const [top, common, gitDir] = out.trim().split('\n');
  return top && common && gitDir
    ? { top: canonicalPath(top), common: canonicalPath(common), gitDir: canonicalPath(gitDir) }
    : null;
}

/**
 * The registrations (`<common>/worktrees/<name>`) whose `gitdir` file names a path once resolved,
 * each with the path as git stored it: resolved against the admin directory only, never through a
 * link. Git's porcelain list does not print the admin directory, and with relative paths configured
 * it prints the stored path with its links resolved. Read from the registration's side, not from the
 * checkout's own `.git` file: that file is the claim being checked.
 */
function registrationsNaming(common: string, path: string): { admin: string; stored: string }[] {
  const root = join(common, 'worktrees');
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const admin = join(root, name);
    try {
      const stored = dirname(resolve(admin, readFileSync(join(admin, 'gitdir'), 'utf8').trim()));
      return canonicalPath(stored) === path ? [{ admin, stored }] : [];
    } catch {
      return [];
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
    if (refusal)
      throw new Error(
        `worktree for #${issue} cannot be redriven: ${refusal}; inspect or remove ${dir}`,
      );
    // The run's lock, from before the leftover lane is read until it is gone: what follows inspects
    // it, pushes from it, and removes it, and a lock a person takes in the middle would otherwise be
    // honored only from the next read. The lock is this step's own, released here on every way out
    // (the removal releases it too); a lock that landed since the read above is a throw.
    const taken = lockLane(ctx, dir);
    try {
      if (dirtyPaths(ctx, dir).length > 0) {
        throw new Error(
          `worktree for #${issue} is dirty from an earlier run; inspect or remove ${dir}`,
        );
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
          throw new Error(
            `worktree for #${issue} holds commits no remote has, on ${head} rather than ${branch}; saved as ${rescued}, inspect or remove ${dir}`,
          );
        }
        try {
          sh(ctx, ['git', 'push', ctx.project.remote, `HEAD:refs/heads/${branch}`], dir);
          ctx.log(
            `#${issue}  pushed ${branch}: the lane held commits from an earlier run that were on no remote`,
          );
        } catch (error) {
          throw new Error(
            `worktree for #${issue} holds commits no remote has and ${branch} would not take them (${(error as Error).message.split('\n')[0]}); inspect or remove ${dir}`,
          );
        }
      } else {
        // A detached HEAD some remote-tracking ref names is held by this lane alone once that ref is
        // pruned, and the lane is removed below. A rescue that fails throws before the removal, and
        // the caller's cleanup (`preserveLaneWork`) asks the same question before it removes anything.
        keepDetachedTip(ctx, issue, dir);
      }
      // A lane cleanup refused to remove is not gone: nothing below may treat its path as free.
      if (!removeLane(ctx, issue, dir))
        throw new Error(
          `worktree for #${issue} at ${dir} is not one cleanup may remove, so no lane is cut there; inspect or remove it`,
        );
    } finally {
      if (taken) unlockLane(ctx, dir);
    }
    removeStrayWorktrees(ctx, issue);
  }
  forgetMissingLane(ctx, issue, dir);
  mkdirSync(dirname(dir), { recursive: true });
  sh(ctx, [
    'git',
    'fetch',
    ctx.project.remote,
    `${branch}:refs/remotes/${ctx.project.remote}/${branch}`,
  ]);
  keepUnfetchedTip(ctx, issue, branch, `${ctx.project.remote}/${branch}`);
  // An abandoned scratch lane of this issue can still hold the branch, and git refuses to add a
  // worktree on a branch another one has checked out.
  releaseBranch(ctx, issue, branch, dir);
  sh(ctx, ['git', 'worktree', 'add', '-B', branch, dir, `${ctx.project.remote}/${branch}`]);
  sh(ctx, ['git', 'branch', `--set-upstream-to=${ctx.project.remote}/${branch}`, branch], dir);
  return dir;
}

/** How many lanes this call removed: the issue's primary lane and its scratch siblings. */
export function removeWorktree(ctx: Context, issue: number): number {
  return (removePrimaryLane(ctx, issue) ? 1 : 0) + removeStrayWorktrees(ctx, issue);
}

/** Removes the issue's primary lane alone, by the rule every removal uses (`removeLane`); whether it went. */
export function removePrimaryLane(ctx: Context, issue: number): boolean {
  const dir = resolve(ctx.repoRoot, ctx.project.worktreeRoot, `issue-${issue}`);
  return existsSync(dir) && removeLane(ctx, issue, dir);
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
 * stopped agent's throwaway, not work. One the removal rule keeps (`removeLane`) is left alone.
 * Returns how many went.
 */
export function removeStrayWorktrees(ctx: Context, issue: number): number {
  const own = canonicalPath(resolve(ctx.repoRoot, ctx.project.worktreeRoot, `issue-${issue}`));
  let removed = 0;
  for (const entry of worktreeEntries(ctx)) {
    if (entry.dir === own || !isLaneOf(ctx, entry.dir, issue)) continue;
    if (removeLane(ctx, issue, entry.dir, 'scratch worktree left by an agent')) removed++;
  }
  return removed;
}

/**
 * Removes one of an issue's lanes, through git alone, and says whether it went. This is the one path
 * by which the loop deletes a lane, and it fails closed: the lane must be positively proven this
 * repository's own linked worktree for this issue (`reuseRefusal` finds nothing), and hold no
 * checkout of its own at its root or anywhere below it (`nestedCheckout`), since git deletes the
 * directory recursively, nested checkouts and their locks included. Anything unproven (a link, a
 * directory git sees no checkout in, another repository, a lock, the main checkout) is kept and
 * logged. The loop's own lock, this run's or a dead run's, is released immediately before the
 * removal. When git itself refuses, the directory stays: git's check at the moment of removal is the
 * last word, and a refusal is never license to delete the tree by hand.
 */
export function removeLane(ctx: Context, issue: number, dir: string, what?: string): boolean {
  const path = canonicalPath(dir);
  const kept = reuseRefusal(ctx, issue, dir) ?? nestedRefusal(path);
  if (kept) {
    ctx.log(`  leaving ${dir}: ${kept}`);
    return false;
  }
  if (what) ctx.log(`  removing ${what}: ${path}`);
  // A directory that is gone leaves one registration nobody else has locked (`keepReason`), and with it the only
  // reference to a detached HEAD: the commit is kept under a ref first, or the registration stays.
  if (lookAt(path) === null) {
    const stale = worktreeEntries(ctx).find((w) => w.dir === path);
    try {
      if (stale) rescueLoneHead(ctx, issue, stale.head, path);
    } catch (error) {
      ctx.log(
        `  leaving ${path}: its HEAD could not be kept under a ref (${(error as Error).message.split('\n').slice(-1)[0]})`,
      );
      return false;
    }
  }
  try {
    unlockForRemoval(ctx, path);
    sh(ctx, ['git', 'worktree', 'remove', '--force', path]);
    return true;
  } catch (error) {
    ctx.log(
      `  leaving ${path}: git would not remove it (${(error as Error).message.split('\n').slice(-1)[0]})`,
    );
    return false;
  }
}

/**
 * Removes a lane that holds uncommitted work, by the rule every removal uses (`removeLane`), once
 * that work is kept under a ref (`keepUncommittedWork`). Returns the ref, or null when the lane
 * stays. A lane removal would keep anyway is refused before its work is read; one whose work could
 * not be kept stays, since it is the only copy. Either way the lane's index and files are as they
 * were.
 */
export function removeDirtyLane(ctx: Context, issue: number, dir: string): string | null {
  const kept = reuseRefusal(ctx, issue, dir) ?? nestedRefusal(canonicalPath(dir));
  if (kept) {
    ctx.log(`  leaving ${dir}: ${kept}`);
    return null;
  }
  let ref: string;
  try {
    ref = keepUncommittedWork(ctx, issue, dir);
  } catch (error) {
    ctx.log(
      `  leaving ${dir}: its uncommitted work could not be kept under a ref (${(error as Error).message.split('\n').slice(-1)[0]})`,
    );
    return null;
  }
  return removeLane(ctx, issue, dir) ? ref : null;
}

/**
 * Keeps what a lane holds uncommitted under refs/loop/rescued, as two commits shaped as a
 * `git stash` entry is, and names the ref. The ref's commit holds the working tree: every tracked
 * file as it stands on disk and every untracked file git does not ignore, which is what
 * `git status` reports. Its first parent is the lane's HEAD, so the ref holds the lane's own
 * commits too. Its second parent holds the index, so what was staged and then edited again or
 * deleted on disk is kept as it was staged. Both trees are written through a copy of the lane's
 * index: the lane's own index and its files are never written, whether or not the work is kept.
 * A file git was told not to look at (`update-index --skip-worktree` or `--assume-unchanged`, or a
 * sparse checkout) is kept as it stands on disk where it is on disk, though `git status` reports
 * no edit to it; where it is absent it stays as the index holds it, as a sparse checkout leaves
 * it. The marks themselves are in no commit. Asked again over the same index and the same files on
 * the same HEAD, it names the ref it wrote the first time. Throws, having written no ref, when
 * either tree cannot be kept: an index that holds an unresolved merge, since no tree holds its
 * three versions of a path; a working tree whose staging leaves a path git still reports; or a
 * file on disk that is neither in the working tree's tree nor ignored, which is one git passes
 * over without a word, as it does every file in the directory of a submodule that was never
 * checked out. The disk is read for that (`heldOnDisk`), not git's report of it. It throws as
 * well for a marked entry whose name does not read as UTF-8 text, which it could not look up.
 */
export function keepUncommittedWork(ctx: Context, issue: number, dir: string): string {
  const index = sh(ctx, ['git', 'rev-parse', '--path-format=absolute', '--git-path', 'index'], dir);
  if (sh(ctx, ['git', 'ls-files', '--unmerged'], dir))
    throw new Error('its index holds an unresolved merge, which no commit can hold');
  const held = heldOnDisk(dir);
  // Beside the lane's own index, so a copy a killed run leaves behind goes when the lane does.
  const scratch = mkdtempSync(`${index}.rescue-`);
  let staged: string;
  let tree: string;
  try {
    const copy = join(scratch, 'index');
    if (existsSync(index)) {
      copyFileSync(index, copy);
      // git believes a file's size and times once they are older than the index. A copy dated now
      // would have it believe a file edited in the second it was staged; dated as the lane's own
      // index is, git reads that file as it does in the lane.
      const { atime, mtime } = statSync(index);
      utimesSync(copy, atime, mtime);
    }
    const inCopy = (...args: string[]) =>
      shUntrimmed(ctx, ['env', `GIT_INDEX_FILE=${copy}`, 'git', ...args], dir);
    staged = inCopy('write-tree').trim();
    // An entry marked skip-worktree (`S`, `s`) or assume-unchanged (a lowercase letter) is passed
    // over by `git add`, so an edit to its file would be in no commit. The marks come off in the
    // copy for an entry whose file is on disk; an absent one, which one whose directory is now a
    // file is too, keeps its mark and its entry.
    const marks = inCopy('ls-files', '-v', '-z')
      .split('\0')
      .filter((entry) => entry && /^[Sa-z]/.test(entry));
    // A name that is not UTF-8 text is read here with U+FFFD in it, which names no file: the
    // entry could be neither looked up on disk nor named to git, and its mark would stay.
    const unnamed = marks.find((entry) => entry.includes('\uFFFD'));
    if (unnamed)
      throw new Error(
        `the marked file ${JSON.stringify(unnamed.slice(2))} has a name that does not read as UTF-8 text, so whether it is on disk cannot be told; take the mark off it`,
      );
    const marked = marks.filter((entry) => held.has(entry.slice(2)));
    // One flag to a call: given both, `git update-index` acts on the first alone.
    const unmark = (flag: string, entries: string[]) => {
      for (let at = 0; at < entries.length; at += 500)
        inCopy('update-index', flag, '--', ...entries.slice(at, at + 500).map((e) => e.slice(2)));
    };
    unmark(
      '--no-assume-unchanged',
      marked.filter((entry) => entry[0] !== 'S'),
    );
    unmark(
      '--no-skip-worktree',
      marked.filter((entry) => entry[0].toUpperCase() === 'S'),
    );
    // `--sparse`: in a sparse checkout `git add` otherwise passes over a path outside the cone.
    inCopy('add', '--all', '--sparse');
    // A path git still reports against the copy is not in the tree as it stands on disk, so the
    // lane is its only copy.
    const left = inCopy('status', '--porcelain')
      .split('\n')
      .filter((line) => line && line[1] !== ' ');
    if (left.length > 0)
      throw new Error(
        `staging its files left ${left.length} path(s) out, ${left[0].slice(3)} among them`,
      );
    tree = inCopy('write-tree').trim();
    // What git reports is not all a lane holds: a file below a submodule entry's directory is
    // staged by nothing, reported by nothing, and git will not say whether it ignores it. So each
    // file on disk is looked up in the tree just written, and one that is neither there nor
    // listed as ignored is the lane's alone.
    const kept = new Set(
      shUntrimmed(ctx, ['git', 'ls-tree', '-r', '-z', '--name-only', tree], dir).split('\0'),
    );
    const ignored = new Set(
      inCopy('ls-files', '--others', '--ignored', '--exclude-standard', '-z').split('\0'),
    );
    const missed = [...held].filter((path) => !kept.has(path) && !ignored.has(path)).sort();
    if (missed.length > 0)
      throw new Error(
        `${missed.length} file(s) in it are neither in the commit nor ignored, ${JSON.stringify(missed[0])} among them`,
      );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  const head = sh(ctx, ['git', 'rev-parse', 'HEAD'], dir);
  const refs = `refs/loop/rescued/issue-${issue}/`;
  const before = sh(ctx, ['git', 'for-each-ref', '--format=%(refname) %(tree) %(parent)', refs])
    .split('\n')
    .map((line) => line.split(' '))
    .find(
      ([, held, first, second]) =>
        held === tree &&
        first === head &&
        second !== undefined &&
        sh(ctx, ['git', 'rev-parse', `${second}^{tree}`]) === staged,
    );
  if (before) return before[0];
  const commit = (of: string, what: string, ...parents: string[]) =>
    sh(
      ctx,
      ['git', 'commit-tree', of, ...parents.flatMap((p) => ['-p', p]), '-m', `rescue: ${what}`],
      dir,
    );
  const sha = commit(
    tree,
    `uncommitted work in the lane for #${issue}`,
    head,
    commit(staged, `the index of the lane for #${issue}`, head),
  );
  const ref = `${refs}${sha.slice(0, 12)}`;
  sh(ctx, ['git', 'update-ref', ref, sha], dir);
  return ref;
}

/**
 * The files a lane holds on disk below its root, the root's own `.git` apart, each as its path
 * from the root written with `/`: every regular file and every link, which is not followed. A
 * directory is none, and neither is a named pipe, a socket, or a device node, which holds no bytes
 * a commit could keep. Throws for a directory that cannot be read, since what it holds cannot be
 * vouched for.
 */
function heldOnDisk(root: string): Set<string> {
  const files = new Set<string>();
  const pending = [''];
  while (pending.length > 0) {
    const here = pending.pop() as string;
    let entries: Dirent[];
    try {
      entries = readdirSync(join(root, here), { withFileTypes: true });
    } catch (error) {
      throw new Error(
        `its directory ${JSON.stringify(here || '.')} cannot be read (${(error as NodeJS.ErrnoException).code})`,
      );
    }
    for (const entry of entries) {
      if (here === '' && entry.name === '.git') continue;
      const path = here ? `${here}/${entry.name}` : entry.name;
      if (entry.isDirectory()) pending.push(path);
      else if (entry.isFile() || entry.isSymbolicLink()) files.add(path);
    }
  }
  return files;
}

/** Why a directory may not be removed for what lies at its root or below it, read from disk, or null. */
function nestedRefusal(path: string): string | null {
  const nested = nestedCheckout(path);
  if (nested === path)
    return 'its own root is a git directory (a bare repository) or cannot be read, and what it holds would go with it';
  return nested ? `it holds the checkout ${nested}, which would go with it` : null;
}

/**
 * The first directory below `dir` that holds a `.git` (a worktree of any repository, a clone, or a
 * submodule checkout), that is itself a git directory (a bare repository), or that cannot be read,
 * so cannot be vouched empty of one; null when there is none. `dir` itself is returned when it is a
 * git directory beside its own `.git`, or cannot be read: a bare repository initialized at a linked
 * worktree's root leaves the `.git` file in place, so git still finds the worktree there. Links are
 * not followed. The disk is read, not the registrations: a worktree moved in by hand is registered
 * elsewhere, and another repository's worktrees are registered in that repository. A lane of tens of
 * thousands of files reads in well under a second.
 */
export function nestedCheckout(dir: string): string | null {
  const pending: string[] = [];
  let top: Dirent[];
  try {
    top = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    // Only a directory that is not there holds nothing; one that cannot be read cannot be vouched for.
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : dir;
  }
  if (isGitDirectory(top)) return dir;
  for (const entry of top)
    if (entry.isDirectory() && entry.name !== '.git') pending.push(join(dir, entry.name));
  while (pending.length > 0) {
    const here = pending.pop() as string;
    let entries: Dirent[];
    try {
      entries = readdirSync(here, { withFileTypes: true });
    } catch {
      return here;
    }
    if (isGitDirectory(entries)) return here;
    for (const entry of entries) {
      if (entry.name === '.git') return here;
      if (entry.isDirectory()) pending.push(join(here, entry.name));
    }
  }
  return null;
}

/** Whether a directory's entries are a git directory's, as a bare repository's are: `HEAD`, `objects`, and `refs`. */
function isGitDirectory(entries: Dirent[]): boolean {
  const named = (name: string) => entries.find((entry) => entry.name === name);
  const head = named('HEAD');
  const tree = (entry: Dirent | undefined) =>
    Boolean(entry && (entry.isDirectory() || entry.isSymbolicLink()));
  return Boolean(head && !head.isDirectory()) && tree(named('objects')) && tree(named('refs'));
}
/** The main checkout, by every path git or the driver knows it by. */
function mainCheckouts(ctx: Context): Set<string> {
  const paths = [
    canonicalPath(ctx.repoRoot),
    checkoutAt(ctx.repoRoot)?.top,
    worktreeEntries(ctx)[0]?.dir,
  ];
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
  stillOurs(ctx, cwd, 'merge the base into or push from');
  // A caller that judged freshness against a pinned commit merges exactly that commit; fetching
  // again here could bring in a newer tip than the one the overlap was computed for.
  if (!baseSha) sh(ctx, ['git', 'fetch', ctx.project.remote, ctx.project.baseBranch], cwd);
  try {
    sh(
      ctx,
      ['git', 'merge', '--no-edit', baseSha ?? `${ctx.project.remote}/${ctx.project.baseBranch}`],
      cwd,
    );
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
    throw new Error(
      `refusing to run ${role} in the main checkout (${ctx.repoRoot}); it must run in a worktree`,
    );
  }
}

/**
 * Why cleanup must leave a canonical path alone, or null when it is one of this issue's lanes that
 * may go. It is never the main checkout, never another issue's (nor any issue's, when the path is
 * no lane at all), never one git has locked for anyone but the loop itself (`lockHolder`: this run's
 * lock and a dead run's keep nothing out; `--force` once does not pass a lock), and never one
 * another issue's lane is working in. Two registrations can resolve to one directory (a stale one
 * whose path is now a link to another worktree, or two worktrees moved and repaired onto one path):
 * a lock on either keeps it, and an ambiguous owner is no owner, so a directory two registrations
 * name is kept whatever either says, whether or not it is still there. A directory that is gone
 * leaves only its one registration for git to drop. A registration listed at a
 * path that now resolves to this one (a lane moved by hand, a link left where it was) is not this
 * directory's, so it is kept.
 * One that exists is kept while another registered worktree or the main checkout lies beneath it,
 * and otherwise must be proven this repository's own linked worktree: registered, and seen by git
 * from inside as a checkout whose top is the directory itself, whose common directory is the main
 * checkout's, and whose own git directory is the admin directory that registration names (a
 * worktree moved into another's path is not that worktree, and a directory whose `.git` points at
 * the common directory would share the main checkout's HEAD and index). Where git sees no checkout
 * at all (a bare repository, a plain directory) nothing is proven, so it is kept.
 */
function keepReason(
  ctx: Context,
  issue: number | null,
  path: string,
  entries: WorktreeEntry[] = worktreeEntries(ctx),
): string | null {
  if (mainCheckouts(ctx).has(path)) return 'it is the main checkout';
  if (issue === null) return "it is no issue's lane";
  if (laneOwner(ctx, path) !== issue) return `it is not a lane of #${issue}`;
  const registered = entries.filter((w) => w.dir === path);
  // Any registration's lock counts: an unlocked one listed first must not hide it. The loop's own
  // lock, this run's or a dead run's, is no refusal.
  const foreign = registered.find((w) => lockHolder(ctx, w) === 'foreign');
  if (foreign) return lockRefusal(foreign);
  // Git records a worktree by the real path it cut, so a registration that now resolves elsewhere was
  // moved by hand and a link left at its path: the directory it leads to is not the one git cut there,
  // and its name may give it to another issue. Both readings: the porcelain path, and the path git
  // stored, which the porcelain list prints resolved when relative paths are configured.
  const ours = checkoutAt(ctx.repoRoot)?.common;
  const stored = ours ? registrationsNaming(ours, path) : [];
  const relinked =
    registered.find((w) => w.listed !== path)?.listed ??
    stored.find((r) => r.stored !== path)?.stored;
  if (relinked) return `git registered it at ${relinked}, which leads here through a link`;
  // Before a missing directory is accepted: dropping the registrations of a path two of them name
  // drops every commit only their detached HEADs hold. Each registration has its own admin directory,
  // so those are counted, and the porcelain paths too; one block printed twice is one registration.
  const registrations = Math.max(
    new Set(registered.map((w) => w.listed)).size,
    ours ? stored.length : registered.length,
  );
  if (registrations > 1)
    return `${registrations} registrations resolve to it, so whose it is is ambiguous`;
  const entry = registered[0];
  if (
    [...inFlight.entries()].some(
      ([other, lane]) => other !== issue && canonicalPath(lane.dir) === path,
    )
  )
    return "another issue's lane is working in it";
  const at = lookAt(path);
  if (typeof at === 'string') return at;
  if (at === null) return null;
  // Removing a directory removes everything under it, git's own `worktree remove --force` included.
  const inside = [...entries.map((w) => w.dir), ...mainCheckouts(ctx)].find((other) =>
    other.startsWith(`${path}/`),
  );
  if (inside) return `${inside} lies inside it, and would go with it`;
  const unproven = (why: string) => `it is not verifiably this repository's worktree: ${why}`;
  if (!entry) return unproven('git has none registered there');
  const there = checkoutAt(path);
  if (!there) return unproven('git sees no checkout there');
  if (there.common !== ours) return unproven('it holds another repository');
  if (mainCheckouts(ctx).has(there.top)) return unproven('it lies inside the main checkout');
  if (there.top !== path) return unproven(`it lies inside ${there.top}, not a worktree of its own`);
  // A worktree moved into another registration's directory passes everything above. Git's own
  // removal refuses it as not pointing back, and nothing may treat it as that registration's lane.
  const admins = stored.map((r) => r.admin);
  if (admins.length !== 1 || canonicalPath(admins[0]) !== there.gitDir)
    return unproven(
      `its git directory ${there.gitDir} is not the one its registration names, so it is another worktree moved here`,
    );
  return null;
}
