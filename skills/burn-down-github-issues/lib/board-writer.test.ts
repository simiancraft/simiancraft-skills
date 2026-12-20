import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createBoardWriter, waitForBoard } from './board-writer.ts';
import { LANES, laneByKey, laneLabel, PHASES, type Phase, phaseLabel } from './lanes.ts';

let scratch: string;
beforeAll(() => {
  scratch = mkdtempSync(join(import.meta.dir, '.board-writer-'));
});
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** Exercise the real stop handler in a child, synchronizing signals with its output. */
async function drive(resolveAfter: number | null, timeoutMs?: number, twice = false) {
  const script = join(scratch, `driver-${Math.random().toString(36).slice(2)}.ts`);
  writeFileSync(
    script,
    `
import { waitForBoard } from '${join(import.meta.dir, 'board-writer.ts')}';
import { installStopHandler } from '${join(import.meta.dir, '../../fix-github-issue/lib/stop.ts')}';
installStopHandler(console.log, async () => {
  console.log('WAITING');
  const start = performance.now();
  await waitForBoard({ settled: () => new Promise(resolve => {
    ${resolveAfter === null ? '' : `setTimeout(() => { console.log('SETTLED'); resolve(); }, ${resolveAfter});`}
  }) }${timeoutMs === undefined ? '' : `, ${timeoutMs}`});
  console.log('DRAINED ' + (performance.now() - start));
});
setInterval(() => {}, 1000);
console.log('READY');
`,
  );
  const proc = Bun.spawn([process.execPath, script], { stdout: 'pipe', stderr: 'pipe' });
  const reader = proc.stdout.getReader();
  let out = '';
  const until = async (marker: string) => {
    while (!out.includes(marker)) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error(`child ended before ${marker}: ${out}`);
      out += new TextDecoder().decode(chunk.value);
    }
  };
  const watchdog = setTimeout(() => proc.kill('SIGKILL'), 4000);
  try {
    await until('READY');
    proc.kill('SIGTERM');
    await until('WAITING');
    const start = performance.now();
    if (twice) proc.kill('SIGTERM');
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      out += new TextDecoder().decode(chunk.value);
    }
    return { code: await proc.exited, out, elapsed: performance.now() - start };
  } finally {
    clearTimeout(watchdog);
    if (proc.exitCode === null) {
      proc.kill('SIGKILL');
      await proc.exited;
    }
  }
}

describe('board writer settlement', () => {
  it('settles an idle writer and permits a driver without a board', async () => {
    const writer = createBoardWriter(
      { id: 'board', number: 1, title: 'Board', owner: 'owner', url: 'url' },
      'o/r',
      () => {},
    );
    await writer.settled();
    await waitForBoard(undefined);
  });

  it('bounds a never-settling writer during SIGTERM', async () => {
    const run = await drive(null, 300);
    expect(run.code).toBe(143);
    const duration = Number(run.out.match(/DRAINED ([\d.]+)/)?.[1]);
    expect(duration).toBeGreaterThanOrEqual(280);
    expect(duration).toBeLessThan(2000);
  });

  it('finishes as soon as the writer settles, inside the default bound', async () => {
    const run = await drive(100);
    expect(run.code).toBe(143);
    expect(run.out.indexOf('SETTLED')).toBeLessThan(run.out.indexOf('DRAINED'));
    const duration = Number(run.out.match(/DRAINED ([\d.]+)/)?.[1]);
    expect(duration).toBeGreaterThanOrEqual(90);
    expect(duration).toBeLessThan(2000);
  });

  it('exits on a second SIGTERM while the writer is still pending', async () => {
    const run = await drive(null, undefined, true);
    expect(run.code).toBe(143);
    expect(run.out).toContain('again; exiting now');
    expect(run.out).not.toContain('DRAINED');
    expect(run.elapsed).toBeLessThan(2000);
  });
});

const BOARD = { id: 'BOARD', number: 1, title: 'Board', owner: 'stand-in-owner', url: 'url' };

/**
 * A `gh` stand-in in a directory of its own: it appends its argv to `calls`, touches `marker` and
 * sleeps on a call that contains the words in `sleep`, fails on one that contains the words in
 * `fail`, and answers the field read with the real labels from lanes.ts, since `setOption` throws
 * on an option the board lacks.
 */
function standIn(options: { fail?: string; sleep?: string } = {}) {
  const dir = mkdtempSync(join(scratch, 'gh-'));
  writeFileSync(
    join(dir, 'gh'),
    `#!/bin/sh
dir=$(dirname "$0")
line="$*"
printf '%s\\n' "$line" >> "$dir/calls"
if [ -f "$dir/sleep" ]; then
  case "$line" in *"$(cat "$dir/sleep")"*) : > "$dir/marker"; sleep 0.4 ;; esac
fi
if [ -f "$dir/fail" ]; then
  case "$line" in *"$(cat "$dir/fail")"*) echo 'stand-in refused' >&2; exit 1 ;; esac
fi
case "$line" in
  *'fields(first:50)'*) cat "$dir/fields.json" ;;
  *'items(first:100, after:'*) cat "$dir/page2.json" ;;
  *'items(first:100)'*) cat "$dir/page1.json" ;;
  'project item-add '*) rest=\${line##*/issues/}; echo "item-\${rest%% *}" ;;
  'project item-list '*) cat "$dir/items.json" ;;
  'issue view '*) echo 'A title' ;;
esac
`,
    { mode: 0o755 },
  );
  if (options.fail) writeFileSync(join(dir, 'fail'), options.fail);
  if (options.sleep) writeFileSync(join(dir, 'sleep'), options.sleep);
  const field = (id: string, name: string, names: Array<[string, string]>) => ({
    id,
    name,
    options: names.map(([optionId, optionName]) => ({ id: optionId, name: optionName })),
  });
  writeFileSync(
    join(dir, 'fields.json'),
    JSON.stringify({
      data: {
        node: {
          fields: {
            nodes: [
              {},
              field(
                'STATUS',
                'Status',
                LANES.map((lane) => [`S-${lane.key}`, laneLabel(lane)]),
              ),
              field(
                'PHASE',
                'Phase',
                (Object.keys(PHASES) as Phase[]).map((phase) => [`P-${phase}`, phaseLabel(phase)]),
              ),
            ],
          },
        },
      },
    }),
  );
  const after = (words: string[], flag: string) => words[words.indexOf(flag) + 1];
  /** Each recorded call, reduced to what a card write is: the read, the item, the field, the option. */
  const calls = (): string[] => {
    if (!existsSync(join(dir, 'calls'))) return [];
    return readFileSync(join(dir, 'calls'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const words = line.split(' ');
        if (line.includes('fields(first:50)')) return 'fields';
        if (line.includes('items(first:100'))
          return line.includes('after:') ? 'cards after' : 'cards';
        if (line.startsWith('project item-add'))
          return `item-add ${after(words, '--url').split('/').pop()}`;
        if (line.startsWith('project item-edit'))
          return `item-edit ${after(words, '--id')} ${after(words, '--field-id')} ${after(words, '--single-select-option-id')}`;
        return words.slice(0, 2).join(' ');
      });
  };
  return {
    dir,
    calls,
    write: (name: string, value: unknown) => writeFileSync(join(dir, name), JSON.stringify(value)),
  };
}
type StandIn = ReturnType<typeof standIn>;

/**
 * Run a command with the stand-in first on PATH, and signal it when the stand-in's marker
 * appears if asked. The writer's `gh` never runs in the test process: the preload refuses it
 * there, and Bun resolves a command against the PATH its process started with, so the stand-in
 * can only be put ahead of the real `gh` for a process started under it.
 */
async function under(gh: StandIn, argv: string[], signalOnMarker = false) {
  const proc = Bun.spawn(argv, {
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, PATH: `${gh.dir}:${process.env.PATH}` },
  });
  const watchdog = setTimeout(() => proc.kill('SIGKILL'), 4000);
  try {
    if (signalOnMarker) {
      while (!existsSync(join(gh.dir, 'marker')) && proc.exitCode === null) await Bun.sleep(5);
      proc.kill('SIGTERM');
    }
    const [out, err, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { out, err, code };
  } finally {
    clearTimeout(watchdog);
  }
}

/**
 * The real writer in a process of its own, which refuses to start unless the stand-in is the `gh`
 * it would run. `body` reports through `report`, and what the writer logged is in `logged`.
 */
async function withWriter(gh: StandIn, body: string, signalOnMarker = false) {
  const script = join(gh.dir, 'case.ts');
  writeFileSync(
    script,
    `
import { readFileSync } from 'node:fs';
import { createBoardWriter, waitForBoard } from '${join(import.meta.dir, 'board-writer.ts')}';
import { beginStop, finishDespiteStop } from '${join(import.meta.dir, '../../fix-github-issue/lib/shell.ts')}';
import { installStopHandler } from '${join(import.meta.dir, '../../fix-github-issue/lib/stop.ts')}';
if (Bun.which('gh') !== '${join(gh.dir, 'gh')}') {
  console.error('the gh stand-in is not first on PATH');
  process.exit(70);
}
const logged: string[] = [];
const writer = createBoardWriter(${JSON.stringify(BOARD)}, 'o/r', (message) => logged.push(message));
const recorded = () => readFileSync('${join(gh.dir, 'calls')}', 'utf8').split('\\n').filter(Boolean).length;
const report = (value: unknown) => console.log('REPORT ' + JSON.stringify(value));
const card = (issue: number, lane: string) => writer.onLane({ issue, title: 'A title', lane });
${body}
`,
  );
  const run = await under(gh, [process.execPath, script], signalOnMarker);
  const line = run.out.split('\n').find((l) => l.startsWith('REPORT '));
  return { ...run, report: line ? JSON.parse(line.slice('REPORT '.length)) : undefined };
}

describe('the board writer queues its card writes', () => {
  it('lands D4 then D2 on one issue in order, and settles after the last write', async () => {
    const gh = standIn();
    const run = await withWriter(
      gh,
      `
const order: string[] = [];
card(7, 'D4').then((landed) => order.push('D4 ' + landed));
card(7, 'D2').then((landed) => order.push('D2 ' + landed));
await writer.settled();
report({ order, recordedWhenSettled: recorded() });
`,
    );
    expect(run.code).toBe(0);
    expect(gh.calls()).toEqual([
      'fields',
      'item-add 7',
      'item-edit item-7 STATUS S-D4',
      'item-edit item-7 PHASE P-work',
      'item-edit item-7 STATUS S-D2',
      'item-edit item-7 PHASE P-work',
    ]);
    expect(run.report).toEqual({ order: ['D4 true', 'D2 true'], recordedWhenSettled: 6 });
  });

  it('logs a failed gh, resolves false, and still runs the next queued card', async () => {
    const gh = standIn({ fail: 'issues/7 ' });
    const run = await withWriter(
      gh,
      `
const failed = card(7, 'D4');
const next = card(8, 'D2');
report({ failed: await failed, next: await next, logged });
`,
    );
    expect(run.code).toBe(0);
    expect(run.report.failed).toBe(false);
    expect(run.report.next).toBe(true);
    expect(run.report.logged).toEqual([
      '#7  board write failed: gh project item-add 1: stand-in refused',
      '#8  board: D2 Proving',
    ]);
    expect(gh.calls()).toEqual([
      'fields',
      'item-add 7',
      'item-add 8',
      'item-edit item-8 STATUS S-D2',
      'item-edit item-8 PHASE P-work',
    ]);
  });

  it('writes a card placed inside finishDespiteStop once the stop has begun, and none beside it', async () => {
    const gh = standIn();
    const run = await withWriter(
      gh,
      `
beginStop();
const before = card(8, 'D4');
const inside = finishDespiteStop(() => card(7, 'T1'));
const behind = card(9, 'D2');
report({ before: await before, inside: await inside, behind: await behind, logged });
`,
    );
    expect(run.code).toBe(0);
    expect(run.report).toEqual({
      before: false,
      inside: true,
      behind: false,
      logged: ['#7  board: T1 Merged'],
    });
    expect(gh.calls()).toEqual([
      'fields',
      'item-add 7',
      'item-edit item-7 STATUS S-T1',
      `item-edit item-7 PHASE P-${laneByKey('T1').phase}`,
    ]);
  });

  it('returns the cards of every page from snapshot', async () => {
    const gh = standIn();
    const node = (id: string, number: number, lane: string, state: string, labels: string[]) => ({
      id,
      status: { name: laneLabel(laneByKey(lane)) },
      content: { number, state, labels: { nodes: labels.map((name) => ({ name })) } },
    });
    const page = (hasNextPage: boolean, endCursor: string | null, nodes: unknown[]) => ({
      data: { node: { items: { pageInfo: { hasNextPage, endCursor }, nodes } } },
    });
    gh.write('page1.json', page(true, 'c1', [node('item-7', 7, 'D2', 'OPEN', ['size: 2'])]));
    gh.write(
      'page2.json',
      page(false, null, [
        { id: 'draft', status: null, content: null },
        node('item-8', 8, 'T1', 'CLOSED', []),
      ]),
    );
    const run = await withWriter(
      gh,
      `
const cards = await writer.snapshot();
report([...cards].map(([issue, c]) => [issue, c.item, c.lane?.key, c.state, c.labels]));
`,
    );
    expect(run.code).toBe(0);
    expect(run.report).toEqual([
      [7, 'item-7', 'D2', 'OPEN', ['size: 2']],
      [8, 'item-8', 'T1', 'CLOSED', []],
    ]);
    expect(gh.calls()).toEqual(['cards', 'cards after']);
  });

  it('rejects from snapshot on a failed read', async () => {
    const gh = standIn({ fail: 'api graphql' });
    const run = await withWriter(
      gh,
      `
report(await writer.snapshot().then(() => 'resolved', (error) => error.message));
`,
    );
    expect(run.code).toBe(0);
    expect(run.report).toBe('gh api graphql -f: stand-in refused');
  });

  it('finishes the Phase write of a Status write a SIGTERM lands in, and refuses the card behind it', async () => {
    const gh = standIn({ sleep: '--field-id STATUS' });
    const run = await withWriter(
      gh,
      `
installStopHandler(console.log, () => waitForBoard(writer));
card(7, 'D4').then((landed) => console.log('FIRST ' + landed));
card(8, 'D2').then((landed) => console.log('SECOND ' + landed));
setInterval(() => {}, 1000);
`,
      true,
    );
    expect(run.code).toBe(143);
    expect(run.out).toContain('received SIGTERM');
    expect(run.out).toContain('FIRST true');
    expect(run.out).toContain('SECOND false');
    expect(gh.calls()).toEqual([
      'fields',
      'item-add 7',
      'item-edit item-7 STATUS S-D4',
      'item-edit item-7 PHASE P-work',
    ]);
  });

  it('spawns nothing synchronously', () => {
    const source = readFileSync(join(import.meta.dir, 'board-writer.ts'), 'utf8');
    expect(source).not.toContain('spawnSync');
  });
});

describe('card.ts waits for the board writer', () => {
  const card = join(import.meta.dir, '../card.ts');
  const argv = (gh: StandIn, ...rest: string[]) => {
    gh.write('board.json', BOARD);
    return [
      process.execPath,
      card,
      '--issue',
      '7',
      '--board',
      join(gh.dir, 'board.json'),
      '--repo',
      'o/r',
      ...rest,
    ];
  };

  it('exits 0 from --lane with both writes recorded', async () => {
    const gh = standIn({ sleep: '--field-id PHASE' });
    const run = await under(gh, argv(gh, '--lane', 'D2'));
    expect(run.code).toBe(0);
    expect(run.out).toContain('#7  board: D2 Proving');
    expect(gh.calls()).toEqual([
      'issue view',
      'fields',
      'item-add 7',
      'item-edit item-7 STATUS S-D2',
      'item-edit item-7 PHASE P-work',
    ]);
  });

  it('exits 1 from --lane when a write fails', async () => {
    const gh = standIn({ fail: '--field-id PHASE' });
    const run = await under(gh, argv(gh, '--lane', 'D2'));
    expect(run.code).toBe(1);
    expect(run.out).toContain(
      '#7  board write failed: gh project item-edit --id: stand-in refused',
    );
  });

  it('prints the lane the board reports from --show', async () => {
    const gh = standIn();
    gh.write('items.json', {
      items: [
        { id: 'item-6', content: { number: 6 }, status: laneLabel(laneByKey('B1')) },
        { id: 'item-7', content: { number: 7 }, status: laneLabel(laneByKey('D2')) },
      ],
    });
    const run = await under(gh, argv(gh, '--show'));
    expect(run.code).toBe(0);
    expect(run.out).toContain(`#7 is in D2 ${PHASES.work.emoji} Proving`);
    expect(gh.calls()).toEqual(['project item-list', 'fields']);
  });
});
