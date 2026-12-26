/**
 * Freshness: whether a base branch that has moved has moved into the work a proof covers.
 *
 * Covered paths are the import closure of the branch's own diff, not the edited files, plus the
 * global invalidators no import graph can reach. This implements the freshness rule written up in
 * the sibling prove-work-on-github skill's references/freshness-and-reproof.md.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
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
  const candidates = resolutionCandidates(ctx, fromFile, specifier);
  const variants = candidates
    .flatMap((candidate) => platformVariants(ctx, candidate))
    .filter((variant) => isFileIn(cwd, variant));
  const plain = candidates.find((candidate) => isFileIn(cwd, candidate));
  return plain === undefined ? variants : [...variants, plain];
}

/**
 * Whitespace and whole comments, from where the scan stands. It is matched alone and never as part
 * of a longer pattern: a pattern that goes on past it can give part of a comment back and read the
 * rest as code, so a parenthesis inside a comment would end a call. A line comment ends at any of
 * the four line terminators, not at a line feed alone, or it would take in the operand on the line
 * a carriage return starts.
 */
const GAP = /(?:\s+|\/\*[\s\S]*?\*\/|\/\/[^\n\r\u2028\u2029]*)*/y;

/** The index past any whitespace and whole comments at `from`. */
function pastGap(source: string, from: number): number {
  GAP.lastIndex = from;
  GAP.exec(source);
  return GAP.lastIndex;
}

/**
 * The word that loads a module: `import` or `require`. A longer identifier that begins or ends in
 * either word is not the loader, and neither is a property named `import`; `module.require` is, so
 * a dot may come before `require`. Three dots are a spread and not a property access, so `import`
 * straight after them is the loader (`{ ...import('./locales/' + name) }`). The word is a load call
 * when a parenthesis follows it, behind any whitespace and comments.
 */
const LOADER = /(?:(?:(?<![\w$.])|(?<=\.\.\.))import|(?<![\w$])require)(?![\w$])/g;

/**
 * What a call of `require` may put before its parenthesis: a non-null assertion or an optional
 * call (`require!('./shared')`, `require?.('./shared')`). `import` takes neither.
 */
const CALL_MARK = /!|\?\./y;

/**
 * One literal: a quoted string, or a template with no interpolation. Its text has to be its value,
 * so it holds no backslash, and a template holds no carriage return (which a template reads as a
 * line feed). A backslash can also hide the quote that ends the literal (`'./locales\')/' + name`),
 * so what holds one is not read as a literal at all and the operand is computed.
 */
const LITERAL = /'([^'\\\n]*)'|"([^"\\\n]*)"|`((?:[^`$\\\r]|\$(?!\{))*)`/y;

/** The word that opens a type assertion, which changes a literal's type and never its value. */
const ASSERTION = /(?:as|satisfies)(?![\w$])/y;

/**
 * A name in an asserted type (`string`, `const`, `Locales.Name`). `in` and `instanceof` are not
 * names: after a type they are operators, and what they produce is not the literal.
 */
const TYPE_NAME = /(?!(?:in|instanceof)(?![\w$]))[\w$.]+/y;

/** The index past `pattern` where it matches at `from`, or -1. */
function past(pattern: RegExp, source: string, from: number): number {
  pattern.lastIndex = from;
  return pattern.test(source) ? pattern.lastIndex : -1;
}

/**
 * What a load call's operand is, read from just past the call's parenthesis: the specifier where it
 * is one literal, 'none' where the call has no operand (how prose writes `import()`), and
 * 'computed' for anything else. One literal may sit in parentheses and may carry a type assertion
 * whose type is written in names (`('./locales/fr' as string)`): neither changes the value. A
 * literal that goes on (`'./locales/' + name`) is not one, and neither is a literal that holds a
 * backslash or an assertion to a type written any other way; those two cost a reproof and hide
 * nothing.
 */
function loadOperand(source: string, from: number): { specifier: string } | 'none' | 'computed' {
  let at = pastGap(source, from);
  if (source[at] === ')') return 'none';
  let open = 0;
  while (source[at] === '(') {
    open += 1;
    at = pastGap(source, at + 1);
  }
  LITERAL.lastIndex = at;
  const literal = LITERAL.exec(source);
  if (!literal) return 'computed';
  at = pastGap(source, LITERAL.lastIndex);
  for (;;) {
    let named = past(ASSERTION, source, at);
    if (named !== -1) {
      // The type: one name at the least, and each name after it (`as unknown as string`).
      named = past(TYPE_NAME, source, pastGap(source, named));
      if (named === -1) return 'computed';
      while (named !== -1) {
        at = pastGap(source, named);
        named = past(TYPE_NAME, source, at);
      }
    } else if (open > 0 && source[at] === ')') {
      open -= 1;
      at = pastGap(source, at + 1);
    } else {
      break;
    }
  }
  return open === 0 && (source[at] === ')' || source[at] === ',')
    ? { specifier: literal[1] ?? literal[2] ?? literal[3] ?? '' }
    : 'computed';
}

/**
 * The specifiers a source file imports, and whether it also loads a module by a computed operand,
 * which no specifier names. `import\s*\(` comes before `import` in the alternation, so dynamic
 * imports with a literal specifier are followed too. A call may put whitespace or a comment before
 * its parenthesis (`require ("./shared")`), and `require` a `!` or a `?.` as well. `require` with
 * type arguments counts as computed whatever its operand.
 *
 * A computed operand is anything but one literal: a concatenation, an interpolated template, a
 * variable, a call. Its target is unknown until the code runs, so the file is reported and the
 * caller fails closed. The scan reads text, not syntax: a comment or a string that spells such a
 * call counts as one, which costs a reproof where missing a real one would let a stale proof stand.
 */
function sourceLoads(cwd: string, file: string): { specifiers: string[]; computed: boolean } {
  const abs = join(cwd, file);
  if (!existsSync(abs)) return { specifiers: [], computed: false };
  const source = readFileSync(abs, 'utf8');
  const specifiers = [
    ...source.matchAll(/(?:from|import\s*\(|import|require\s*\()\s*['"]([^'"]+)['"]/g),
  ].map((match) => match[1]);
  let computed = false;
  for (const loader of source.matchAll(LOADER)) {
    let parenthesis = pastGap(source, loader.index + loader[0].length);
    if (loader[0] === 'require') {
      for (;;) {
        const mark = past(CALL_MARK, source, parenthesis);
        if (mark === -1) break;
        parenthesis = pastGap(source, mark);
      }
      // Type arguments: the operand lies past a type the scan does not read.
      if (source[parenthesis] === '<') computed = true;
    }
    if (source[parenthesis] !== '(') continue;
    const operand = loadOperand(source, parenthesis + 1);
    if (operand === 'computed') computed = true;
    // A literal the pattern above misses: a template, or a string behind a comment or a parenthesis.
    else if (operand !== 'none') specifiers.push(operand.specifier);
  }
  return { specifiers, computed };
}

/**
 * What the forward walk reached, and the files it reached that load a module by a computed operand.
 * Each of those can load a file the walk never saw, so `files` is everything the entries reach only
 * while `unresolved` is empty.
 */
export type ImportWalk = { files: Set<string>; unresolved: string[] };

/**
 * Follows imports from the given files, transitively. A computed load in a file the walk never
 * reaches is not reported: only what the entries can run matters to their proof.
 */
export function walkImports(
  ctx: Pick<Context, 'project'>,
  cwd: string,
  entries: string[],
): ImportWalk {
  const seen = new Set<string>();
  const unresolved: string[] = [];
  const queue = [...entries];

  while (queue.length > 0 && seen.size <= CLOSURE_CAP) {
    const file = queue.pop();
    if (!file || seen.has(file)) continue;
    seen.add(file);
    if (!ctx.project.sourceExtensions.some((ext) => file.endsWith(ext))) continue;

    const { specifiers, computed } = sourceLoads(cwd, file);
    if (computed) unresolved.push(file);
    for (const specifier of specifiers) {
      for (const resolved of resolveSpecifierOnEveryPlatform(ctx, cwd, file, specifier)) {
        if (!seen.has(resolved)) queue.push(resolved);
      }
    }
  }
  return { files: seen, unresolved };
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
  return walkImports(ctx, cwd, entries).files;
}

/**
 * Why a walk cannot say what the base's movement reached, or null when it can: it stopped at the
 * cap, or a file it reached loads a module by a computed operand. Either way a caller treats every
 * incoming file as reached; the conservative answer is the cheap one.
 */
function coverageGap(walk: ImportWalk): string | null {
  if (walk.files.size > CLOSURE_CAP) return `more than ${CLOSURE_CAP} modules`;
  if (walk.unresolved.length === 0) return null;
  const named = walk.unresolved.slice(0, 3).join(', ');
  const more = walk.unresolved.length > 3 ? `, and ${walk.unresolved.length - 3} more` : '';
  return `a computed import() or require() in ${named}${more}`;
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
    for (const specifier of sourceLoads(cwd, file).specifiers) {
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
 * bump, which code can read and which no adopter declared as noise. A closure the walk could not
 * complete keeps the catch-up whatever moved: a computed load could read any of it.
 */
export function behindBeyondNoise(ctx: Context, cwd: string, baseSha: string): string[] {
  const behind = behindBase(ctx, cwd, baseSha);
  const releaseArtifacts: readonly string[] = ctx.project.releaseArtifacts ?? [];
  if (behind.length === 0 || releaseArtifacts.length === 0) return behind;
  const artifact = (file: string) => releaseArtifacts.some((pattern) => matchesPath(file, pattern));
  if (!behind.some(artifact)) return behind;
  const mine = diffPaths(ctx, cwd, [`${baseSha}...HEAD`]);
  const walk = walkImports(ctx, cwd, mine);
  const gap = coverageGap(walk);
  if (gap !== null) {
    ctx.log(`import closure incomplete (${gap}); keeping the catch-up`);
    return behind;
  }
  const closure = walk.files;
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
 * The closure is read from the working tree as it stands, so a caller that merges the base in asks
 * again afterwards: the merged tree can resolve an import the change did not edit to a file the base
 * added (`./config` reaching a new `src/config.ts` ahead of `src/config/index.ts`), which no closure
 * of the tree before the merge contains.
 *
 * A closure the walk could not complete (past the cap, or holding a computed `import()` or
 * `require()` whose target only the running code knows) answers with every incoming file: the proof
 * may depend on any of them, and nothing here can say it does not.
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
  const walk = walkImports(ctx, cwd, mine);
  const gap = coverageGap(walk);
  if (gap !== null) {
    ctx.log(`import closure incomplete (${gap}); every base change counts as inside it`);
    return changed;
  }

  return changed.filter((file) => walk.files.has(file));
}
