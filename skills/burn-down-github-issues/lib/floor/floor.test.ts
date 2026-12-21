import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProjectConfig } from '../../../fix-github-issue/lib/config.ts';
import { createContext } from '../../../fix-github-issue/lib/context.ts';
import { nextWalkMinutes, resolveFloor } from './config.ts';
import { FLOOR_PAUSE, Floor, type IncidentNow, stillWithAPerson } from './floor.ts';
import {
  appendEntry,
  appendItem,
  type LedgerEntry,
  latestByItem,
  readLedger,
  readList,
} from './ledger.ts';

let scratch: string;
let status = 200;
let server: ReturnType<typeof Bun.serve>;
const git = (cwd: string, ...args: string[]) =>
  Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' })
    .stdout.toString()
    .trim();

beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), 'floor-'));
  git(scratch, 'init', '-q', '-b', 'main');
  git(
    scratch,
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@t',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'one',
  );
  server = Bun.serve({ port: 0, fetch: () => new Response('ok', { status }) });
});
afterAll(() => {
  server.stop(true);
  rmSync(scratch, { recursive: true, force: true });
});

const PROJECT = {
  name: 'Test',
  repo: 'o/floor',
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

/** A floor of its own per case, with recording callbacks in its callbacks directory. */
function floorFor(
  name: string,
  environment: Record<string, unknown> = {},
  seats: ConstructorParameters<typeof Floor>[0]['seats'] = {
    walker: { engine: 'fixture' },
    callback: { engine: 'fixture' },
  },
) {
  const root = join(scratch, name);
  const callbacksDir = join(root, 'callbacks');
  mkdirSync(callbacksDir, { recursive: true });
  for (const slot of ['on-walk', 'on-walk-fail']) {
    writeFileSync(join(callbacksDir, slot), `#!/bin/sh\ncat >> '${join(root, `${slot}.log`)}'\n`);
    chmodSync(join(callbacksDir, slot), 0o755);
  }
  const ctx = createContext({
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
    promptsDirs: [join(import.meta.dir, '..', '..', 'prompts')],
    dryRun: false,
    runDir: join(root, 'runs'),
    botLogin: 'loop-bot',
    log: () => {},
    step: () => {},
  });
  const { floor: config, faults } = resolveFloor({
    environment: { kind: 'web', baseUrl: `http://localhost:${server.port}`, ...environment },
  });
  expect(faults).toEqual([]);
  const readouts: string[] = [];
  const logs: string[] = [];
  const switchFile = join(root, 'line-switch');
  const floor = new Floor({
    ctx,
    config,
    dir: join(root, 'floor'),
    switchFile,
    callbacksDir,
    seats,
    maxPoints: 2,
    log: (message) => logs.push(message),
    print: (text) => readouts.push(text),
  });
  const calls = (slot: string) =>
    existsSync(join(root, `${slot}.log`))
      ? readFileSync(join(root, `${slot}.log`), 'utf8')
          .trim()
          .split('\n').length
      : 0;
  const line = () => (existsSync(switchFile) ? readFileSync(switchFile, 'utf8') : 'go\n');
  return { floor, readouts, logs, switchFile, calls, line, dir: join(root, 'floor') };
}

describe('a walk that finds the environment down', () => {
  it('pauses the line, runs on-walk-fail once per transition, and releases its own pause when up again', async () => {
    const f = floorFor('down');
    status = 503;
    const first = await f.floor.walkOnce({ livenessOnly: true });
    expect(first?.wrong).toBe(true);
    expect(f.line()).toStartWith(`pause\n${FLOOR_PAUSE} liveness is down`);
    expect(f.calls('on-walk-fail')).toBe(1);
    // Nothing here needs a person yet: the outage is a heads-up, not a question.
    expect(f.readouts[0]).toContain('liveness is down');
    expect(f.readouts[0]).toContain('🟢 Nothing needs you.');

    await f.floor.walkOnce({ livenessOnly: true });
    expect(f.calls('on-walk-fail')).toBe(1);

    status = 200;
    const up = await f.floor.walkOnce({ livenessOnly: true });
    expect(up?.wrong).toBe(false);
    expect(f.line()).toBe('go\n');
    expect(f.calls('on-walk')).toBe(2);
    expect(readLedger(f.dir).map((e) => e.verdict)).toEqual(['down', 'down', 'intact']);
  });

  it('leaves a pause a person set alone, going in and coming out', async () => {
    const f = floorFor('person');
    writeFileSync(f.switchFile, 'pause\nreleasing tonight\n');
    status = 503;
    await f.floor.walkOnce({ livenessOnly: true });
    expect(f.line()).toBe('pause\nreleasing tonight\n');
    status = 200;
    await f.floor.walkOnce({ livenessOnly: true });
    expect(f.line()).toBe('pause\nreleasing tonight\n');
  });

  it('is expected inside a quiet window: recorded, nothing paused or run', async () => {
    const f = floorFor('quiet', { quietWindows: [{ start: '00:00', end: '23:59' }] });
    status = 503;
    await f.floor.walkOnce({ livenessOnly: true });
    status = 200;
    expect(f.line()).toBe('go\n');
    expect(f.calls('on-walk-fail')).toBe(0);
    expect(readLedger(f.dir).at(-1)?.verdict).toBe('down');
  });
});

describe('a floor that seats only the callback', () => {
  it('probes liveness, pauses and releases the line, and runs its callbacks', async () => {
    const f = floorFor('callback-only', {}, { callback: { engine: 'fixture' } });
    status = 503;
    const down = await f.floor.walkOnce({ livenessOnly: true });
    expect(down?.wrong).toBe(true);
    expect(f.line()).toStartWith(`pause\n${FLOOR_PAUSE} liveness is down`);
    expect(f.calls('on-walk-fail')).toBe(1);

    status = 200;
    const up = await f.floor.walkOnce({ livenessOnly: true });
    expect(up?.wrong).toBe(false);
    expect(f.line()).toBe('go\n');
    expect(f.calls('on-walk')).toBe(2);
    expect(f.logs.filter((message) => message.includes('walk threw'))).toEqual([]);
  });

  it('refuses a full walk at the step that needs a walker, and records no verdict for the item', async () => {
    const deployed = git(scratch, 'rev-parse', 'HEAD');
    const f = floorFor(
      'callback-only-full',
      { revisionCommand: `echo ${deployed}` },
      { callback: { engine: 'fixture' } },
    );
    status = 200;
    appendItem(f.dir, {
      id: 'note:header',
      addedAt: new Date().toISOString(),
      source: 'person',
      text: 'the header shows the new logo',
    });
    expect(await f.floor.walkOnce()).toBeNull();
    expect(f.logs).toContain(
      'floor: walk threw: this floor seats no walker, so it cannot run a step that needs one',
    );
    expect(readLedger(f.dir).filter((e) => e.itemId === 'note:header')).toEqual([]);
  });
});

describe('a walk against another URL', () => {
  it('is a rehearsal: it reports, and writes neither the ledger nor the line', async () => {
    const f = floorFor('rehearsal');
    status = 503;
    const rehearsal = new Floor({
      ...(f.floor as unknown as { o: ConstructorParameters<typeof Floor>[0] }).o,
      baseUrl: `http://127.0.0.1:${server.port}`,
    });
    const walk = await rehearsal.walkOnce({ livenessOnly: true });
    expect(walk?.entries[0]?.verdict).toBe('down');
    expect(walk?.wrong).toBe(true);
    expect(f.line()).toBe('go\n');
    expect(readLedger(f.dir)).toHaveLength(0);
    expect(f.calls('on-walk-fail')).toBe(0);
  });
});

describe('an outage that began inside a quiet window', () => {
  it('pauses the line on the first walk after the window closes', async () => {
    const f = floorFor('quiet-then-out');
    status = 503;
    // The quiet walk, as the ledger records one, then a walk outside any window.
    appendEntry(f.dir, {
      itemId: 'liveness',
      checkedAt: new Date().toISOString(),
      rung: 'liveness',
      verdict: 'down',
      reason: '/ 503',
      quiet: true,
    });
    await f.floor.walkOnce({ livenessOnly: true });
    expect(f.line()).toStartWith(`pause\n${FLOOR_PAUSE} liveness is down`);
    expect(f.calls('on-walk-fail')).toBe(1);
    status = 200;
    await f.floor.walkOnce({ livenessOnly: true });
    expect(f.line()).toBe('go\n');
  });
});

describe('an outage that runs into a quiet window', () => {
  it('keeps the pause it already holds', async () => {
    const f = floorFor('out-then-quiet', { quietWindows: [{ start: '00:00', end: '23:59' }] });
    status = 503;
    appendEntry(f.dir, {
      itemId: 'liveness',
      checkedAt: new Date().toISOString(),
      rung: 'liveness',
      verdict: 'down',
      reason: '/ 503',
    });
    writeFileSync(
      f.switchFile,
      `pause\n${FLOOR_PAUSE} liveness is down; see the ledger on the floor\n`,
    );
    await f.floor.walkOnce({ livenessOnly: true });
    expect(f.line()).toStartWith('pause\n');
    expect(readLedger(f.dir).at(-1)?.quiet).toBeUndefined();
  });
});

describe('merge-up and classification', () => {
  it('puts a merge on the floor with its issue, and records not-yet-deployed only when it changes', async () => {
    const deployed = git(scratch, 'rev-parse', 'HEAD');
    const f = floorFor('classify', { revisionCommand: `echo ${deployed}` });
    status = 200;
    f.floor.put({
      issue: 7,
      title: 'fix: a thing',
      pr: 70,
      sha: '0123456789abcdef0123456789abcdef01234567',
      mergedAt: new Date().toISOString(),
      paths: ['src/a.ts'],
    });
    expect(readList(f.dir)[0]?.ref?.issue).toBe(7);
    await f.floor.walkOnce();
    await f.floor.walkOnce();
    expect(
      readLedger(f.dir)
        .filter((e) => e.itemId === 'pull-request:70')
        .map((e) => e.verdict),
    ).toEqual(['not-yet-deployed']);
    expect(f.floor.owed('run')).toHaveLength(1);
    // An item another producer listed is the floor's, but not this run's to wait on at the end.
    appendItem(f.dir, {
      id: 'note:header',
      addedAt: new Date().toISOString(),
      source: 'person',
      text: 'the header shows the new logo',
    });
    expect(f.floor.owed('all')).toHaveLength(2);
    expect(f.floor.owed('run')).toHaveLength(1);
    expect(f.readouts[0]).toContain('🔄 Pending:');
  });
});

describe('an item whose incident is parked for a person', () => {
  const PARKED = 'is still wrong and incident #41 is parked for you';
  const wrote = (
    verdict: LedgerEntry['verdict'],
    itemId = 'pull-request:7',
    rung: LedgerEntry['rung'] = 'exercise',
  ): LedgerEntry => ({ itemId, checkedAt: new Date().toISOString(), rung, verdict, reason: 'r' });

  /**
   * A floor that last saw `itemId` wrong with incident #41 parked for a person, as a walk that
   * found the incident parked leaves it, over a tracker that answers `now` and records each read.
   */
  function parked(name: string, itemId: string, now: IncidentNow) {
    const f = floorFor(name);
    status = 200;
    const reads: string[] = [];
    const inner = f.floor as unknown as {
      withAPerson: Set<string>;
      incidentOf: Map<string, number>;
      incidentNow: (itemId: string) => IncidentNow;
    };
    inner.withAPerson.add(itemId);
    inner.incidentOf.set(itemId, 41);
    inner.incidentNow = (id) => {
      reads.push(id);
      return now;
    };
    if (itemId !== 'liveness') {
      appendItem(f.dir, {
        id: itemId,
        addedAt: new Date().toISOString(),
        source: 'burndown',
        text: 'move the page',
        ref: { pullRequest: 7, sha: 'abc' },
      });
      appendEntry(f.dir, wrote('absent', itemId));
    }
    return { ...f, reads };
  }

  it('keeps its "Needs you" line while it is still wrong and the incident is still parked', async () => {
    const f = parked('owned-still-parked', 'pull-request:7', { number: 41, withAPerson: true });
    const walk = await f.floor.walkOnce({ livenessOnly: true });
    expect(walk?.readout).toContain(`PR #7 move the page ${PARKED}`);
    expect(f.reads).toEqual(['pull-request:7']);
    expect(f.floor.owed('all')).toEqual([]);
  });

  it('drops the line once the ledger shows it verified, without a tracker read', async () => {
    const f = parked('owned-verified', 'pull-request:7', { number: 41, withAPerson: true });
    appendEntry(f.dir, wrote('present'));
    const walk = await f.floor.walkOnce({ livenessOnly: true });
    expect(walk?.readout).not.toContain('parked for you');
    expect(walk?.readout).toContain('🟢 Nothing needs you.');
    expect(f.reads).toEqual([]);
  });

  it('drops the line in the same walk that finds the environment up again', async () => {
    const f = parked('owned-liveness', 'liveness', { number: 41, withAPerson: true });
    appendEntry(f.dir, wrote('down', 'liveness', 'liveness'));
    const walk = await f.floor.walkOnce({ livenessOnly: true });
    expect(walk?.entries.map((e) => e.verdict)).toEqual(['intact']);
    expect(walk?.readout).toContain('🟢 Nothing needs you.');
    expect(f.reads).toEqual([]);
  });

  it('drops the line once the tracker shows no open incident, and the drain waits on the item again', async () => {
    const f = parked('owned-closed', 'pull-request:7', null);
    const walk = await f.floor.walkOnce({ livenessOnly: true });
    expect(walk?.readout).not.toContain('parked for you');
    expect(walk?.readout).toContain('🟢 Nothing needs you.');
    expect(f.floor.owed('all').map((item) => item.id)).toEqual(['pull-request:7']);
  });

  it('keeps the line when the tracker cannot be read', async () => {
    const f = parked('owned-unreadable', 'pull-request:7', undefined);
    const walk = await f.floor.walkOnce({ livenessOnly: true });
    expect(walk?.readout).toContain(`PR #7 move the page ${PARKED}`);
  });

  type Tracked = { number: number; title: string; state: 'OPEN' | 'CLOSED'; labels: string[] };

  /**
   * A floor that found `pull-request:7` absent with incident #41 open and parked, through its own
   * lookup by title, over a stand-in `gh` that answers the two incident reads from `issues` and
   * records each one. Everything that is not `gh` runs for real.
   */
  function tracked(name: string, issues: Tracked[]) {
    const f = floorFor(name);
    status = 200;
    const reads: string[] = [];
    const original = Bun.spawnSync;
    const spy = spyOn(Bun, 'spawnSync').mockImplementation(((argv: string[], opts: unknown) => {
      if (argv[0] !== 'gh') return original(argv, opts as Parameters<typeof Bun.spawnSync>[1]);
      const view = argv[2] === 'view';
      reads.push(argv.slice(1, view ? 4 : 3).join(' '));
      const rows = issues.map((issue) => ({
        ...issue,
        labels: issue.labels.map((label) => ({ name: label })),
      }));
      const answer = view
        ? rows.find((row) => String(row.number) === argv[3])
        : rows.filter((row) => row.state === 'OPEN');
      return {
        exitCode: answer ? 0 : 1,
        stdout: Buffer.from(answer ? JSON.stringify(answer) : ''),
        stderr: Buffer.from(answer ? '' : 'no such issue'),
      };
    }) as unknown as typeof Bun.spawnSync);
    appendItem(f.dir, {
      id: 'pull-request:7',
      addedAt: new Date().toISOString(),
      source: 'burndown',
      text: 'move the page',
      ref: { pullRequest: 7, sha: 'abc' },
    });
    appendEntry(f.dir, wrote('absent'));
    const inner = f.floor as unknown as { incidentOpen: (itemId: string) => boolean };
    expect(inner.incidentOpen('pull-request:7')).toBe(true);
    return { ...f, reads, restore: () => spy.mockRestore() };
  }

  it('keeps the line and stays out of the drain when only the title of its incident is edited', async () => {
    const incident: Tracked = {
      number: 41,
      title: 'floor: pull-request:7 is absent',
      state: 'OPEN',
      labels: ['floor/incident', 'loop/parked'],
    };
    const f = tracked('owned-retitled', [incident]);
    try {
      incident.title = 'the moved page is missing in production';
      const walk = await f.floor.walkOnce({ livenessOnly: true });
      expect(walk?.readout).toContain(`PR #7 move the page ${PARKED}`);
      expect(f.floor.owed('all')).toEqual([]);
      expect(f.reads).toEqual(['issue list', 'issue view 41']);
    } finally {
      f.restore();
    }
  });

  it('drops the line for an incident closed with its label still on it', async () => {
    const incident: Tracked = {
      number: 41,
      title: 'floor: pull-request:7 is absent',
      state: 'OPEN',
      labels: ['floor/incident', 'loop/parked'],
    };
    const f = tracked('owned-closed-labelled', [incident]);
    try {
      incident.state = 'CLOSED';
      const walk = await f.floor.walkOnce({ livenessOnly: true });
      expect(walk?.readout).not.toContain('parked for you');
      expect(walk?.readout).toContain('🟢 Nothing needs you.');
      expect(f.floor.owed('all').map((item) => item.id)).toEqual(['pull-request:7']);
    } finally {
      f.restore();
    }
  });

  it('follows the ledger and the tracker as they stand now', () => {
    const latest = latestByItem([
      wrote('absent', 'parked'),
      wrote('absent', 'closed'),
      wrote('absent', 'handed-back'),
      wrote('absent', 'unreadable'),
      wrote('absent', 'verified'),
      wrote('present', 'verified'),
      wrote('absent', 'rolled-back'),
      wrote('not-yet-deployed', 'rolled-back', 'classify'),
    ]);
    const tracker: Record<string, IncidentNow> = {
      parked: { number: 1, withAPerson: true },
      closed: null,
      'handed-back': { number: 3, withAPerson: false },
      unreadable: undefined,
      verified: { number: 5, withAPerson: true },
      'rolled-back': { number: 6, withAPerson: true },
    };
    const reads: string[] = [];
    const kept = stillWithAPerson(Object.keys(tracker), latest, (itemId) => {
      reads.push(itemId);
      return tracker[itemId];
    });
    expect([...kept]).toEqual([
      ['parked', 1],
      ['unreadable', undefined],
    ]);
    expect(reads).toEqual(['parked', 'closed', 'handed-back', 'unreadable']);
  });
});

describe('the cadence', () => {
  it('is a number or a function of the floor state, and falls back when the function misbehaves', () => {
    const state = { pending: 3, wrong: false, paused: false, draining: false };
    expect(nextWalkMinutes(10, state)).toBe(10);
    expect(nextWalkMinutes((s) => (s.pending > 0 ? 2 : 30), state)).toBe(2);
    expect(nextWalkMinutes(() => Number.NaN, state)).toBe(10);
    expect(
      nextWalkMinutes(() => {
        throw new Error('typo');
      }, state),
    ).toBe(10);
  });

  it('refuses a floor block without a base URL or with a bad cadence', () => {
    const { faults } = resolveFloor({ every: 0, environment: { kind: 'web', baseUrl: 'staging' } });
    expect(faults.some((f) => f.startsWith('floor.every'))).toBe(true);
    expect(faults.some((f) => f.startsWith('floor.environment.baseUrl'))).toBe(true);
  });
});

describe('a merge the forge listed before the loop recorded it', () => {
  it('takes the issue from the loop record, so the card can still move', () => {
    const dir = join(scratch, 'forge-first');
    appendItem(dir, {
      id: 'pull-request:5',
      addedAt: 'a',
      source: 'forge',
      text: 'fix: x',
      ref: { pullRequest: 5, sha: 'abc' },
    });
    appendItem(dir, {
      id: 'pull-request:5',
      addedAt: 'b',
      source: 'burndown',
      text: 'fix: x',
      ref: { issue: 50, pullRequest: 5, sha: 'abc' },
    });
    appendItem(dir, { id: 'pull-request:5', addedAt: 'c', source: 'person', text: 'ignored' });
    const [item] = readList(dir);
    expect(item.ref?.issue).toBe(50);
    expect(item.source).toBe('burndown');
    expect(readList(dir)).toHaveLength(1);
  });
});
