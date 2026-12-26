import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { recordTurns } from '../../../test/agent-scratch.ts';
import { FakeTracker, fakeIssue } from '../../carve-github-issue/lib/fake-tracker.ts';
import { runAgentOnce } from './agent.ts';
import type { ProjectConfig } from './config.ts';
import { type CloseEvent, type Context, createContext } from './context.ts';
import { closeIssue, parkIssue, sendToDlq } from './labels.ts';
import { issueScratch, removeIssueScratch } from './scratch.ts';

let root: string;
beforeAll(() => {
  // Resolved, since a seat reports the directory it was given and macOS reaches its own through a link.
  root = realpathSync(mkdtempSync(join(tmpdir(), 'issue-scratch-')));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const PROJECT = {
  name: 'Test',
  repo: 'o/scratch',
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

function context(
  options: { dryRun?: boolean; lines?: string[]; issues?: number[] } = {},
): Omit<Context, 'io'> & { io: FakeTracker } {
  const io = new FakeTracker(
    'loop-bot',
    (options.issues ?? []).map((n) => fakeIssue(n)),
  );
  const ctx = createContext({
    project: PROJECT,
    knobs: {
      autoMerge: 'never',
      maxReviewRounds: 3,
      checksTimeoutMinutes: 1,
      smokeTimeoutMinutes: 1,
    },
    seats: {},
    repoRoot: join(root, 'repo'),
    invokeRoot: join(root, 'repo'),
    promptsDirs: [join(import.meta.dir, '..', 'prompts')],
    dryRun: options.dryRun ?? false,
    runDir: join(root, 'runs'),
    botLogin: 'loop-bot',
    io,
    log: (line) => options.lines?.push(line),
    step: () => {},
  });
  return Object.assign(ctx, { io });
}

/** The folder of issue `n` as the test expects it, written out so the function is not its own oracle. */
const folder = (n: number) => join(root, 'repo', 'wt', 'tmp', `issue-${n}`);

/** Makes an issue's folder with a file in it, as a seat that worked there leaves it. */
function used(n: number): string {
  mkdirSync(folder(n), { recursive: true });
  writeFileSync(join(folder(n), 'probe.sh'), 'echo probe\n');
  return folder(n);
}

/**
 * One fixture seat's turn on `issue`, played by a shell that writes down what a seat finds: the
 * variable itself, where `mktemp -d` made a directory, and what `os.tmpdir()` answers.
 */
async function seatFinds(ctx: Context, issue: number, role = 'coder') {
  const cwd = join(root, 'lanes', `turn-${issue}-${role}`);
  mkdirSync(cwd, { recursive: true });
  const report = [
    'printf %s "$TMPDIR" > variable',
    'mktemp -d > made',
    `'${process.execPath}' -e 'process.stdout.write(require("node:os").tmpdir())' > os`,
  ].join(' && ');
  let run: Awaited<ReturnType<typeof runAgentOnce>> | undefined;
  await recordTurns(
    async () => {
      run = await runAgentOnce(ctx, role, issue, cwd, { engine: 'fixture' }, 'prompt');
    },
    () => ['sh', '-c', report],
  );
  const read = (name: string) =>
    existsSync(join(cwd, name)) ? readFileSync(join(cwd, name), 'utf8').trim() : null;
  return {
    exitCode: run?.exitCode,
    variable: read('variable'),
    made: read('made'),
    os: read('os'),
  };
}

describe("an issue's scratch folder", () => {
  it('is on disk under the worktree root, one folder to an issue', () => {
    const ctx = context();
    expect(issueScratch(ctx, 308)).toBe(folder(308));
    expect(issueScratch(ctx, 309)).toBe(folder(309));
    expect(issueScratch({ ...ctx, project: { ...PROJECT, worktreeRoot: '../state' } }, 7)).toBe(
      join(root, 'state', 'tmp', 'issue-7'),
    );
  });

  it('is nothing for a turn on no issue, or for a number that is not an issue', () => {
    const ctx = context();
    for (const issue of [0, -1, 1.5, Number.NaN]) expect(issueScratch(ctx, issue)).toBeNull();
  });

  it('is never a folder the main checkout sits in, which a removal would take with it', () => {
    const repoRoot = join(root, 'above', 'tmp', 'issue-7', 'repo');
    const above = { ...context(), repoRoot, project: { ...PROJECT, worktreeRoot: '../../..' } };
    expect(issueScratch(above, 7)).toBeNull();
    expect(issueScratch(above, 8)).toBe(join(root, 'above', 'tmp', 'issue-8'));
    mkdirSync(repoRoot, { recursive: true });
    removeIssueScratch(above, 7);
    expect(existsSync(repoRoot)).toBe(true);
  });
});

describe('a seat started on an issue', () => {
  it('has TMPDIR set to the folder, made before the launch, so mktemp -d and os.tmpdir() land there', async () => {
    const ctx = context();
    expect(existsSync(folder(11))).toBe(false);
    const found = await seatFinds(ctx, 11);
    expect(found.exitCode).toBe(0);
    expect(found.variable).toBe(folder(11));
    expect(found.os).toBe(folder(11));
    expect(dirname(found.made ?? '')).toBe(folder(11));
    expect(existsSync(found.made ?? '')).toBe(true);
  });

  it('shares the folder with every other seat on the issue, and with no other issue', async () => {
    const ctx = context();
    const roles = ['coder', 'prover', 'reviewer', 'appraiser', 'confirmer', 'carver', 'callback'];
    for (const role of roles) expect((await seatFinds(ctx, 12, role)).variable).toBe(folder(12));
    expect((await seatFinds(ctx, 13)).variable).toBe(folder(13));
  });

  it('keeps the folder over a temporary directory the driver itself inherited', async () => {
    const inherited = process.env.TMPDIR;
    process.env.TMPDIR = join(root, 'inherited');
    try {
      expect((await seatFinds(context(), 14)).variable).toBe(folder(14));
    } finally {
      if (inherited === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = inherited;
    }
  });

  it('on no issue keeps the temporary directory it inherits, and no folder is made for it', async () => {
    const inherited = process.env.TMPDIR;
    process.env.TMPDIR = join(root, 'inherited');
    mkdirSync(join(root, 'inherited'), { recursive: true });
    try {
      const found = await seatFinds(context(), 0, 'walker');
      expect(found.variable).toBe(join(root, 'inherited'));
      expect(dirname(found.made ?? '')).toBe(join(root, 'inherited'));
      expect(existsSync(folder(0))).toBe(false);
    } finally {
      if (inherited === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = inherited;
    }
  });

  it('makes no folder in a dry run, where no seat is started', async () => {
    const cwd = join(root, 'lanes', 'dry');
    const run = await runAgentOnce(
      context({ dryRun: true }),
      'coder',
      15,
      cwd,
      { engine: 'claude' },
      'prompt',
    );
    expect(run.notRun).toBe(true);
    expect(existsSync(folder(15))).toBe(false);
  });
});

describe('a close', () => {
  const closes: Array<[number, Omit<CloseEvent, 'issue' | 'closedAt'>]> = [
    [21, { kind: 'merged', pr: 9, mergeSha: 'abc', reason: 'merged #9', by: 'worker' }],
    [22, { kind: 'closed', reason: 'already-fixed', by: 'worker' }],
    [23, { kind: 'closed', reason: 'obsolete', by: 'appraiser' }],
    [24, { kind: 'answered', reason: 'answered', by: 'worker' }],
  ];

  it("removes the finished issue's folder, however the issue finished, and no other issue's", async () => {
    const ctx = context({ issues: [...closes.map(([n]) => n), 25] });
    const open = used(25);
    for (const [n, event] of closes) {
      used(n);
      await closeIssue(ctx, n, 'done', event);
      expect(ctx.io.view(n)?.state, `#${n}`).toBe('CLOSED');
      expect(existsSync(folder(n)), `#${n} ${event.kind}`).toBe(false);
    }
    expect(readFileSync(join(open, 'probe.sh'), 'utf8')).toBe('echo probe\n');
  });

  it('that a dry run only describes removes nothing', async () => {
    const ctx = context({ dryRun: true, issues: [26] });
    used(26);
    await closeIssue(ctx, 26, 'done', { kind: 'closed', reason: 'obsolete', by: 'worker' });
    expect(existsSync(join(folder(26), 'probe.sh'))).toBe(true);
  });

  it('that never happened removes nothing: a dead-lettered or parked issue keeps its folder', () => {
    const ctx = context({ issues: [27, 28] });
    used(27);
    used(28);
    sendToDlq(ctx, 27, 'work', 'the worker failed three times');
    parkIssue(ctx, 28, 'a person must look');
    expect(ctx.io.view(27)?.labels.map((l) => l.name)).toContain('loop/dlq: work');
    expect(ctx.io.view(27)?.state).toBe('OPEN');
    expect(ctx.io.view(28)?.state).toBe('OPEN');
    expect(existsSync(join(folder(27), 'probe.sh'))).toBe(true);
    expect(existsSync(join(folder(28), 'probe.sh'))).toBe(true);
  });

  it('whose issue never had a folder still closes', async () => {
    const ctx = context({ issues: [29] });
    await closeIssue(ctx, 29, 'done', { kind: 'closed', reason: 'obsolete', by: 'appraiser' });
    expect(ctx.io.view(29)?.state).toBe('CLOSED');
  });

  // Root removes from a directory it cannot write, so the refusal this test needs never comes.
  it.skipIf(process.getuid?.() === 0)(
    'still closes, and says so, when the folder cannot be removed',
    async () => {
      const lines: string[] = [];
      const ctx = context({ lines, issues: [30] });
      used(30);
      const told: number[] = [];
      ctx.onClosed = async (event) => void told.push(event.issue);
      chmodSync(folder(30), 0o555);
      try {
        await closeIssue(ctx, 30, 'done', { kind: 'closed', reason: 'obsolete', by: 'worker' });
      } finally {
        chmodSync(folder(30), 0o755);
      }
      expect(ctx.io.view(30)?.state).toBe('CLOSED');
      expect(told).toEqual([30]);
      expect(lines.join('\n')).toContain('could not remove the scratch folder of #30');
    },
  );
});
