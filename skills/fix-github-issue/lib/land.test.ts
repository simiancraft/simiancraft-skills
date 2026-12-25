import { describe, expect, it } from 'bun:test';
import { approvedComment, boundaryWaived, landBlocker, standingApproval } from './land.ts';
import { codedComment, latestStep, unprovedComment } from './work-markers.ts';

const BOUNDARY = 'autoMerge is code-only and the change touches code, stored-string';
const at = (minute: number) => `2026-10-28T20:${String(minute).padStart(2, '0')}:00Z`;
const comment = (body: string, minute: number) => ({ body, createdAt: at(minute) });
/** The run's point ceiling; the tests about the park give no size, so it refuses none of them. */
const CEILING = 2;

describe('landBlocker: --land acts only on a park the merge boundary wrote', () => {
  it('lets a boundary park through: its reason is the newest comment before the label', () => {
    expect(
      landBlocker(
        ['loop/parked', 'size: 5'],
        [comment('an early note', 1), comment(BOUNDARY, 5)],
        at(5),
        5,
      ),
    ).toBeNull();
  });
  it('reads a boundary park through the loop-note marker parkIssue writes', () => {
    expect(
      landBlocker(['loop/parked'], [comment(`<!-- loop-note -->\n${BOUNDARY}`, 5)], at(5), CEILING),
    ).toBeNull();
  });
  it('reads a boundary note that landed minutes after its label', () => {
    expect(
      landBlocker(
        ['loop/parked'],
        [comment('an early note', 1), comment(`<!-- loop-note -->\n${BOUNDARY}`, 14)],
        at(11),
        CEILING,
      ),
    ).toBeNull();
  });
  it('does not read a boundary note long after the label as its reason', () => {
    expect(
      landBlocker(
        ['loop/parked'],
        [comment('another park', 1), comment(BOUNDARY, 40)],
        at(11),
        CEILING,
      ),
    ).toMatch(/not the merge boundary/);
  });
  it('ignores comments made after the park', () => {
    expect(
      landBlocker(
        ['loop/parked'],
        [comment(BOUNDARY, 5), comment('a person asks a question', 9)],
        at(5),
        CEILING,
      ),
    ).toBeNull();
  });
  it('refuses a newer park of another kind, whatever older boundary comment exists', () => {
    const thread = [
      comment(BOUNDARY, 5),
      comment('The loop reached a fixed verdict but did not close the issue.', 30),
    ];
    expect(landBlocker(['loop/parked'], thread, at(30), CEILING)).toMatch(/not the merge boundary/);
  });
  it('refuses a boundary park for a missing classification, which the landing would only repeat', () => {
    const unstated = 'autoMerge is code-only and the change touches categories nobody stated';
    expect(landBlocker(['loop/parked'], [comment(unstated, 5)], at(5), CEILING)).toMatch(
      /no classification/,
    );
  });
  it('refuses a dead letter, which is --redrive work', () => {
    expect(
      landBlocker(['loop/parked', 'loop/dlq: landing'], [comment(BOUNDARY, 5)], at(5), CEILING),
    ).toMatch(/dead letter/);
  });
  it('refuses an issue that is not parked, or whose park has no recorded moment', () => {
    expect(landBlocker(['size: 2'], [comment(BOUNDARY, 5)], at(5), CEILING)).toMatch(/not parked/);
    expect(landBlocker(['loop/parked'], [comment(BOUNDARY, 5)], null, CEILING)).toMatch(
      /no record/,
    );
  });
});

describe('landBlocker: the size ceiling is asked before the park is lifted', () => {
  /** A boundary park carrying these labels, asked at this ceiling. */
  const parked = (ceiling: number, ...more: string[]) =>
    landBlocker(['loop/parked', ...more], [comment(BOUNDARY, 5)], at(5), ceiling);
  it('refuses a boundary park sized over the ceiling, and names the flag that raises it', () => {
    const blocker = parked(2, 'size: 3');
    expect(blocker).toMatch(/^it is sized 3, over the ceiling of 2/);
    expect(blocker).toMatch(/--max-points 3/);
  });
  it('lets a size at the ceiling through, and a larger one once the ceiling is raised to it', () => {
    expect(parked(2, 'size: 2')).toBeNull();
    expect(parked(3, 'size: 3')).toBeNull();
  });
  it('lets an issue with no size through: the live gate refuses no size it cannot read', () => {
    expect(parked(2)).toBeNull();
  });
  it('holds a work-whole issue to its own size, as the live gate does', () => {
    expect(parked(2, 'size: 5', 'loop/work-whole')).toBeNull();
  });
  it('reads the largest size label, as the live gate does', () => {
    expect(parked(2, 'size: 1', 'size: 3')).toMatch(/sized 3/);
  });
  it('names the wrong command before the size: a dead letter or another park is --redrive work', () => {
    expect(
      landBlocker(
        ['loop/parked', 'loop/dlq: landing', 'size: 3'],
        [comment(BOUNDARY, 5)],
        at(5),
        2,
      ),
    ).toMatch(/dead letter/);
    expect(landBlocker(['loop/parked', 'size: 3'], [comment('another park', 5)], at(5), 2)).toMatch(
      /not the merge boundary/,
    );
  });
});

describe('boundaryWaived: the waiver is narrow', () => {
  it('waives for the issue a person named, with a classification', () => {
    expect(boundaryWaived(12, 12, ['code', 'stored-string'])).toBe(true);
  });
  it('never for another issue, or when no one asked', () => {
    expect(boundaryWaived(12, 13, ['code'])).toBe(false);
    expect(boundaryWaived(undefined, 12, ['code'])).toBe(false);
  });
  it('never for a missing classification, which still fails closed', () => {
    expect(boundaryWaived(12, 12, null)).toBe(false);
    expect(boundaryWaived(12, 12, undefined)).toBe(false);
    expect(boundaryWaived(12, 12, [])).toBe(false);
  });
});

describe('standingApproval: the approval --land may land on without proving or reviewing again', () => {
  const BOT = 'loop-bot';
  const SHA = 'a'.repeat(40);
  const APPROVAL = { pr: 9, sha: SHA, touches: ['code', 'ci'] as const };
  const said = (body: string, author = BOT) => ({ author, body });
  const approved = approvedComment({ ...APPROVAL, touches: [...APPROVAL.touches] });
  const coded = (sha: string) =>
    codedComment('run-1', { branch: 'fix/x-12', sha, gated: sha, touches: ['code'] }, 'hand-off');

  it("reads back the record the merge boundary wrote, past the park note and a person's word", () => {
    expect(
      standingApproval(
        [
          said(coded(SHA)),
          said(approved),
          said(`<!-- loop-note -->\n${BOUNDARY}`),
          said('land it', 'a-person'),
        ],
        BOT,
        9,
      ),
    ).toEqual({ pr: 9, sha: SHA, touches: ['code', 'ci'] });
  });
  it('does not stand once a commit was coded, or a proof refused, after it', () => {
    expect(standingApproval([said(approved), said(coded('b'.repeat(40)))], BOT, 9)).toBeNull();
    expect(
      standingApproval(
        [said(approved), said(unprovedComment('run-2', 'fix/x-12', SHA, 'why'))],
        BOT,
        9,
      ),
    ).toBeNull();
  });
  it('is the newest approval, not an older one a later review replaced', () => {
    const later = approvedComment({ pr: 9, sha: 'c'.repeat(40), touches: ['code'] });
    expect(standingApproval([said(approved), said(later)], BOT, 9)?.sha).toBe('c'.repeat(40));
  });
  it("takes no record but the bot's own", () => {
    expect(standingApproval([said(approved, 'a-person')], BOT, 9)).toBeNull();
  });
  it('refuses a record for another pull request, a short commit, or a kind nobody defined', () => {
    expect(standingApproval([said(approved)], BOT, 10)).toBeNull();
    const record = (fields: string) => said(`<!-- loop-step approved ${fields} -->\n**Approved**`);
    expect(
      standingApproval([record(`pr=9 sha=${SHA.slice(0, 12)} touches=code`)], BOT, 9),
    ).toBeNull();
    expect(standingApproval([record(`pr=9 sha=${SHA} touches=code,secrets`)], BOT, 9)).toBeNull();
    expect(standingApproval([record(`pr=9 sha=${SHA}`)], BOT, 9)).toBeNull();
  });
  it('finds none on a thread the boundary never recorded one on', () => {
    expect(
      standingApproval([said(coded(SHA)), said(`<!-- loop-note -->\n${BOUNDARY}`)], BOT, 9),
    ).toBeNull();
  });
  it('leaves the standing Work fact alone: placement still reads the coded commit beneath it', () => {
    expect(latestStep([said(coded(SHA)), said(approved)], BOT)).toMatchObject({
      kind: 'coded',
      sha: SHA,
    });
  });
  it('leaves the park readable: the boundary note after it is still the reason, and its words are no objection', () => {
    expect(
      landBlocker(
        ['loop/parked'],
        [comment(approved, 4), comment(`<!-- loop-note -->\n${BOUNDARY}`, 5)],
        at(5),
        CEILING,
      ),
    ).toBeNull();
    // `fix.ts` takes the newest comment matching these words as a redrive's objection.
    expect(approved).not.toMatch(/dead-letter queue|parked|Parked/);
  });
});
