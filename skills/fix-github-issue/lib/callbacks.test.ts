import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CRASH, plantSentinel, recordTurns, scratchUse } from '../../../test/agent-scratch.ts';
import { FakeTracker } from '../../carve-github-issue/lib/fake-tracker.ts';
import { CALLBACK_FILE, type CallbackVerdict, runCallbackPrompt } from './callbacks.ts';
import type { ProjectConfig } from './config.ts';
import { type Context, createContext } from './context.ts';

let scratch: string;
beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), 'callbacks-'));
});
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const PROJECT = {
  name: 'Test',
  repo: 'o/callbacks',
  remote: 'origin',
  baseBranch: 'main',
  evidenceBranch: 'evidence',
  checkCommand: 'true',
  installCommand: 'true',
  conventionDocs: [],
  sizingScale: 'fib',
  sharedServices: [],
  portBase: 9000,
  portSpan: 10,
  pathAliases: [],
  sourceExtensions: ['.ts'],
  alwaysInvalidates: [],
  touchPaths: { migration: [], ci: [] },
  worktreeRoot: 'wt',
} as ProjectConfig;

function context(): Context {
  return createContext({
    project: PROJECT,
    knobs: {
      autoMerge: 'never',
      maxReviewRounds: 3,
      checksTimeoutMinutes: 1,
      smokeTimeoutMinutes: 1,
    },
    seats: { worker: { engine: 'fixture' }, reviewer: { engine: 'fixture2' } },
    repoRoot: scratch,
    invokeRoot: scratch,
    promptsDirs: [],
    dryRun: false,
    runDir: join(scratch, 'runs'),
    botLogin: 'loop-bot',
    io: new FakeTracker('loop-bot'),
    log: () => {},
    step: () => {},
  });
}

describe("a callback prompt's scratch directory", () => {
  it('is made fresh for every turn, and removed however the turn ends', async () => {
    const runs = join(scratch, 'runs');
    const theirs = plantSentinel(runs, 'callback-after-merge-7');
    const verdict: CallbackVerdict = { outcome: 'recorded', reason: 'nothing to do' };
    const results: Array<{ exitCode: number; verdict: CallbackVerdict | null }> = [];
    const run = async () => {
      results.push(
        await runCallbackPrompt(
          context(),
          { engine: 'fixture' },
          'after-merge',
          'Record the outcome in {{CALLBACK_FILE}}.',
          {},
          7,
          () => {},
        ),
      );
    };
    // The fixture engine has no answer for a callback, so the stand-in writes one where it runs.
    const answers = () => [
      'sh',
      '-c',
      `printf '%s' '${JSON.stringify(verdict)}' > ${CALLBACK_FILE}`,
    ];

    const settled = [...(await recordTurns(run, answers)), ...(await recordTurns(run, answers))];
    const crashed = await recordTurns(run, () => CRASH);
    const thrown = await recordTurns(run, () => {
      throw new Error('engine unavailable');
    });
    expect(results).toEqual([
      { exitCode: 0, verdict },
      { exitCode: 0, verdict },
      { exitCode: 3, verdict: null },
      { exitCode: -1, verdict: null },
    ]);

    const all = [...settled, ...crashed, ...thrown];
    expect(all).toHaveLength(4);
    expect(scratchUse(all)).toEqual({
      distinct: true,
      parents: [runs],
      names: ['callback-after-merge-7'],
      left: [],
    });
    expect(all).not.toContain(theirs.dir);
    expect(theirs.intact()).toBe(true);
  });
});
