import { describe, expect, it, spyOn } from 'bun:test';
import type { Context } from './context.ts';
import { type Issue, move, phaseOfLane, recordThrow } from './pipeline.ts';
import { TransportFailure } from './shell.ts';

describe('the queue that owns a thrown failure', () => {
  it('is the queue of the lane the card was in', () => {
    expect(phaseOfLane('E2')).toBe('review');
    expect(phaseOfLane('F3')).toBe('landing');
    expect(phaseOfLane('F2')).toBe('landing');
    expect(phaseOfLane('A2')).toBe('appraisal');
    expect(phaseOfLane('C4')).toBe('carve');
  });
  it('is the work queue for the work lanes, and for a card never moved', () => {
    expect(phaseOfLane('D1')).toBe('work');
    expect(phaseOfLane('D4')).toBe('work');
    expect(phaseOfLane(undefined)).toBe('work');
  });
});

describe('a step that threw because the tracker could not be reached', () => {
  it('reaches no queue and counts no attempt, whichever lane the card was in: nothing is read or written, and the lane is kept', () => {
    for (const lane of ['F3', 'E2', 'D1']) {
      const written: string[] = [];
      const said: string[] = [];
      const ctx = {
        project: { repo: `o/unreachable-${lane}` },
        dryRun: false,
        log: () => {},
        io: { write: (op: { description: string }) => written.push(op.description) },
      } as unknown as Context;
      const issue = { number: 276, title: 'a landing in the checks wait' } as Issue;
      move(ctx, issue, lane);
      const spawned = spyOn(Bun, 'spawnSync');
      try {
        const recorded = recordThrow(
          ctx,
          issue,
          new TransportFailure(
            'gh pr view 7 --json statusCheckRollup,headRefOid\nerror connecting to api.github.com',
          ),
          (message) => said.push(message),
          7,
        );
        expect(recorded.keepLane).toBe(true);
        expect(recorded.outcome.outcome).toBe('failed');
        expect(recorded.outcome.reason).toContain(`The pipeline threw in ${lane}`);
        expect(recorded.outcome.reason).toContain('error connecting to api.github.com');
        expect(spawned).not.toHaveBeenCalled();
      } finally {
        spawned.mockRestore();
      }
      expect(written).toEqual([]);
      expect(said).toHaveLength(1);
      expect(said[0]).toContain('nothing is counted or sent to a dead-letter queue');
    }
  });
});
