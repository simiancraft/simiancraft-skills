/**
 * Freshness: whether a base branch that has moved has moved into the work a proof covers.
 *
 * Covered paths are the import closure of the branch's own diff, not the edited files, plus the
 * global invalidators no import graph can reach. A source file the base changed that imports the
 * branch's own diff, a reverse consumer, is stale movement too. This implements the freshness rule written up in
 * the sibling prove-work-on-github skill's references/freshness-and-reproof.md.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, isAbsolute, join } from 'node:path';
import type { Context } from './context.ts';
import { sh, shUntrimmed } from './shell.ts';

/**
 * Path patterns for `alwaysInvalidates` and `touchPaths`: a pattern that starts with '.' and
 * carries no '/' matches as a filename suffix ('.schema.ts' catches every file so named
 * wherever it lives); anything else matches as a prefix from the repository root, so
 * '.github/workflows/' stays a prefix.
 */
export function matchesPath(file: string, pattern: string): boolean {
  return pattern.startsWith('.') && !pattern.includes('/')
    ? file.endsWith(pattern)
    : file.startsWith(pattern);
}

/** Beyond this the closure is not worth computing; treat the proof as stale and re-review. */
export const MAX_BASE_REFRESHES = 2;

export const CLOSURE_CAP = 3000;

/**
 * The TypeScript sources an emitted-extension specifier names. Under NodeNext (and Bundler)
 * resolution, source imports a sibling by the extension tsc will emit, so `./web.js` means
 * `./web.ts` or `./web.tsx` on disk.
 */
const TYPESCRIPT_TWINS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['.js', ['.ts', '.tsx']],
  ['.jsx', ['.tsx']],
  ['.mjs', ['.mts']],
  ['.cjs', ['.cts']],
];

/**
 * The repository-relative paths an import specifier can name, in the order resolution tries them;
 * empty for a bare package, which leaves the tree.
 */
function resolutionCandidates(
  ctx: Pick<Context, 'project'>,
  fromFile: string,
  specifier: string,
): string[] {
  let base: string | undefined;
  // Longest prefix wins, so a project declaring both `~/` and `~/components/` resolves the more
  // specific one rather than whichever happens to be listed first.
  for (const alias of [...ctx.project.pathAliases].sort(
    (a, b) => b.prefix.length - a.prefix.length,
  )) {
    if (specifier.startsWith(alias.prefix)) {
      base = join(alias.dir, specifier.slice(alias.prefix.length));
      break;
    }
  }
  if (base === undefined && specifier.startsWith('.')) base = join(dirname(fromFile), specifier);
  if (base === undefined) return []; // a bare package; dependency changes are caught by the lockfile above

  const stem = base;
  const twins = TYPESCRIPT_TWINS.flatMap(([emitted, sources]) =>
    stem.endsWith(emitted)
      ? sources.map((source) => `${stem.slice(0, -emitted.length)}${source}`)
      : [],
  );
  return [
    stem,
    ...ctx.project.sourceExtensions.map((ext) => `${stem}${ext}`),
    ...ctx.project.sourceExtensions.map((ext) => join(stem, `index${ext}`)),
    ...twins,
  ];
}

const isFileIn = (cwd: string, file: string): boolean => {
  const abs = join(cwd, file);
  return existsSync(abs) && statSync(abs).isFile();
};

/**
 * The platform variants of a resolution candidate: each `platformExtensions` entry set before the
 * candidate's own extension (`uri.ts` to `uri.web.ts`, `uri.ios.ts`). A bundler that resolves by
 * platform tries these ahead of the plain file, so one specifier names a different file on each
 * platform. Empty where the project declares no platforms or the candidate carries no extension.
 */
function platformVariants(ctx: Pick<Context, 'project'>, candidate: string): string[] {
  const platforms: readonly string[] = ctx.project.platformExtensions ?? [];
  const extension = extname(candidate);
  if (platforms.length === 0 || extension === '') return [];
  const stem = candidate.slice(0, -extension.length);
  return platforms.map((platform) => `${stem}${platform}${extension}`);
}

/** Resolves an import specifier to a repository-relative file, or null when it leaves the tree. */
export function resolveSpecifier(
  ctx: Pick<Context, 'project'>,
  cwd: string,
  fromFile: string,
  specifier: string,
): string | null {
  return (
    resolutionCandidates(ctx, fromFile, specifier).find((candidate) => isFileIn(cwd, candidate)) ??
    null
  );
}

/**
 * Every repository-relative file an import specifier can reach on some platform: each platform
 * variant on disk of any candidate, then the file `resolveSpecifier` finds. Where no plain file
 * exists (`button.ios.tsx` beside `button.android.tsx`), the variants are all the import reaches.
 * Variants of every candidate count, not only of those tried before the plain file: bundlers
 * disagree on whether a platform's extensions are all tried first (`uri.web.tsx` ahead of
 * `uri.ts`), and a variant too many costs a reproof where one too few lets a stale proof stand.
 */
export function resolveSpecifierOnEveryPlatform(
  ctx: Pick<Context, 'project'>,
  cwd: string,
  fromFile: string,
  specifier: string,
): string[] {
  return resolveOnEveryPlatform(ctx, (file) => isFileIn(cwd, file), fromFile, specifier);
}

/** `resolveSpecifierOnEveryPlatform` over any set of files: `holds` says whether a path is one. */
function resolveOnEveryPlatform(
  ctx: Pick<Context, 'project'>,
  holds: (file: string) => boolean,
  fromFile: string,
  specifier: string,
): string[] {
  const candidates = resolutionCandidates(ctx, fromFile, specifier);
  const variants = candidates
    .flatMap((candidate) => platformVariants(ctx, candidate))
    .filter(holds);
  const plain = candidates.find(holds);
  return plain === undefined ? variants : [...variants, plain];
}

/**
 * The specifiers a source text imports. `import\s*\(` comes before `import` in the alternation, so
 * dynamic imports with a literal specifier are followed too; string-built paths remain invisible,
 * as documented. A call may put whitespace before its parenthesis (`require ("./shared")`).
 */
function specifiersIn(source: string): string[] {
  return [...source.matchAll(/(?:from|import\s*\(|import|require\s*\()\s*['"]([^'"]+)['"]/g)].map(
    (match) => match[1],
  );
}

/** The specifiers a file in the working tree imports; none where the file is not there. */
function importSpecifiers(cwd: string, file: string): string[] {
  const abs = join(cwd, file);
  if (!existsSync(abs)) return [];
  return specifiersIn(readFileSync(abs, 'utf8'));
}

/**
 * Every module the given files reach by following imports, transitively, plus the files themselves.
 *
 * This is what an artifact actually covers. A check-command receipt or a rendered frame depends on the
 * whole graph beneath the component, not on the handful of files the diff happens to edit. An import
 * is followed to every platform variant of its target, since a proof captured on one platform
 * exercised that platform's file and the closure cannot tell which platform that was.
 */
export function importClosure(
  ctx: Pick<Context, 'project'>,
  cwd: string,
  entries: string[],
): Set<string> {
  const seen = new Set<string>();
  const queue = [...entries];

  while (queue.length > 0 && seen.size <= CLOSURE_CAP) {
    const file = queue.pop();
    if (!file || seen.has(file)) continue;
    seen.add(file);
    if (!ctx.project.sourceExtensions.some((ext) => file.endsWith(ext))) continue;

    for (const specifier of importSpecifiers(cwd, file)) {
      for (const resolved of resolveSpecifierOnEveryPlatform(ctx, cwd, file, specifier)) {
        if (!seen.has(resolved)) queue.push(resolved);
      }
    }
  }
  return seen;
}

/**
 * The files among `arrivals`, absent from this tree, that an import in `closure` would resolve to
 * once they arrive: a candidate the resolver tries before the file the import reaches today, a
 * platform variant of any candidate, or any candidate of an import that reaches nothing today. A
 * file the base adds can take over an import the change never edited (`./config` reaching a new
 * `config.ts` ahead of `config/index.ts`), and no closure of the tree before the merge contains it.
 */
function shadowingArrivals(
  ctx: Pick<Context, 'project'>,
  cwd: string,
  closure: Set<string>,
  arrivals: string[],
): string[] {
  const pending = new Set(arrivals.filter((file) => !closure.has(file)));
  if (pending.size === 0) return [];
  const found = new Set<string>();
  for (const file of closure) {
    if (!ctx.project.sourceExtensions.some((ext) => file.endsWith(ext))) continue;
    for (const specifier of importSpecifiers(cwd, file)) {
      const candidates = resolutionCandidates(ctx, file, specifier);
      for (const candidate of candidates) {
        for (const variant of platformVariants(ctx, candidate)) {
          if (pending.has(variant)) found.add(variant);
        }
      }
      for (const candidate of candidates) {
        if (isFileIn(cwd, candidate)) break; // what the import reaches today; later candidates never win
        if (pending.has(candidate)) found.add(candidate);
      }
    }
  }
  return [...found];
}

/** A repository's package.json at `rev`, parsed; null where it is absent or is not a JSON object. */
function manifestAt(ctx: Context, cwd: string, rev: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(sh(ctx, ['git', 'show', `${rev}:package.json`], cwd, 1));
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * A semantic version as a manifest writes it: major.minor.patch, with an optional pre-release and
 * build. A numeric pre-release identifier carries no leading zero (SemVer 2.0.0, rule 9); build
 * metadata may.
 */
const PRERELEASE_ID = '(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)';
const SEMVER = new RegExp(
  `^(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)(?:-${PRERELEASE_ID}(?:\\.${PRERELEASE_ID})*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$`,
);
const isVersion = (value: unknown): boolean => typeof value === 'string' && SEMVER.test(value);

/**
 * Whether the base's package.json movement since `sinceSha` is nothing but a version bump.
 * Release automation that bumps the version on every landing produces noise that must not read as
 * a dependency change, which genuinely invalidates any proof in flight. The two manifests are
 * compared parsed, with only the top-level version set aside: a line diff cannot tell a version bump
 * from a change to another field written on the version's line. Both sides must carry a version: a
 * manifest that loses its version, or takes one that is not a version, is not bumped.
 */
export function isVersionOnlyPackageJsonBump(
  ctx: Context,
  cwd: string,
  sinceSha: string,
  baseSha?: string,
): boolean {
  const target = baseSha ?? `${ctx.project.remote}/${ctx.project.baseBranch}`;
  let since: string;
  try {
    since = sh(ctx, ['git', 'merge-base', sinceSha, target], cwd, 1);
  } catch {
    return false;
  }
  const before = manifestAt(ctx, cwd, since);
  const after = manifestAt(ctx, cwd, target);
  if (
    !before ||
    !after ||
    !isVersion(before.version) ||
    !isVersion(after.version) ||
    before.version === after.version
  )
    return false;
  const { version: _before, ...restBefore } = before;
  const { version: _after, ...restAfter } = after;
  return JSON.stringify(restBefore) === JSON.stringify(restAfter);
}

/**
 * The paths a `git diff --name-only` names, read NUL-delimited. The default listing quotes a path
 * with bytes outside ASCII (`"src/caf\303\251.ts"`), which then matches no file on disk and no
 * entry in a closure. The output is split untrimmed, since a name may begin with a space.
 */
function diffPaths(ctx: Context, cwd: string, args: string[]): string[] {
  return shUntrimmed(ctx, ['git', 'diff', '--name-only', '-z', ...args], cwd)
    .split('\0')
    .filter(Boolean);
}

/** The mode git records for a symbolic link, whose blob is the destination the link names. */
const LINK_MODE = '120000';

/** The links a path may run through before it is no file, as the kernel counts them. */
const MAX_LINK_HOPS = 40;

/**
 * How the base changed a path: its status letter (`A` added, `D` deleted, anything else present on
 * both sides) and its mode before and after.
 */
type BaseChange = { status: string; modes: readonly [string, string] };

/**
 * How the base changed each path in `range`, read NUL-delimited and without rename detection, as
 * `staleAgainstBase` lists them.
 */
function baseChanges(ctx: Context, cwd: string, range: string): Map<string, BaseChange> {
  const raw = shUntrimmed(ctx, ['git', 'diff', '--raw', '-z', '--no-renames', range], cwd);
  const fields = raw.split('\0');
  const changes = new Map<string, BaseChange>();
  for (let at = 0; at + 1 < fields.length; at += 2) {
    // `:100644 120000 <object> <object> T`, then the path in a field of its own.
    const [before, after, , , status] = fields[at].slice(1).split(' ');
    changes.set(fields[at + 1], { status, modes: [before, after] });
  }
  return changes;
}

/**
 * The files HEAD tracks, each with its mode, read NUL-delimited: blobs only, so a submodule is no
 * file to import.
 */
function trackedFiles(ctx: Context, cwd: string): Map<string, string> {
  const tracked = new Map<string, string>();
  for (const entry of shUntrimmed(ctx, ['git', 'ls-tree', '-r', '-z', 'HEAD'], cwd).split('\0')) {
    const tab = entry.indexOf('\t');
    const [mode, type] = entry.slice(0, Math.max(tab, 0)).split(' ');
    if (type === 'blob') tracked.set(entry.slice(tab + 1), mode);
  }
  return tracked;
}

/** Where a path leads through the links of one snapshot. */
type Way = {
  /** Each link passed, by where it really is, in the order met. */
  links: string[];
  /**
   * The path with every link on its way followed; null where the links outnumber those one path
   * may run through.
   */
  end: string | null;
};

/**
 * The lane's tree with every file the base changed as it stood at one end of that change: which
 * files are there, what each imports, and where a link git tracks leads.
 */
type Snapshot = {
  /** Whether a path, followed through every link on its way, ends at a file. */
  holds: (file: string) => boolean;
  specifiers: (file: string) => string[];
  /**
   * The path as a file system walks it, one name at a time: a link is replaced by the destination
   * it names before the next name is read, so a `..` climbs out of the directory a link led into
   * and not out of the one the link sits in. Throws where that cannot be done among the
   * snapshot's files.
   */
  follow: (file: string) => Way;
};

/**
 * The files among `seeds` that reach a module the lane changed by following imports through one
 * snapshot, transitively. A path is the lane's where the lane changed it, or changed a path above
 * it: one the lane's diff names is no directory, so a path beneath it ran through a link, or into
 * a submodule, that the lane changed. Such a path ends the walk.
 *
 * A module the lane deleted or moved away is in no tree for the resolver to find, and an import of
 * it is the edge that matters most, so a candidate counts as reached where its way through the
 * snapshot's links meets a path of the lane's, whether or not a file is left at the end of it:
 * the candidate itself, the destination of a link the lane left standing, or a path beneath a
 * link the lane deleted. It counts only where the import would have found it: a candidate the
 * resolver tries before the file the import reaches, or a platform variant of any candidate, as
 * `shadowingArrivals` counts them. One tried after that file never won the import.
 *
 * A path that runs through a link is followed to where its links end, and what the file there
 * imports resolves from where it really is. That file is read as source where its own name has a
 * source ending or the name the import used has one: `alias.ts`, a link to `template`, is source
 * to the import that names it. Null past `CLOSURE_CAP` files.
 */
function reachingLaneChange(
  ctx: Context,
  snapshot: Snapshot,
  seeds: string[],
  laneChanged: Set<string>,
): Set<string> | null {
  const isSource = (file: string) => ctx.project.sourceExtensions.some((ext) => file.endsWith(ext));
  /** Whether the lane changed the path, or a path above it. */
  const isLanes = (file: string): boolean => {
    for (let slash = file.indexOf('/'); slash >= 0; slash = file.indexOf('/', slash + 1)) {
      if (laneChanged.has(file.slice(0, slash))) return true;
    }
    return laneChanged.has(file);
  };
  /** The paths of the lane's on a candidate's way through the snapshot's links. */
  const meets = (candidate: string): string[] => {
    const { links, end } = snapshot.follow(candidate);
    return (end === null ? links : [...links, end]).filter(isLanes);
  };
  const reached = (file: string, specifier: string): string[] => {
    const candidates = resolutionCandidates(ctx, file, specifier);
    const found = candidates.findIndex(snapshot.holds);
    return [
      ...resolveOnEveryPlatform(ctx, snapshot.holds, file, specifier),
      ...candidates.flatMap((candidate) => platformVariants(ctx, candidate)).flatMap(meets),
      ...(found < 0 ? candidates : candidates.slice(0, found)).flatMap(meets),
    ];
  };
  const imported = (file: string): string[] =>
    snapshot.specifiers(file).flatMap((specifier) => reached(file, specifier));
  const beyond = (file: string): string[] => {
    const lanes = meets(file);
    if (lanes.length > 0) return lanes;
    const { end } = snapshot.follow(file);
    if (end === file) return isSource(file) ? imported(file) : [];
    if (end === null) return [];
    // Through a link: the end's own name says whether it is source, and so does the name used.
    return isSource(file) && !isSource(end) ? imported(end) : [end];
  };

  /**
   * Each file walked, with the files its imports reach; a path of the lane's ends its path. A seed
   * that is no file here is still walked where its way meets the lane's change: a link the base
   * points at a module the lane deleted.
   */
  const reaches = new Map<string, string[]>();
  const queue = seeds.filter((seed) => snapshot.holds(seed) || meets(seed).length > 0);
  while (queue.length > 0) {
    const file = queue.pop();
    if (!file || reaches.has(file)) continue;
    const found = isLanes(file) ? [] : beyond(file);
    reaches.set(file, found);
    if (reaches.size > CLOSURE_CAP) return null;
    for (const next of found) if (!reaches.has(next)) queue.push(next);
  }

  // Back from the lane's paths along the edges walked, to every file that reaches one.
  const consumersOf = new Map<string, string[]>();
  for (const [file, found] of reaches) {
    for (const next of found) {
      const known = consumersOf.get(next);
      if (known) known.push(file);
      else consumersOf.set(next, [file]);
    }
  }
  const reaching = new Set<string>();
  const frontier = [...reaches.keys()].filter(isLanes);
  while (frontier.length > 0) {
    const file = frontier.pop();
    if (!file || reaching.has(file)) continue;
    reaching.add(file);
    frontier.push(...(consumersOf.get(file) ?? []));
  }
  return reaching;
}

/**
 * The reverse consumers among `incoming`: the source files the base changed that reach a module
 * the lane changed by following imports, transitively. The proof exercised the lane's module under
 * the consumer as it stood; the base's consumer and the lane's module have never been checked
 * together, and `importClosure` of the change runs the other way and never holds the consumer.
 *
 * The base's change has two ends, the merge base with `sinceSha` and `target`, and each is walked
 * as a snapshot of its own, whichever tree `cwd` holds: a file the base changed is read from git at
 * that end, and is there or not as the base had it then, so a specifier resolves to a file the base
 * added before the merge and to one it deleted after. A consumer is one that reaches the change in
 * either snapshot. The two are never mixed: an import one file lost and an import another gained
 * make no path that either tree ever held.
 *
 * Every other file is the same in both snapshots: the working tree's, or HEAD's where a file HEAD
 * tracks is missing from disk.
 *
 * A link git tracks holds no source: its blob is the destination it names. Each snapshot follows
 * one to that destination among its own files, whether the link stands for a file or for a
 * directory on the way to one, so a link the base added leads somewhere before the merge and one
 * it deleted still does after. Which paths are links, and where each leads, is read from git: the
 * base's end for one the base changed, HEAD for any other. A path is followed one name at a time,
 * as a file system does it, so a `..` in a link's destination climbs out of wherever the names
 * before it led (`bridge/../x` leaves the directory `bridge` is a link to). A link that ends at no
 * file is no file.
 *
 * Null when a walk could not finish, which the caller reads as stale: more than `CLOSURE_CAP`
 * files in one snapshot, a read that failed, a link that leaves the repository, or a link whose
 * destination asks for a directory (a `..`, a `.`, a closing slash) where the snapshot's tracked
 * files have none. No snapshot can follow those.
 */
function reverseConsumers(
  ctx: Context,
  cwd: string,
  sinceSha: string,
  target: string,
  incoming: string[],
  laneChanged: Set<string>,
): Set<string> | null {
  const isSource = (file: string) => ctx.project.sourceExtensions.some((ext) => file.endsWith(ext));
  const seeds = incoming.filter(isSource);
  if (seeds.length === 0 || laneChanged.size === 0) return new Set();
  if (seeds.length > CLOSURE_CAP) return null;

  try {
    const prior = sh(ctx, ['git', 'merge-base', sinceSha, target], cwd);
    const changes = baseChanges(ctx, cwd, `${sinceSha}...${target}`);
    const tracked = trackedFiles(ctx, cwd);
    const show = (rev: string, file: string) =>
      shUntrimmed(ctx, ['git', 'show', `${rev}:${file}`], cwd);
    const at = (rev: string, file: string) => specifiersIn(show(rev, file));
    const untouched = new Map<string, string[]>();
    const untouchedSpecifiers = (file: string): string[] => {
      const known = untouched.get(file);
      if (known) return known;
      const read = isFileIn(cwd, file) ? importSpecifiers(cwd, file) : at('HEAD', file);
      untouched.set(file, read);
      return read;
    };
    const untouchedLinks = [...tracked.keys()].filter(
      (file) => tracked.get(file) === LINK_MODE && !changes.has(file),
    );
    /**
     * The snapshot at `rev`, the end of the base's change numbered `end`: a file the base changed
     * with status `absent` is not there, and one whose mode at that end is a link's is a link.
     */
    const snapshotAt = (rev: string, end: 0 | 1, absent: 'A' | 'D'): Snapshot => {
      const links = new Set(untouchedLinks);
      for (const [file, change] of changes) if (change.modes[end] === LINK_MODE) links.add(file);
      const destinations = new Map<string, string>();
      const destination = (link: string): string => {
        const known = destinations.get(link);
        if (known !== undefined) return known;
        const read = show(changes.has(link) ? rev : 'HEAD', link);
        destinations.set(link, read);
        return read;
      };
      /** Every directory this end's tracked files stand beneath, gathered on first use. */
      let above: Set<string> | undefined;
      const isDirectory = (dir: string): boolean => {
        if (dir === '') return true; // the root of the repository
        if (above === undefined) {
          const dirs = new Set<string>();
          const add = (file: string) => {
            for (
              let slash = file.lastIndexOf('/');
              slash > 0 && !dirs.has(file.slice(0, slash));
              slash = file.lastIndexOf('/', slash - 1)
            )
              dirs.add(file.slice(0, slash));
          };
          for (const file of tracked.keys()) if (!changes.has(file)) add(file);
          for (const [file, change] of changes) if (change.status !== absent) add(file);
          above = dirs;
        }
        return above.has(dir);
      };
      /** Whether a link is on the way to a path as written; the first one met always is. */
      const meetsLink = (file: string): boolean => {
        if (links.size === 0) return false;
        for (let slash = file.indexOf('/'); slash >= 0; slash = file.indexOf('/', slash + 1)) {
          if (links.has(file.slice(0, slash))) return true;
        }
        return links.has(file);
      };
      const follow = (file: string): Way => {
        if (!meetsLink(file)) return { links: [], end: file };
        const passed: string[] = [];
        /** The names of the path so far, none of them a link. */
        const real: string[] = [];
        const pending = file.split('/').reverse();
        for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
          if (name === '' || name === '.' || name === '..') {
            // Each asks for a directory where it stands. One this end's tracked files do not stand
            // beneath may be on disk or may be nowhere, and the snapshot cannot say which.
            if (!isDirectory(real.join('/')))
              throw new Error(`no tracked directory at ${real.join('/')} on the way to ${file}`);
            if (name === '..' && real.pop() === undefined)
              throw new Error(`a link on the way to ${file} leaves the repository`);
            continue;
          }
          real.push(name);
          const link = real.join('/');
          if (!links.has(link)) continue;
          passed.push(link);
          if (passed.length > MAX_LINK_HOPS) return { links: passed, end: null };
          const text = destination(link);
          if (isAbsolute(text)) throw new Error(`the link ${link} leaves the repository`);
          // The link's names come next, read from the directory the link is in.
          real.pop();
          pending.push(...text.split('/').reverse());
        }
        return { links: passed, end: real.join('/') };
      };
      const isFile = (file: string): boolean => {
        const change = changes.get(file);
        return change === undefined
          ? tracked.has(file) || isFileIn(cwd, file)
          : change.status !== absent;
      };
      return {
        holds: (file) => {
          const { end } = follow(file);
          return end !== null && isFile(end);
        },
        specifiers: (file) => (changes.has(file) ? at(rev, file) : untouchedSpecifiers(file)),
        follow,
      };
    };

    const consumers = new Set<string>();
    for (const snapshot of [snapshotAt(prior, 0, 'A'), snapshotAt(target, 1, 'D')]) {
      const reaching = reachingLaneChange(ctx, snapshot, seeds, laneChanged);
      if (reaching === null) return null;
      for (const seed of seeds) if (reaching.has(seed)) consumers.add(seed);
    }
    return consumers;
  } catch {
    return null;
  }
}

/**
 * Every file the base has changed that this lane does not yet contain, release noise included.
 * Empty means the lane holds the current base. This is the "is it behind at all" question, which
 * decides whether a lane catches up; `staleAgainstBase` is the narrower question of whether that
 * movement reached what a proof or an approval covers, which decides what the catch-up costs.
 */
/**
 * Fetches the base once and answers with the commit it is at. A catch-up judges, compares, and
 * merges against this one commit: a base that moves again between those steps must not let the
 * overlap be computed against one tip and the merge bring in another.
 */
export function fetchBase(ctx: Context, cwd: string): string {
  sh(ctx, ['git', 'fetch', ctx.project.remote, ctx.project.baseBranch], cwd);
  return sh(ctx, ['git', 'rev-parse', `${ctx.project.remote}/${ctx.project.baseBranch}`], cwd);
}

export function behindBase(ctx: Context, cwd: string, baseSha?: string): string[] {
  const target = baseSha ?? fetchBase(ctx, cwd);
  if (sh(ctx, ['git', 'rev-list', '--count', `HEAD..${target}`], cwd) === '0') return [];
  // Both sides of a move, as staleAgainstBase lists them: a module renamed into a release artifact
  // path would otherwise be named only by its destination, which behindBeyondNoise drops as noise.
  const files = diffPaths(ctx, cwd, ['--no-renames', `HEAD...${target}`]);
  // A base that moved by commits which change no file against this lane (a revert pair, say) is
  // still movement the lane lacks; name the commit so the caller's list is never empty when behind.
  return files.length > 0 ? files : [target.slice(0, 10)];
}

/**
 * What a landing has to catch up on: `behindBase` less the files `releaseArtifacts` names, which the
 * adopter declares the release machinery alone writes. A base that moved only there needs no
 * catch-up before the merge: the merge brings them in, and catching up would only push a head whose
 * CI starts over. Three cases keep the catch-up: a release file this work's import closure reaches
 * (the change reads it, so it must be checked with the new contents), a release file the base adds
 * that an import in that closure would resolve to after the merge, and a version-only package.json
 * bump, which code can read and which no adopter declared as noise.
 */
export function behindBeyondNoise(ctx: Context, cwd: string, baseSha: string): string[] {
  const behind = behindBase(ctx, cwd, baseSha);
  const releaseArtifacts: readonly string[] = ctx.project.releaseArtifacts ?? [];
  if (behind.length === 0 || releaseArtifacts.length === 0) return behind;
  const artifact = (file: string) => releaseArtifacts.some((pattern) => matchesPath(file, pattern));
  if (!behind.some(artifact)) return behind;
  const mine = diffPaths(ctx, cwd, [`${baseSha}...HEAD`]);
  const closure = importClosure(ctx, cwd, mine);
  if (closure.size > CLOSURE_CAP) return behind;
  // The closure is this tree's; an artifact the base adds can take over one of its imports once
  // merged, and skipping the catch-up would skip the merged-tree check that would see it.
  const shadowing = new Set(shadowingArrivals(ctx, cwd, closure, behind.filter(artifact)));
  return behind.filter((file) => !artifact(file) || closure.has(file) || shadowing.has(file));
}

/**
 * What the base has changed since `sinceSha` that this branch's proof actually depends on.
 *
 * Being behind the base is not by itself stale proof. Decay is a function of distance from the base
 * AND of how much of the incoming change intersects the paths the proof covers. Covered paths are
 * the import closure, not the edited files: a base change to a shared chassis module, a generated
 * type, or a lockfile invalidates a receipt while touching nothing the diff touched, and comparing
 * filenames alone would call that fresh and merge it.
 *
 * The other direction counts as well: a source file the base changed that reaches a file of this
 * branch's diff through its imports (`reverseConsumers`). Release noise is not asked that question:
 * the work does not read a file that reads the work.
 *
 * The closure is read from the working tree as it stands, so a caller that merges the base in asks
 * again afterwards: the merged tree can resolve an import the change did not edit to a file the base
 * added (`./config` reaching a new `src/config.ts` ahead of `src/config/index.ts`), which no closure
 * of the tree before the merge contains.
 */
export function staleAgainstBase(
  ctx: Context,
  cwd: string,
  sinceSha: string,
  baseSha?: string,
): string[] {
  // The pinned commit when the caller fetched already; otherwise fetch here and pin for this call.
  const target = baseSha ?? fetchBase(ctx, cwd);
  const alwaysInvalidates: readonly string[] = ctx.project.alwaysInvalidates;
  const releaseArtifacts: readonly string[] = ctx.project.releaseArtifacts ?? [];

  // Release machinery rewrites its artifacts on every landing; a queue where each merge
  // invalidates every approval behind it re-reviews the same code for noise. Filter that
  // movement out before anything judges freshness. The branch merges without catching up on
  // these files: it does not touch them, so git merges them cleanly, and if a branch ever does
  // touch one, the merge conflicts and fails closed rather than landing anything unreviewed.
  const machineNoise = (file: string) =>
    releaseArtifacts.some((pattern) => matchesPath(file, pattern)) ||
    (file === 'package.json' && isVersionOnlyPackageJsonBump(ctx, cwd, sinceSha, target));

  // Without rename detection a move reports both paths: a file this change imports, renamed away by
  // the base, is gone from the closure's tree, and only its old path says the base reached it.
  const changed = diffPaths(ctx, cwd, ['--no-renames', `${sinceSha}...${target}`]);
  if (changed.length === 0) return [];
  const incoming = changed.filter((file) => !machineNoise(file));

  const global = incoming.filter((file) =>
    alwaysInvalidates.some((pattern) => matchesPath(file, pattern)),
  );
  if (global.length > 0) return global;

  // Noise is noise only to work that does not read it. A release file the change imports carries new
  // contents into what the proof exercised, so the closure judges it like any other file, as
  // behindBeyondNoise keeps it for a landing.
  const mine = diffPaths(ctx, cwd, [`${target}...HEAD`]);
  const closure = importClosure(ctx, cwd, mine);
  if (closure.size > CLOSURE_CAP) return changed;

  // The closure runs outward from the change, so it never holds a file that imports the change. A
  // lane that deletes or moves a module still changed it, so both paths of a move are listed.
  const laneChanged = new Set(diffPaths(ctx, cwd, ['--no-renames', `${target}...HEAD`]));
  const consumers = reverseConsumers(ctx, cwd, sinceSha, target, incoming, laneChanged);
  if (consumers === null) return changed;

  return changed.filter((file) => closure.has(file) || consumers.has(file));
}
