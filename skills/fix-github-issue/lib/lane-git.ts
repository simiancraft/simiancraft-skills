/**
 * The lane's git binding: the worktree, git directory, and common directory a driver git command
 * run in a lane is bound to.
 *
 * Git run in a directory finds its repository through that directory's `.git`, and from there its
 * configuration, which can name commands git runs (`core.fsmonitor`, hooks). A lane is written by
 * agents, so its `.git` is an agent's to replace, and so is the `commondir` file in its admin
 * directory. The driver therefore never lets git discover a lane's repository: it reads the lane's
 * registration from the main checkout's side, refuses a lane whose own files disagree with it, and
 * names all three paths to git itself.
 *
 * Both halves are needed. Naming the paths keeps git from the lane's `.git` and from any
 * configuration but this repository's. It does not cover refs: git's ref store reads the admin
 * directory's `commondir` itself, whatever `GIT_COMMON_DIR` says (seen on git 2.53.0), so a
 * redirected `commondir` is kept out by the refusal alone, read immediately before each command.
 */

import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';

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

/**
 * The registrations (`<common>/worktrees/<name>`) whose `gitdir` file names a path once resolved,
 * each with the path as git stored it: resolved against the admin directory only, never through a
 * link. Git's porcelain list does not print the admin directory, and with relative paths configured
 * it prints the stored path with its links resolved. Read from the registration's side, not from the
 * checkout's own `.git` file: that file is the claim being checked.
 *
 * The `gitdir` file is a backlink to the worktree's `.git`, absolute or relative to the admin
 * directory, and it names a worktree only when its last part is `.git`. Git reads it the same way:
 * a backlink ending in anything else it lists as a worktree at the whole path, prunable, never at
 * the parent. So `<lane>/other` registers nothing at `<lane>`.
 *
 * This reading is the wide one: white space trimmed at both ends, `..` folded as text. It is for
 * counting what may name a path, where one too many is a refusal. A registration found here binds a
 * lane only if its text as `written` also leads the file system to the lane's `.git`
 * (`backlinkTarget`).
 */
export function registrationsNaming(
  common: string,
  path: string,
): { admin: string; stored: string; written: string }[] {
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
      const written = readFileSync(join(admin, 'gitdir'), 'utf8');
      const backlink = written.trim();
      if (!backlink.endsWith('/.git')) return [];
      const stored = dirname(resolve(admin, backlink));
      return canonicalPath(stored) === path ? [{ admin, stored, written }] : [];
    } catch {
      return [];
    }
  });
}

/**
 * The file a registration's `gitdir` text leads to, as the strictest of git's readings takes it, or
 * null where it leads to none: line ends stripped and nothing else, the last part `.git`, a relative
 * path joined to the admin directory by string, and the whole handed to the file system to resolve.
 *
 * Git's prune reading strips line ends only, where its list reading strips trailing white space too
 * (seen on git 2.53.0): to the first, a trailing space names a file whose name ends in one, and to
 * both a leading space makes the text a path relative to the admin directory. And git hands the path
 * to the file system, where `<lane>/sub/../.git` goes wherever a link named `sub` leads; `resolve`,
 * `join`, and `realpathSync` as Bun runs it (seen on 1.4.4) each fold the `..` as text and answer
 * the lane's `.git`. Only `realpathSync.native` asks the file system.
 */
function backlinkTarget(admin: string, written: string): string | null {
  const named = written.replace(/[\r\n]+$/, '');
  if (!named.endsWith('/.git')) return null;
  try {
    return realpathSync.native(isAbsolute(named) ? named : `${admin}/${named}`);
  } catch {
    return null;
  }
}

/** The three paths git is told, none of which it is left to find. */
export type LaneBinding = { worktree: string; gitDir: string; commonDir: string };

/** Each main checkout's common directory, asked of git once: it does not move during a run. */
const commonDirs = new Map<string, string>();

/** The main checkout's common directory, canonical, as git names it from there; null where git names none. */
function mainCommonDir(repoRoot: string): string | null {
  const known = commonDirs.get(repoRoot);
  if (known) return known;
  let out: string;
  try {
    const proc = Bun.spawnSync(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'], {
      cwd: repoRoot,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    if (proc.exitCode !== 0) return null;
    out = proc.stdout.toString().trim();
  } catch {
    return null;
  }
  if (!out) return null;
  const common = canonicalPath(out);
  commonDirs.set(repoRoot, common);
  return common;
}

/** What a one-line pointer file names, resolved against the directory holding it; null when unreadable or empty. */
function pointedAt(file: string, prefix = ''): string | null {
  try {
    const line = readFileSync(file, 'utf8').trim();
    if (!line.startsWith(prefix) || line.includes('\n')) return null;
    const target = line.slice(prefix.length).trim();
    return target ? canonicalPath(resolve(dirname(file), target)) : null;
  } catch {
    return null;
  }
}

/**
 * What the registrations say of a directory, with nothing thrown and no git run in it: `null` for the
 * main checkout, the three paths for a lane in agreement with its registration, and otherwise why it
 * is neither. The one reading behind `laneBinding` and `laneRefusal`.
 */
function readLane(repoRoot: string, cwd: string): LaneBinding | null | { refused: string } {
  if (cwd === repoRoot) return null;
  const worktree = canonicalPath(cwd);
  if (worktree === canonicalPath(repoRoot)) return null;
  const refuse = (refused: string) => ({ refused });
  const commonDir = mainCommonDir(repoRoot);
  if (!commonDir) return refuse(`git names no common directory for the main checkout ${repoRoot}`);
  const named = registrationsNaming(commonDir, worktree);
  if (named.length === 0)
    return refuse('it is neither the main checkout nor a worktree this repository has registered');
  if (named.length > 1)
    return refuse(
      `${named.length} registrations name it, so which git directory is its own is ambiguous`,
    );
  const [{ admin, stored, written }] = named;
  if (stored !== worktree)
    return refuse(`git registered it at ${stored}, which leads here through a link`);
  if (canonicalPath(admin) !== admin)
    return refuse(`its registration ${admin} is a link, not a directory git made there`);
  const leadsTo = pointedAt(join(admin, 'commondir'));
  if (leadsTo !== commonDir)
    return refuse(
      `its registration's commondir leads to ${leadsTo ?? 'nothing readable'}, not to this repository's ${commonDir}`,
    );
  const pointer = join(worktree, '.git');
  let isFile = false;
  try {
    isFile = lstatSync(pointer).isFile();
  } catch {
    // nothing there, or unreadable: refused below
  }
  const claims = isFile ? pointedAt(pointer, 'gitdir:') : null;
  if (claims !== admin)
    return refuse(
      `its .git ${claims ? `points at ${claims}` : 'is not a file naming a git directory'}, not at its registration ${admin}`,
    );
  // Last, so each refusal above keeps its own reason: the registration must lead back to that file.
  const leads = backlinkTarget(admin, written);
  if (leads !== pointer)
    return refuse(
      `its registration's gitdir file holds ${JSON.stringify(written)}, which does not name its .git ${pointer}${leads ? `: it leads to ${leads}` : ''}`,
    );
  return { worktree, gitDir: admin, commonDir };
}

/**
 * The binding for a directory the driver is about to run git in: null for the main checkout, where
 * git runs as it always has, and the three paths for a lane. The paths come from the main checkout
 * alone: its common directory, and the one admin directory under it whose `gitdir` names the lane's
 * `.git`. Nothing in the lane is a source for them.
 *
 * Throws, before anything is run, for a directory that is neither: one no registration names, one
 * two name, one registered through a link, one whose admin directory is a link or whose `commondir`
 * leads to another repository, one whose own `.git` is not a file pointing at that admin directory,
 * or one whose registration does not lead the file system back to that `.git`. The lane's files are
 * read only to refuse it; a lane that disagrees with its registration has been replaced or
 * redirected, and what a seat then commits there is not in this repository.
 */
export function laneBinding(repoRoot: string, cwd: string): LaneBinding | null {
  const read = readLane(repoRoot, cwd);
  if (read && 'refused' in read) throw new Error(`will not run git in ${cwd}: ${read.refused}`);
  return read;
}

/**
 * Why the driver would not run git in a directory (`laneBinding`), or null when it would: the
 * directory is the main checkout, or a lane in agreement with its registration. For the rules that
 * decide whether a directory is a lane at all (reuse, cleanup): they ask this, read from the
 * registration and the directory's `.git` file, where they once ran git in the directory to hear its
 * own account. No git runs in the directory for the answer.
 */
export function laneRefusal(repoRoot: string, dir: string): string | null {
  const read = readLane(repoRoot, dir);
  return read && 'refused' in read ? read.refused : null;
}

/**
 * The environment for a driver git command whose working directory is `cwd`: undefined for the main
 * checkout (the process's own), and for a lane the process's own with `GIT_DIR`, `GIT_COMMON_DIR`,
 * and `GIT_WORK_TREE` bound from its registration (`laneBinding`), so git never reads the lane's
 * `.git` and takes its configuration, hooks, and objects from this repository. Throws where
 * `laneBinding` does.
 */
export function laneGitEnv(
  repoRoot: string,
  cwd: string,
): Record<string, string | undefined> | undefined {
  const binding = laneBinding(repoRoot, cwd);
  if (!binding) return undefined;
  return {
    ...process.env,
    GIT_DIR: binding.gitDir,
    GIT_COMMON_DIR: binding.commonDir,
    GIT_WORK_TREE: binding.worktree,
  };
}
