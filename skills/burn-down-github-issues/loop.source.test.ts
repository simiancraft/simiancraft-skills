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
    // The sweep and the placement before it share one read, made before any lane starts.
    expect(tokens).toContain(flat('const backlog = allIssues();'));
    expect(tokens).toContain(flat('await placeBacklog(backlog)'));
    expect(tokens).toContain(flat('await CARVING.sweep(backlog)'));
    expect(tokens).toContain(flat('await placeBacklog(allIssues())'));
  });

  it('restricts startup resumption to the --only issues', () => {
    // The statement that calls findStranded, up to its semicolon.
    const call = tokens.match(/findStranded\(ctx,[^;]*/)?.[0];
    expect(call).toBeDefined();
    expect(call).toContain(flat('ONLY.has(issue.number)'));
  });
});

describe('a liveness-only floor probe', () => {
  const seating = tokens.slice(
    tokens.indexOf(flat('const SEATING = (() => {')),
    tokens.indexOf(flat('const SEATS = SEATING.seats;')),
  );

  it('seats the callback alone, so only its CLI has to be installed', () => {
    expect(tokens).toContain(flat("const LIVENESS_ONLY = FLOOR_MODE === 'liveness';"));
    // One resolution, and the roles it is handed are cut to the callback before any is seated.
    expect(seating.match(/resolveSeats\(/g)).toHaveLength(1);
    expect(seating).toContain(
      flat("].filter((role) => !LIVENESS_ONLY || role.role === 'callback'),"),
    );
    expect(seating).toContain(flat("role: 'callback',"));
  });

  it('still builds the floor without a walker, and hands the knife no seat it never chose', () => {
    expect(tokens).toContain(
      flat('FLOOR_CONFIG && (SEATS.walker || LIVENESS_ONLY) && (!DRY_RUN || FLOOR_MODE)'),
    );
    expect(tokens).toContain(
      flat(
        'if (!LIVENESS_ONLY) { process.env.LOOP_CARVER = seatToEnv(SEATS.carver); process.env.LOOP_CARVE_CONFIRMER = seatToEnv(SEATS.carveConfirmer); }',
      ),
    );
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
    // A pull request with no driver joins the one work pool, whose lane hands it to resumePull.
    expect(tokens).not.toMatch(/await pool\(\s*resumable,/);
    expect(tokens.match(/resumePull\(/g)).toHaveLength(2);
    expect(tokens).toContain(flat('if (pull) return resumePull({ issue, pull });'));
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
      /await refillingPool\(\s*first,\s*CONCURRENCY,[\s\S]*?\(\) => \(openingFailure \? Promise\.resolve\(\[\]\) : ADMISSION\.admit\(\)\),/,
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

  it('calls a run with nothing Ready idle only after the pool, whose last refill works children carved during startup sizing', () => {
    const work = tokens.indexOf(flat('await refillingPool('));
    const idle = tokens.indexOf(flat("log('nothing in Ready;"));
    expect(work).toBeGreaterThan(0);
    expect(work).toBeLessThan(idle);
    // Idle is a run that handed nothing to any worker, not one whose first batch was empty.
    expect(tokens).toContain(
      flat('if (ADMISSION.dispatched.size === 0 && !openingFailure && !isStopping())'),
    );
  });

  it('counts the start-of-run appraisals in the run budget', () => {
    expect(tokens).toContain(
      flat('for (const n of await sizeTheWindow(placement)) ADMISSION.appraised.add(n);'),
    );
  });

  it('resumes a lifted dead letter through the refill, by the selection and the resume the start uses', () => {
    expect(tokens).toContain(flat('deadLetter: (issue) => dlqPhase(issue.labels) !== null,'));
    expect(tokens).toContain(flat('resumable: (lifted) => selectResumable(lifted as Placement),'));
    // The letters standing at the start are recorded from the placement the start selects from.
    const see = tokens.indexOf(flat('ADMISSION.see(placement);'));
    expect(see).toBeGreaterThan(tokens.lastIndexOf(flat('placement = await placeBacklog(')));
    expect(see).toBeLessThan(tokens.indexOf(flat('selectResumable(placement);')));
    // A hand-off that carries a pull request goes to the resume, never to a first attempt.
    expect(source).toMatch(
      /async \(\{ issue, pull \}\) => \{[^;]*?if \(pull\) return resumePull\(\{ issue, pull \}\);/,
    );
  });
});

describe('the start works Ready cards beside the sweep and the sizing stage', () => {
  const main = flat(topLevelFunction(source, 'async function main():'));
  const opening = main.slice(
    main.indexOf(flat('const opening = async ()')),
    main.indexOf(flat('let openingFailure:')),
  );

  it('selects and records the cards already Ready before the sweep is asked for', () => {
    const start = main.indexOf(flat('ADMISSION.start(first.map(({ issue }) => issue.number));'));
    expect(start).toBeGreaterThan(main.indexOf(flat('await placeBacklog(backlog)')));
    expect(start).toBeLessThan(main.indexOf(flat('const opening = async ()')));
  });

  it('runs the sweep, the sizing stage, and the selection after them only as the pool opening', () => {
    for (const stage of [
      'await CARVING.sweep(backlog);',
      'await sizeTheWindow(placement)',
      'ADMISSION.see(placement);',
      'selectResumable(placement);',
      'ADMISSION.take([',
    ]) {
      expect(opening).toContain(flat(stage));
      expect(main.replace(opening, '')).not.toContain(flat(stage));
    }
    // Called once, by the pool, as the argument after its label: nothing awaits it ahead of the pool.
    expect(main.match(/opening\(\)/g)).toHaveLength(1);
    expect(main.indexOf(flat('() => opening().catch((error) => {'))).toBeGreaterThan(
      main.indexOf(flat('await refillingPool(')),
    );
  });

  it('passes over what the first batch was handed when it selects again, without a line for each', () => {
    expect(opening).toContain(
      flat('selectCandidates(placement, { handed: ADMISSION.dispatched })'),
    );
    expect(flat(topLevelFunction(source, 'function selectCandidates('))).toContain(
      flat('if (handed?.has(issue.number)) return false;'),
    );
  });

  it('ends on an opening that threw only once the pool and the finish are done', () => {
    const rethrow = main.indexOf(flat('if (openingFailure) throw openingFailure;'));
    expect(rethrow).toBeGreaterThan(main.lastIndexOf(flat('await finish();')));
  });
});

describe('--concurrency overrides the config for one run', () => {
  const usage = /export const USAGE = `([\s\S]*?)`;/.exec(source)?.[1] ?? '';
  const parse = tokens.slice(
    tokens.indexOf(flat('const CONCURRENCY = (() => {')),
    tokens.indexOf(flat('const CLOSURE_PROBE =')),
  );

  it('is a known option the usage names', () => {
    expect(source).toMatch(/options: \[[^\]]*'concurrency',/);
    expect(usage).toContain('--concurrency <n>');
  });

  it('falls back to the config, and refuses a value that is not a positive integer', () => {
    expect(parse).toContain(flat("const raw = opt('concurrency');"));
    expect(parse).toContain(flat('if (raw === undefined) return CONFIG.concurrency;'));
    expect(parse).toMatch(
      /if \(!Number\.isInteger\(parsed\) \|\| parsed <= 0\) \{\s*console\.error\(`--concurrency expects a positive integer, got '\$\{raw\}'`\);\s*process\.exit\(1\);/,
    );
  });

  it('is what every worker pool is sized by; the config is read only as the fallback', () => {
    expect(tokens.match(/CONFIG\.concurrency/g)).toHaveLength(1);
    expect(tokens).toContain(flat('await resumeStranded(ctx, stranded, CONCURRENCY, MAX_POINTS);'));
    expect(tokens).toMatch(/await refillingPool\(\s*first,\s*CONCURRENCY,/);
    expect(tokens.match(/await refillingPool\(/g)).toHaveLength(1);
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the string quotes loop.ts source, placeholder included.
    expect(tokens).toContain(flat('${Math.min(CONCURRENCY, first.length)} at a time'));
  });

  it('leaves the appraisers on the config, since they hold no worktree', () => {
    expect(tokens).toMatch(/await pool\(\s*toAppraise,\s*CONFIG\.appraiserConcurrency,/);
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

describe('finish admission stays at each worker item', () => {
  it('refuses before any resume inspection or worker dispatch', () => {
    const resume = flat(topLevelFunction(source, 'async function resumePull('));
    // The refusal is the body's first statement: it follows the signature's opening brace.
    expect(resume).toContain(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the string quotes loop.ts source, placeholder included.
      flat('}): Promise<void> { if (!(await holdForDispatch(`#${issue.number}`))) return;'),
    );
    expect(resume.indexOf('holdForDispatch')).toBeLessThan(resume.indexOf('lastObjection('));
    expect(resume.indexOf('holdForDispatch')).toBeLessThan(resume.indexOf('redriveIssue('));
    // A resume refuses inside `resumePull`, as above; a first attempt refuses here, before `fixIssue`.
    expect(source).toMatch(
      /if \(pull\) return resumePull\(\{ issue, pull \}\);\s*if \(!\(await holdForDispatch\(`#\$\{issue.number\}`\)\)\) return;[\s\S]*?const result = await fixIssue/,
    );
    expect(source).toMatch(/await waitForGo\(\s*'the merge queue',/);
  });

  it('has no stop mutation or child cancellation in the line policy', () => {
    const line = readFileSync(join(import.meta.dir, 'lib/line.ts'), 'utf8');
    expect(line).not.toMatch(/beginStop|\.kill\(|killAgent/);
    const watch = readFileSync(join(import.meta.dir, 'watch.ts'), 'utf8');
    expect(watch).toContain("'finishing'");
  });
});

describe('startup reconcile records a claimed issue whose own pull request merged', () => {
  const reconcile = flat(topLevelFunction(source, 'async function reconcileMergedPullRequests('));

  it('takes a claimed issue only for a merged pull request on its branch, and lets the thread decide', () => {
    expect(reconcile).toContain(
      flat(
        "const claimed = all.filter((issue) => issue.labels.some((l) => l.name === 'loop/working'));",
      ),
    );
    expect(reconcile).toMatch(
      /const own = claimed\.filter\(\(issue\) => pr\.headRefName\.endsWith\(`-\$\{issue\.number\}`\)\)/,
    );
    expect(reconcile).toContain(flat('const ownPull = own.includes(ref);'));
    // Every other bar to a close still holds: only the claim's own label is passed over.
    expect(reconcile).toContain(
      flat("notALeafLabel(issue, ownPull ? 'loop/working' : undefined) || looksLikeTrunk(issue)"),
    );
    expect(reconcile).toContain(
      flat(
        'refusal(tree, MAX_POINTS) ?? (ownPull ? claimedMergeRefusal(tree, pr.headRefName, ctx.botLogin, ctx.runId) : null)',
      ),
    );
  });

  it('closes the issue, then lifts the claim label, and hands the merge to the floor', () => {
    const close = reconcile.indexOf(flat('await closeIssue('));
    const unlabel = reconcile.indexOf(flat("'--remove-label', 'loop/working'"));
    const floor = reconcile.indexOf(flat('FLOOR?.put({'));
    expect(close).toBeGreaterThan(0);
    expect(unlabel).toBeGreaterThan(close);
    expect(floor).toBeGreaterThan(unlabel);
  });
});
