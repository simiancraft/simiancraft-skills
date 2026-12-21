import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { flat, topLevelFunction } from '../../../test/source-shape.ts';

const source = readFileSync(join(import.meta.dir, 'pipeline.ts'), 'utf8');

/** The source of a top-level exported async function, from its declaration to its closing brace. */
const bodyOf = (name: string) => topLevelFunction(source, `export async function ${name}(`);

describe('cleanup never runs under live work', () => {
  // `return promise` inside try/finally runs the finally before the promise settles. In these two
  // functions the finally releases the claim, stops the lease, and removes the worktree.
  for (const name of ['fixIssue', 'redriveIssue']) {
    it(`${name} awaits every pipeline call it returns from inside its try`, () => {
      const body = flat(bodyOf(name));
      expect(body).toContain(flat('} finally {'));
      const unawaited =
        body.match(/\breturn (workIssue|reviewAndLand|redriveIssue|fixIssue)\(/g) ?? [];
      expect(unawaited).toEqual([]);
    });

    it(`${name} takes its claim before the try and creates its worktree inside it`, () => {
      // The function's own try is the one indented a single level; the formatter keeps that depth.
      const body = bodyOf(name);
      const tryAt = body.indexOf('\n  try {');
      expect(tryAt).toBeGreaterThan(-1);
      const beforeTry = flat(body.slice(0, tryAt));
      const fromTry = flat(body.slice(tryAt));
      expect(beforeTry).toContain(flat('keepClaimed(handle'));
      expect(beforeTry).not.toMatch(/worktreeFor\(|worktreeAtPullRequest\(/);
      expect(fromTry).toMatch(/worktreeFor\(|worktreeAtPullRequest\(/);
    });
  }
});

describe('a person landing past the merge boundary', () => {
  const pipeline = flat(source);
  const fix = flat(readFileSync(join(import.meta.dir, '..', 'fix.ts'), 'utf8'));
  it('routes the boundary through boundaryWaived (tested in land.test.ts) and records the waiver', () => {
    expect(pipeline).toContain(
      flat(
        '!mergeAllowed(ctx, effective) && boundaryWaived(ctx.landPastBoundary, issue.number, effective)',
      ),
    );
    expect(pipeline).toContain(flat('note the boundary waiver on PR'));
  });
  it('re-proves and re-reviews rather than sending the work back to a coder', () => {
    expect(fix).toContain(flat('landPastBoundary: LAND ? ISSUE_NUMBER : undefined'));
    expect(fix).toContain(flat('LAND ? null : OBJECTION'));
  });
});

describe('a pull request someone else merged while its checks were waited on', () => {
  const land = flat(topLevelFunction(source, 'async function land('));

  it('leaves the gates before any dead letter is judged, at the head it was merged at', () => {
    const ended = land.indexOf(flat("if (notGreen !== null && typeof notGreen === 'object') {"));
    expect(ended).toBeGreaterThan(0);
    expect(ended).toBeLessThan(land.indexOf(flat('return { dlq: notGreen };')));
    expect(land).toContain(flat('landingSha = notGreen.head; mergedElsewhere = true; break;'));
  });

  it('is not merged a second time: the one merge call sits behind the flag', () => {
    expect(land.match(/'gh', 'pr', 'merge', String\(pr\), '--merge'/g)).toHaveLength(1);
    // From the guard to the confirmation that follows it: the yield, the lease, and the merge call.
    const guarded = land.slice(
      land.indexOf(flat('if (!mergedElsewhere) {')),
      land.indexOf(flat('const readMerged = () =>')),
    );
    expect(guarded.startsWith(flat('if (!mergedElsewhere) { await yieldToStop('))).toBe(true);
    expect(guarded).toContain(flat("'--merge', '--match-head-commit', landingSha]); }"));
  });

  it("gets the record this run's own merge gets: the card, the floor, and the close", () => {
    const record = land.slice(land.indexOf(flat('return finishDespiteStop(')));
    const card = record.indexOf(flat("move(ctx, issue, 'T1',"));
    const floor = record.indexOf(flat('ctx.afterMerge({'));
    const close = record.indexOf(flat('await closeIssue(ctx, issue.number,'));
    expect(card).toBeGreaterThan(0);
    expect(floor).toBeGreaterThan(card);
    expect(close).toBeGreaterThan(floor);
    // The flag decides one thing there: nothing is said about a base the checks never covered.
    expect(record.match(/mergedElsewhere/g)).toHaveLength(1);
    expect(record).toContain(flat('ctx.dryRun || !baseSeen || mergedElsewhere ? null'));
  });
});
