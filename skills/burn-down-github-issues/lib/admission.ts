/**
 * Mid-run admission: the work phase's refill. A run's work list used to be fixed when the run
 * started, so anything the run itself made eligible (a dependent whose blocker it merged, a child
 * the knife carved, a trunk's released remainder) waited for the next run. After a lane settles,
 * and once more before the run calls itself idle, the backlog is placed again from the tracker and
 * what is newly Ready joins the run. Placement, holds, claims, blockers, and the size ceiling decide
 * exactly as they do at the start; this module only decides what is new and what the budgets allow.
 *
 * One kind of work comes back rather than arriving new: a dead letter with a pull request, once a
 * person lifts it. Removing the label is the redrive its note promises, so the refill resumes that
 * pull request in the run that is going, not at the next start. Only a lift this run watched
 * counts: a placement of this run showed the letter, and a later one shows it gone. Every other
 * pull request with no driver still waits for the next start, so a lane that settled without
 * closing its issue is not taken again by the run that just left it.
 */

/** The slice of a placement this module reads: the lane each issue is in, and why. */
export type PlacedIssue = {
  number: number;
  blockedBy?: {
    nodes: Array<{ number: number; state: string; stateReason?: string | null }>;
  } | null;
};
export type AdmissionPlacement<I extends PlacedIssue> = Map<
  number,
  { lane: string; why: string; issue: I }
>;

/** One piece of admitted work: an issue for a first attempt, or with `pull` a pull request to resume. */
export type Admitted<I extends PlacedIssue, P = never> = { issue: I; pull?: P };

export type AdmissionDeps<I extends PlacedIssue, P = never> = {
  /** `--limit`: every hand-off to a worker this run counts, the first batch and every resume included. */
  limit: number;
  /** `--appraise-limit`: every issue appraised this run counts. */
  appraiseLimit: number;
  /** False under `--no-appraise`, a dry run, or when the start of the run could not size. */
  canAppraise: () => boolean;
  stopping: () => boolean;
  /** Fetch the base, so appraisers judge, and lanes branch from, what the last merge left. */
  fetchBase: () => void;
  /** Place the backlog from the tracker (the run's `placeBacklog(allIssues())`). */
  place: () => Promise<AdmissionPlacement<I>>;
  /**
   * Appraise the inbox lane, leaving out `skip`, at most `limit` issues; the numbers it appraised,
   * or null when the appraisal lock is held elsewhere and this pass must not size anything.
   */
  appraise: (
    placement: AdmissionPlacement<I>,
    skip: (issue: I) => boolean,
    limit: number,
  ) => Promise<number[] | null>;
  /** The run's selection over Ready, in its order, without logging every exclusion again. */
  select: (placement: AdmissionPlacement<I>) => I[];
  /** True when the issue carries a dead-letter label: the tracker's fact, not the card's lane. */
  deadLetter: (issue: I) => boolean;
  /**
   * The run's selection over pull requests with no driver, in its order, with the pull request each
   * one resumes. It is handed only the cards whose dead letter was lifted, never the whole placement.
   */
  resumable: (lifted: AdmissionPlacement<I>) => Array<{ issue: I; pull: P }>;
  log: (line: string) => void;
};

export type Admission<I extends PlacedIssue, P = never> = {
  /** Issues handed to a worker this run. */
  readonly dispatched: Set<number>;
  /** Issues appraised this run. */
  readonly appraised: Set<number>;
  /** Records the start-of-run batch, so the refill neither repeats it nor forgets it in the budget. */
  start: (issues: Iterable<number>) => void;
  /** Records the dead letters a placement shows, so a later lift is told from a card that never was one. */
  see: (placement: AdmissionPlacement<I>) => void;
  /**
   * The refill, within the budgets: newly eligible issues, each admitted at most once per run, and
   * ahead of them the pull requests whose dead letter was lifted, each resumed once per lift.
   */
  admit: () => Promise<Array<Admitted<I, P>>>;
};

/** Rounds of sizing one refill makes: freed cards, then children their carving created, and so on. */
export const MAX_APPRAISAL_PASSES = 4;

export function createAdmission<I extends PlacedIssue, P = never>(
  deps: AdmissionDeps<I, P>,
): Admission<I, P> {
  const dispatched = new Set<number>();
  const appraised = new Set<number>();
  const reportedStuck = new Set<number>();
  /** Issues a placement of this run showed as dead letters, until one shows the letter gone. */
  const deadLetters = new Set<number>();
  /** Hand-offs to a worker this run. A resume counts again, so it is not the size of `dispatched`. */
  let handed = 0;

  /**
   * Records the dead letters `placement` shows and returns the cards whose letter was lifted since
   * an earlier placement showed it. A lift is reported once: the card is forgotten as a dead letter
   * here, so one that is not resumed now waits for the next start like any other.
   */
  const watch = (placement: AdmissionPlacement<I>): AdmissionPlacement<I> => {
    const lifted: AdmissionPlacement<I> = new Map();
    for (const [number, placed] of placement) {
      if (deps.deadLetter(placed.issue)) deadLetters.add(number);
      else if (deadLetters.delete(number)) lifted.set(number, placed);
    }
    return lifted;
  };

  /**
   * A card waiting on a blocker closed without completing never leaves W1 by itself (that branch of
   * `BLOCKER_CLOSED` is not built), so the run says so once instead of leaving it silent.
   */
  const reportStuck = (placement: AdmissionPlacement<I>) => {
    for (const { lane, issue } of placement.values()) {
      if (lane !== 'W1' || reportedStuck.has(issue.number)) continue;
      const blockers = issue.blockedBy?.nodes ?? [];
      if (blockers.length === 0 || blockers.some((b) => b.state !== 'CLOSED')) continue;
      const dead = blockers.filter((b) => b.stateReason !== 'COMPLETED').map((b) => `#${b.number}`);
      if (dead.length === 0) continue;
      reportedStuck.add(issue.number);
      deps.log(
        `#${issue.number}  waits on ${dead.join(', ')}, closed without completing; a person decides whether it still applies`,
      );
    }
  };

  return {
    dispatched,
    appraised,
    start: (issues) => {
      for (const n of issues) {
        dispatched.add(n);
        handed += 1;
      }
    },
    see: (placement) => {
      for (const { issue } of placement.values())
        if (deps.deadLetter(issue)) deadLetters.add(issue.number);
    },
    admit: async () => {
      if (deps.stopping()) return [];
      const room = deps.limit - handed;
      if (room <= 0) return [];
      deps.fetchBase();
      let placement = await deps.place();
      reportStuck(placement);
      // Sizing can create work: an oversized card goes to the knife, whose children arrive unsized.
      // Size again until nothing new is unsized, so a refill asked at idle does not end the run with
      // freshly carved children nobody will appraise.
      for (let pass = 0; pass < MAX_APPRAISAL_PASSES; pass++) {
        const budget = deps.appraiseLimit - appraised.size;
        const unsized = [...placement.values()].some(
          ({ lane, issue }) => lane === 'A1' && !appraised.has(issue.number),
        );
        if (!unsized || budget <= 0 || !deps.canAppraise() || deps.stopping()) break;
        const sized = await deps.appraise(
          placement,
          (issue) => appraised.has(issue.number),
          budget,
        );
        if (sized === null) {
          deps.log(
            'the appraisal lock is held elsewhere; cards freed mid-run are sized by the next run',
          );
          break;
        }
        for (const n of sized) appraised.add(n);
        placement = await deps.place();
        if (sized.length === 0) break;
      }
      if (deps.stopping()) return [];
      // Finished work first, as at the start: a lifted dead letter's pull request ahead of anything new.
      const lifted = watch(placement);
      const eligible: Array<Admitted<I, P>> = [
        ...(lifted.size > 0 ? deps.resumable(lifted) : []),
        ...deps
          .select(placement)
          .filter((issue) => !dispatched.has(issue.number))
          .map((issue) => ({ issue })),
      ];
      // The lift was spent above, so a resume the limit leaves out is said, not silently dropped.
      for (const { issue, pull } of eligible.slice(room))
        if (pull)
          deps.log(
            `#${issue.number}  not resumed: its dead letter was lifted, but this run's limit of ${deps.limit} is spent (--limit raises it)`,
          );
      const admitted = eligible.slice(0, room);
      for (const { issue, pull } of admitted) {
        dispatched.add(issue.number);
        handed += 1;
        const why = placement.get(issue.number)?.why;
        deps.log(
          pull
            ? `#${issue.number}  resumed mid-run: its dead letter was lifted (${why ?? 'a pull request with no driver'})`
            : `#${issue.number}  admitted mid-run: ${why ?? 'Ready'}`,
        );
      }
      return admitted;
    },
  };
}
