import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeTracker, fakeIssue } from '../../carve-github-issue/lib/fake-tracker.ts';
import {
  AGENT_TIMEOUT_MS,
  agentCapMs,
  agentScope,
  agentTimeout,
  inScope,
  owningService,
  runAgent,
  SETSID,
  scopeAvailable,
  scopeUnit,
  TIMED_OUT_EXIT,
} from './agent.ts';
import {
  AGENT_SEATS,
  agentCapFault,
  MAX_AGENT_TIMEOUT_MINUTES,
  type ProjectConfig,
} from './config.ts';
import { createContext } from './context.ts';
import { LAST_MESSAGE_FILE, VERDICT_FILE } from './control-files.ts';
import { failingSystemctl } from './failing-systemctl.fixture.ts';
import { fixIssue } from './pipeline.ts';

const HERE = import.meta.dir;
let scratch: string;
beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), 'timeout-'));
  // The fixture writes its answer, hangs, and exits 0 when killed: an engine that traps SIGTERM.
  process.env.LOOP_FIXTURE_LINGER_MS = '60000';
  agentTimeout.ms = 400;
});
afterAll(() => {
  // Both are process-wide, and other test files run in this process after this one.
  agentTimeout.ms = AGENT_TIMEOUT_MS;
  delete process.env.LOOP_FIXTURE_LINGER_MS;
  rmSync(scratch, { recursive: true, force: true });
});

const PROJECT = {
  name: 'Test',
  repo: 'o/cap',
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

function context(lines: string[], dryRun: boolean) {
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
    io: new FakeTracker('loop-bot', [fakeIssue(7, { labels: [{ name: 'size: 1' }] })]),
    log: (m) => lines.push(m),
    step: () => {},
  });
}

/** Whether a process is running: a zombie has ended and only waits to be reaped. */
const running = (pid: number) => {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0] !== 'Z';
  } catch {
    return false;
  }
};

describe('an agent killed at the cap', () => {
  it('is marked timed out and never given exit 0, though the engine exited 0 with an answer on disk', async () => {
    writeFileSync(
      join(scratch, 'verdict.json'),
      JSON.stringify({ issue: 7, verdict: 'fixed', reason: 'done', pr: 1, branch: 'fix/x' }),
    );
    const cwd = join(scratch, 'wt', 'issue-7');
    mkdirSync(cwd, { recursive: true });
    const lines: string[] = [];
    const run = await runAgent(
      context(lines, false),
      'worker',
      7,
      cwd,
      { engine: 'fixture', model: join(scratch, 'verdict.json') },
      'prompt',
    );
    expect(run.timedOut).toBe(true);
    expect(run.exitCode).toBe(TIMED_OUT_EXIT);
    // The hazard itself: the engine said 0, and the fixture's log line shows it wrote its answer
    // before the kill. The answer is gone again, so the resume path cannot find it in the lane later.
    expect(existsSync(join(cwd, VERDICT_FILE))).toBe(false);
    expect(lines.some((l) => /timed out at .* minutes and was killed/.test(l))).toBe(true);
    // One attempt only: a run that spent the cap is not asked again.
    expect(lines.filter((l) => /running worker/.test(l))).toHaveLength(1);
  }, 20_000);

  it('removes what a timed-out reproof worker left too, a role the clearing table does not name', async () => {
    writeFileSync(
      join(scratch, 'verdict.json'),
      JSON.stringify({ issue: 7, verdict: 'fixed', reason: 'done', pr: 1, branch: 'fix/x' }),
    );
    const cwd = join(scratch, 'wt', 'issue-9');
    mkdirSync(cwd, { recursive: true });
    const run = await runAgent(
      context([], false),
      'worker-reprove',
      9,
      cwd,
      { engine: 'fixture', model: join(scratch, 'verdict.json') },
      'prompt',
    );
    expect(run.timedOut).toBe(true);
    expect(existsSync(join(cwd, VERDICT_FILE))).toBe(false);
  }, 20_000);

  it('settles as a failed attempt that says it timed out, not as the fixed verdict it left behind', async () => {
    writeFileSync(
      join(scratch, 'verdict.json'),
      JSON.stringify({ issue: 7, verdict: 'fixed', reason: 'done', pr: 1, branch: 'fix/x' }),
    );
    const lines: string[] = [];
    const ctx = context(lines, true);
    const outcome = await fixIssue(
      ctx,
      { number: 7, title: 't', createdAt: '2026-09-01T00:00:00Z', labels: [{ name: 'size: 1' }] },
      { maxPoints: 2 },
    );
    expect(outcome.outcome).toBe('failed');
    expect(outcome.reason).toContain('coder timed out at');
    expect(outcome.reason).toContain('nothing it left in its lane is trusted');
    expect(outcome.reason).toContain('anything it had already pushed survives');
    expect(lines.some((l) => /verdict: (fixed|coded)/.test(l))).toBe(false);
  }, 20_000);

  // What an agent leaves running is stopped on its exit, so only what no signal reaches can still
  // hold its output at the cap: here, a child in a session of its own on a host that makes no scope.
  it.skipIf(!SETSID)(
    'keeps the answer of an agent that exited in time, though something it detached held its output past the cap',
    async () => {
      // The child keeps the agent's output and reports its pid from inside its new session, and the
      // agent exits only once it has: a child still in the agent's process group at the exit is
      // stopped with the group, and then nothing holds the output.
      const leavesAChild =
        "setsid sh -c 'ps -o sid= -p $$ > child.sid; echo $$ > child.pid; exec sleep 7' & " +
        'while [ ! -s child.pid ]; do sleep 0.02; done; exit 0';
      const engines = (await import('./engines.ts')).ENGINES as Record<
        string,
        { command: (cwd: string, prompt: string, model?: string) => string[] }
      >;
      const original = engines.fixture.command;
      const before = agentTimeout.ms;
      engines.fixture.command = () => ['sh', '-c', leavesAChild];
      agentScope.use = false;
      // A cap of this case's own, not the file's 400 ms: the agent has to start a session, run ps,
      // and see the pid file before it exits, which took 644 to 720 ms on one processor shared with
      // eight busy shells. The child's sleep starts after the cap's clock does and runs two seconds
      // longer, so it still holds the output when the cap fires.
      agentTimeout.ms = 5000;
      try {
        const cwd = join(scratch, 'wt', 'issue-8');
        mkdirSync(cwd, { recursive: true });
        const lines: string[] = [];
        const run = await runAgent(
          context(lines, false),
          'worker',
          8,
          cwd,
          { engine: 'fixture', model: 'unused' },
          'prompt',
        );
        expect(run.exitCode).toBe(0);
        expect(run.timedOut).toBeUndefined();
        expect(lines.some((l) => /left a process holding its output/.test(l))).toBe(true);
        // The child led a session of its own, so the signal to the agent's process group never named it.
        expect(Number(readFileSync(join(cwd, 'child.sid'), 'utf8'))).toBe(
          Number(readFileSync(join(cwd, 'child.pid'), 'utf8')),
        );
      } finally {
        engines.fixture.command = original;
        agentScope.use = true;
        agentTimeout.ms = before;
      }
    },
    20_000,
  );

  it('keeps the shipped cap at forty-five minutes', () => {
    expect(AGENT_TIMEOUT_MS).toBe(45 * 60 * 1000);
  });
});

describe('what an agent started and left running', () => {
  // These agents are tied to no service, wherever the tests run: the runner may itself be a service
  // of this user's manager, of another manager, or of none, and the cases below are about the scope
  // alone. The tie to a service has a describe of its own.
  const owner = agentScope.owner;
  beforeAll(() => {
    agentScope.owner = null;
  });
  afterAll(() => {
    agentScope.owner = owner;
  });

  /** The fixture engine replaced by `argv`, run as the worker on `issue` under a cap long enough for the child to start. */
  const runAs = async (issue: number, argv: string[], capMs = 2000) => {
    const engines = (await import('./engines.ts')).ENGINES as Record<
      string,
      { command: (cwd: string, prompt: string, model?: string) => string[] }
    >;
    const original = engines.fixture.command;
    const before = agentTimeout.ms;
    engines.fixture.command = () => argv;
    agentTimeout.ms = capMs;
    const cwd = join(scratch, 'wt', `issue-${issue}`);
    mkdirSync(cwd, { recursive: true });
    try {
      const lines: string[] = [];
      const run = await runAgent(
        context(lines, false),
        'worker',
        issue,
        cwd,
        { engine: 'fixture', model: 'unused' },
        'prompt',
      );
      return { run, cwd, lines };
    } finally {
      engines.fixture.command = original;
      agentTimeout.ms = before;
    }
  };

  /**
   * A child that reports its pid and its session, then sleeps: `detach` puts it in a session of its
   * own first, and `output` says where its output goes, which is nowhere unless a case has it keep
   * one of the agent's pipes.
   */
  const child = (detach: boolean, output = '> /dev/null 2>&1') =>
    `${detach ? 'setsid ' : ''}sh -c 'ps -o sid= -p $$ > child.sid; echo $$ > child.pid; exec sleep 60' ${output} &`;
  const started = (cwd: string) => ({
    pid: Number(readFileSync(join(cwd, 'child.pid'), 'utf8')),
    sid: Number(readFileSync(join(cwd, 'child.sid'), 'utf8')),
  });
  const waitForChild = 'while [ ! -s child.pid ]; do sleep 0.02; done';

  /** Whether the process is gone. Asked for a moment, since a killed process is a zombie until it is reaped. */
  const gone = async (pid: number) => {
    for (let checks = 0; checks < 40; checks++) {
      try {
        process.kill(pid, 0);
      } catch {
        return true;
      }
      await Bun.sleep(50);
    }
    process.kill(pid, 'SIGKILL');
    return false;
  };

  it.skipIf(!scopeAvailable(null))(
    'stops a child that called setsid before the cap fired',
    async () => {
      const { run, cwd } = await runAs(21, [
        'sh',
        '-c',
        `${child(true)} ${waitForChild}; sleep 60`,
      ]);
      expect(run.timedOut).toBe(true);
      const { pid, sid } = started(cwd);
      // The child led a session of its own, so the signal to the agent's process group never named it.
      expect(sid).toBe(pid);
      expect(await gone(pid)).toBe(true);
    },
    20_000,
  );

  it.skipIf(!scopeAvailable(null))(
    'stops a child that called setsid when the agent exits on its own',
    async () => {
      const { run, cwd, lines } = await runAs(22, [
        'sh',
        '-c',
        `${child(true)} ${waitForChild}; exit 0`,
      ]);
      expect(run.exitCode).toBe(0);
      expect(run.timedOut).toBeUndefined();
      // Stopped on the agent's exit, not held until the cap for the cap to find.
      expect(lines.some((l) => /exceeded|left a process holding its output/.test(l))).toBe(false);
      const { pid, sid } = started(cwd);
      expect(sid).toBe(pid);
      expect(await gone(pid)).toBe(true);
    },
    20_000,
  );

  /**
   * The reads of a scope made to fail for one case: `failures` of the reads through systemctl, and
   * with `noCgroup` every read of a cgroup too, as on a hierarchy that keeps no count of its own.
   */
  const withFailingReads = async <T>(
    failures: number | 'all',
    noCgroup: boolean,
    run: (stand: ReturnType<typeof failingSystemctl>) => Promise<T>,
  ) => {
    const { systemctl, cgroupfs } = agentScope;
    const stand = failingSystemctl(mkdtempSync(join(scratch, 'systemctl-')), failures);
    agentScope.systemctl = stand.path;
    if (noCgroup) agentScope.cgroupfs = join(scratch, 'no-cgroup-hierarchy');
    try {
      return await run(stand);
    } finally {
      agentScope.systemctl = systemctl;
      agentScope.cgroupfs = cgroupfs;
    }
  };

  it.skipIf(!scopeAvailable(null)).each([
    ['its cgroup can still be read', false, 31],
    ['its cgroup cannot be read either', true, 32],
  ])(
    'stops a child that called setsid when the agent exits on its own, though the first read of its scope failed and %s',
    async (_what, noCgroup, issue) => {
      await withFailingReads(1, noCgroup, async (stand) => {
        const { run, cwd, lines } = await runAs(issue, [
          'sh',
          '-c',
          `${child(true)} ${waitForChild}; exit 0`,
        ]);
        // Read once, at the return, with no wait and before anything is cleaned up.
        const { pid, sid } = started(cwd);
        const alive = running(pid);
        if (alive) process.kill(pid, 'SIGKILL');
        expect(alive).toBe(false);
        expect(sid).toBe(pid);
        expect(run.exitCode).toBe(0);
        expect(run.timedOut).toBeUndefined();
        // The first read was the one that failed, and the scope was asked about again after it.
        expect(stand.shows()).toBeGreaterThanOrEqual(2);
        expect(lines.some((l) => /exceeded|could not be checked/.test(l))).toBe(false);
      });
    },
    20_000,
  );

  it.skipIf(!scopeAvailable(null))(
    'kills what the agent left and says it could not be checked, where no read of its scope ever answers',
    async () => {
      await withFailingReads('all', true, async (stand) => {
        const began = Date.now();
        // The child ignores SIGTERM, and its trap is set before its pid is written.
        const { run, cwd, lines } = await runAs(
          33,
          [
            'sh',
            '-c',
            `setsid sh -c 'trap "" TERM; echo $$ > child.pid; while :; do sleep 0.05; done' > /dev/null 2>&1 & ${waitForChild}; exit 0`,
          ],
          30_000,
        );
        // Read once, at the return, with no wait and before anything is cleaned up.
        const pid = Number(readFileSync(join(cwd, 'child.pid'), 'utf8'));
        const alive = running(pid);
        if (alive) process.kill(pid, 'SIGKILL');
        expect(alive).toBe(false);
        // The whole grace was spent before the SIGKILL: nothing said the scope was empty.
        expect(Date.now() - began).toBeGreaterThanOrEqual(10_000);
        expect(run.exitCode).toBe(0);
        expect(run.timedOut).toBeUndefined();
        expect(stand.shows()).toBeGreaterThanOrEqual(2);
        expect(
          lines.filter((l) => /worker left something running .* could not be checked/.test(l)),
        ).toHaveLength(1);
      });
    },
    40_000,
  );

  it.skipIf(!SETSID)(
    'stops a child left in the process group on exit, where no scope can be made',
    async () => {
      agentScope.use = false;
      try {
        expect(scopeAvailable()).toBe(false);
        const { run, cwd } = await runAs(23, [
          'sh',
          '-c',
          `${child(false)} ${waitForChild}; exit 0`,
        ]);
        expect(run.exitCode).toBe(0);
        expect(await gone(started(cwd).pid)).toBe(true);
      } finally {
        agentScope.use = true;
      }
    },
    20_000,
  );

  it.skipIf(!scopeAvailable(null)).each([
    ['stdout', '2> /dev/null', 25],
    ['stderr', '> /dev/null', 26],
  ])(
    "stops a detached child that kept the agent's %s open on the agent's exit, not at the cap",
    async (_pipe, output, issue) => {
      const began = Date.now();
      const { run, cwd, lines } = await runAs(
        issue,
        ['sh', '-c', `${child(true, output)} ${waitForChild}; echo the answer; exit 0`],
        30_000,
      );
      // The cap is thirty seconds and the child sleeps for sixty: neither was waited for.
      expect(Date.now() - began).toBeLessThan(10_000);
      expect(run.exitCode).toBe(0);
      expect(run.timedOut).toBeUndefined();
      expect(lines.some((l) => /exceeded|left a process holding its output/.test(l))).toBe(false);
      expect(readFileSync(run.logPath, 'utf8')).toContain('the answer\n');
      expect(readFileSync(join(cwd, LAST_MESSAGE_FILE), 'utf8')).toBe('the answer\n');
      const { pid, sid } = started(cwd);
      expect(sid).toBe(pid);
      expect(await gone(pid)).toBe(true);
    },
    40_000,
  );

  it.skipIf(!SETSID)(
    "stops a child in the process group that kept the agent's stdout open on the agent's exit, where no scope can be made",
    async () => {
      agentScope.use = false;
      try {
        const began = Date.now();
        const { run, cwd } = await runAs(
          28,
          ['sh', '-c', `${child(false, '2> /dev/null')} ${waitForChild}; echo the answer; exit 0`],
          30_000,
        );
        expect(Date.now() - began).toBeLessThan(10_000);
        expect(run.exitCode).toBe(0);
        expect(run.timedOut).toBeUndefined();
        expect(readFileSync(join(cwd, LAST_MESSAGE_FILE), 'utf8')).toBe('the answer\n');
        expect(await gone(started(cwd).pid)).toBe(true);
      } finally {
        agentScope.use = true;
      }
    },
    40_000,
  );

  it.skipIf(!scopeAvailable(null))(
    'hands the agent its arguments as written, though systemd-run expands variables by default',
    async () => {
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell variable, written as a prompt would carry it.
      const prompt = 'costs $5 at ${HOME}, pid $$, 100%n';
      const { run, cwd } = await runAs(24, [
        'sh',
        '-c',
        'printf %s "$1" > argument.txt',
        'sh',
        prompt,
      ]);
      expect(run.exitCode).toBe(0);
      expect(readFileSync(join(cwd, 'argument.txt'), 'utf8')).toBe(prompt);
    },
    20_000,
  );

  it('names each run a unit of its own and leaves the command after systemd-run untouched', () => {
    const unit = scopeUnit(279, 'coder-revise');
    expect(unit).toMatch(/^loop-279-coder_revise-[0-9a-f]{8}\.scope$/);
    expect(scopeUnit(279, 'coder-revise')).not.toBe(unit);
    const command = ['claude', '-p', 'a prompt naming --unit=x'];
    const argv = inScope(unit, command);
    expect(argv.slice(argv.indexOf('--') + 1)).toEqual(command);
    expect(argv.slice(0, argv.indexOf('--'))).toEqual(
      expect.arrayContaining(['--user', '--scope', '--expand-environment=no', `--unit=${unit}`]),
    );
    expect(argv.some((flag) => flag.includes('BindsTo'))).toBe(false);
  });
});

describe('an agent whose driver runs as a service', () => {
  const USER_SERVICE =
    '0::/user.slice/user-1000.slice/user@1000.service/app.slice/burn-down.service\n';

  it('reads the service that owns a process, and whose manager runs it, from its cgroup', () => {
    expect(owningService(USER_SERVICE, 1000)).toEqual({ service: 'burn-down.service', ours: true });
    // Another user's manager, and the system's: `systemd-run --user` asks neither.
    expect(owningService(USER_SERVICE, 1001)).toEqual({
      service: 'burn-down.service',
      ours: false,
    });
    expect(owningService('0::/system.slice/runner.service\n', 1000)).toEqual({
      service: 'runner.service',
      ours: false,
    });
    // No service: a terminal's scope, a login session, an agent's own scope, the root, nothing.
    for (const none of [
      '0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-term-1234.scope\n',
      '0::/user.slice/user-1000.slice/session-3.scope\n',
      '0::/user.slice/user-1000.slice/user@1000.service/app.slice/loop-279-worker-0a1b2c3d.scope\n',
      '0::/\n',
      '',
    ])
      expect(owningService(none, 1000)).toBeNull();
    // A cgroup the service made beneath itself is still the service's.
    expect(
      owningService(
        '0::/user.slice/user-1000.slice/user@1000.service/app.slice/a.service/sub\n',
        1000,
      ),
    ).toEqual({ service: 'a.service', ours: true });
    // The older layout names the systemd hierarchy among several.
    expect(
      owningService(
        '12:pids:/x\n1:name=systemd:/user.slice/user-1000.slice/user@1000.service/b.service\n',
        1000,
      ),
    ).toEqual({ service: 'b.service', ours: true });
    // A cgroup is given a `_` before a name the hierarchy could take for a file of its own, and
    // the unit is the name without it; a backslash in a name is the unit's own, and stays.
    for (const [cgroup, service] of [
      ['_cpu.runner.service', 'cpu.runner.service'],
      ['__runner.service', '_runner.service'],
      ['burn\\x2ddown.service', 'burn\\x2ddown.service'],
    ])
      expect(
        owningService(
          `0::/user.slice/user-1000.slice/user@1000.service/app.slice/${cgroup}\n`,
          1000,
        ),
      ).toEqual({ service, ours: true });
  });

  it('binds the scope to that service, with no ordering after it', () => {
    const argv = inScope('loop-1-worker-00000000.scope', ['true'], {
      service: 'burn-down.service',
      ours: true,
    });
    const flags = argv.slice(0, argv.indexOf('--'));
    expect(flags).toContain('--property=BindsTo=burn-down.service');
    expect(flags.some((flag) => flag.includes('After='))).toBe(false);
  });

  it('writes each backslash of the service name twice, since systemd-run takes one for an escape', () => {
    const argv = inScope('loop-1-worker-00000000.scope', ['true'], {
      service: 'burn\\x2ddown.service',
      ours: true,
    });
    expect(argv.slice(0, argv.indexOf('--'))).toContain(
      '--property=BindsTo=burn\\\\x2ddown.service',
    );
  });

  it('makes no scope where the service belongs to a manager that cannot be asked', () => {
    expect(scopeAvailable({ service: 'runner.service', ours: false })).toBe(false);
  });

  // The two cases that open "what an agent started and left running", run where a driver runs: in
  // a service of this user's manager, with the owner the driver read from its own cgroup and not one
  // a test set. The service names are ones the manager and its cgroup spell differently from how a
  // plain name is spelled: a scope bound to a name read or written wrong is not made at all, and
  // then only the process group is addressed, which the child here has left.
  it.skipIf(!scopeAvailable(null)).each([
    ['before the cap fired', 'holds a backslash', 'sleep 60', 41, 'loop-test\\x2ddriver-'],
    ['when the agent exits on its own', 'holds a backslash', 'exit 0', 42, 'loop-test\\x2ddriver-'],
    [
      'when the agent exits on its own',
      'its cgroup spells with a `_` before it',
      'exit 0',
      43,
      '_loop-test-driver-',
    ],
  ])(
    'stops a child that called setsid %s, in a service whose name %s',
    async (_when, _what, then, issue, prefix) => {
      const dir = mkdtempSync(join(scratch, 'service-'));
      const service = `${prefix}${crypto.randomUUID().slice(0, 8)}.service`;
      writeFileSync(join(dir, 'service'), service);
      // Before it writes its pid the child records its session, the cgroup it is in, and the units
      // the manager holds as bound to the service; the agent goes on only once the pid is written.
      const agent =
        `setsid sh -c 'ps -o sid= -p $$ > child.sid; cat /proc/self/cgroup > child.cgroup; ` +
        `systemctl --user show --property=BoundBy --value "$(cat ${join(dir, 'service')})" > service.bound-by; ` +
        `echo $$ > child.pid; exec sleep 60' > /dev/null 2>&1 & ` +
        `while [ ! -s child.pid ]; do sleep 0.02; done; ${then}`;
      // A driver in miniature: it runs one agent to its end as a driver does, through runAgent, and
      // says what that came to and whether the child was running when it returned.
      writeFileSync(
        join(dir, 'driver.ts'),
        `import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FakeTracker, fakeIssue } from ${JSON.stringify(join(HERE, '..', '..', 'carve-github-issue', 'lib', 'fake-tracker.ts'))};
import { agentScope, agentTimeout, runAgent } from ${JSON.stringify(join(HERE, 'agent.ts'))};
import { createContext } from ${JSON.stringify(join(HERE, 'context.ts'))};
import { ENGINES } from ${JSON.stringify(join(HERE, 'engines.ts'))};
const dir = ${JSON.stringify(dir)};
writeFileSync('owner.json', JSON.stringify(agentScope.owner));
ENGINES.fixture.command = () => ['sh', '-c', ${JSON.stringify(agent)}];
agentTimeout.ms = 2000;
const lines: string[] = [];
const ctx = createContext({
  project: ${JSON.stringify(PROJECT)},
  knobs: { autoMerge: 'never', maxReviewRounds: 3, checksTimeoutMinutes: 1, smokeTimeoutMinutes: 1 },
  seats: { worker: { engine: 'fixture', model: 'unused' }, reviewer: { engine: 'fixture2' } },
  repoRoot: dir,
  invokeRoot: dir,
  promptsDirs: [${JSON.stringify(join(HERE, '..', 'prompts'))}],
  dryRun: false,
  runDir: join(dir, 'runs'),
  botLogin: 'loop-bot',
  io: new FakeTracker('loop-bot', [fakeIssue(${issue}, { labels: [{ name: 'size: 1' }] })]),
  log: (m: string) => lines.push(m),
  step: () => {},
});
const cwd = join(dir, 'wt', 'issue-${issue}');
mkdirSync(cwd, { recursive: true });
const run = await runAgent(ctx, 'worker', ${issue}, cwd, { engine: 'fixture', model: 'unused' }, 'prompt');
// Read once, at the return, with no wait and before anything is cleaned up.
let childRunning = false;
try {
  const stat = readFileSync('/proc/' + readFileSync(join(cwd, 'child.pid'), 'utf8').trim() + '/stat', 'utf8');
  childRunning = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0] !== 'Z';
} catch {
  // no such process
}
writeFileSync('returned.json', JSON.stringify({ run, childRunning, lines }));
`,
      );
      const launched = Bun.spawnSync(
        [
          'systemd-run',
          '--user',
          '--quiet',
          '--collect',
          `--unit=${service}`,
          `--working-directory=${dir}`,
          `--setenv=PATH=${process.env.PATH}`,
          process.execPath,
          join(dir, 'driver.ts'),
        ],
        { stdout: 'ignore', stderr: 'pipe' },
      );
      expect(launched.stderr.toString()).toBe('');
      const cwd = join(dir, 'wt', `issue-${issue}`);
      try {
        for (let checks = 0; checks < 400 && !existsSync(join(dir, 'returned.json')); checks++)
          await Bun.sleep(50);
        expect(existsSync(join(dir, 'returned.json'))).toBe(true);
        const read = (file: string) => readFileSync(file, 'utf8');
        const { run, childRunning, lines } = JSON.parse(read(join(dir, 'returned.json'))) as {
          run: { exitCode: number; timedOut?: true };
          childRunning: boolean;
          lines: string[];
        };
        const scope = /\/(loop-\d+-worker-[0-9a-f]{8}\.scope)$/m.exec(
          read(join(cwd, 'child.cgroup')),
        )?.[1];
        // Compared as one, so a failure shows every part of it: the owner is the one the driver
        // found for itself, and is the service as it was named; the child ran in a scope of the
        // agent's; the manager held that scope as bound to the service, asked of the service by the
        // name it was started under; and the child was not running when the agent's run returned.
        expect({
          owner: JSON.parse(read(join(dir, 'owner.json'))),
          inScope: scope !== undefined,
          bound: read(join(cwd, 'service.bound-by')).trim().split(/\s+/).includes(String(scope)),
          childRunning,
        }).toEqual({
          owner: { service, ours: true },
          inScope: true,
          bound: true,
          childRunning: false,
        });
        expect(scope).toMatch(new RegExp(`^loop-${issue}-worker-`));
        // The child led a session of its own, so the signal to the agent's process group never named it.
        expect(Number(read(join(cwd, 'child.sid')))).toBe(Number(read(join(cwd, 'child.pid'))));
        if (then === 'exit 0') {
          expect(run.exitCode).toBe(0);
          expect(run.timedOut).toBeUndefined();
          expect(lines.some((l) => /exceeded|left a process holding its output/.test(l))).toBe(
            false,
          );
        } else expect(run.timedOut).toBe(true);
        expect(lines.some((l) => /could not be checked/.test(l))).toBe(false);
      } finally {
        // Only after the reading above: whatever was left is taken down here, not before.
        const systemctl = (...args: string[]) =>
          Bun.spawnSync(['systemctl', '--user', ...args], { stdout: 'ignore', stderr: 'ignore' });
        if (existsSync(join(cwd, 'child.pid'))) {
          try {
            process.kill(Number(readFileSync(join(cwd, 'child.pid'), 'utf8')), 'SIGKILL');
          } catch {
            // gone, as it should be
          }
        }
        systemctl('kill', '--signal=SIGKILL', service);
        systemctl('reset-failed', service);
      }
    },
    40_000,
  );

  it.skipIf(!scopeAvailable(null)).each([
    ['exits 1 by itself', 'process.exit(1)'],
    ['is killed with SIGKILL', "process.kill(process.pid, 'SIGKILL')"],
  ])(
    'takes the agent and what it detached down when the service %s',
    async (_how, end) => {
      const dir = mkdtempSync(join(scratch, 'service-'));
      // A driver in miniature, run as a service of this user's manager: it reads its own cgroup as
      // a driver does, starts one agent with a detached child the way runAgentOnce does, and ends
      // without stopping either.
      writeFileSync(
        join(dir, 'driver.ts'),
        `import { writeFileSync, existsSync } from 'node:fs';
import { agentScope, inScope, scopeUnit, SETSID } from ${JSON.stringify(join(HERE, 'agent.ts'))};
const unit = scopeUnit(27, 'worker');
writeFileSync('owner.json', JSON.stringify(agentScope.owner));
Bun.spawn(
  [SETSID ?? 'setsid', ...inScope(unit, ['sh', '-c', "setsid sh -c 'echo $$ > child.pid; exec sleep 60' > /dev/null 2>&1 & echo $$ > agent.pid; exec sleep 60"])],
  { stdout: 'ignore', stderr: 'ignore' },
);
while (!existsSync('agent.pid') || !existsSync('child.pid')) await Bun.sleep(20);
await Bun.sleep(200);
writeFileSync('ending', '');
${end};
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
          `--setenv=PATH=${process.env.PATH}`,
          process.execPath,
          join(dir, 'driver.ts'),
        ],
        { stdout: 'ignore', stderr: 'pipe' },
      );
      expect(launched.stderr.toString()).toBe('');
      const pidIn = (file: string) => Number(readFileSync(join(dir, file), 'utf8'));
      for (let checks = 0; checks < 200 && !existsSync(join(dir, 'ending')); checks++)
        await Bun.sleep(50);
      expect(existsSync(join(dir, 'ending'))).toBe(true);
      const agent = pidIn('agent.pid');
      const detached = pidIn('child.pid');
      try {
        expect(JSON.parse(readFileSync(join(dir, 'owner.json'), 'utf8'))).toEqual({
          service,
          ours: true,
        });
        // Nothing here stops them: only the service's end can, through the scope bound to it.
        let left = [agent, detached].filter(running);
        for (let checks = 0; checks < 100 && left.length > 0; checks++) {
          await Bun.sleep(50);
          left = left.filter(running);
        }
        expect(left).toEqual([]);
      } finally {
        for (const pid of [agent, detached]) {
          try {
            process.kill(-pid, 'SIGKILL');
          } catch {
            // gone, as it should be
          }
        }
        Bun.spawnSync(['systemctl', '--user', 'reset-failed', service], {
          stdout: 'ignore',
          stderr: 'ignore',
        });
      }
    },
    30_000,
  );
});

describe('the cap a config sets', () => {
  const capFor = (knob: unknown, role: string) =>
    agentCapMs({ knobs: { agentTimeoutMinutes: knob } } as never, role) / 60_000;

  it('is one number for every seat, or a map by seat with a default, else the shipped cap', () => {
    const shipped = agentTimeout.ms / 60_000;
    expect(capFor(undefined, 'worker')).toBe(shipped);
    expect(capFor(90, 'worker')).toBe(90);
    expect(capFor(90, 'reviewer')).toBe(90);
    expect(capFor({ worker: 120, default: 30 }, 'worker')).toBe(120);
    expect(capFor({ worker: 120, default: 30 }, 'reviewer')).toBe(30);
    expect(capFor({ worker: 120 }, 'carver')).toBe(shipped);
  });

  it("gives a revision and a reproof the worker's cap: they are the worker's turns", () => {
    expect(capFor({ worker: 120 }, 'worker-revise')).toBe(120);
    expect(capFor({ worker: 120 }, 'worker-reprove')).toBe(120);
  });

  it('is refused unless it is a positive integer or a map of them by a seat the driver knows', () => {
    for (const good of [undefined, 1, 90, { worker: 120 }, { default: 30, reviewer: 20 }])
      expect(agentCapFault(good)).toBeNull();
    for (const bad of [
      0,
      -5,
      1.5,
      '90',
      null,
      [90],
      { worker: 0 },
      { worker: '90' },
      { wroker: 90 },
    ])
      expect(agentCapFault(bad)).toContain('agentTimeoutMinutes must be');
  });

  it('can be set for every role a driver actually runs an agent as', () => {
    // Read from the source, so a new runAgent role cannot arrive without a seat to cap it by.
    const roots = [
      join(HERE, '..'),
      join(HERE, '..', '..', 'appraise-github-issues'),
      join(HERE, '..', '..', 'carve-github-issue'),
      join(HERE, '..', '..', 'burn-down-github-issues'),
    ];
    const roles = new Set<string>();
    for (const root of roots) {
      for (const file of new Bun.Glob('**/*.ts').scanSync({ cwd: root })) {
        if (file.endsWith('.test.ts')) continue;
        for (const m of readFileSync(join(root, file), 'utf8').matchAll(
          /runAgent\(\s*[\w.]+,\s*([^,]+),/g,
        )) {
          for (const literal of m[1].matchAll(/'([a-z-]+)'/g)) roles.add(literal[1]);
        }
      }
    }
    expect(roles.size).toBeGreaterThan(6);
    const seats = [...roles].map((role) => (role.startsWith('worker') ? 'worker' : role));
    expect(seats.filter((seat) => !AGENT_SEATS.includes(seat))).toEqual([]);
  });

  it('refuses a cap too long for a timer to hold, which would otherwise kill at once', () => {
    expect(agentCapFault(MAX_AGENT_TIMEOUT_MINUTES)).toBeNull();
    expect(agentCapFault(MAX_AGENT_TIMEOUT_MINUTES + 1)).toContain('no greater than');
    expect(agentCapFault({ worker: MAX_AGENT_TIMEOUT_MINUTES + 1 })).toContain('no greater than');
    expect(MAX_AGENT_TIMEOUT_MINUTES * 60_000).toBeLessThanOrEqual(2_147_483_647);
  });

  it('is the cap the run is killed at, and the one its failure names', async () => {
    // A fraction of a minute is not a value a config may hold (see the case above); it is set on
    // the context directly, only so the test does not wait a minute for the kill.
    const before = agentTimeout.ms;
    agentTimeout.ms = 10 * 60_000;
    try {
      const cwd = join(scratch, 'wt', 'issue-10');
      mkdirSync(cwd, { recursive: true });
      const lines: string[] = [];
      const ctx = context(lines, false);
      (ctx.knobs as { agentTimeoutMinutes?: unknown }).agentTimeoutMinutes = {
        worker: 0.005,
        default: 10,
      };
      const run = await runAgent(
        ctx,
        'worker',
        10,
        cwd,
        { engine: 'fixture', model: join(scratch, 'verdict.json') },
        'prompt',
      );
      expect(run.timedOut).toBe(true);
      expect(lines.some((l) => l.includes('timed out at 0.005 minutes'))).toBe(true);
    } finally {
      agentTimeout.ms = before;
    }
  }, 20_000);
});
