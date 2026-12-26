import { describe, expect, it } from 'bun:test';
import { refillingPool } from '../../fix-github-issue/lib/pool.ts';
import { type AdmissionPlacement, type Admitted, createAdmission } from './admission.ts';

/**
 * A tracker small enough to read at a glance: issues with an optional size, blockers, and a state.
 * Placement follows the reconcile order the loop uses: a blocker not closed as completed waits (W1),
 * then no size is the Inbox (A1), over the ceiling is To carve (C1), otherwise Ready (B1). Ahead of
 * those, a dead letter is in the review dead-letter queue (Q4), and an open pull request puts the
 * card in Ready for review (E1).
 */
type Fake = {
  number: number;
  size?: number;
  blockers: number[];
  closed?: 'COMPLETED' | 'NOT_PLANNED';
  sizeOnAppraisal?: number;
  carveInto?: Fake[];
  /** The open pull request that owns the issue. */
  pull?: number;
  /** True while the issue carries a dead-letter label. */
  dead?: boolean;
  /** False when the pull request is not the loop's to resume; the run's selection leaves it. */
  resumable?: boolean;
};
type Issue = {
  number: number;
  blockedBy: { nodes: Array<{ number: number; state: string; stateReason: string | null }> };
};
const CEILING = 5;

function world(
  fakes: Fake[],
  opts: {
    limit?: number;
    appraiseLimit?: number;
    lockHeld?: boolean;
    /** What else happens on the tracker while a round of sizing runs; `round` counts from 1. */
    duringAppraisal?: (fakes: Map<number, Fake>, round: number) => void;
  } = {},
) {
  const byNumber = new Map(fakes.map((f) => [f.number, f]));
  const lines: string[] = [];
  const worked: number[] = [];
  /** The pull requests handed to a worker as resumes, in order. */
  const resumed: number[] = [];
  /** The card numbers each call of the resume selection was given. */
  const offered: number[][] = [];
  let stopping = false;
  let rounds = 0;
  const issueOf = (f: Fake): Issue => ({
    number: f.number,
    blockedBy: {
      nodes: f.blockers.map((b) => {
        const blocker = byNumber.get(b)!;
        return {
          number: b,
          state: blocker.closed ? 'CLOSED' : 'OPEN',
          stateReason: blocker.closed ?? null,
        };
      }),
    },
  });
  const place = async (): Promise<AdmissionPlacement<Issue>> => {
    const placement: AdmissionPlacement<Issue> = new Map();
    for (const f of byNumber.values()) {
      if (f.closed) continue;
      const issue = issueOf(f);
      const lane = f.dead
        ? 'Q4'
        : f.pull !== undefined
          ? 'E1'
          : issue.blockedBy.nodes.some(
                (b) => !(b.state === 'CLOSED' && b.stateReason === 'COMPLETED'),
              )
            ? 'W1'
            : f.size === undefined
              ? 'A1'
              : f.size > CEILING
                ? 'C1'
                : 'B1';
      placement.set(f.number, { lane, why: lane, issue });
    }
    return placement;
  };
  const admission = createAdmission<Issue, { number: number }>({
    limit: opts.limit ?? 100,
    appraiseLimit: opts.appraiseLimit ?? 100,
    canAppraise: () => true,
    stopping: () => stopping,
    fetchBase: () => {},
    place,
    appraise: async (placement, skip, limit) => {
      if (opts.lockHeld) return null;
      const inbox = [...placement.values()]
        .filter(({ lane, issue }) => lane === 'A1' && !skip(issue))
        .slice(0, limit);
      for (const { issue } of inbox) {
        const f = byNumber.get(issue.number)!;
        f.size = f.sizeOnAppraisal ?? 3;
        // An oversized card goes to the knife, whose children arrive unsized.
        if (f.size > CEILING)
          for (const child of f.carveInto ?? []) byNumber.set(child.number, { ...child });
      }
      rounds += 1;
      opts.duringAppraisal?.(byNumber, rounds);
      return inbox.map(({ issue }) => issue.number);
    },
    select: (placement) =>
      [...placement.values()]
        .filter(({ lane }) => lane === 'B1')
        .map(({ issue }) => issue)
        .sort((a, b) => a.number - b.number),
    deadLetter: (issue) => byNumber.get(issue.number)!.dead === true,
    resumable: (lifted) => {
      offered.push([...lifted.keys()]);
      return [...lifted.values()]
        .filter(
          ({ lane, issue }) => lane === 'E1' && byNumber.get(issue.number)!.resumable !== false,
        )
        .map(({ issue }) => ({ issue, pull: { number: byNumber.get(issue.number)!.pull! } }));
    },
    log: (line) => lines.push(line),
  });
  /**
   * Runs the work phase as the loop does: the dead letters standing at the start are recorded, then
   * the start batch, then the pool refilled by admission. `work` is the lane, called with the pull
   * request when the hand-off is a resume.
   */
  const run = async (
    work: (n: number, pull?: number) => void = (n) => (byNumber.get(n)!.closed = 'COMPLETED'),
  ) => {
    const start = await place();
    admission.see(start);
    const batch = [...start.values()]
      .filter(({ lane }) => lane === 'B1')
      .map(({ issue }) => issue)
      .slice(0, opts.limit ?? 100);
    admission.start(batch.map((i) => i.number));
    await refillingPool(
      batch.map((issue): Admitted<Issue, { number: number }> => ({ issue })),
      2,
      async ({ issue, pull }) => {
        await new Promise((resolve) => setTimeout(resolve, 1));
        worked.push(issue.number);
        if (pull) resumed.push(pull.number);
        work(issue.number, pull?.number);
      },
      admission.admit,
    );
  };
  return {
    run,
    worked,
    resumed,
    offered,
    lines,
    admission,
    stop: () => (stopping = true),
    fakes: byNumber,
  };
}

describe('mid-run admission', () => {
  it('works a dependent in the run that merged its blocker', async () => {
    const w = world([
      { number: 1, size: 3, blockers: [] },
      { number: 2, size: 3, blockers: [1] },
    ]);
    await w.run();
    expect(w.worked).toEqual([1, 2]);
    expect(w.lines.some((l) => l.startsWith('#2  admitted mid-run'))).toBe(true);
  });

  it('appraises an unsized dependent once its blocker closes, then works it', async () => {
    const w = world([
      { number: 1, size: 3, blockers: [] },
      { number: 2, blockers: [1] },
    ]);
    await w.run();
    expect(w.worked).toEqual([1, 2]);
    expect([...w.admission.appraised]).toEqual([2]);
  });

  it('leaves a freed dependent over the ceiling for the knife', async () => {
    const w = world([
      { number: 1, size: 3, blockers: [] },
      { number: 2, blockers: [1], sizeOnAppraisal: 8 },
    ]);
    await w.run();
    expect(w.worked).toEqual([1]);
    expect(w.fakes.get(2)!.size).toBe(8);
  });

  it('sizes and works what the knife carved out of a freed card, two levels down, before the run ends', async () => {
    const grandchild = { number: 20, blockers: [] };
    const child = { number: 10, blockers: [], sizeOnAppraisal: 8, carveInto: [grandchild] };
    // No sibling settles after the carving, so only the refill's own repeated sizing reaches #20.
    const w = world([
      { number: 1, size: 3, blockers: [] },
      { number: 2, blockers: [1], sizeOnAppraisal: 8, carveInto: [child] },
    ]);
    await w.run();
    expect(w.worked).toEqual([1, 20]);
    expect([...w.admission.appraised].sort((a, b) => a - b)).toEqual([2, 10, 20]);
  });

  it('frees a dependent only when every blocker has closed', async () => {
    const w = world([
      { number: 1, size: 3, blockers: [] },
      { number: 2, size: 3, blockers: [] },
      { number: 3, size: 3, blockers: [1, 2] },
    ]);
    await w.run();
    expect(w.worked.slice(0, 2).sort()).toEqual([1, 2]);
    expect(w.worked).toHaveLength(3);
    expect(w.worked[2]).toBe(3);
  });

  it('works a chain in one run, and counts every admission against the limit', async () => {
    const chain = () =>
      [1, 2, 3, 4, 5].map((n) => ({ number: n, size: 3, blockers: n === 1 ? [] : [n - 1] }));
    const all = world(chain());
    await all.run();
    expect(all.worked).toEqual([1, 2, 3, 4, 5]);
    const limited = world(chain(), { limit: 2 });
    await limited.run();
    expect(limited.worked).toEqual([1, 2]);
  });

  it('does not take an issue again when its lane settled without closing it', async () => {
    const w = world([{ number: 1, size: 3, blockers: [] }]);
    await w.run(() => {}); // a busy claim or a failed worker: the issue stays open and Ready
    expect(w.worked).toEqual([1]);
  });

  it('says once that a dependent waits on a blocker closed not planned, and does not admit it', async () => {
    const w = world([
      { number: 1, size: 3, blockers: [] },
      { number: 2, size: 3, blockers: [1] },
    ]);
    await w.run((n) => (w.fakes.get(n)!.closed = 'NOT_PLANNED'));
    expect(w.worked).toEqual([1]);
    expect(
      w.lines.filter((l) => l.startsWith('#2  waits on #1, closed without completing')),
    ).toHaveLength(1);
  });

  it('sizes nothing mid-run while another process holds the appraisal lock', async () => {
    const w = world(
      [
        { number: 1, size: 3, blockers: [] },
        { number: 2, blockers: [1] },
      ],
      { lockHeld: true },
    );
    await w.run();
    expect(w.worked).toEqual([1]);
    expect(w.lines.some((l) => l.includes('the appraisal lock is held elsewhere'))).toBe(true);
  });

  it('keeps one appraisal budget across the run', async () => {
    const w = world(
      [
        { number: 1, size: 3, blockers: [] },
        { number: 2, blockers: [1] },
        { number: 3, blockers: [1] },
      ],
      { appraiseLimit: 1 },
    );
    await w.run();
    expect(w.admission.appraised.size).toBe(1);
    expect(w.worked).toHaveLength(2);
  });

  it('admits nothing once the run is stopping', async () => {
    const w = world([
      { number: 1, size: 3, blockers: [] },
      { number: 2, size: 3, blockers: [1] },
    ]);
    await w.run((n) => {
      w.fakes.get(n)!.closed = 'COMPLETED';
      w.stop();
    });
    expect(w.worked).toEqual([1]);
  });
});

describe('a dead letter a person lifts during the run', () => {
  /** A lane that ends in a review dead letter: the pull request stays open and the issue is held. */
  const deadLetter = (w: ReturnType<typeof world>, n: number, pull: number) => {
    const f = w.fakes.get(n)!;
    f.pull = pull;
    f.dead = true;
  };
  const close = (w: ReturnType<typeof world>, n: number) => {
    w.fakes.get(n)!.closed = 'COMPLETED';
  };

  it('resumes the pull request in the run that dead-lettered it, once a later lane settles', async () => {
    // #2 waits on #1, so the refill after #1 settles sees the letter before the lift.
    const w = world([
      { number: 1, size: 3, blockers: [] },
      { number: 2, size: 3, blockers: [1] },
      { number: 3, size: 3, blockers: [2] },
    ]);
    await w.run((n, pull) => {
      if (n === 1 && pull === undefined) {
        deadLetter(w, 1, 11);
        w.fakes.get(2)!.blockers = [];
        return;
      }
      if (n === 2) w.fakes.get(1)!.dead = false; // a person removes the label while #2 is worked
      close(w, n);
    });
    expect(w.worked).toEqual([1, 2, 1, 3]);
    expect(w.resumed).toEqual([11]);
    expect(w.lines).toContain('#1  resumed mid-run: its dead letter was lifted (E1)');
    // Only the lifted card is put to the resume selection, and only once.
    expect(w.offered).toEqual([[1]]);
  });

  it('leaves a dead letter nobody lifted where it is', async () => {
    const w = world([
      { number: 1, size: 3, blockers: [] },
      { number: 2, size: 3, blockers: [] },
    ]);
    await w.run((n) => (n === 1 ? deadLetter(w, 1, 11) : close(w, n)));
    expect(w.worked.sort()).toEqual([1, 2]);
    expect(w.resumed).toEqual([]);
    expect(w.offered).toEqual([]);
  });

  it('resumes a letter that was dead when the run started and is lifted before the first refill', async () => {
    const w = world([
      { number: 1, size: 3, blockers: [], pull: 11, dead: true },
      { number: 2, size: 3, blockers: [] },
    ]);
    await w.run((n) => {
      if (n === 2) w.fakes.get(1)!.dead = false;
      close(w, n);
    });
    expect(w.worked).toEqual([2, 1]);
    expect(w.resumed).toEqual([11]);
  });

  it('does not resume a pull request with no driver that never was a dead letter in this run', async () => {
    // #1 has an open pull request from the start; #2's lane settles with one and no hold.
    const w = world([
      { number: 1, size: 3, blockers: [], pull: 11 },
      { number: 2, size: 3, blockers: [] },
      { number: 3, size: 3, blockers: [] },
    ]);
    await w.run((n) => {
      if (n === 2) w.fakes.get(2)!.pull = 12;
      else close(w, n);
    });
    expect(w.worked.sort()).toEqual([2, 3]);
    expect(w.resumed).toEqual([]);
    expect(w.offered).toEqual([]);
  });

  it('resumes once for a lift: a resume that settles with nothing held is not taken again', async () => {
    const w = world([
      { number: 1, size: 3, blockers: [] },
      { number: 2, size: 3, blockers: [1] },
      { number: 3, size: 3, blockers: [2] },
      { number: 4, size: 3, blockers: [3] },
    ]);
    await w.run((n, pull) => {
      if (n === 1 && pull === undefined) {
        deadLetter(w, 1, 11);
        w.fakes.get(2)!.blockers = [];
        return;
      }
      if (n === 1) return; // the resume leaves the pull request open, with no hold
      if (n === 2) w.fakes.get(1)!.dead = false;
      close(w, n);
    });
    // The resume of #1 and #3 are admitted together; #4 follows, and #1 is not asked about again.
    expect(w.worked).toEqual([1, 2, 1, 3, 4]);
    expect(w.resumed).toEqual([11]);
    expect(w.offered).toEqual([[1]]);
  });

  it('resumes again when the resume is itself dead-lettered and that letter is lifted', async () => {
    // #3 waits on #1, which never closes before the end, so each step is freed by hand.
    const w = world([
      { number: 1, size: 3, blockers: [] },
      { number: 2, size: 3, blockers: [1] },
      { number: 3, size: 3, blockers: [1] },
    ]);
    let turns = 0;
    await w.run((n, pull) => {
      if (n !== 1) {
        w.fakes.get(1)!.dead = false; // #2 and #3 each lift the letter standing when they run
        close(w, n);
        return;
      }
      turns += 1;
      if (turns === 3) return close(w, 1);
      deadLetter(w, 1, 11); // the first attempt, and the first resume, each end in a letter
      w.fakes.get(pull === undefined ? 2 : 3)!.blockers = [];
    });
    expect(w.worked).toEqual([1, 2, 1, 3, 1]);
    expect(w.resumed).toEqual([11, 11]);
  });

  it('spends the lift on a pull request the selection refuses, so it is asked about once', async () => {
    const w = world([
      { number: 1, size: 3, blockers: [] },
      { number: 2, size: 3, blockers: [1] },
      { number: 3, size: 3, blockers: [2] },
    ]);
    await w.run((n) => {
      if (n === 1) {
        deadLetter(w, 1, 11);
        w.fakes.get(1)!.resumable = false; // a person's own pull request, say
        w.fakes.get(2)!.blockers = [];
        return;
      }
      if (n === 2) w.fakes.get(1)!.dead = false;
      close(w, n);
      if (n === 2) w.fakes.get(3)!.blockers = [];
    });
    expect(w.worked).toEqual([1, 2, 3]);
    expect(w.resumed).toEqual([]);
    expect(w.offered).toEqual([[1]]);
  });

  /** What a refill handed out: the issue, and the pull request when the hand-off is a resume. */
  const handOffs = (admitted: Array<Admitted<Issue, { number: number }>>) =>
    admitted.map(({ issue, pull }) => (pull ? [issue.number, pull.number] : [issue.number]));

  it('resumes a letter lifted while the refill sizes, when only the placement before the sizing showed it', async () => {
    // The run wrote the letter on #7 after its start, so nothing recorded it before this refill.
    // The refill's first placement shows it; the sizing of #8 replaces that placement, and the
    // label is gone from the next one.
    const w = world(
      [
        { number: 7, size: 3, blockers: [], pull: 9, dead: true },
        { number: 8, blockers: [] },
      ],
      { duringAppraisal: (fakes) => (fakes.get(7)!.dead = false) },
    );
    expect(handOffs(await w.admission.admit())).toEqual([[7, 9], [8]]);
    expect(w.lines).toContain('#7  resumed mid-run: its dead letter was lifted (E1)');
    // Once for the lift: the next refill has nothing.
    expect(handOffs(await w.admission.admit())).toEqual([]);
    expect(w.offered).toEqual([[7]]);
  });

  it('resumes a letter that only a placement between two rounds of sizing showed', async () => {
    // #8 goes to the knife and its child #10 arrives unsized, so the refill sizes twice. Another
    // lane writes the letter on #7 during the first round, and a person lifts it during the second.
    const w = world(
      [
        { number: 7, size: 3, blockers: [], pull: 9 },
        { number: 8, blockers: [], sizeOnAppraisal: 8, carveInto: [{ number: 10, blockers: [] }] },
      ],
      { duringAppraisal: (fakes, round) => (fakes.get(7)!.dead = round === 1) },
    );
    expect(handOffs(await w.admission.admit())).toEqual([[7, 9], [10]]);
    expect(w.offered).toEqual([[7]]);
  });

  it('judges a lift by the newest placement: a letter written again under the sizing is not resumed', async () => {
    // Lifted during the first round of sizing, dead-lettered again during the second.
    const w = world(
      [
        { number: 7, size: 3, blockers: [], pull: 9, dead: true },
        { number: 8, blockers: [], sizeOnAppraisal: 8, carveInto: [{ number: 10, blockers: [] }] },
      ],
      { duringAppraisal: (fakes, round) => (fakes.get(7)!.dead = round === 2) },
    );
    expect(handOffs(await w.admission.admit())).toEqual([[10]]);
    expect(w.offered).toEqual([]);
    // The second letter is still watched, so its lift is taken up.
    w.fakes.get(7)!.dead = false;
    expect(handOffs(await w.admission.admit())).toEqual([[7, 9]]);
    expect(w.offered).toEqual([[7]]);
  });

  it('puts nothing to the selection for a lifted card the newest placement no longer holds', async () => {
    // Lifted during the first round of sizing, and its issue closed during the second.
    const w = world(
      [
        { number: 7, size: 3, blockers: [], pull: 9, dead: true },
        { number: 8, blockers: [], sizeOnAppraisal: 8, carveInto: [{ number: 10, blockers: [] }] },
      ],
      {
        duringAppraisal: (fakes, round) => {
          if (round === 1) fakes.get(7)!.dead = false;
          else fakes.get(7)!.closed = 'COMPLETED';
        },
      },
    );
    expect(handOffs(await w.admission.admit())).toEqual([[10]]);
    expect(w.offered).toEqual([]);
  });

  it('counts a resume against the limit, and says so when the limit leaves one out', async () => {
    const chain = () => [
      { number: 1, size: 3, blockers: [] as number[] },
      { number: 2, size: 3, blockers: [1] },
      { number: 3, size: 3, blockers: [2] },
    ];
    const lane = (w: ReturnType<typeof world>) => (n: number, pull?: number) => {
      if (n === 1 && pull === undefined) {
        deadLetter(w, 1, 11);
        w.fakes.get(2)!.blockers = [];
        return;
      }
      if (n === 2) w.fakes.get(1)!.dead = false;
      close(w, n);
    };
    // Three hand-offs: #1, #2, and the resume of #1. #3 is Ready and over the limit.
    const three = world(chain(), { limit: 3 });
    await three.run(lane(three));
    expect(three.worked).toEqual([1, 2, 1]);
    expect(three.resumed).toEqual([11]);

    // Two hand-offs are spent before the lift is seen, so the refill is not asked to place at all.
    const two = world(chain(), { limit: 2 });
    await two.run(lane(two));
    expect(two.worked).toEqual([1, 2]);
    expect(two.resumed).toEqual([]);

    // Room for one, and two letters lifted: the first is resumed and the second is named.
    const both = world(
      [
        { number: 1, size: 3, blockers: [], pull: 11, dead: true },
        { number: 2, size: 3, blockers: [], pull: 12, dead: true },
        { number: 3, size: 3, blockers: [] },
      ],
      { limit: 2 },
    );
    await both.run((n) => {
      if (n === 3) for (const dead of [1, 2]) both.fakes.get(dead)!.dead = false;
      close(both, n);
    });
    expect(both.worked).toEqual([3, 1]);
    expect(both.lines).toContain(
      "#2  not resumed: its dead letter was lifted, but this run's limit of 2 is spent (--limit raises it)",
    );
  });
});

describe("the start's second batch, taken beside the lanes the first one started", () => {
  const ready = (numbers: number[]): Fake[] =>
    numbers.map((number) => ({ number, size: 3, blockers: [] }));
  const offer = (number: number, pull?: number): Admitted<Issue, { number: number }> => ({
    issue: { number, blockedBy: { nodes: [] } },
    ...(pull === undefined ? {} : { pull: { number: pull } }),
  });
  const numbers = (items: Array<Admitted<Issue, { number: number }>>) =>
    items.map(({ issue, pull }) =>
      pull ? `#${issue.number} PR #${pull.number}` : `#${issue.number}`,
    );

  it('takes what the first batch did not, in the order offered, and a refill repeats neither batch', async () => {
    const w = world(ready([1, 2, 3]));
    w.admission.start([1]);
    const { taken, over } = w.admission.take([offer(3, 13), offer(1), offer(2)]);
    expect(numbers(taken)).toEqual(['#3 PR #13', '#2']);
    expect(over).toEqual([]);
    expect([...w.admission.dispatched]).toEqual([1, 3, 2]);
    // All three are still Ready on the tracker; none is new to this run.
    expect(await w.admission.admit()).toEqual([]);
  });

  it('counts both batches against the limit, and returns what only the limit left out', async () => {
    const w = world(ready([1, 2, 3, 4, 5, 6]), { limit: 3 });
    w.admission.start([1, 2]);
    const { taken, over } = w.admission.take([offer(5, 15), offer(6, 16), offer(1), offer(3)]);
    expect(numbers(taken)).toEqual(['#5 PR #15']);
    // #1 was handed out by the first batch, so the limit is not what kept it out.
    expect(numbers(over)).toEqual(['#6 PR #16', '#3']);
    expect([...w.admission.dispatched]).toEqual([1, 2, 5]);
    // The limit is spent: the refill does not read the tracker, and #4 waits with the rest.
    expect(await w.admission.admit()).toEqual([]);
  });

  it('leaves the limit a later refill has, and counts what it took', async () => {
    const w = world(ready([1, 2, 3, 4]), { limit: 3 });
    w.admission.start([1]);
    expect(numbers(w.admission.take([offer(2)]).taken)).toEqual(['#2']);
    // Room for one more: the refill admits #3 and leaves #4.
    expect((await w.admission.admit()).map(({ issue }) => issue.number)).toEqual([3]);
    expect(await w.admission.admit()).toEqual([]);
  });

  it('takes an issue once, however often it is offered', () => {
    const w = world(ready([1]));
    const { taken, over } = w.admission.take([offer(1, 11), offer(1)]);
    expect(numbers(taken)).toEqual(['#1 PR #11']);
    expect(over).toEqual([]);

    // Offered twice with the limit spent, it is left out once.
    const spent = world(ready([1, 2]), { limit: 1 });
    spent.admission.start([1]);
    const second = spent.admission.take([offer(2, 12), offer(2)]);
    expect(second.taken).toEqual([]);
    expect(numbers(second.over)).toEqual(['#2 PR #12']);
  });

  it('takes nothing when the first batch spent the limit', () => {
    const w = world(ready([1, 2, 3]), { limit: 2 });
    w.admission.start([1, 2]);
    const { taken, over } = w.admission.take([offer(3)]);
    expect(taken).toEqual([]);
    expect(numbers(over)).toEqual(['#3']);
    expect([...w.admission.dispatched]).toEqual([1, 2]);
  });
});
