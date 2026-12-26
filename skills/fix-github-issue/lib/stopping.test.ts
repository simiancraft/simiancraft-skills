import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type ClaimHandle,
  keepClaimed,
  LeaseLostError,
  leaseLost,
} from '../../carve-github-issue/lib/claims.ts';
import { FakeTracker, fakeIssue } from '../../carve-github-issue/lib/fake-tracker.ts';
import {
  agentScope,
  children,
  DRIVER_GRACE_MS,
  inScope,
  killAgent,
  runAgent,
  scopeAvailable,
  scopeUnit,
  shutdownAgents,
} from './agent.ts';
import type { ProjectConfig } from './config.ts';
import { type Context, createContext } from './context.ts';
import { failingSystemctl } from './failing-systemctl.fixture.ts';
import { fixIssue, move } from './pipeline.ts';
import { pool } from './pool.ts';
import {
  beginStop,
  finishDespiteStop,
  isStopping,
  mutate,
  RunStopping,
  resetStop,
  stoppableSleep,
} from './shell.ts';

const HERE = import.meta.dir;
let scratch: string;
beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), 'stopping-'));
});
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});
// The stop is process-wide, like the signal, so every case ends by lifting it.
afterEach(resetStop);

const PROJECT = {
  name: 'Test',
  repo: 'o/stop',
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

function context(io: FakeTracker, dryRun: boolean, log: (m: string) => void = () => {}): Context {
  return createContext({
    project: PROJECT,
    knobs: {
      autoMerge: 'never',
      maxReviewRounds: 3,
      checksTimeoutMinutes: 1,
      smokeTimeoutMinutes: 1,
    },
    seats: {
      worker: { engine: 'fixture', model: join(scratch, 'verdict.json') },
      reviewer: { engine: 'fixture2' },
    },
    repoRoot: scratch,
    invokeRoot: scratch,
    promptsDirs: [join(HERE, '..', 'prompts')],
    dryRun,
    runDir: join(scratch, 'runs'),
    botLogin: 'loop-bot',
    io,
    log,
    step: () => {},
  });
}

describe('a stopping run', () => {
  it('begins its stop before shutdownAgents awaits anything', () => {
    const pending = shutdownAgents(0);
    expect(isStopping()).toBe(true);
    return pending;
  });

  it('writes nothing to the tracker but a release', () => {
    const io = new FakeTracker('loop-bot', [fakeIssue(1)]);
    const ctx = context(io, false);
    beginStop();
    expect(() =>
      mutate(ctx, 'label #1 loop/attempts: 1', [
        'gh',
        'issue',
        'edit',
        '1',
        '--add-label',
        'loop/attempts: 1',
      ]),
    ).toThrow(RunStopping);
    expect(io.writes).toEqual([]);
    mutate(ctx, 'unclaim #1', ['gh', 'issue', 'comment', '1', '--body', 'released'], {
      whileStopping: true,
    });
    expect(io.writes.map((w) => w.description)).toEqual(['unclaim #1']);
  });

  it('lets the lane whose merge is confirmed finish its record, and no other lane beside it', async () => {
    const io = new FakeTracker('loop-bot', [fakeIssue(1), fakeIssue(2)]);
    const ctx = context(io, false);
    beginStop();
    let refusedBeside = false;
    const finishing = finishDespiteStop(async () => {
      mutate(ctx, 'close #1 after its merge', [
        'gh',
        'issue',
        'comment',
        '1',
        '--body',
        'Closed by #9.',
      ]);
      await new Promise((resolve) => setTimeout(resolve, 5));
      mutate(ctx, 'note the merge on #1', ['gh', 'issue', 'comment', '1', '--body', 'merged']);
    });
    // Another lane, begun outside and unwinding while that record is still being written.
    const beside = Promise.resolve()
      .then(() =>
        mutate(ctx, 'count a failure on #2', ['gh', 'issue', 'comment', '2', '--body', 'x']),
      )
      .catch((error) => {
        refusedBeside = error instanceof RunStopping;
      });
    await Promise.all([finishing, beside]);
    expect(refusedBeside).toBe(true);
    expect(io.writes.map((w) => w.description)).toEqual([
      'close #1 after its merge',
      'note the merge on #1',
    ]);
  });

  it('refuses a dry-run rehearsal of a write too, so a stop reads the same in both modes', () => {
    const ctx = context(new FakeTracker('loop-bot', [fakeIssue(1)]), true);
    beginStop();
    expect(() => mutate(ctx, 'anything', ['gh', 'issue', 'edit', '1'])).toThrow(RunStopping);
    expect(ctx.dryRunLog).toEqual([]);
  });

  it('ends a wait within a second, however long the wait was to be', async () => {
    let slept = 0;
    const sleep = async (ms: number) => {
      slept += ms;
      if (slept >= 3000) beginStop();
    };
    await expect(stoppableSleep(60_000, sleep)).rejects.toThrow(RunStopping);
    expect(slept).toBe(3000);
    resetStop();
    slept = 0;
    await stoppableSleep(2500, sleep);
    expect(slept).toBe(2500);
  });

  it('dispatches nothing new from the pool once the stop has begun', async () => {
    const started: number[] = [];
    await pool([1, 2, 3, 4], 1, async (n) => {
      started.push(n);
      if (n === 2) beginStop();
    });
    expect(started).toEqual([1, 2]);
  });

  it('does not report an item the stop unwound as an error', async () => {
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => errors.push(args);
    try {
      await pool([1], 1, async () => {
        throw new RunStopping('stopped');
      });
    } finally {
      console.error = original;
    }
    expect(errors).toEqual([]);
  });

  it('starts no agent: the seat is never run, not run and then discarded', async () => {
    const lines: string[] = [];
    const ctx = context(new FakeTracker('loop-bot', []), false, (m) => lines.push(m));
    beginStop();
    await expect(
      runAgent(
        ctx,
        'worker',
        1,
        join(scratch, 'wt', 'issue-1'),
        { engine: 'fixture', model: 'unused' },
        'prompt',
      ),
    ).rejects.toThrow(/not started/);
    expect(lines).toEqual([]);
  });

  it('settles a lane whose worker ended under the stop as stopped: no failure, no attempt, no Ready card', async () => {
    // The coder would have answered `failed`, which a run that is not stopping counts.
    writeFileSync(
      join(scratch, 'verdict.json'),
      JSON.stringify({ issue: 7, verdict: 'failed', reason: 'could not reproduce' }),
    );
    const io = new FakeTracker('loop-bot', [fakeIssue(7, { labels: [{ name: 'size: 1' }] })]);
    const lines: string[] = [];
    const lanes: string[] = [];
    const ctx = context(io, true, (m) => {
      lines.push(m);
      if (/running coder/.test(m)) beginStop();
    });
    ctx.onLane = (e) => lanes.push(e.lane);
    const outcome = await fixIssue(
      ctx,
      { number: 7, title: 't', createdAt: '2026-09-01T00:00:00Z', labels: [{ name: 'size: 1' }] },
      { maxPoints: 2 },
    );
    expect(outcome.outcome).toBe('stopped');
    expect(lines.some((l) => /was stopped with the run/.test(l))).toBe(true);
    expect(lines.filter((l) => /attempt \d+ of \d+ failed|worker failed/.test(l))).toEqual([]);
    expect(ctx.dryRunLog.filter((d) => /loop\/attempts/.test(d))).toEqual([]);
    expect(lanes).toEqual(['D1']);
  });
});

describe('a lane that lost its lease', () => {
  it('starts no agent and moves no card: a retry after a backoff would otherwise run unowned', async () => {
    const lines: string[] = [];
    const cards: string[] = [];
    const ctx = context(new FakeTracker('loop-bot', [fakeIssue(9)]), false, (m) => lines.push(m));
    ctx.onLane = (e) => cards.push(e.lane);
    const handle: ClaimHandle = {
      kind: 'working',
      commentId: 1,
      label: 'loop/working',
      issue: 9,
      key: 'o/stop#9',
      expires: () => 0,
      renew: () => {
        throw new Error('tracker down');
      },
      release: () => {},
    };
    const stop = keepClaimed(
      handle,
      undefined,
      () => 0,
      (fn) => {
        fn();
        return () => {};
      },
    );
    await expect(
      runAgent(
        ctx,
        'worker',
        9,
        join(scratch, 'wt', 'issue-9'),
        { engine: 'fixture', model: 'unused' },
        'prompt',
      ),
    ).rejects.toThrow(LeaseLostError);
    move(
      ctx,
      { number: 9, title: 't', createdAt: '2026-09-01T00:00:00Z', labels: [] },
      'F3',
      'PR #1',
    );
    expect(lines).toEqual([]);
    expect(cards).toEqual([]);
    // Once that lease's holder has stopped, the issue is this run's to work again.
    stop();
    move(ctx, { number: 9, title: 't', createdAt: '2026-09-01T00:00:00Z', labels: [] }, 'D1');
    expect(cards).toEqual(['D1']);
  });

  it('settles nothing from the worker its lost lease killed: no attempt counted, no Ready card, and an outcome no driver places a card for', async () => {
    writeFileSync(
      join(scratch, 'verdict.json'),
      JSON.stringify({ issue: 8, verdict: 'failed', reason: 'killed mid-change' }),
    );
    const io = new FakeTracker('loop-bot', [fakeIssue(8, { labels: [{ name: 'size: 1' }] })]);
    const lines: string[] = [];
    const lanes: string[] = [];
    const ctx = context(io, true, (m) => {
      lines.push(m);
      // Lost the way it is in a run: a renewal fails with the expiry already past, while the coder runs.
      if (!/running coder/.test(m) || leaseLost(ctx, 8)) return;
      const handle: ClaimHandle = {
        kind: 'working',
        commentId: 1,
        label: 'loop/working',
        issue: 8,
        key: 'o/stop#8',
        expires: () => 0,
        renew: () => {
          throw new Error('tracker down');
        },
        release: () => {},
      };
      keepClaimed(
        handle,
        undefined,
        () => 0,
        (fn) => {
          fn();
          return () => {};
        },
      );
    });
    ctx.onLane = (e) => lanes.push(e.lane);
    const outcome = await fixIssue(
      ctx,
      { number: 8, title: 't', createdAt: '2026-09-01T00:00:00Z', labels: [{ name: 'size: 1' }] },
      { maxPoints: 2 },
    );
    expect(outcome).toEqual({
      outcome: 'lease-lost',
      reason: 'this run lost its lease on the issue',
    });
    expect(lines.filter((l) => /attempt \d+ of \d+ failed|worker failed/.test(l))).toEqual([]);
    expect(ctx.dryRunLog.filter((d) => /loop\/attempts/.test(d))).toEqual([]);
    expect(lanes).toEqual(['D1']);
  });
});

describe('a stop and a child that is itself a driver', () => {
  /**
   * A child that traps the signal and takes time to leave, as a driver does while it kills its own
   * agent and releases its claims. It writes a file when it gets there, so the test asks the thing
   * that matters: did the stop wait for that, or cut it off?
   */
  const lingering = async (ms: number, ownDriver: boolean) => {
    const tag = Math.random().toString(36).slice(2);
    const ready = join(scratch, `ready-${tag}`);
    const done = join(scratch, `finished-${tag}`);
    const proc = Bun.spawn(
      [
        'sh',
        '-c',
        `trap 'sleep ${ms / 1000}; : > ${done}; exit 0' TERM; : > ${ready}; while :; do sleep 0.05; done`,
      ],
      { stdout: 'ignore', stderr: 'ignore' },
    );
    children.add(ownDriver ? Object.assign(proc, { ownDriver: true as const }) : proc);
    // A signal that arrives before the shell has installed its trap kills it outright, which is a
    // race in the test and not in a driver that has been running for minutes.
    while (!existsSync(ready)) await Bun.sleep(10);
    return { proc, finished: () => existsSync(done) };
  };

  it("waits for it well past an agent's grace, so its own claims are released", async () => {
    const driver = await lingering(1200, true);
    const started = Date.now();
    await shutdownAgents(300);
    expect(driver.finished()).toBe(true);
    expect(Date.now() - started).toBeGreaterThan(1000);
    expect(DRIVER_GRACE_MS).toBeGreaterThanOrEqual(60_000);
  }, 20_000);

  it('escalates to SIGKILL on the grace it was given, not on a fixed ten seconds', async () => {
    // The conflict this guards: a driver given a minute to unwind, with a kill timer set at ten
    // seconds, is cut off in the middle of releasing its claims.
    const short = await lingering(30_000, false);
    killAgent(short.proc, 200);
    const died = await Promise.race([
      short.proc.exited.then(() => 'exited'),
      Bun.sleep(3000).then(() => 'alive'),
    ]);
    expect(died).toBe('exited');
    expect(short.proc.signalCode).toBe('SIGKILL');
    children.delete(short.proc);

    const patient = await lingering(1200, false);
    killAgent(patient.proc, 30_000);
    await patient.proc.exited;
    expect(patient.finished()).toBe(true);
    children.delete(patient.proc);
  }, 20_000);

  it("still takes an agent down at the agent's pace, which is the shorter one", async () => {
    const agent = await lingering(5000, false);
    const started = Date.now();
    await shutdownAgents(300);
    expect(Date.now() - started).toBeLessThan(3000);
    expect(agent.finished()).toBe(false);
  }, 20_000);
});

describe('a stop and what an agent detached', () => {
  /**
   * An agent in a scope of its own, tied to no service, registered as the driver registers one. It
   * starts a child in a session of its own and then waits. The child runs `first`, then writes its
   * pid, then runs `then`: what it must have in place before a signal can find it goes in `first`.
   * The pid returned is the detached child's.
   */
  const agentWith = async (then: string, first = ':') => {
    const unit = scopeUnit(1, 'worker');
    const pidFile = join(scratch, `detached-${unit}.pid`);
    const proc = Bun.spawn(
      [
        'setsid',
        ...inScope(
          unit,
          [
            'sh',
            '-c',
            `setsid sh -c '${first}; echo $$ > ${pidFile}; ${then}' > /dev/null 2>&1 & while :; do sleep 0.05; done`,
          ],
          null,
        ),
      ],
      { stdout: 'ignore', stderr: 'ignore' },
    );
    children.add(Object.assign(proc, { scope: unit }));
    const pid = () => Number(existsSync(pidFile) ? readFileSync(pidFile, 'utf8') : '');
    while (!pid()) await Bun.sleep(10);
    return pid();
  };

  /** Whether a process is running: a zombie has ended and only waits to be reaped. */
  const running = (pid: number) => {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0] !== 'Z';
    } catch {
      return false;
    }
  };

  it.skipIf(!scopeAvailable(null))(
    'has killed a detached child that ignores SIGTERM by the time it returns, and counts no survivor',
    async () => {
      // Its trap is set before its pid is written, so the SIGTERM cannot arrive ahead of the trap.
      const pid = await agentWith('while :; do sleep 0.05; done', 'trap "" TERM');
      const began = Date.now();
      // A grace long enough to tell the two apart: the agent itself dies of the SIGTERM at once, so
      // a stop that counted only the agent would be back in a fraction of this, well before any
      // SIGKILL, with this child still running.
      const survivors = await shutdownAgents(1500);
      // Read once, at the return, with no wait.
      const alive = running(pid);
      if (alive) process.kill(pid, 'SIGKILL');
      expect(alive).toBe(false);
      expect(survivors).toBe(0);
      expect(Date.now() - began).toBeGreaterThanOrEqual(1500);
    },
    20_000,
  );

  it.skipIf(!scopeAvailable(null))(
    'has killed a detached child that ignores SIGTERM by the time it returns, and counts the agent as not shown to have stopped, where no read of its scope answers',
    async () => {
      const { systemctl, cgroupfs } = agentScope;
      const stand = failingSystemctl(mkdtempSync(join(scratch, 'systemctl-')), 'all');
      const pid = await agentWith('while :; do sleep 0.05; done', 'trap "" TERM');
      // From here every read through systemctl fails and no cgroup can be read; a signal still goes.
      agentScope.systemctl = stand.path;
      agentScope.cgroupfs = join(scratch, 'no-cgroup-hierarchy');
      try {
        const began = Date.now();
        const survivors = await shutdownAgents(1500);
        // Read once, at the return, with no wait.
        const alive = running(pid);
        if (alive) process.kill(pid, 'SIGKILL');
        expect(alive).toBe(false);
        // Gone, but nothing said so: the count is of agents not shown to have stopped.
        expect(survivors).toBe(1);
        expect(Date.now() - began).toBeGreaterThanOrEqual(1500);
        expect(stand.shows()).toBeGreaterThanOrEqual(2);
      } finally {
        agentScope.systemctl = systemctl;
        agentScope.cgroupfs = cgroupfs;
      }
    },
    20_000,
  );

  it.skipIf(!scopeAvailable(null)).each([
    ['', false],
    [', though every read of its scope through systemctl fails', true],
  ])(
    'has killed a detached child that ignores SIGTERM by the time it returns, and counts no survivor, when the stop is a stop of its service%s',
    async (_what, readsFail) => {
      const dir = mkdtempSync(join(scratch, 'service-'));
      // Where the reads are to fail, the service finds a systemctl ahead of the real one whose
      // `show` always fails; it makes and signals scopes as the real one does.
      const stand = readsFail
        ? failingSystemctl(mkdtempSync(join(scratch, 'systemctl-')), 'all')
        : null;
      const path = stand ? `${stand.dir}:${process.env.PATH}` : process.env.PATH;
      // The child sets its trap before it writes its pid, so no SIGTERM can arrive ahead of the trap.
      const agent =
        'setsid sh -c \'trap "" TERM; echo $$ > child.pid; while :; do sleep 0.05; done\' > /dev/null 2>&1 & while :; do sleep 0.05; done';
      // A driver in miniature, run as a service of this user's manager: it starts one agent in a
      // scope bound to that service, registers it as the driver registers one, and on SIGTERM stops
      // its agents. `systemctl stop` signals it and, through the binding, starts stopping the scope
      // too, so the scope is being deactivated by systemd while the child in it runs on.
      writeFileSync(
        join(dir, 'driver.ts'),
        `import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { agentScope, children, inScope, scopeAvailable, scopeUnit, SETSID, shutdownAgents } from ${JSON.stringify(join(HERE, 'agent.ts'))};
// Asked before the agent is started, as the driver asks.
if (!scopeAvailable()) process.exit(3);
const unit = scopeUnit(28, 'worker');
writeFileSync('owner.json', JSON.stringify(agentScope.owner));
writeFileSync('unit', unit);
const proc = Bun.spawn([SETSID ?? 'setsid', ...inScope(unit, ['sh', '-c', ${JSON.stringify(agent)}])], {
  stdout: 'ignore',
  stderr: 'ignore',
});
children.add(Object.assign(proc, { scope: unit }));
const running = (pid: number) => {
  try {
    const stat = readFileSync(\`/proc/\${pid}/stat\`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0] !== 'Z';
  } catch {
    return false;
  }
};
process.on('SIGTERM', async () => {
  const child = Number(readFileSync('child.pid', 'utf8'));
  const began = Date.now();
  const survivors = await shutdownAgents(1500);
  // Read once, at the return, with no wait and before anything is cleaned up.
  const childRunning = running(child);
  writeFileSync('stopped.json', JSON.stringify({ survivors, childRunning, tookMs: Date.now() - began }));
  process.exit(0);
});
while (!existsSync('child.pid')) await Bun.sleep(20);
writeFileSync('ready', '');
setInterval(() => {}, 1000);
`,
      );
      const service = `loop-test-driver-${crypto.randomUUID().slice(0, 8)}.service`;
      const launched = Bun.spawnSync(
        [
          'systemd-run',
          '--user',
          '--quiet',
          '--collect',
          `--unit=${service}`,
          `--working-directory=${dir}`,
          `--setenv=PATH=${path}`,
          process.execPath,
          join(dir, 'driver.ts'),
        ],
        { stdout: 'ignore', stderr: 'pipe' },
      );
      expect(launched.stderr.toString()).toBe('');
      const appeared = async (file: string) => {
        for (let checks = 0; checks < 200 && !existsSync(join(dir, file)); checks++)
          await Bun.sleep(50);
        return existsSync(join(dir, file));
      };
      const read = (file: string) => readFileSync(join(dir, file), 'utf8');
      try {
        expect(await appeared('ready')).toBe(true);
        expect(JSON.parse(read('owner.json'))).toEqual({ service, ours: true });
        const stop = Bun.spawn(['systemctl', '--user', 'stop', service], {
          stdout: 'ignore',
          stderr: 'ignore',
        });
        expect(await appeared('stopped.json')).toBe(true);
        const stopped = JSON.parse(read('stopped.json'));
        expect({ survivors: stopped.survivors, childRunning: stopped.childRunning }).toEqual({
          survivors: 0,
          childRunning: false,
        });
        // The whole grace was spent: the child did ignore the SIGTERM, the stop's and systemd's.
        expect(stopped.tookMs).toBeGreaterThanOrEqual(1500);
        // The failing stand-in was the systemctl the service asked, and it was asked more than once.
        if (stand) expect(stand.shows()).toBeGreaterThanOrEqual(2);
        await stop.exited;
      } finally {
        // Only after the reading above: whatever the stop left is taken down here, not before.
        const systemctl = (...args: string[]) =>
          Bun.spawnSync(['systemctl', '--user', ...args], { stdout: 'ignore', stderr: 'ignore' });
        if (existsSync(join(dir, 'unit'))) systemctl('kill', '--signal=SIGKILL', read('unit'));
        systemctl('kill', '--signal=SIGKILL', service);
        systemctl('reset-failed', service);
      }
    },
    30_000,
  );

  it.skipIf(!scopeAvailable(null))(
    "takes down a child that left the agent's process group for a session of its own",
    async () => {
      const pid = await agentWith('exec sleep 60');
      await shutdownAgents(300);
      // Asked for a moment: a killed process is a zombie until it is reaped.
      let alive = true;
      for (let checks = 0; alive && checks < 40; checks++) {
        try {
          process.kill(pid, 0);
          await Bun.sleep(50);
        } catch {
          alive = false;
        }
      }
      if (alive) process.kill(pid, 'SIGKILL');
      expect(alive).toBe(false);
    },
    20_000,
  );
});
