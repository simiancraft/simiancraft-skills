/**
 * The floor's deploy evidence: what GitHub records about the deploy of one merge commit, read from
 * the signal `floor.environment.deploySignal` names. Read-only, and every GitHub read goes through
 * `DeployReads`, so a test supplies its own. Nothing here decides whether an item is walked; the
 * caller does that with the state it is handed.
 *
 * Evidence is matched to the merge commit exactly: a workflow run counts only when its head is
 * that commit on the base branch, a check run only when it carries the configured name on that
 * commit. Of the matching evidence the newest attempt alone decides, so a success that was rerun
 * cannot outlive the rerun. Only a completed attempt whose conclusion is `success` reads `success`.
 */

import { type DeploySignal, deploySignalFaults } from './config.ts';

export type DeployEvidenceState =
  /** The newest attempt completed and concluded `success`. */
  | 'success'
  /** The newest attempt exists and has not completed: queued, waiting, or running. */
  | 'pending'
  /** GitHub was read in full and holds no evidence for this commit and signal. */
  | 'missing'
  /** The newest attempt completed with any conclusion but `success`. */
  | 'unsuccessful'
  /** The evidence could not be read or understood, so nothing is known about the deploy. */
  | 'unreadable';

export type DeployEvidence = {
  state: DeployEvidenceState;
  /** One sentence naming the evidence the state rests on. */
  reason: string;
};

export type DeployQuery = {
  signal: DeploySignal;
  /** `owner/name`. */
  repo: string;
  /** The branch a workflow signal's runs must be on. A check signal is tied to the commit alone. */
  baseBranch: string;
  /** The full merge commit SHA. */
  sha: string;
};

type Page = { page: number; perPage: number };

/** The two GitHub reads, one page at a time, each returning the response body as parsed JSON. */
export type DeployReads = {
  /** `GET /repos/{repo}/actions/workflows/{workflow}/runs`, filtered by `branch` and `head_sha`. */
  workflowRuns(
    request: { repo: string; workflow: string; branch: string; sha: string } & Page,
  ): unknown;
  /** `GET /repos/{repo}/commits/{sha}/check-runs`, filtered by `check_name`, every attempt. */
  checkRuns(request: { repo: string; check: string; sha: string } & Page): unknown;
};

const PER_PAGE = 100;
/** Past this many pages the list is judged unreadable; a partial list is never judged at all. */
const MAX_PAGES = 10;
const REPO = /^[\w.-]+\/[\w.-]+$/;
const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

function runGh(args: string[]): string {
  const proc = Bun.spawnSync(['gh', ...args], { stderr: 'pipe', timeout: 60_000 });
  if (proc.exitCode !== 0)
    throw new Error(proc.stderr.toString().trim() || `gh exited ${proc.exitCode}`);
  return proc.stdout.toString();
}

/** The reads as `gh api` GET requests. `gh` takes the arguments after `gh` and returns stdout. */
export function ghDeployReads(gh: (args: string[]) => string = runGh): DeployReads {
  const get = (path: string, fields: Record<string, string | number>) =>
    JSON.parse(
      gh([
        'api',
        '-X',
        'GET',
        path,
        ...Object.entries(fields).flatMap(([key, value]) => ['-f', `${key}=${value}`]),
      ]),
    ) as unknown;
  return {
    workflowRuns: ({ repo, workflow, branch, sha, page, perPage }) =>
      get(`repos/${repo}/actions/workflows/${workflow}/runs`, {
        branch,
        head_sha: sha,
        per_page: perPage,
        page,
      }),
    checkRuns: ({ repo, check, sha, page, perPage }) =>
      get(`repos/${repo}/commits/${sha}/check-runs`, {
        check_name: check,
        filter: 'all',
        per_page: perPage,
        page,
      }),
  };
}

/** One attempt, reduced to what the verdict needs. `rank` orders attempts oldest to newest. */
type Attempt = {
  label: string;
  matches: boolean;
  status: string;
  conclusion: string | null;
  rank: [number, number, number];
};

type Row = Record<string, unknown>;

const isRow = (value: unknown): value is Row =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Every row of a paged list, or a sentence saying why the whole list could not be had. The list is
 * whole only when every page reports the same count of results and the rows add up to exactly it.
 */
function readAll(key: string, read: (page: Page) => unknown): Row[] | string {
  const rows: Row[] = [];
  let total: number | undefined;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const body = read({ page, perPage: PER_PAGE });
    if (!isRow(body) || !Array.isArray(body[key]) || typeof body.total_count !== 'number')
      return `the response carried no ${key} list with a total_count`;
    const count = body.total_count;
    if (!Number.isSafeInteger(count) || count < 0)
      return `the ${key} list reported a total_count of ${count}, which is not a count`;
    if (total !== undefined && count !== total)
      return `the ${key} list changed its total_count from ${total} to ${count} between pages`;
    total = count;
    const batch: unknown[] = body[key];
    if (!batch.every(isRow)) return `the ${key} list held something that is not an object`;
    rows.push(...batch);
    if (rows.length === total) return rows;
    if (rows.length > total)
      return `the ${key} list held more results (${rows.length}) than its total_count of ${total}`;
    if (batch.length === 0) return `the ${key} list ended at ${rows.length} of ${total} results`;
  }
  return `the ${key} list runs past ${MAX_PAGES} pages of ${PER_PAGE}`;
}

/** What a failed read threw, as a sentence, whatever it threw; reading it never throws either. */
function thrownReason(thrown: unknown): string {
  try {
    if (typeof thrown === 'string' && thrown.trim() !== '') return thrown;
    if (thrown instanceof Error && typeof thrown.message === 'string' && thrown.message !== '')
      return thrown.message;
  } catch {
    // A thrown value that cannot even be inspected says nothing; fall through.
  }
  return 'the read threw something that carries no message';
}

const sameSha = (value: string, sha: string) => value.toLowerCase() === sha.toLowerCase();

/**
 * A workflow run as an attempt, or null when the row is not shaped like one. A rerun keeps its
 * run's id and restarts its clock, so start time orders attempts, then attempt number, then id.
 */
function workflowAttempt(
  row: Row,
  query: { workflow: string; baseBranch: string; sha: string },
): Attempt | null {
  const { id, head_sha: headSha, head_branch: headBranch, path, status, conclusion } = row;
  const attempt = row.run_attempt ?? 1;
  const startedAt = row.run_started_at ?? row.created_at;
  const started = typeof startedAt === 'string' ? Date.parse(startedAt) : Number.NaN;
  if (
    typeof id !== 'number' ||
    typeof headSha !== 'string' ||
    (typeof headBranch !== 'string' && headBranch !== null) ||
    typeof path !== 'string' ||
    typeof status !== 'string' ||
    (typeof conclusion !== 'string' && conclusion !== null) ||
    typeof attempt !== 'number' ||
    Number.isNaN(started)
  ) {
    return null;
  }
  const file = `.github/workflows/${query.workflow}`;
  return {
    label: `run ${id} (attempt ${attempt}) of workflow ${query.workflow}`,
    matches:
      sameSha(headSha, query.sha) &&
      headBranch === query.baseBranch &&
      // A ref suffix after the file name is tolerated; any other path is another workflow.
      (path === file || path.startsWith(`${file}@`)),
    status,
    conclusion,
    rank: [started, attempt, id],
  };
}

/** A check run as an attempt, or null. A rerun is a new check run, so the id alone orders them. */
function checkAttempt(row: Row, query: { check: string; sha: string }): Attempt | null {
  const { id, name, head_sha: headSha, status, conclusion } = row;
  if (
    typeof id !== 'number' ||
    typeof name !== 'string' ||
    typeof headSha !== 'string' ||
    typeof status !== 'string' ||
    (typeof conclusion !== 'string' && conclusion !== null)
  ) {
    return null;
  }
  return {
    label: `check run ${id} of '${query.check}'`,
    matches: sameSha(headSha, query.sha) && name === query.check,
    status,
    conclusion,
    rank: [0, 0, id],
  };
}

const newer = (a: Attempt, b: Attempt) =>
  a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1] || a.rank[2] - b.rank[2];

/**
 * What GitHub records about the deploy of `sha`, as one of five states with a reason. It never
 * throws: a refused query, a failed read, a partial list, and a row it does not understand all
 * read `unreadable`.
 */
export function readDeployEvidence(
  query: DeployQuery,
  reads: DeployReads = ghDeployReads(),
): DeployEvidence {
  const { repo, baseBranch } = query;
  const unreadable = (reason: string): DeployEvidence => ({ state: 'unreadable', reason });
  const [fault] = deploySignalFaults(query.signal);
  if (fault) return unreadable(fault);
  if (typeof repo !== 'string' || !REPO.test(repo))
    return unreadable(`'${String(repo)}' is not a repository as owner/name`);
  if (typeof query.sha !== 'string' || !FULL_SHA.test(query.sha.toLowerCase()))
    return unreadable(`'${String(query.sha)}' is not a full commit SHA`);
  const sha = query.sha.toLowerCase();
  const short = sha.slice(0, 12);
  const { workflow, check } = query.signal as { workflow?: string; check?: string };

  let where: string;
  let key: string;
  let read: (page: Page) => unknown;
  let toAttempt: (row: Row) => Attempt | null;
  if (workflow !== undefined) {
    if (typeof baseBranch !== 'string' || baseBranch === '')
      return unreadable('a workflow signal needs the base branch its runs are on');
    where = `workflow ${workflow} on ${baseBranch} for ${short}`;
    key = 'workflow_runs';
    read = (page) => reads.workflowRuns({ repo, workflow, branch: baseBranch, sha, ...page });
    toAttempt = (row) => workflowAttempt(row, { workflow, baseBranch, sha });
  } else {
    const name = check as string;
    where = `check '${name}' on ${short}`;
    key = 'check_runs';
    read = (page) => reads.checkRuns({ repo, check: name, sha, ...page });
    toAttempt = (row) => checkAttempt(row, { check: name, sha });
  }

  let rows: Row[] | string;
  try {
    rows = readAll(key, read);
  } catch (error) {
    return unreadable(`could not read ${where}: ${thrownReason(error)}`);
  }
  if (typeof rows === 'string') return unreadable(`could not read ${where}: ${rows}`);
  const attempts = rows.map(toAttempt);
  if (attempts.includes(null))
    return unreadable(`could not read ${where}: a result is not shaped like one`);

  const newest = attempts
    .filter((attempt): attempt is Attempt => attempt?.matches === true)
    .sort(newer)
    .at(-1);
  if (!newest) return { state: 'missing', reason: `GitHub lists no ${where}` };
  const of = `${newest.label} for ${short}`;
  if (newest.status !== 'completed')
    return { state: 'pending', reason: `${of} is ${newest.status}` };
  if (newest.conclusion === 'success') return { state: 'success', reason: `${of} succeeded` };
  return {
    state: 'unsuccessful',
    reason: `${of} completed with ${newest.conclusion ? `conclusion ${newest.conclusion}` : 'no conclusion'}`,
  };
}
