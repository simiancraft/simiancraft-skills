import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { flat, topLevelFunction } from '../../test/source-shape.ts';

const source = readFileSync(join(import.meta.dir, 'loop.ts'), 'utf8');
/** loop.ts by its tokens: the assertions below hold however a formatter breaks its lines. */
const tokens = flat(source);

describe('--only bounds every pass that can land work', () => {
  it('refreshes descendant membership before every backlog consumer reads the shared set', () => {
    expect(tokens).toContain(flat('const ONLY = SCOPE.effective;'));
    expect(tokens).toMatch(
      /function allIssues\(\): Issue\[\] \{\s*const all = allOpenIssues\(ctx\);\s*SCOPE.refresh\(all\);\s*return all;/,
    );
    expect(tokens.match(/allOpenIssues\(ctx\)/g)).toHaveLength(1);
    expect(tokens).toContain(flat('only: ONLY,'));
    expect(tokens).toContain(flat('ONLY ? ONLY.has(issue.number)'));
    expect(tokens).toContain(flat('{ allAges: ONLY !== null }'));
    expect(tokens).toContain(flat('await CARVING.sweep(allIssues())'));
    expect(tokens).toContain(flat('await placeBacklog(allIssues())'));
  });

  it('restricts startup resumption to the --only issues', () => {
    // The statement that calls findStranded, up to its semicolon.
    const call = tokens.match(/findStranded\(ctx,[^;]*/)?.[0];
    expect(call).toBeDefined();
    expect(call).toContain(flat('ONLY.has(issue.number)'));
  });
});

describe('an unreadable thread at startup', () => {
  it('costs one issue its pass in the loop, never the run', () => {
    expect(tokens).not.toContain(flat('readTree(ctx, issue.number, io)'));
    expect(tokens).toContain(flat('function threadOf('));
  });
});

describe('resume dispatch owns automatic redrive', () => {
  it('calls redriveIssue only inside resumePull, which the pool uses', () => {
    const resumePull = topLevelFunction(source, 'async function resumePull(');
    expect(flat(resumePull)).toContain(flat('redriveIssue('));
    expect(flat(source.replace(resumePull, ''))).not.toContain(flat('redriveIssue('));
    expect(tokens).toMatch(/await pool\(\s*resumable,\s*CONFIG.concurrency,\s*resumePull,/);
  });
});

describe('drivers drain the board before moving on or exiting', () => {
  const fix = flat(readFileSync(join(import.meta.dir, '../fix-github-issue/fix.ts'), 'utf8'));
  const carve = flat(readFileSync(join(import.meta.dir, '../carve-github-issue/carve.ts'), 'utf8'));
  const writer = flat(readFileSync(join(import.meta.dir, 'lib/board-writer.ts'), 'utf8'));

  it('uses the bounded wait in every stop handler', () => {
    expect(writer).toContain(flat('timeoutMs = 10_000'));
    expect(tokens).toMatch(
      /installStopHandler\(log, async \(\) => \{\s*FLOOR\?\.stop\(\);\s*await waitForBoard\(BOARD\);\s*releaseLock\(\);/,
    );
    expect(fix).toContain(flat('installStopHandler(log, () => waitForBoard(BOARD))'));
    expect(carve).toContain(flat('installStopHandler(log, () => waitForBoard(writer))'));
    expect(carve.indexOf(flat('let writer: BoardWriter | undefined'))).toBeLessThan(
      carve.indexOf(flat('installStopHandler(log')),
    );
  });

  it('waits without a bound before normal lock release and exit', () => {
    const finish = tokens.slice(
      tokens.indexOf(flat('const finish = async () =>')),
      tokens.indexOf(flat('const stopPulse =')),
    );
    expect(finish).toMatch(/await BOARD\?\.settled\(\);\s*releaseLock\(\);/);
    expect(tokens).toMatch(
      /process.exitCode = await walkTheFloorOnly\(FLOOR_MODE\);\s*await BOARD\?\.settled\(\);\s*releaseLock\(\);/,
    );
    expect(carve).toMatch(/await writer\?\.settled\(\);\s*process.exit\(result.outcome/);
    expect(fix.trimEnd().endsWith(flat('await BOARD?.settled();'))).toBe(true);
  });
});

describe('the work phase takes on what the run made eligible', () => {
  it('works through a refilling pool whose refill is the mid-run admission', () => {
    expect(tokens).toMatch(
      /await refillingPool\(\s*first,\s*CONFIG\.concurrency,[\s\S]*?ADMISSION\.admit,/,
    );
    expect(tokens).not.toMatch(/await pool\(\s*candidates,/);
  });

  it('records the start batch before any lane runs, and reads the same placement and selection', () => {
    const work = tokens.indexOf(flat('await refillingPool('));
    const start = tokens.indexOf(flat('ADMISSION.start('));
    expect(start).toBeGreaterThan(0);
    expect(start).toBeLessThan(work);
    expect(tokens).toContain(flat('place: () => placeBacklog(allIssues()),'));
    expect(tokens).toContain(
      flat('select: (placement) => selectCandidates(placement as Placement, { quiet: true }),'),
    );
    expect(tokens).toContain(flat("release = claimLock(ctx, 'appraise.lock');"));
  });

  it('asks the refill before calling a run with nothing Ready idle, so children carved during startup sizing are worked', () => {
    const ask = tokens.indexOf(flat('await ADMISSION.admit();'));
    const idle = tokens.indexOf(flat("log('nothing in Ready;"));
    expect(ask).toBeGreaterThan(0);
    expect(ask).toBeLessThan(idle);
  });

  it('counts the start-of-run appraisals in the run budget', () => {
    expect(tokens).toContain(
      flat('for (const n of await sizeTheWindow(placement)) ADMISSION.appraised.add(n);'),
    );
  });
});

describe('the starting skill commit', () => {
  it('records HERE in the context before the floor copies it', () => {
    const contextStart = source.indexOf('const ctx = createContext({');
    const floorStart = source.indexOf('const FLOOR:');
    expect(contextStart).toBeGreaterThan(-1);
    expect(floorStart).toBeGreaterThan(contextStart);
    expect(source.slice(contextStart, floorStart)).toContain('skillCommit: readSkillCommit(HERE),');
    expect(source.slice(floorStart)).toContain(
      'ctx: { ...ctx, integrationQueue: Promise.resolve(), landingLine: [] }',
    );
  });

  it('logs the recorded commit or one unknown-commit line in the run header', () => {
    const header = source.slice(
      source.indexOf('async function main()'),
      source.indexOf('let releaseLock:'),
    );
    expect(header).toContain('if (ctx.skillCommit)');
    expect(header).toContain(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: matches the template literal in loop.ts's source text.
      'log(`skill commit ${ctx.skillCommit.commit} | checkout ${ctx.skillCommit.root}`)',
    );
    expect(header).toContain(
      "log('skill commit unknown; a moved checkout cannot be detected here')",
    );
    expect(source.split('a moved checkout cannot be detected here')).toHaveLength(2);
  });

  it('leaves standalone drivers without a recorded commit', () => {
    for (const driver of [
      'fix-github-issue/fix.ts',
      'appraise-github-issues/appraise.ts',
      'carve-github-issue/carve.ts',
    ]) {
      expect(readFileSync(join(import.meta.dir, '..', driver), 'utf8')).not.toContain(
        'skillCommit:',
      );
    }
  });
});
