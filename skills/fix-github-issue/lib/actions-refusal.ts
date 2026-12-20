/**
 * Account refusals: whether a failed required check failed because GitHub Actions refused to start
 * its job for a reason on the account (failed payments, a spending limit, an Actions budget), not
 * because of the code.
 *
 * A refused job reports the same `failure` conclusion as a broken build; what tells them apart is
 * the annotation GitHub leaves on the check run. This module reads those annotations and
 * classifies them. It decides nothing about a landing: its consumer is `awaitGreenChecks` in
 * pipeline.ts, which keeps its own `checks failed` result whenever this answers null.
 *
 * The contract, for that consumer:
 *
 * - In: the repository, the landing head, the names of the required checks the gate saw fail on
 *   that head, and the tracker read the gate already injects (`io.read`).
 * - Out: an `ActionsRefusal` when at least one of those checks carries a recognized refusal, and
 *   null otherwise. Null is "no recognized refusal", never "the code is at fault": evidence that is
 *   absent, unreadable, malformed, or about something else all answer null, and so does an ordinary
 *   failure.
 * - It never throws and never writes. Every read is a `gh api` GET.
 */

/** A tracker read: a `gh` argv in, its standard output out. The shape `awaitGreenChecks` takes as `io.read`. */
export type TrackerRead = (argv: string[]) => string;

export type ActionsRefusalQuery = {
  /** `owner/name`, as `ctx.project.repo` holds it. */
  repo: string;
  /** The landing head: the commit whose checks failed. Evidence on any other commit is ignored. */
  sha: string;
  /** The names of the required checks that failed on that head. Other checks are never read. */
  failedChecks: string[];
};

/**
 * Why the account was refused, in the words the evidence supports and no narrower. GitHub's most
 * common message names two causes at once (payments failed, or the spending limit); nothing in it
 * says which, so the cause names both. The budget message says only that an Actions budget is
 * preventing further use, not whose budget or how it was reached, so that cause says no more.
 */
export type AccountRefusalCause =
  'billing or spending limit' | 'account locked for a billing issue' | 'Actions budget';

/** One refused check run: which failed check it is, and the annotation that says so. */
export type RefusalEvidence = {
  /** The failed required check's name, one of `failedChecks`. */
  check: string;
  /** The check run on the landing head the annotation was read from. */
  checkRunId: number;
  cause: AccountRefusalCause;
  /** GitHub's annotation message, whitespace collapsed. */
  message: string;
};

export type ActionsRefusal = {
  provider: 'GitHub Actions';
  /** Every distinct cause in `evidence`, in the order first seen. */
  causes: AccountRefusalCause[];
  /** A dead-letter reason: `GitHub Actions refused to run the checks (billing or spending limit)`. */
  reason: string;
  /** One entry for each refused check run; never empty. */
  evidence: RefusalEvidence[];
  /**
   * The failed checks with no recognized refusal. Not a verdict that they ran: their evidence may
   * have been unreadable. The consumer reports these as the ordinary failures it already does.
   */
  unevidenced: string[];
};

/** The app whose check runs are GitHub Actions jobs. A same-named check from another app is not evidence. */
const ACTIONS_APP = 'github-actions';

/** Conclusions the build gate does not call a failure; a run with one of these was not refused. */
const NOT_FAILED = new Set(['success', 'neutral', 'skipped', 'cancelled']);

/**
 * A refusal is one direct statement, and the whole of the message's opening sentence: the job was
 * not started because of the cause, with nothing before the statement and nothing between its two
 * halves. A message that only quotes a refusal (a failed assertion's output) or names an account
 * cause to rule it out is an ordinary failure.
 */
const NOT_STARTED_BECAUSE = 'the job was not started because ';

const CAUSES: ReadonlyArray<{ cause: AccountRefusalCause; wording: string }> = [
  {
    cause: 'billing or spending limit',
    wording: 'recent account payments have failed or your spending limit needs to be increased',
  },
  {
    cause: 'account locked for a billing issue',
    wording: 'your account is locked due to a billing issue',
  },
  {
    cause: 'Actions budget',
    wording: 'an actions budget is preventing further use',
  },
];

/** The account cause an annotation message names, or null when it is not a pre-start account refusal. */
export function refusalCause(message: string): AccountRefusalCause | null {
  const text = message.replace(/\s+/g, ' ').trim().toLowerCase();
  if (!text.startsWith(NOT_STARTED_BECAUSE)) return null;
  const stated = text.slice(NOT_STARTED_BECAUSE.length);
  // The sentence ends at the cause: at the message's end, or at a full stop that ends the message
  // or is followed by another sentence (GitHub's advice on where to look).
  return (
    CAUSES.find(
      ({ wording }) =>
        stated === wording || stated === `${wording}.` || stated.startsWith(`${wording}. `),
    )?.cause ?? null
  );
}

type Row = Record<string, unknown>;

/**
 * One `gh api --paginate --jq` read as its rows: an object to a line, across every page. Null when
 * the read throws or any line is not a JSON object, since half-read evidence is not evidence.
 */
function rows(read: TrackerRead, path: string, jq: string): Row[] | null {
  try {
    return read(['gh', 'api', '--paginate', path, '--jq', jq])
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => {
        const row: unknown = JSON.parse(line);
        if (typeof row !== 'object' || row === null || Array.isArray(row))
          throw new Error('not an object');
        return row as Row;
      });
  } catch {
    return null;
  }
}

/**
 * Reads the annotations of the failed GitHub Actions check runs under `failedChecks` on `sha`, and
 * answers the account refusal they evidence, or null when they evidence none.
 */
export function readActionsRefusal(
  query: ActionsRefusalQuery,
  read: TrackerRead,
): ActionsRefusal | null {
  const names = [...new Set(query.failedChecks)];
  if (!query.repo || !query.sha || names.length === 0) return null;

  // `filter=latest` is GitHub's default, written out: the gate judged the newest run under each
  // name, and a refusal on a run since superseded is not why this landing failed.
  const runs = rows(
    read,
    `repos/${query.repo}/commits/${query.sha}/check-runs?per_page=100&filter=latest`,
    '.check_runs[] | {id, name, sha: .head_sha, conclusion, app: .app.slug}',
  );
  if (!runs) return null;

  const evidence: RefusalEvidence[] = [];
  for (const run of runs) {
    const { id, name, conclusion } = run;
    if (typeof id !== 'number' || !Number.isSafeInteger(id)) continue;
    if (typeof name !== 'string' || !names.includes(name)) continue;
    if (run.sha !== query.sha || run.app !== ACTIONS_APP) continue;
    if (typeof conclusion !== 'string' || conclusion === '') continue;
    if (NOT_FAILED.has(conclusion.toLowerCase())) continue;

    const annotations = rows(
      read,
      `repos/${query.repo}/check-runs/${id}/annotations?per_page=100`,
      '.[] | {message}',
    );
    for (const { message } of annotations ?? []) {
      if (typeof message !== 'string') continue;
      const cause = refusalCause(message);
      if (!cause) continue;
      evidence.push({
        check: name,
        checkRunId: id,
        cause,
        message: message.replace(/\s+/g, ' ').trim(),
      });
      break; // one annotation settles a run
    }
  }
  if (evidence.length === 0) return null;

  const causes = [...new Set(evidence.map((e) => e.cause))];
  return {
    provider: 'GitHub Actions',
    causes,
    reason: `GitHub Actions refused to run the checks (${causes.join('; ')})`,
    evidence,
    unevidenced: names.filter((name) => !evidence.some((e) => e.check === name)),
  };
}
