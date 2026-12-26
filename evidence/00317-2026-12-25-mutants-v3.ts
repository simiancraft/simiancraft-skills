/**
 * Mutation pass, third version, for the change that starts Ready lanes beside the startup sweep and the sizing
 * stage (issue 147): `refillingPool`'s `opening`, `Admission.take`, and `main` of the burn-down
 * driver.
 *
 *   bun mutants-v3.ts                      every edit, against the four focused test files
 *   bun mutants-v3.ts --whole-suite p1,l5  the named edits, against the whole suite
 *   bun mutants-v3.ts --apply f8           make the one named edit, print its diff, and leave it in
 *                                          place (for a run of something else over it; restore
 *                                          with `git checkout -- .`)
 *
 * Run from the root of a scratch checkout (the checkout is `process.cwd()`). Each edit is one
 * behavioural change, made as one or more find-and-replace parts; every text to find must occur
 * exactly once in its file as committed, or the edit is reported `not applied` and nothing runs.
 * After each run the touched files are restored with `git checkout -- <file>`, and
 * `git status --porcelain` is printed at the end, which must be empty. A killed run can leave an
 * edit in place, so never run this in a checkout that holds work.
 *
 * The 39 edits of the second version keep their ids. Two of them, l1 and l3, find text that the
 * commit keeping claim-labelled cards out of the first batch reflowed; they make the same change
 * as before, found by the new text. The eight `f` edits are new: each changes the filter that
 * commit added to `main`. Every failing test of every file is named, not only the first, and the closing table says
 * for each killed edit whether a case that runs the code failed or only a case that reads the
 * driver's source text (loop.source.test.ts).
 *
 * Verdicts: `killed` (at least one test failed; the file and its first failing test are named),
 * `survived` (no test failed), `never ended` (stopped at the time limit), `not applied`.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const checkout = realpathSync(process.cwd());
const wholeSuiteAt = process.argv.indexOf('--whole-suite');
const wholeSuite = wholeSuiteAt > 0 ? (process.argv[wholeSuiteAt + 1] ?? '').split(',') : null;

const POOL = 'skills/fix-github-issue/lib/pool.ts';
const ADMISSION = 'skills/burn-down-github-issues/lib/admission.ts';
const LOOP = 'skills/burn-down-github-issues/loop.ts';
const FOCUSED = [
  'skills/burn-down-github-issues/loop.opening.test.ts',
  'skills/fix-github-issue/lib/pool.test.ts',
  'skills/burn-down-github-issues/lib/admission.test.ts',
  'skills/burn-down-github-issues/loop.source.test.ts',
];

type Part = { file: string; find: string; replace: string };
type Edit = { id: string; what: string; parts: Part[] };
const one = (id: string, what: string, file: string, find: string, replace: string): Edit => ({
  id,
  what,
  parts: [{ file, find, replace }],
});

const START_WHILE =
  "    while (running.size < limit && queue.length > 0 && !(await stopHeard('start the next item')))\n      start(queue.shift() as T);\n";
const UNASKED_BLOCK =
  "    if (unasked) {\n      open = ask(unasked, 'opening').then((more) => {\n        answer = more;\n        return opened;\n      });\n      unasked = undefined;\n    }\n";
const IDLE = 'if (ADMISSION.dispatched.size === 0 && !openingFailure && !isStopping())';
const TAKE_ARGUMENT =
  '      ...stranded,\n      ...selectCandidates(placement, { handed: ADMISSION.dispatched }).map((issue) => ({ issue })),\n';

const CLAIM_NAMES = "name === 'loop/working' || name === 'loop/carving'";
const FILTER_LINE = `        !issue.labels.some(({ name }) => ${CLAIM_NAMES}),\n`;

const edits: Edit[] = [
  // refillingPool
  one(
    'p1',
    'pool: the opening is never asked',
    POOL,
    '  let unasked = opening;\n',
    '  let unasked = undefined as typeof opening;\n',
  ),
  one(
    'p2',
    "pool: the opening's answer is not queued",
    POOL,
    '      open = null;\n      queue.push(...answer);\n',
    '      open = null;\n',
  ),
  one(
    'p3',
    'pool: a settle during the opening owes no refill after it',
    POOL,
    '        running.delete(settled);\n        owed = true;\n',
    '        running.delete(settled);\n',
  ),
  one(
    'p4',
    'pool: the refill owed after the opening is never asked',
    POOL,
    '    if (owed) {\n      owed = false;\n',
    '    if (false) {\n      owed = false;\n',
  ),
  one(
    'p5',
    'pool: the opening is awaited before the first items start (the order before the change)',
    POOL,
    START_WHILE + UNASKED_BLOCK,
    `    if (unasked) {\n      queue.push(...(await ask(unasked, 'opening')));\n      unasked = undefined;\n    }\n${START_WHILE}`,
  ),
  one(
    'p6',
    'pool: the pool can end while the opening still runs (the opening is waited on only beside a running item)',
    POOL,
    '    if (open) {\n      const settled = await Promise.race(',
    '    if (open && running.size > 0) {\n      const settled = await Promise.race(',
  ),
  one(
    'p7',
    'pool: a stop already heard does not keep the opening from being asked',
    POOL,
    "    if (await stopHeard('ask for more work')) return [];\n",
    "    if (name !== 'opening' && (await stopHeard('ask for more work'))) return [];\n",
  ),
  one(
    'p8',
    'pool: an opening that throws is reported as a refill',
    POOL,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: source text to find
    'console.error(`\\n${name} threw:',
    'console.error(`\\nrefill threw:',
  ),
  one(
    'p9',
    'pool: a settle during the opening asks a refill at once (two refills at a time)',
    POOL,
    '        running.delete(settled);\n        owed = true;\n',
    '        running.delete(settled);\n        queue.push(...(await ask()));\n',
  ),

  // Admission.take
  one(
    'a1',
    'take: work already handed out this run is not skipped',
    ADMISSION,
    'if (dispatched.has(number) || offered.has(number)) continue;',
    'if (offered.has(number)) continue;',
  ),
  one(
    'a2',
    'take: a number offered twice in one call is taken twice',
    ADMISSION,
    'if (dispatched.has(number) || offered.has(number)) continue;',
    'if (dispatched.has(number)) continue;',
  ),
  one(
    'a3',
    'take: the limit is not checked',
    ADMISSION,
    '        offered.add(number);\n        if (handed >= deps.limit) {\n          over.push(item);\n          continue;\n        }\n',
    '        offered.add(number);\n',
  ),
  one(
    'a4',
    'take: what is taken is not recorded as handed out',
    ADMISSION,
    '        dispatched.add(number);\n        handed += 1;\n        taken.push(item);\n',
    '        handed += 1;\n        taken.push(item);\n',
  ),
  one(
    'a5',
    'take: what is taken does not count against the limit',
    ADMISSION,
    '        dispatched.add(number);\n        handed += 1;\n        taken.push(item);\n',
    '        dispatched.add(number);\n        taken.push(item);\n',
  ),
  one(
    'a6',
    'take: what the limit leaves out is not returned in `over`',
    ADMISSION,
    '          over.push(item);\n          continue;\n',
    '          continue;\n',
  ),
  one(
    'a7',
    'take: the limit admits one more than it says',
    ADMISSION,
    '        offered.add(number);\n        if (handed >= deps.limit) {\n',
    '        offered.add(number);\n        if (handed > deps.limit) {\n',
  ),

  // main of the burn-down driver
  {
    id: 'l0',
    what: 'main: the sweep and the sizing stage are awaited before the pool starts (the change undone)',
    parts: [
      {
        file: LOOP,
        find: '  let openingFailure: Error | null = null;\n\n  await refillingPool(\n    first,\n',
        replace:
          '  let openingFailure: Error | null = null;\n  const held = await opening();\n\n  await refillingPool(\n    [...first, ...held],\n',
      },
      {
        file: LOOP,
        find: '    () =>\n      opening().catch((error) => {\n',
        replace: '    () =>\n      Promise.resolve([] as typeof first).catch((error) => {\n',
      },
    ],
  },
  one(
    'l1',
    'main: the first batch is not cut to --limit',
    LOOP,
    '    quiet: true,\n  })\n    .slice(0, LIMIT)\n',
    '    quiet: true,\n  })\n',
  ),
  one(
    'l2',
    'main: the first batch is not recorded with ADMISSION.start',
    LOOP,
    'ADMISSION.start(first.map(({ issue }) => issue.number));',
    'ADMISSION.start([]);',
  ),
  one(
    'l3',
    'main: the first selection is not quiet',
    LOOP,
    'selectCandidates(unclaimed, {\n    quiet: true,\n  })',
    'selectCandidates(unclaimed, {})',
  ),
  one(
    'l4',
    'main: the second selection is not given what was handed out',
    LOOP,
    'selectCandidates(placement, { handed: ADMISSION.dispatched })',
    'selectCandidates(placement)',
  ),
  one(
    'l5',
    'main: the sweep reads the backlog again instead of the shared read',
    LOOP,
    'await CARVING.sweep(backlog);',
    'await CARVING.sweep(allIssues());',
  ),
  one(
    'l6',
    'main: new cards are offered to take ahead of pull requests with no driver',
    LOOP,
    TAKE_ARGUMENT,
    '      ...selectCandidates(placement, { handed: ADMISSION.dispatched }).map((issue) => ({ issue })),\n      ...stranded,\n',
  ),
  one(
    'l7',
    'main: the standing dead letters are not recorded after the sizing stage',
    LOOP,
    '    ADMISSION.see(placement);\n',
    '',
  ),
  one(
    'l8',
    'main: an opening that threw is not rethrown after finish()',
    LOOP,
    '  if (openingFailure) throw openingFailure;\n',
    '',
  ),
  one(
    'l9',
    'main: the refill still admits after the opening threw',
    LOOP,
    '() => (openingFailure ? Promise.resolve([]) : ADMISSION.admit()),',
    '() => ADMISSION.admit(),',
  ),
  one(
    'l10',
    'main: a stop thrown by the opening is treated as a failure, not passed on',
    LOOP,
    '        if (error instanceof RunStopping || isStopping()) throw error;\n        openingFailure = error as Error;\n',
    '        openingFailure = error as Error;\n',
  ),
  one(
    'l11',
    'main: the idle line is printed whatever was handed out',
    LOOP,
    IDLE,
    'if (!openingFailure && !isStopping())',
  ),
  one(
    'l12',
    'main: the idle line is printed after an opening that threw',
    LOOP,
    IDLE,
    'if (ADMISSION.dispatched.size === 0 && !isStopping())',
  ),
  one(
    'l13',
    'main: the idle line is printed on a stop',
    LOOP,
    IDLE,
    'if (ADMISSION.dispatched.size === 0 && !openingFailure)',
  ),
  one(
    'l14',
    'main: the two over-the-limit lines are swapped',
    LOOP,
    '        pull\n          ? `  #',
    '        !pull\n          ? `  #',
  ),
  one(
    'l15',
    'selectCandidates: an issue in `handed` is not passed over',
    LOOP,
    '      if (handed?.has(issue.number)) return false;\n',
    '',
  ),
  one(
    'l16',
    'selectCandidates: under --only, a handed issue that is no longer open gets the "is not an open issue" line',
    LOOP,
    'if (!placement.has(n) && !handed?.has(n)) log(',
    'if (!placement.has(n)) log(',
  ),
  one(
    'l17',
    'main: pull requests with no driver are never selected at the start',
    LOOP,
    'const stranded = DRY_RUN ? [] : selectResumable(placement);',
    'const stranded: ReturnType<typeof selectResumable> = [];',
  ),

  // new in the second version
  one(
    'p10',
    'pool: the opening is asked before the first items start (asked, not awaited)',
    POOL,
    START_WHILE + UNASKED_BLOCK,
    UNASKED_BLOCK + START_WHILE,
  ),
  one(
    'p11',
    'pool: never more than one item at a time, whatever the size',
    POOL,
    '  const limit = Math.max(1, size);\n',
    '  const limit = Math.min(1, Math.max(1, size));\n',
  ),
  one(
    'l10a',
    'main: a RunStopping thrown by the opening is passed on only when the run is stopping',
    LOOP,
    '        if (error instanceof RunStopping || isStopping()) throw error;\n',
    '        if (isStopping()) throw error;\n',
  ),
  one(
    'l10b',
    'main: only a RunStopping thrown by the opening is passed on; any other error during a stop is a failure',
    LOOP,
    '        if (error instanceof RunStopping || isStopping()) throw error;\n',
    '        if (error instanceof RunStopping) throw error;\n',
  ),
  one(
    'l18',
    'main: the placement after the sweep is made from the read taken before it',
    LOOP,
    '    let placement = await placeBacklog(allIssues());\n',
    '    let placement = await placeBacklog(backlog);\n',
  ),

  // new in the third version: the filter that keeps claim-labelled cards out of the first batch
  one(
    'f1',
    'main: no card is kept out of the first batch for a claim label (the filter keeps every card)',
    LOOP,
    FILTER_LINE,
    '        true,\n',
  ),
  one(
    'f2',
    'main: only loop/working keeps a card out of the first batch',
    LOOP,
    CLAIM_NAMES,
    "name === 'loop/working'",
  ),
  one(
    'f3',
    'main: only loop/carving keeps a card out of the first batch',
    LOOP,
    CLAIM_NAMES,
    "name === 'loop/carving'",
  ),
  {
    id: 'f4',
    what: 'main: claim-labelled cards are dropped after the cut to --limit, not before it',
    parts: [
      { file: LOOP, find: FILTER_LINE, replace: '        true,\n' },
      {
        file: LOOP,
        find: '    quiet: true,\n  })\n    .slice(0, LIMIT)\n',
        replace: `    quiet: true,\n  })\n    .slice(0, LIMIT)\n    .filter((issue) => !issue.labels.some(({ name }) => ${CLAIM_NAMES}))\n`,
      },
    ],
  },
  one(
    'f5',
    'main: the filter is inverted; only claim-labelled cards reach the first selection',
    LOOP,
    FILTER_LINE,
    `        issue.labels.some(({ name }) => ${CLAIM_NAMES}),\n`,
  ),
  one(
    'f6',
    'main: claim-labelled cards are kept out of the placement after the sweep as well',
    LOOP,
    '    let placement = await placeBacklog(allIssues());\n',
    `    let placement: Placement = new Map(\n      [...(await placeBacklog(allIssues()))].filter(\n        ([, { issue }]) => !issue.labels.some(({ name }) => ${CLAIM_NAMES}),\n      ),\n    );\n`,
  ),
  one(
    'f7',
    'main: any loop/ label keeps a card out of the first batch, not only the two claim labels',
    LOOP,
    CLAIM_NAMES,
    "name.startsWith('loop/')",
  ),
  one(
    'f8',
    'main: a card is kept out of the first batch only when every label it carries is a claim label',
    LOOP,
    FILTER_LINE,
    `        !(issue.labels.length > 0 && issue.labels.every(({ name }) => ${CLAIM_NAMES})),\n`,
  ),
];

const redact = (text: string) => text.split(checkout).join('<checkout>');
const sh = (cmd: string, args: string[]) =>
  spawnSync(cmd, args, { cwd: checkout, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

const applyAt = process.argv.indexOf('--apply');
if (applyAt > 0) {
  const edit = edits.find((e) => e.id === process.argv[applyAt + 1]);
  if (!edit) throw new Error(`no edit named ${process.argv[applyAt + 1]}`);
  for (const p of edit.parts) {
    const text = readFileSync(join(checkout, p.file), 'utf8');
    if (text.split(p.find).length - 1 !== 1) throw new Error(`${edit.id}: a text to find does not occur exactly once`);
    writeFileSync(join(checkout, p.file), text.replace(p.find, () => p.replace));
  }
  console.log(`# edit ${edit.id} (${edit.what}), left in place:`);
  console.log(sh('git', ['diff', '--unified=1']).stdout.trimEnd());
  process.exit(0);
}

console.log(
  wholeSuite
    ? `# Mutation pass, whole suite, for the edits: ${wholeSuite.join(', ')}`
    : '# Mutation pass over the four focused test files',
);
console.log(`# commit checked out: ${sh('git', ['rev-parse', 'HEAD']).stdout.trim()}`);
console.log(`# bun ${Bun.version}; captured ${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}`);
console.log("# the checkout's absolute path is printed as <checkout>");
console.log(
  wholeSuite
    ? '# each edit: its find-and-replace parts, then `bun test` (time limit 600 s), then the files restored'
    : `# each edit: its find-and-replace parts, then \`bun test <file>\` for each of\n${FOCUSED.map((f) => `#   ${f}`).join('\n')}\n# (time limit 60 s a file), then the files restored`,
);
console.log('');

const tally = { killed: 0, survived: 0, 'never ended': 0, 'not applied': 0 };
const notKilled: string[] = [];
const byKind: string[] = [];

type Run = { verdict: 'killed' | 'survived' | 'never ended'; line: string; failing: string[] };
const runTests = (label: string, args: string[], limit: string): Run => {
  const run = sh('timeout', ['-s', 'KILL', limit, 'bun', 'test', ...args]);
  const out = `${run.stdout}\n${run.stderr}`;
  const pass = /^\s*(\d+) pass$/m.exec(out)?.[1] ?? '?';
  const fail = /^\s*(\d+) fail$/m.exec(out)?.[1] ?? '?';
  const errors = /^\s*(\d+) errors?$/m.exec(out)?.[1];
  const failing = [
    ...new Set([...out.matchAll(/^\(fail\) (.*?)(?: \[[\d.]+m?s\])?$/gm)].map((m) => m[1])),
  ];
  if (run.signal === 'SIGKILL' || run.status === 137)
    return {
      verdict: 'never ended',
      line: `${label}: never ended (stopped at ${limit} s)`,
      failing: [],
    };
  if (run.status === 0 && fail === '0')
    return { verdict: 'survived', line: `${label}: ${pass} pass, 0 fail`, failing: [] };
  let line = `${label}: ${pass} pass, ${fail} fail${errors ? `, ${errors} error(s) outside a test` : ''}${failing.map((name) => `\n          failing: ${name}`).join('')}`;
  if (!failing.length)
    line += `\n        ${redact(out).trim().split('\n').slice(0, 4).join('\n        ')}`;
  return { verdict: 'killed', line, failing };
};

for (const edit of edits) {
  if (wholeSuite && !wholeSuite.includes(edit.id)) continue;
  const label = `${edit.id.padEnd(4)}${edit.what}`;
  const files = [...new Set(edit.parts.map((p) => p.file))];
  const texts = new Map(files.map((f) => [f, readFileSync(join(checkout, f), 'utf8')]));
  const counts = edit.parts.map((p) => (texts.get(p.file) as string).split(p.find).length - 1);
  if (counts.some((c) => c !== 1) || edit.parts.some((p) => p.find === p.replace)) {
    tally['not applied'] += 1;
    notKilled.push(edit.id);
    console.log(`${label}\n    not applied: the texts to find occur ${counts.join(', ')} time(s)\n`);
    continue;
  }
  let verdict: Run['verdict'] = 'survived';
  const lines: string[] = [];
  let runs: Run[] = [];
  try {
    for (const p of edit.parts)
      texts.set(p.file, (texts.get(p.file) as string).replace(p.find, () => p.replace));
    for (const f of files) writeFileSync(join(checkout, f), texts.get(f) as string);
    runs = wholeSuite
      ? [runTests('whole suite', [], '600')]
      : FOCUSED.map((f) => runTests(f.split('/').pop() as string, [f], '60'));
    if (runs.some((r) => r.verdict === 'killed')) verdict = 'killed';
    else if (runs.some((r) => r.verdict === 'never ended')) verdict = 'never ended';
    for (const r of runs)
      if (r.verdict !== 'survived' || verdict === 'survived') lines.push(r.line);
  } finally {
    sh('git', ['checkout', '--', ...files]);
  }
  tally[verdict] += 1;
  if (verdict !== 'killed') notKilled.push(edit.id);
  if (verdict === 'killed' && !wholeSuite) {
    const ran = runs.slice(0, 3).reduce((n, r) => n + r.failing.length, 0);
    const read = runs[3]?.failing.length ?? 0;
    const errored = runs.some((r) => r.verdict === 'killed' && r.failing.length === 0);
    byKind.push(
      `${edit.id.padEnd(5)} cases that run the code: ${String(ran).padStart(2)}; cases that read the source text: ${String(read).padStart(2)}${errored ? '; a file failed outside a test' : ''}${ran === 0 && !errored ? '   <- caught only by reading the source text' : ''}`,
    );
  }
  console.log(`${label}\n    ${verdict}\n${lines.map((l) => `      ${l}`).join('\n')}\n`);
}

console.log(
  `tally: ${tally.killed} killed, ${tally.survived} survived, ${tally['never ended']} never ended, ${tally['not applied']} not applied` +
    (notKilled.length ? `; not killed: ${notKilled.join(', ')}` : ''),
);
if (byKind.length)
  console.log(
    `\nfailing cases per killed edit (the first three files run the code; loop.source.test.ts reads the driver's text):\n${byKind.map((l) => `  ${l}`).join('\n')}`,
  );
const status = sh('git', ['status', '--porcelain']).stdout;
console.log(
  `$ git status --porcelain\n${status}[${status.trim() === '' ? 'empty: every file is restored' : 'NOT EMPTY'}]`,
);
