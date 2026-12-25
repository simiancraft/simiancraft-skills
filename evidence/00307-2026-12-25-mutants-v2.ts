/**
 * Mutation pass for the mid-run resume of a lifted dead letter (pull request 307, issue 299).
 *
 *   bun 00307-2026-12-25-mutants-v2.ts <checkout>                      every edit, against the two focused test files
 *   bun 00307-2026-12-25-mutants-v2.ts <checkout> --whole-suite a,b,c  the named edits, against the whole suite
 *
 * Each edit is one find-and-replace in one production file of <checkout>; three of the new ones
 * (al, am, ao) need a declaration as well as a use, so they carry further find-and-replace parts in
 * the same file (`more`), applied together as one edit. Every text to find must occur exactly once
 * in the file as committed, or the edit is reported as `not applied` and nothing is run. After the
 * run the file is written back from the text read at the start, and `git status --porcelain` is
 * printed at the end, which must be empty. Use a scratch checkout: a killed run can leave an edit
 * in place.
 *
 * Verdicts: `caught` (at least one test failed), `passed` (no test failed: the edit survives),
 * `never ended` (killed at the time limit), `not applied`.
 *
 * Version 2, for the head b40f1aa. The ids of 00307-2026-12-25-mutants.ts (written for 534ce9d) are
 * all kept. The revision rewrote `watch` and the lines that hand the lifted cards to the selection,
 * so nine old edits find other text here and were re-targeted to mean the same thing at this head:
 * b, d, e, f, h, m, x, ac, ad. The edits ai to ao are new and aim at the revision's own code: every
 * placement a refill reads is watched, and the lifted cards are taken from the newest placement.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const checkout = realpathSync(process.argv[2] ?? '.');
const wholeSuiteAt = process.argv.indexOf('--whole-suite');
const wholeSuite = wholeSuiteAt > 0 ? (process.argv[wholeSuiteAt + 1] ?? '').split(',') : null;

const ADMISSION = 'skills/burn-down-github-issues/lib/admission.ts';
const LOOP = 'skills/burn-down-github-issues/loop.ts';
const FOCUSED = [
  'skills/burn-down-github-issues/lib/admission.test.ts',
  'skills/burn-down-github-issues/loop.source.test.ts',
];

type Part = { find: string; replace: string };
type Edit = { id: string; file: string; what: string; find: string; replace: string; more?: Part[] };

/** The line of `watch` that notes a lift, and the line that hands the lifted cards to the selection. */
const NOTES_LIFT = '} else if (deadLetters.delete(number)) lifted.add(number);';
const ASKS = '...(liftedCards.size > 0 ? deps.resumable(liftedCards) : []),';

const edits: Edit[] = [
  {
    id: 'a',
    file: ADMISSION,
    what: 'a resume is not counted against the limit',
    find: '        dispatched.add(issue.number);\n        handed += 1;\n        const why',
    replace:
      '        dispatched.add(issue.number);\n        if (!pull) handed += 1;\n        const why',
  },
  {
    id: 'b',
    file: ADMISSION,
    what: 'a lift is never spent (the letter stays recorded after it is seen lifted)',
    find: NOTES_LIFT,
    replace: '} else if (deadLetters.has(number)) lifted.add(number);',
  },
  {
    id: 'c',
    file: ADMISSION,
    what: '`see` records nothing (letters standing at the start are not recorded)',
    find: '        if (deps.deadLetter(issue)) deadLetters.add(issue.number);',
    replace: '        if (deps.deadLetter(issue)) continue;',
  },
  {
    id: 'd',
    file: ADMISSION,
    what: "the refill's own placement records no letters",
    find: '        deadLetters.add(number);\n        lifted.delete(number);\n',
    replace: '        lifted.delete(number);\n',
  },
  {
    id: 'e',
    file: ADMISSION,
    what: 'the selection is asked even when nothing was lifted',
    find: ASKS,
    replace: '...deps.resumable(liftedCards),',
  },
  {
    id: 'f',
    file: ADMISSION,
    what: 'the selection is given the whole placement, not only the lifted cards',
    find: ASKS,
    replace: '...(liftedCards.size > 0 ? deps.resumable(placement) : []),',
  },
  {
    id: 'g',
    file: ADMISSION,
    what: 'a resume the limit leaves out is not logged',
    find: '      for (const { issue, pull } of eligible.slice(room))\n        if (pull)\n          deps.log(\n            `#${issue.number}  not resumed: its dead letter was lifted, but this run\'s limit of ${deps.limit} is spent (--limit raises it)`,\n          );\n',
    replace: '',
  },
  {
    id: 'h',
    file: ADMISSION,
    what: 'resumes are placed after the newly Ready issues, not ahead of them',
    find: `        ${ASKS}\n        ...deps\n          .select(placement)\n          .filter((issue) => !dispatched.has(issue.number))\n          .map((issue) => ({ issue })),\n`,
    replace: `        ...deps\n          .select(placement)\n          .filter((issue) => !dispatched.has(issue.number))\n          .map((issue) => ({ issue })),\n        ${ASKS}\n`,
  },
  {
    id: 'i',
    file: ADMISSION,
    what: "the room under the limit is counted as at the base (distinct issues, not hand-offs)",
    find: 'const room = deps.limit - handed;',
    replace: 'const room = deps.limit - dispatched.size;',
  },
  {
    id: 'j',
    file: ADMISSION,
    what: 'the start-of-run batch is not counted as hand-offs',
    find: '        dispatched.add(n);\n        handed += 1;\n',
    replace: '        dispatched.add(n);\n',
  },
  {
    id: 'k',
    file: ADMISSION,
    what: 'a resumed issue is not added to `dispatched`',
    find: '        dispatched.add(issue.number);\n        handed += 1;\n        const why',
    replace:
      '        if (!pull) dispatched.add(issue.number);\n        handed += 1;\n        const why',
  },
  {
    id: 'l',
    file: ADMISSION,
    what: 'a resume is logged with the `admitted mid-run` text',
    find: "? `#${issue.number}  resumed mid-run: its dead letter was lifted (${why ?? 'a pull request with no driver'})`",
    replace: "? `#${issue.number}  admitted mid-run: ${why ?? 'Ready'}`",
  },
  {
    id: 'm',
    file: ADMISSION,
    what: 'a card that never was a letter is reported as lifted',
    find: NOTES_LIFT,
    replace: '} else {\n        deadLetters.delete(number);\n        lifted.add(number);\n      }',
  },
  {
    id: 's',
    file: ADMISSION,
    what: 'a refill with the limit exactly spent still reads the tracker (`room <= 0` to `room < 0`)',
    find: 'if (room <= 0) return [];',
    replace: 'if (room < 0) return [];',
  },
  {
    id: 't',
    file: ADMISSION,
    what: 'the over-limit line is logged for a new issue too, not only for a resume',
    find: '        if (pull)\n          deps.log(\n            `#${issue.number}  not resumed',
    replace: '        if (issue)\n          deps.log(\n            `#${issue.number}  not resumed',
  },
  {
    id: 'w',
    file: ADMISSION,
    what: '`see` records every card of the start placement as a letter',
    find: '        if (deps.deadLetter(issue)) deadLetters.add(issue.number);',
    replace: '        deadLetters.add(issue.number);',
  },
  {
    id: 'x',
    file: ADMISSION,
    what: "the refill records every card it places as a letter, so a card seen twice without a label counts as lifted",
    find: `      ${NOTES_LIFT}\n`,
    replace: `      ${NOTES_LIFT}\n      else deadLetters.add(number);\n`,
  },
  {
    id: 'ac',
    file: ADMISSION,
    what: 'a resume is handed out without its pull request (as a first attempt)',
    find: ASKS,
    replace:
      '...(liftedCards.size > 0 ? deps.resumable(liftedCards).map(({ issue }) => ({ issue })) : []),',
  },
  {
    id: 'ad',
    file: ADMISSION,
    what: 'the watch over the first placement of the refill notes its lifts in a set of its own, so a lift it sees is spent before the selection is asked',
    find: '      let placement = await read();\n',
    replace:
      '      let placement = await deps.place();\n      watch(placement, new Set<number>());\n',
  },
  {
    id: 'aa',
    file: ADMISSION,
    what: 'the refill hands out everything eligible, whatever room the limit leaves',
    find: 'const admitted = eligible.slice(0, room);',
    replace: 'const admitted = eligible;',
  },
  {
    id: 'n',
    file: LOOP,
    what: '`ADMISSION.see(placement);` removed from the start',
    find: '  ADMISSION.see(placement);\n',
    replace: '',
  },
  {
    id: 'o',
    file: LOOP,
    what: 'the worker does not send a hand-off with a pull request to `resumePull`',
    find: '      if (pull) return resumePull({ issue, pull });\n',
    replace: '',
  },
  {
    id: 'p',
    file: LOOP,
    what: 'the dead-letter test is inverted (`!== null` to `=== null`)',
    find: 'deadLetter: (issue) => dlqPhase(issue.labels) !== null,',
    replace: 'deadLetter: (issue) => dlqPhase(issue.labels) === null,',
  },
  {
    id: 'r',
    file: LOOP,
    what: '`ADMISSION.see(placement);` moved after the start selection of pull requests with no driver',
    find: '  ADMISSION.see(placement);\n  // Finished work first: a pull request waiting for a driver lands before anything new starts,\n  // which also moves the base before fresh lanes are cut from it.\n  const stranded = DRY_RUN ? [] : selectResumable(placement);\n',
    replace:
      '  // Finished work first: a pull request waiting for a driver lands before anything new starts,\n  // which also moves the base before fresh lanes are cut from it.\n  const stranded = DRY_RUN ? [] : selectResumable(placement);\n  ADMISSION.see(placement);\n',
  },
  {
    id: 'ae',
    file: LOOP,
    what: 'the refill is wired to a selection that returns nothing',
    find: 'resumable: (lifted) => selectResumable(lifted as Placement),',
    replace: 'resumable: () => [],',
  },
  {
    id: 'af',
    file: LOOP,
    what: '`ADMISSION.see(placement);` moved before the placement made after the start appraisal',
    find: '  if (!SKIP_APPRAISAL && !SKIP_APPRAISAL_THIS_RUN) placement = await placeBacklog(allIssues());\n  // The dead letters standing now are recorded, so the refill can tell one a person lifts while\n  // the run is going from a pull request that never was one.\n  ADMISSION.see(placement);\n',
    replace:
      '  ADMISSION.see(placement);\n  if (!SKIP_APPRAISAL && !SKIP_APPRAISAL_THIS_RUN) placement = await placeBacklog(allIssues());\n',
  },
  {
    id: 'ag',
    file: LOOP,
    what: 'the worker asks its own dispatch hold before sending a resume to `resumePull`',
    find: '      if (pull) return resumePull({ issue, pull });\n      if (!(await holdForDispatch(`#${issue.number}`))) return;\n',
    replace:
      '      if (!(await holdForDispatch(`#${issue.number}`))) return;\n      if (pull) return resumePull({ issue, pull });\n',
  },
  {
    id: 'ah',
    file: LOOP,
    what: 'the refill hands `selectResumable` an empty placement in place of the lifted cards',
    find: 'resumable: (lifted) => selectResumable(lifted as Placement),',
    replace: 'resumable: (_lifted) => selectResumable(new Map() as Placement),',
  },
  {
    id: 'ai',
    file: ADMISSION,
    what: 'a card a placement shows dead-lettered again stays lifted (`lifted.delete(number);` dropped from `watch`)',
    find: '        deadLetters.add(number);\n        lifted.delete(number);\n',
    replace: '        deadLetters.add(number);\n',
  },
  {
    id: 'aj',
    file: ADMISSION,
    what: 'the first placement a refill reads is not watched (`deps.place()` in place of `read()`)',
    find: '      let placement = await read();\n',
    replace: '      let placement = await deps.place();\n',
  },
  {
    id: 'ak',
    file: ADMISSION,
    what: 'the placement read after each round of sizing is not watched (`deps.place()` in place of `read()`)',
    find: '        placement = await read();\n',
    replace: '        placement = await deps.place();\n',
  },
  {
    id: 'al',
    file: ADMISSION,
    what: 'the lifted cards are taken from the placement the refill read first, not the newest',
    find: '      let placement = await read();\n',
    replace: '      let placement = await read();\n      const first = placement;\n',
    more: [
      {
        find: '        const placed = placement.get(number);\n',
        replace: '        const placed = first.get(number);\n',
      },
    ],
  },
  {
    id: 'am',
    file: ADMISSION,
    what: 'the set of noted lifts is kept across refills, not made new by each one',
    find: '  const deadLetters = new Set<number>();\n',
    replace: '  const deadLetters = new Set<number>();\n  const lifted = new Set<number>();\n',
    more: [{ find: '      const lifted = new Set<number>();\n', replace: '' }],
  },
  {
    id: 'an',
    file: ADMISSION,
    what: 'a refill that finds the run stopping after its rounds of sizing goes on to select and hand out',
    find: '      }\n      if (deps.stopping()) return [];\n      // The lifted cards as the newest placement has them',
    replace: '      }\n      // The lifted cards as the newest placement has them',
  },
  {
    id: 'ao',
    file: ADMISSION,
    what: 'a lifted card the newest placement no longer holds is put to the selection as the last placement that showed it had it',
    find: '      const lifted = new Set<number>();\n',
    replace:
      '      const lifted = new Set<number>();\n      const shown: AdmissionPlacement<I> = new Map();\n',
    more: [
      {
        find: '        watch(placed, lifted);\n',
        replace:
          '        watch(placed, lifted);\n        for (const [number, card] of placed) shown.set(number, card);\n',
      },
      {
        find: '        const placed = placement.get(number);\n',
        replace: '        const placed = placement.get(number) ?? shown.get(number);\n',
      },
    ],
  },
];

const redact = (text: string) => text.split(checkout).join('<checkout>');
const sh = (cmd: string, args: string[]) =>
  spawnSync(cmd, args, { cwd: checkout, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

console.log(
  wholeSuite
    ? `# Mutation pass, whole suite, for the edits: ${wholeSuite.join(', ')}`
    : '# Mutation pass over the two focused test files',
);
console.log(`# commit checked out: ${sh('git', ['rev-parse', 'HEAD']).stdout.trim()}`);
console.log(`# bun ${Bun.version}; captured ${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}`);
console.log("# the checkout's absolute path is printed as <checkout>");
console.log(
  wholeSuite
    ? '# each edit: one find-and-replace (al, am, and ao: two or three parts in one file), then `bun test` (time limit 400 s), then the file restored'
    : `# each edit: one find-and-replace (al, am, and ao: two or three parts in one file), then \`bun test ${FOCUSED.join(' ')}\` (time limit 60 s), then the file restored`,
);
console.log('');

const tally = { caught: 0, passed: 0, 'never ended': 0, 'not applied': 0 };
const survivors: string[] = [];

for (const edit of edits) {
  if (wholeSuite && !wholeSuite.includes(edit.id)) continue;
  const path = join(checkout, edit.file);
  const original = readFileSync(path, 'utf8');
  const parts: Part[] = [{ find: edit.find, replace: edit.replace }, ...(edit.more ?? [])];
  const counts = parts.map((part) => original.split(part.find).length - 1);
  const label = `${edit.id.padEnd(3)} ${edit.file.replace('skills/burn-down-github-issues/', '')}: ${edit.what}`;
  if (counts.some((count) => count !== 1)) {
    tally['not applied'] += 1;
    console.log(
      `${label}\n    not applied: the text to find occurs ${counts.join(', ')} time(s)${parts.length > 1 ? ' (one figure per part)' : ''}\n`,
    );
    continue;
  }
  let verdict: keyof typeof tally;
  let detail = '';
  try {
    writeFileSync(
      path,
      parts.reduce((text, part) => text.replace(part.find, () => part.replace), original),
    );
    const limit = wholeSuite ? '400' : '60';
    const run = sh('timeout', ['-s', 'KILL', limit, 'bun', 'test', ...(wholeSuite ? [] : FOCUSED)]);
    const out = `${run.stdout}\n${run.stderr}`;
    const pass = /^\s*(\d+) pass$/m.exec(out)?.[1] ?? '?';
    const fail = /^\s*(\d+) fail$/m.exec(out)?.[1] ?? '?';
    const errors = /^\s*(\d+) errors?$/m.exec(out)?.[1];
    const first = /^\(fail\) (.*?)(?: \[[\d.]+m?s\])?$/m.exec(out)?.[1];
    if (run.signal === 'SIGKILL' || run.status === 137) {
      verdict = 'never ended';
      detail = `killed at ${limit} s`;
    } else if (run.status === 0 && fail === '0') {
      verdict = 'passed';
      detail = `${pass} pass, 0 fail`;
    } else {
      verdict = 'caught';
      detail = `${pass} pass, ${fail} fail${errors ? `, ${errors} error(s) outside a test` : ''}; first failing: ${first ?? '(no test title; see the error)'}`;
      if (!first) detail += `\n    ${redact(out).trim().split('\n').slice(0, 6).join('\n    ')}`;
    }
  } finally {
    writeFileSync(path, original);
  }
  tally[verdict] += 1;
  if (verdict !== 'caught') survivors.push(edit.id);
  console.log(`${label}\n    ${verdict}: ${detail}\n`);
}

console.log(
  `tally: ${tally.caught} caught, ${tally.passed} passed, ${tally['never ended']} never ended, ${tally['not applied']} not applied` +
    (survivors.length ? `; not caught: ${survivors.join(', ')}` : ''),
);
const status = sh('git', ['status', '--porcelain']).stdout;
console.log(`$ git status --porcelain\n${status}[${status.trim() === '' ? 'empty: every file is restored' : 'NOT EMPTY'}]`);
