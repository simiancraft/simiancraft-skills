/**
 * What a repository declares about itself, and how that declaration is found and validated.
 *
 * The pipeline ships with the skill, outside any target repository, so the invoking directory is
 * the only signal for which repository it serves, and that repository must declare itself before
 * anything runs.
 */

import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DEFAULT_ROSTER, DEFAULT_SEAT, type RosterEntry } from './roster.ts';
import { undiscoveredTablesFault } from './staleness.ts';

/** How a repository's source declares its database tables; see `ProjectConfig.sharedTables`. */
export type SharedTables = {
  /** The files that declare tables. Same pattern rules as alwaysInvalidates. */
  declaredIn: string[];
  /**
   * Regular expression source that matches one table declaration, with two named groups: `symbol`,
   * the token code names the table by, and `name`, the name SQL text names it by. Matched over each
   * declaration file's whole text, as often as it occurs, with `^` and `$` at line ends.
   */
  declaration: string;
};

/** Everything true of a repository rather than of the pipeline. Lives in the repository, never here. */
export type ProjectConfig = {
  /** Shown in the banner and nowhere else. */
  name: string;
  /** `owner/repo`, used to build the SHA-pinned evidence links the prompts hand to reviewers. */
  repo: string;
  /** The git remote. Not every checkout calls it `origin`, and `repo` must name what it points at. */
  remote: string;
  /** Branch every fix is cut from and merged back into. */
  baseBranch: string;
  /** Long-lived branch that holds proof artifacts. Shared by every agent, append only. */
  evidenceBranch: string;
  /** Run before every commit, and again before pushing. The gate the worker must pass locally. */
  checkCommand: string;
  /** Frozen-lockfile install. A fresh worktree has no `node_modules`. */
  installCommand: string;
  /** Files that state the conventions a prescribed remedy has to be read against. */
  conventionDocs: string[];
  /** Where the point scale is written down, quoted to the appraiser. */
  sizingScale: string;
  /** Shared stateful services an agent must not seed, reset, or migrate. */
  sharedServices: string[];
  /** Servers bind `portBase + (issue % portSpan)` so two lanes never contend for a port. */
  portBase: number;
  portSpan: number;
  /** Import-path aliases, specifier prefix to a directory relative to the repository root. */
  pathAliases: Array<{ prefix: string; dir: string }>;
  /** Extensions and index files the closure walk will try, in order. */
  sourceExtensions: string[];
  /**
   * Platform extensions a bundler sets before a file's own when it resolves by platform
   * (`'.web'`, `'.native'`, `'.ios'`, `'.android'`, as Metro reads `uri.web.ts` ahead of `uri.ts`).
   * The closure walk follows an import to every such variant on disk, so a base change to any of
   * them invalidates the proof. Each entry starts with '.'. Optional; a repository without
   * platform variants omits it and the walk tries nothing extra.
   */
  platformExtensions?: string[];
  /**
   * Paths whose change invalidates any proof in flight, whatever the pull request touched.
   * Prefix patterns, except that a pattern starting with '.' and carrying no '/' matches as a
   * filename suffix ('.schema.ts' catches files so named wherever they live).
   */
  alwaysInvalidates: string[];
  /**
   * Files the repository's own release machinery rewrites on every merge to the base (deploy
   * constants, generated changelogs). Their movement alone never invalidates an approval: the
   * queued branch still catches up, but does not pay a re-review for noise every landing produces.
   * Optional; same pattern rules as alwaysInvalidates. package.json needs no entry here: a base
   * change that only bumps its "version" field is recognized as release noise automatically,
   * while any other package.json change still invalidates.
   */
  releaseArtifacts?: string[];
  /**
   * How the source declares database tables, so freshness can link two modules that share a table
   * with no import between them. Set, a base change invalidates a proof when a file the base
   * changed names a table that a file the branch changed names too: by the declared symbol as a
   * whole word, or by the SQL name inside SQL text. It adds to the import closure and to
   * alwaysInvalidates, and narrows neither. Optional; a repository without a database omits it, the
   * rule is off, and alwaysInvalidates is the only instrument for database coupling. A value that
   * finds no declaration file, or derives no table, refuses startup.
   */
  sharedTables?: SharedTables;
  /**
   * Run in the lane after the pull request's checks are green and before the merge. A non-zero
   * exit or a timeout sends the landing to `loop/dlq: landing` with the command's tail as the
   * reason. Boot the thing here; a build is not a boot, and a change that compiles, type-checks,
   * and passes its tests can still fail the moment the result starts. Optional.
   */
  smokeCommand?: string;
  /** The command CI decides with, when it differs from checkCommand; the prover always runs it. */
  ciCommand?: string;
  /**
   * The variables the CI job's environment holds that a lane's does not (a platform's
   * linked-resource variables, or a documented stub of them), name to value. The driver sets them
   * for the prover's and the reviewer's turns on a change, so the gate each runs sees what CI's run
   * will, and the prover's record of the deciding command names them. Set, the prover always owes
   * that run: the coder's gate ran in the lane's own environment. They reach everything those
   * turns start, so name only what the gate reads. Optional; without it every gate run is a pass in
   * the lane's environment, and is reported as one.
   */
  ciEnvironment?: Record<string, string>;
  /**
   * After every confirmed merge, fast-forward the main checkout (the one the driver was invoked
   * from, or that its worktree belongs to) to the remote base branch, so a person watching a dev
   * server there sees each fix as it lands. Only a fast-forward, and only when that checkout has
   * the base branch checked out with a clean tracked tree; otherwise the merge is logged and the
   * checkout left alone. Optional; off by default.
   */
  followBase?: boolean;
  /** Paths that mechanically classify a diff for the merge boundary. Same pattern rules. */
  touchPaths: Record<'migration' | 'ci', string[]>;
  /** Sibling directory outside the repository root where worktrees and run logs live. */
  worktreeRoot: string;
};

/** The seats an agent cap can be set for, and `default` for the rest. A worker's revision and reproof turns are the worker's. */
export const AGENT_SEATS = [
  'default',
  'worker',
  'reviewer',
  'confirmer',
  'appraiser',
  'carver',
  'callback',
  'walker',
  'diagnose',
  'panel',
];
/** The longest cap a timer can hold: past this the runtime clamps the delay to a millisecond, and a generous cap would kill at once. */
export const MAX_AGENT_TIMEOUT_MINUTES = Math.floor(2_147_483_647 / 60_000);

/** What is wrong with an `agentTimeoutMinutes`, or null: a positive integer, or a map of them by seat. */
export function agentCapFault(cap: unknown): string | null {
  const positive = (value: unknown) =>
    Number.isInteger(value) &&
    (value as number) > 0 &&
    (value as number) <= MAX_AGENT_TIMEOUT_MINUTES;
  if (cap === undefined || positive(cap)) return null;
  const mapped = typeof cap === 'object' && cap !== null && !Array.isArray(cap);
  if (
    mapped &&
    Object.entries(cap).every(([seat, minutes]) => AGENT_SEATS.includes(seat) && positive(minutes))
  )
    return null;
  return `agentTimeoutMinutes must be a positive integer no greater than ${MAX_AGENT_TIMEOUT_MINUTES}, or a map of such integers keyed by ${AGENT_SEATS.join(', ')}`;
}

/** An absent CI command keeps the local gate rule; a supplied command must be usable. */
export function ciCommandFault(command: unknown): string | null {
  if (command === undefined || (typeof command === 'string' && command.trim() !== '')) return null;
  return 'project.ciCommand must be a non-empty string when present';
}

/** Variables the driver sets or withholds for every agent itself, so a CI environment may not name them. */
const DRIVER_VARIABLES = ['ANTHROPIC_API_KEY', 'LOOP_ROLE'];

/**
 * An absent CI environment leaves every gate run in the lane's own; a supplied one must name at
 * least one variable, since an empty map would call a lane pass a CI-shaped one.
 */
export function ciEnvironmentFault(environment: unknown): string | null {
  if (environment === undefined) return null;
  const entries =
    typeof environment === 'object' && environment !== null && !Array.isArray(environment)
      ? Object.entries(environment)
      : [];
  if (
    entries.length > 0 &&
    entries.every(
      ([name, value]) =>
        /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) &&
        !DRIVER_VARIABLES.includes(name) &&
        typeof value === 'string',
    )
  )
    return null;
  return `project.ciEnvironment must be a non-empty map of environment variable names to string values when present, and may not name ${DRIVER_VARIABLES.join(' or ')}`;
}

/** The variables a configured CI environment sets, by name and in one order; none when it is absent. */
export function ciEnvironmentNames(project: Pick<ProjectConfig, 'ciEnvironment'>): string[] {
  return Object.keys(project.ciEnvironment ?? {}).sort();
}

/**
 * One presence check per configured variable, each exiting 0 only when its variable is set. They
 * are separate commands because not every `printenv` reads more than one name, and a failing one
 * names what is missing; the output is the value, so it is discarded and stays out of a transcript.
 */
export function ciEnvironmentChecks(project: Pick<ProjectConfig, 'ciEnvironment'>): string[] {
  return ciEnvironmentNames(project).map((name) => `printenv ${name} >/dev/null`);
}

/**
 * Absent platform extensions leave the closure walk as it is; a supplied list must be single
 * extensions with their leading dot, since `'web'` would name `uriweb.ts` and match no file.
 */
export function platformExtensionsFault(platforms: unknown): string | null {
  if (
    platforms === undefined ||
    (Array.isArray(platforms) &&
      platforms.every((platform) => typeof platform === 'string' && /^\.[^./]+$/.test(platform)))
  )
    return null;
  return "project.platformExtensions must be an array of extensions such as '.web' when present";
}

/**
 * Absent shared tables leave the rule off; a supplied value must name where tables are declared and
 * how a declaration spells one. This checks the shape alone; `undiscoveredTablesFault` reads the
 * tree for a value that is well formed and finds nothing.
 */
export function sharedTablesFault(sharedTables: unknown): string | null {
  if (sharedTables === undefined) return null;
  const { declaredIn, declaration } =
    typeof sharedTables === 'object' && sharedTables !== null && !Array.isArray(sharedTables)
      ? (sharedTables as Record<string, unknown>)
      : {};
  if (
    !Array.isArray(declaredIn) ||
    declaredIn.length === 0 ||
    !declaredIn.every((pattern) => typeof pattern === 'string' && pattern !== '') ||
    typeof declaration !== 'string' ||
    declaration === ''
  )
    return 'project.sharedTables must carry declaredIn, a non-empty array of path patterns, and declaration, a regular expression source, when present';
  let groups: Record<string, unknown>;
  try {
    // The empty alternative always matches, and a match lists every named group the source holds.
    groups = new RegExp(`(?:${declaration})|`).exec('')?.groups ?? {};
  } catch (error) {
    return `project.sharedTables.declaration is not a regular expression: ${(error as Error).message}`;
  }
  if (!('symbol' in groups) || !('name' in groups))
    return 'project.sharedTables.declaration must hold the named groups (?<symbol>...) and (?<name>...)';
  return null;
}

/** The knobs the fix pipeline itself enforces. A driver may carry more; the pipeline reads these. */
export type PipelineKnobs = {
  autoMerge: 'always' | 'code-only' | 'never';
  maxReviewRounds: number;
  /** How long the pull master waits for a pull request's checks before the landing goes to `loop/dlq: landing` instead of merging. */
  checksTimeoutMinutes: number;
  /**
   * How long an agent may run before the driver kills it: one number for every seat, or a map by
   * seat (`worker`, which caps the coder's and the prover's turns each, `reviewer`, `confirmer`, `appraiser`, `carver`, `callback`, `walker`, `diagnose`, `panel`, which caps each decision panel turn) with an
   * optional `default`. Unset is 45 minutes. An agent that hits the cap is a sign its turn is doing
   * too much, and the answer to that is a smaller turn, not a longer cap. This knob is for the
   * repository whose single run of its own gate honestly exceeds the default, and for nothing else.
   */
  agentTimeoutMinutes?: number | Partial<Record<string, number>>;
  /**
   * `required`, the default: a pull request lands only on green checks, and an empty list of
   * checks is refused. `none`: this repository runs no checks on a pull request, so an empty list
   * is green. There is no guessing mode: checks register one at a time after a push, and no
   * amount of waiting turns "none seen" into "none exist".
   */
  checks: 'required' | 'none';
  /**
   * The checks a landing must show green, by name. Optional: without it the checks the reviewed
   * head carried are the expected set. Name them where a check can be slow to register, since a
   * name here is waited for and a check nobody named can only be seen if it is already there.
   */
  requiredChecks?: string[];
  /**
   * Installed GitHub Apps, by slug, that open a check suite on every push and may run nothing in
   * it. Such a suite stays queued for ever; a landing passes over it only while it has no run. This
   * is the adopter's statement that the app runs nothing here; a later first run is not detected.
   */
  idleCheckSuiteApps?: string[];
  /**
   * How long a check run may sit `queued`, never started by its provider, before a landing names it
   * as stuck and goes to `loop/dlq: landing` at once instead of waiting out `checksTimeoutMinutes`.
   * Counted from the landing's first sight of the check queued. Unset is 30 minutes; set it above
   * the longest a healthy check waits here for a runner.
   */
  stuckCheckMinutes?: number;
  /** How long `project.smokeCommand` may run before the landing goes to `loop/dlq: landing`. */
  smokeTimeoutMinutes: number;
  /** The adopter's point scale, ascending. Every size the appraiser or the knife writes is on it. */
  pointScale: number[];
  /** Worker or confirmer failures an issue may absorb before it goes to `loop/dlq: work`; kept on the issue as `loop/attempts: N`. */
  maxWorkerAttempts: number;
  /** The agents this repository can seat, each in a tier; see roster.ts. */
  roster: readonly RosterEntry[];
  /**
   * Each seat is `tier:<name>` or an explicit `engine[:model]`. `confirmer` re-checks a worker's
   * close; `carver` and `carveConfirmer` are the knife's, resolved after the merge as
   * `carver ?? worker` and `carveConfirmer ?? confirmer ?? reviewer`.
   */
  seats: {
    worker: string;
    reviewer: string;
    confirmer?: string;
    carver?: string;
    carveConfirmer?: string;
  };
};

/** `stuckCheckMinutes` when the config leaves it unset. */
export const DEFAULT_STUCK_CHECK_MINUTES = 30;

export const PIPELINE_DEFAULTS: PipelineKnobs = {
  /**
   * What the pipeline may merge once the reviewer approves.
   * 'always':    merge anything approved
   * 'code-only': merge code; park anything touching production data, a migration, a stored string, or CI
   * 'never':     never merge; leave approved PRs for a human
   */
  autoMerge: 'code-only',

  /**
   * Review rounds an issue gets before it is ejected to the dead-letter queue.
   *
   * A per-issue high-water mark, not a per-run allowance: the count is kept on the issue as
   * `loop/reviews: N` and survives restarts, so rounds spent in an earlier run are already spent.
   * This is what prevents an issue-level death spiral, where a change nobody can get right cycles
   * between worker and reviewer indefinitely because each new run starts its counting over.
   */
  maxReviewRounds: 3,

  /**
   * Size this to the repository's slowest required check; some builds legitimately take a long
   * time on a fresh head, and a landing dead-lettered on a slow check is not a defect in the change.
   */
  checksTimeoutMinutes: 45,
  checks: 'required',

  /** A boot that has not answered in this long is a failed boot. */
  smokeTimeoutMinutes: 10,

  /** The Fibonacci rungs; an adopter with another scale lists its own. */
  pointScale: [1, 2, 3, 5, 8, 13, 21, 34],

  /** Like maxReviewRounds: a per-issue high-water mark on the issue, so a crash never refunds an attempt. */
  maxWorkerAttempts: 3,

  roster: DEFAULT_ROSTER,

  /**
   * Who sits in each seat: a tier of the roster, or an explicit `engine[:model]`. The reviewer
   * checks the worker, so it never shares the worker's maker: the merge gate does not share the
   * worker's blind spots by construction.
   */
  seats: {
    worker: DEFAULT_SEAT,
    reviewer: DEFAULT_SEAT,
  },
};

/**
 * The main checkout of the target repository, resolved from the invoking directory. A driver may
 * be run from a worktree; `--git-common-dir` is the same `.git` for every worktree of a
 * repository, so this answers with the main checkout wherever it is invoked from.
 */
export function repoRootFrom(cwd: string): string {
  const commonDir = Bun.spawnSync(
    ['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'],
    { cwd },
  );
  if (commonDir.exitCode !== 0) {
    console.error(
      'run this from inside the repository the loop should work on; the current directory is not a git repository',
    );
    process.exit(1);
  }
  return dirname(commonDir.stdout.toString().trim());
}

/**
 * The config is read from the invoking checkout's own top level, not from the main checkout: when
 * the driver is started from a worktree, the branch checked out there carries the config the
 * operator edited, and the main checkout may hold another branch without one.
 */
export function invokeRootFrom(cwd: string, repoRoot: string): string {
  const top = Bun.spawnSync(['git', 'rev-parse', '--show-toplevel'], { cwd });
  return top.exitCode === 0 ? top.stdout.toString().trim() : repoRoot;
}

const REQUIRED_PROJECT_FIELDS: Array<keyof ProjectConfig> = [
  'name',
  'repo',
  'remote',
  'baseBranch',
  'evidenceBranch',
  'checkCommand',
  'installCommand',
  'conventionDocs',
  'sizingScale',
  'sharedServices',
  'portBase',
  'portSpan',
  'pathAliases',
  'sourceExtensions',
  'alwaysInvalidates',
  'touchPaths',
  'worktreeRoot',
];

type Knobs = Record<string, unknown> & { seats?: Record<string, string | undefined> };

/**
 * `--only 12,34`: the issue numbers a command restricts itself to. Comma-separated positive
 * integers, whitespace trimmed, duplicates collapsed; anything else is a refusal naming the token,
 * since a mistyped number silently widening to the whole backlog is the wrong failure.
 */
export function parseOnly(value: string): number[] {
  const numbers = new Set<number>();
  for (const raw of value.split(',')) {
    const token = raw.trim();
    if (token === '') continue;
    if (!/^[1-9]\d*$/.test(token)) throw new Error(`--only: '${token}' is not an issue number`);
    numbers.add(Number(token));
  }
  if (numbers.size === 0) throw new Error('--only: no issue numbers given');
  return [...numbers];
}

/**
 * Refuses to run an unconfigured repository. A shared driver guessing at a repository's remotes,
 * branches, and conventions is how a loop executes the wrong tracker competently, so a missing or
 * incomplete config is a hard stop with the fix named, not a warning.
 *
 * `positiveIntegers` names the caller's own numeric knobs, so a driver that carries more of them
 * than the pipeline does still validates all of its own.
 */
export async function loadProjectConfig<K extends Knobs>(options: {
  invokeRoot: string;
  repoRoot: string;
  fileName: string;
  defaults: K;
  positiveIntegers: ReadonlyArray<(keyof K & string) | `${string}.${string}`>;
  /** Knobs that may be zero (a timeout of 0 meaning no timer, say). */
  nonNegativeIntegers?: ReadonlyArray<(keyof K & string) | `${string}.${string}`>;
  /**
   * Nested knob blocks (`carve: { maxDepth: 3 }`) merged one level deep over their defaults, whose
   * keys are validated as `block.key` when named in positiveIntegers or nonNegativeIntegers.
   */
  blocks?: ReadonlyArray<keyof K & string>;
  help: string[];
}): Promise<K & { project: ProjectConfig }> {
  const configFile = join(options.invokeRoot, options.fileName);
  if (!existsSync(configFile)) {
    console.error([`no config at ${configFile}`, ...options.help].join('\n'));
    process.exit(1);
  }
  const loaded = (await import(configFile)).default as
    | (Partial<K> & { project?: ProjectConfig })
    | undefined;
  const missing = REQUIRED_PROJECT_FIELDS.filter((field) => loaded?.project?.[field] === undefined);
  if (!loaded?.project || missing.length > 0) {
    console.error(
      `config ${configFile} is missing project field(s): ${missing.join(', ') || 'project'}`,
    );
    process.exit(1);
  }
  const { project, ...overrides } = loaded as Partial<K> & { project: ProjectConfig };
  const merged = {
    ...options.defaults,
    ...overrides,
    // Seats deep-merge: a config overriding one seat must not silently drop the others.
    seats: { ...(options.defaults.seats ?? {}), ...((overrides as Knobs).seats ?? {}) },
    project,
  } as K & { project: ProjectConfig };
  for (const block of options.blocks ?? []) {
    const defaults = (options.defaults[block] ?? {}) as Record<string, unknown>;
    const given = ((overrides as Record<string, unknown>)[block] ?? {}) as Record<string, unknown>;
    (merged as Record<string, unknown>)[block] = { ...defaults, ...given };
  }
  const knobAt = (key: string): unknown => {
    const [block, sub] = key.split('.');
    return sub
      ? ((merged as Record<string, unknown>)[block] as Record<string, unknown> | undefined)?.[sub]
      : merged[key];
  };

  // Presence is not validity. A shallow undefined check let null enums, empty strings, partial
  // touchPaths, and an in-repository worktreeRoot through to fail later and stranger.
  const faults: string[] = [];
  for (const key of [
    'name',
    'repo',
    'remote',
    'baseBranch',
    'evidenceBranch',
    'checkCommand',
    'installCommand',
    'sizingScale',
  ] as const) {
    if (typeof project[key] !== 'string' || project[key].trim() === '') {
      faults.push(`project.${key} must be a non-empty string`);
    }
  }
  for (const key of ['portBase', 'portSpan'] as const) {
    if (!Number.isInteger(project[key]) || project[key] <= 0)
      faults.push(`project.${key} must be a positive integer`);
  }
  for (const key of options.positiveIntegers) {
    const value = knobAt(key);
    if (!Number.isInteger(value) || (value as number) <= 0)
      faults.push(`${key} must be a positive integer`);
  }
  for (const key of options.nonNegativeIntegers ?? []) {
    const value = knobAt(key);
    if (!Number.isInteger(value) || (value as number) < 0)
      faults.push(`${key} must be a non-negative integer`);
  }
  const scale = (merged as Knobs).pointScale;
  if (scale !== undefined) {
    const ascending =
      Array.isArray(scale) &&
      scale.length > 0 &&
      scale.every((n, i) => Number.isInteger(n) && n > 0 && (i === 0 || n > scale[i - 1]));
    if (!ascending) faults.push('pointScale must be an ascending array of positive integers');
  }
  if (!['always', 'code-only', 'never'].includes((merged as Knobs).autoMerge as string)) {
    faults.push(`autoMerge must be 'always', 'code-only', or 'never'`);
  }
  const requiredChecks = (merged as Knobs).requiredChecks;
  if (
    requiredChecks !== undefined &&
    !(
      Array.isArray(requiredChecks) &&
      requiredChecks.every((name) => typeof name === 'string' && name.length > 0)
    )
  ) {
    faults.push('requiredChecks must be an array of check names');
  }
  const capFault = agentCapFault((merged as Knobs).agentTimeoutMinutes);
  if (capFault) faults.push(capFault);
  const idleCheckSuiteApps = (merged as Knobs).idleCheckSuiteApps;
  if (
    idleCheckSuiteApps !== undefined &&
    !(
      Array.isArray(idleCheckSuiteApps) &&
      idleCheckSuiteApps.every((slug) => typeof slug === 'string' && slug.length > 0)
    )
  ) {
    faults.push('idleCheckSuiteApps must be an array of GitHub App slugs');
  }
  const stuckCheckMinutes = (merged as Knobs).stuckCheckMinutes;
  if (
    stuckCheckMinutes !== undefined &&
    !(
      typeof stuckCheckMinutes === 'number' &&
      Number.isFinite(stuckCheckMinutes) &&
      stuckCheckMinutes > 0
    )
  ) {
    faults.push('stuckCheckMinutes must be a positive number of minutes');
  }
  const checks = (merged as Knobs).checks;
  if (checks !== undefined && !['required', 'none'].includes(checks as string)) {
    faults.push(`checks must be 'required' or 'none'`);
  }
  for (const key of [
    'conventionDocs',
    'sharedServices',
    'sourceExtensions',
    'alwaysInvalidates',
  ] as const) {
    if (!Array.isArray(project[key])) faults.push(`project.${key} must be an array`);
  }
  if (project.releaseArtifacts !== undefined && !Array.isArray(project.releaseArtifacts)) {
    faults.push('project.releaseArtifacts must be an array when present');
  }
  const platformFault = platformExtensionsFault(project.platformExtensions);
  if (platformFault) faults.push(platformFault);
  // The tree is read only for a value whose shape is sound: the config's own checkout, like the config.
  const tablesFault =
    sharedTablesFault(project.sharedTables) ??
    (project.sharedTables
      ? undiscoveredTablesFault(options.invokeRoot, project.sharedTables)
      : null);
  if (tablesFault) faults.push(tablesFault);
  const ciFault = ciCommandFault(project.ciCommand);
  if (ciFault) faults.push(ciFault);
  const ciEnvironment = ciEnvironmentFault(project.ciEnvironment);
  if (ciEnvironment) faults.push(ciEnvironment);
  if (project.followBase !== undefined && typeof project.followBase !== 'boolean') {
    faults.push('project.followBase must be a boolean when present');
  }
  if (
    !Array.isArray(project.pathAliases) ||
    project.pathAliases.some(
      (alias) => typeof alias?.prefix !== 'string' || typeof alias?.dir !== 'string',
    )
  ) {
    faults.push('project.pathAliases must be an array of { prefix, dir }');
  }
  if (!Array.isArray(project.touchPaths?.migration) || !Array.isArray(project.touchPaths?.ci)) {
    faults.push(
      'project.touchPaths must carry migration and ci arrays; an absent one silently removes a merge boundary',
    );
  }
  const worktreeRootAbs =
    typeof project.worktreeRoot === 'string'
      ? resolve(options.repoRoot, project.worktreeRoot)
      : options.repoRoot;
  if (worktreeRootAbs === options.repoRoot || worktreeRootAbs.startsWith(`${options.repoRoot}/`)) {
    faults.push('project.worktreeRoot must resolve outside the repository root');
  }
  if (faults.length > 0) {
    console.error(
      [`config ${configFile} is invalid:`, ...faults.map((fault) => `  - ${fault}`)].join('\n'),
    );
    process.exit(1);
  }
  return merged;
}
