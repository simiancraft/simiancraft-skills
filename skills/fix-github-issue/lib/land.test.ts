import { describe, expect, it } from 'bun:test';
import { boundaryWaived, landBlocker } from './land.ts';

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
