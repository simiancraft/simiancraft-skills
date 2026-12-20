/**
 * Repository config for the burn-down-github-issues skill in this collection, which works this
 * repository's own issues through draft pull requests. Everything true of this repository lives
 * here. Run from the repo root:
 *
 *   bun run skills/burn-down-github-issues/loop.ts --dry-run
 */
import type { ProjectConfig } from './skills/fix-github-issue/lib/config.ts';

export default {
  /** No branch protection or ruleset requires a check, so the landing gate names CI's one job. */
  requiredChecks: ['Lint, Typecheck, Test'],

  /** Installed apps that open a check suite on every push and run nothing in it (queued, zero runs, on #192). */
  idleCheckSuiteApps: ['expo', 'simiancraft-banana-bot', 'codecov', 'claude'],

  /** Every open issue is in scope. */
  ageDays: 3650,
  maxPoints: 3,

  /**
   * The agents this repository seats, by tier: premium authors and judges code, workhorse triages
   * and confirms. Roster order is preference; an agent whose CLI is not installed is skipped.
   */
  roster: [
    { seat: 'codex:gpt-6.3-astra', tier: 'premium' },
    { seat: 'claude:claude-fable-5-2', tier: 'premium' },
    { seat: 'agy:gemini-4-carbon-high', tier: 'premium' },
    { seat: 'codex:gpt-6-astra', tier: 'workhorse' },
    { seat: 'claude:claude-opus-5-5', tier: 'workhorse' },
    { seat: 'agy:gemini-4-neon-high', tier: 'workhorse' },
  ],
  seats: {
    appraiser: 'tier:workhorse',
    confirmer: 'tier:workhorse',
    callback: 'tier:workhorse',
    walker: 'tier:workhorse',
    worker: 'tier:premium',
    reviewer: 'tier:premium',
    carver: 'tier:premium',
    carveConfirmer: 'tier:premium',
  },
  panel: {
    // Premium first; workhorse keeps a panel of three reachable when only two makers' CLIs are installed.
    seats: ['tier:premium', 'tier:workhorse'],
    maxPanels: 2,
    effort: 'high',
  },

  project: {
    name: 'simiancraft-skills',
    repo: 'simiancraft/simiancraft-skills',
    remote: 'origin',
    baseBranch: 'main',
    evidenceBranch: '__evidence_locker__',
    /** CI's one job runs the same gate: Biome, tsc, then bun test. */
    checkCommand: 'bun run gate',
    installCommand: 'bun install --frozen-lockfile',
    conventionDocs: ['CONTRIBUTING.md', 'README.md'],
    sizingScale:
      'the Fibonacci point scale (1, 2, 3, 5, 8, ...), where 1 is one behaviour change in one skill with its test and its reference docs, and 2 is a change that spans two skills or a skill and the shared fix-github-issue library',
    sharedServices: [
      'the GitHub API and its rate limit',
      'the agent CLIs and their subscriptions',
      'burn-down loops already running on this machine, which run this collection from another checkout',
    ],
    portBase: 46000,
    portSpan: 1000,
    /** Imports are relative, and tsconfig.json declares no paths. */
    pathAliases: [],
    sourceExtensions: ['.ts'],
    /**
     * What every proof depends on that no import reaches: this file, which the skills import at
     * runtime; the manifest and lockfile; type, lint, and test-runner config (bunfig.toml preloads
     * the guard that keeps tests off the real gh, and Biome reads .gitignore); CI; and what the code
     * or a test reads by constructed path: each skill's prompts, the size callbacks, the knife's
     * seams reference, and the adopting reference the roster test reads. Tests that scan every
     * source file are not covered here; CI reruns them on the landing head.
     */
    alwaysInvalidates: [
      'burn-down-github-issues.config.ts',
      'package.json',
      'bun.lock',
      'bunfig.toml',
      'tsconfig.json',
      'biome.jsonc',
      '.gitignore',
      'test/no-real-gh.preload.ts',
      '.github/workflows/',
      'skills/appraise-github-issues/prompts/',
      'skills/burn-down-github-issues/prompts/',
      'skills/carve-github-issue/prompts/',
      'skills/code-github-issue/prompts/',
      'skills/fix-github-issue/prompts/',
      'skills/prove-github-issue/prompts/',
      'skills/burn-down-github-issues/callbacks/',
      'skills/burn-down-github-issues/references/adopting.md',
      'skills/carve-github-issue/references/seams.md',
    ],
    touchPaths: {
      migration: [],
      ci: ['.github/workflows/'],
    },
    worktreeRoot: '../.simiancraft-skills-loop',
  } satisfies ProjectConfig,
};
