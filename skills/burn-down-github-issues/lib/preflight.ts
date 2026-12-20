import type { Context } from '../../fix-github-issue/lib/context.ts';
import { requiredStatusChecks } from '../../fix-github-issue/lib/pipeline.ts';
import { sh } from '../../fix-github-issue/lib/shell.ts';

/** What the idle-suite scan found, or why it could not look: an unread scan is not an empty one. */
type IdleSuiteScan = { pr: number; sha: string; candidates: string[] } | { unavailable: string };

/**
 * Apps that left a check suite with no check run in it on the head commit of the most recently
 * merged pull request, and that idleCheckSuiteApps does not list. The head, not the merge commit
 * or the base tip: a landing waits on the suites of a pull request's head. A suite counts whatever
 * its status, since an app that runs nothing here may leave its suite queued or close it empty.
 */
function scanIdleSuiteApps(ctx: Context, read: (argv: string[]) => string): IdleSuiteScan {
  const repo = ctx.project.repo;
  let merged: Array<{ number: number; headRefOid: string; mergedAt: string }>;
  try {
    // gh lists merged pull requests newest created first and has no order by merge time. A merge
    // updates its pull request, so the latest merge is among the most recently updated ones.
    merged = JSON.parse(
      read([
        'gh',
        'pr',
        'list',
        '-R',
        repo,
        '--state',
        'merged',
        '--search',
        'sort:updated-desc',
        '--limit',
        '100',
        '--json',
        'number,headRefOid,mergedAt',
      ]),
    );
  } catch {
    return { unavailable: `the merged pull requests of ${repo} cannot be read` };
  }
  if (merged.length === 0) return { unavailable: `${repo} has no merged pull request to inspect` };
  // The latest merge, wherever it sits in the list; mergedAt is ISO 8601 in UTC, so it sorts as text.
  const { number: pr, headRefOid: sha } = merged.reduce((latest, row) =>
    row.mergedAt > latest.mergedAt ? row : latest,
  );
  try {
    // Every page, one object to a line: first the page's own tally, then each of its suites. The
    // suites read have to add up to the total GitHub reports, or a short read would pass for a
    // head with fewer suites than it has.
    const rows = read([
      'gh',
      'api',
      '--paginate',
      `repos/${repo}/commits/${sha}/check-suites?per_page=100`,
      '--jq',
      '{total: .total_count, seen: (.check_suites | length)}, (.check_suites[] | {app: (.app.slug // "unknown app"), runs: .latest_check_runs_count})',
    ])
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map(
        (line) =>
          JSON.parse(line) as { total?: number; seen?: number; app?: string; runs?: number },
      );
    const pages = rows.filter((row) => row.total !== undefined);
    const suites = rows.filter((row) => row.total === undefined);
    const whole =
      pages.length > 0 &&
      pages.every((page) => page.total === pages[0].total) &&
      pages.reduce((sum, page) => sum + (page.seen ?? 0), 0) === pages[0].total &&
      suites.length === pages[0].total &&
      suites.every((suite) => typeof suite.app === 'string' && Number.isFinite(suite.runs));
    if (whole) {
      const listed = new Set(ctx.knobs.idleCheckSuiteApps ?? []);
      const idle = suites.filter((suite) => suite.runs === 0).map((suite) => suite.app as string);
      return { pr, sha, candidates: [...new Set(idle)].filter((app) => !listed.has(app)) };
    }
  } catch {
    // Reported below, with the incomplete read.
  }
  return {
    unavailable: `the check suites on head ${sha} of merged pull request #${pr} cannot be read in full`,
  };
}

/** Read-only landing preparation, independent of whether the backlog has any work. */
export function reportPreflight(
  ctx: Context,
  io: { read: (argv: string[]) => string; say: (message: string) => void } = {
    read: (argv) => sh(ctx, argv, ctx.repoRoot, 1),
    say: ctx.log,
  },
): void {
  const required = [
    ...new Set([...(ctx.knobs.requiredChecks ?? []), ...requiredStatusChecks(ctx, io.read)]),
  ];
  io.say(
    `Preflight: ${ctx.project.repo} base ${ctx.project.baseBranch}, checks: '${ctx.knobs.checks}'`,
  );
  io.say(
    `Required landing check names (requiredChecks + base protection): ${JSON.stringify(required)}`,
  );
  if (ctx.knobs.checks === 'none') {
    io.say("checks: 'none': the landing check gate is disabled.");
  } else if (required.length === 0) {
    io.say(
      `WARNING: the required landing check list is empty. Configure requiredChecks or required status checks on base ${ctx.project.baseBranch} before the first real run. Repositories intentionally running no checks can set checks: 'none'.`,
    );
  }
  const scan = scanIdleSuiteApps(ctx, io.read);
  if ('unavailable' in scan) {
    io.say(
      `Candidates for idleCheckSuiteApps: unavailable; ${scan.unavailable}. Nothing was scanned, so this is not a finding of no candidates.`,
    );
    return;
  }
  io.say(
    `Candidates for idleCheckSuiteApps (unlisted apps with a check suite holding no check run, on head ${scan.sha} of merged pull request #${scan.pr}): ${JSON.stringify(scan.candidates)}`,
  );
  if (scan.candidates.length > 0) {
    io.say(
      'A candidate is advice from one commit, not proof: list an app in idleCheckSuiteApps only if it runs nothing in this repository. The config was not changed.',
    );
  }
}
