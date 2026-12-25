// mutants-v3.ts <scratch checkout>: `bun <path>/mutants-v3.ts <scratch checkout>`, from anywhere.
// Version 3: M01 to M29 are as they were in version 2; M30 to M34 are edits to the lines of
// awaitGreenChecks where the best-run rule meets the stuck-in-queue rule that main added.
//
// One edit at a time to one of three production files of the change (find one exact text that
// occurs exactly once, replace it), then `bun test` on the four test files the change adds cases
// to (whole files), then the file is restored. A mutant is "killed" when a test fails, "survived"
// when every test passes, and "never ended" when the run is killed at 120 seconds. Files are
// edited in place: never run this in a checkout whose state matters.
//
// ONLY=M01,M07 runs a subset. WHOLE_SUITE=1 runs `bun test` with no file named (killed at 600
// seconds), for asking whether any test in the repository catches a survivor. The checkout path
// prints as <checkout>.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(process.argv[2] ?? '');
if (!process.argv[2]) {
  console.error('usage: bun mutants-v3.ts <scratch checkout>');
  process.exit(2);
}
const LAND = 'skills/fix-github-issue/lib/land.ts';
const PIPELINE = 'skills/fix-github-issue/lib/pipeline.ts';
const MACHINE = 'skills/burn-down-github-issues/lib/machine.ts';
const TESTS = [
  'skills/fix-github-issue/lib/land.test.ts',
  'skills/fix-github-issue/lib/pipeline.checks.test.ts',
  'skills/burn-down-github-issues/lib/pressure.test.ts',
  'skills/burn-down-github-issues/lib/world-sweep.test.ts',
];

const RECORD_BLOCK = `  if (parkedApproval) {
    mutate(
      ctx,
      \`record the approval of PR #\${parkedApproval.pr} at \${parkedApproval.sha.slice(0, 12)}\`,
      ['gh', 'issue', 'comment', String(issue.number), '--body', approvedComment(parkedApproval)],
    );
  }
`;
const PARK_LINE = '  parkIssue(ctx, issue.number, parkReason);\n';

const MUTANTS: { id: string; file: string; what: string; find: string; replace: string }[] = [
  {
    id: 'M01',
    file: LAND,
    what: 'standingApproval: a newer step of another kind is passed over, so an older approval beneath it stands',
    find: "if (kind !== 'approved') return null;",
    replace: "if (kind !== 'approved') continue;",
  },
  {
    id: 'M02',
    file: LAND,
    what: 'standingApproval: the author test is dropped (any account can write the record)',
    find: '    if (comment.author !== botLogin) continue;\n',
    replace: '',
  },
  {
    id: 'M03',
    file: LAND,
    what: 'standingApproval: the pull request test is dropped (a record naming another pull request stands)',
    find: 'marker.fields.pr !== String(pr) || ',
    replace: '',
  },
  {
    id: 'M04',
    file: LAND,
    what: 'standingApproval: an abbreviated commit of 7 to 40 characters is accepted',
    find: '/^[0-9a-f]{40}$/',
    replace: '/^[0-9a-f]{7,40}$/',
  },
  {
    id: 'M05',
    file: LAND,
    what: 'standingApproval: a classification of an unknown kind is accepted',
    find: '    if (kinds.some((t) => !(TOUCHES as string[]).includes(t))) return null;\n',
    replace: '',
  },
  {
    id: 'M06',
    file: PIPELINE,
    what: 'approvedAtHead: the lane HEAD is not compared with the approved commit',
    find: "if (sh(ctx, ['git', 'rev-parse', 'HEAD'], cwd) !== sha)",
    replace: "if (false && sh(ctx, ['git', 'rev-parse', 'HEAD'], cwd) !== sha)",
  },
  {
    id: 'M07',
    file: PIPELINE,
    what: "approvedAtHead: the pull request's head is not compared with the approved commit",
    find: 'if (view.headRefOid !== sha)',
    replace: 'if (false && view.headRefOid !== sha)',
  },
  {
    id: 'M08',
    file: PIPELINE,
    what: 'approvedAtHead: a draft pull request is not refused',
    find: 'if (view.isDraft)',
    replace: 'if (false && view.isDraft)',
  },
  {
    id: 'M09',
    file: PIPELINE,
    what: 'approvedAtHead: checks that are not green are not refused',
    find: 'if (notGreen) return no(',
    replace: 'if (false) return no(',
  },
  {
    id: 'M10',
    file: PIPELINE,
    what: 'approvedAtHead: the first look judges by the newest run (bestRun false)',
    find: 'bestRun: true,',
    replace: 'bestRun: false,',
  },
  {
    id: 'M11',
    file: PIPELINE,
    what: 'approvedAtHead: the first look may wait 30 minutes, not zero',
    find: 'checksTimeoutMinutes: 0 }',
    replace: 'checksTimeoutMinutes: 30 }',
  },
  {
    id: 'M12',
    file: PIPELINE,
    what: 'awaitGreenChecks: the best-run rule applies to every landing',
    find: 'const judged = expect?.bestRun ? ',
    replace: 'const judged = true ? ',
  },
  {
    id: 'M13',
    file: PIPELINE,
    what: 'awaitGreenChecks: the best-run rule never applies',
    find: 'const judged = expect?.bestRun ? ',
    replace: 'const judged = false ? ',
  },
  {
    id: 'M14a',
    file: PIPELINE,
    what: 'land: every landing asks for the best-run rule (bestRun true)',
    find: 'bestRun: ctx.landPastBoundary === issue.number,',
    replace: 'bestRun: true,',
  },
  {
    id: 'M14b',
    file: PIPELINE,
    what: "land: a person's --land does not ask for the best-run rule (bestRun false)",
    find: 'bestRun: ctx.landPastBoundary === issue.number,',
    replace: 'bestRun: false,',
  },
  {
    id: 'M15a',
    file: PIPELINE,
    what: 'land: the boundary park never carries an approval',
    find: 'effective && effective.length > 0\n          ? { pr, sha: reviewedSha, touches: effective }',
    replace: 'false\n          ? { pr, sha: reviewedSha, touches: effective }',
  },
  {
    id: 'M15b',
    file: PIPELINE,
    what: 'land: the boundary park carries an approval even with no classification',
    find: 'effective && effective.length > 0\n          ? { pr, sha: reviewedSha, touches: effective }',
    replace: 'true\n          ? { pr, sha: reviewedSha, touches: effective }',
  },
  {
    id: 'M16',
    file: PIPELINE,
    what: 'reviewAndLand: the standing approval is the review on every pass, not only the first',
    find: 'const landOn = passes++ === 0 ? standing : undefined;',
    replace: 'const landOn = standing;',
  },
  {
    id: 'M17',
    file: PIPELINE,
    what: 'reviewAndLand: the approval record is written after the park note, not before',
    find: `${RECORD_BLOCK}${PARK_LINE}`,
    replace: `${PARK_LINE}${RECORD_BLOCK}`,
  },
  {
    id: 'M18',
    file: PIPELINE,
    what: 'redriveIssue: the fast path is tried on a plain resume, not only under --land',
    find: 'if (options.landing && objection === null) {',
    replace: 'if (objection === null) {',
  },
  {
    id: 'M19',
    file: PIPELINE,
    what: 'review: a standing approval is not returned; a reviewer runs',
    find: '  if (standing) return standing;\n',
    replace: '',
  },
  {
    id: 'M20',
    file: MACHINE,
    what: 'machine: E1 RESUMED has no edge to Approved on a standing approval',
    find: 'RESUMED: [LAND_ON_STANDING_APPROVAL, ...RESUME],',
    replace: 'RESUMED: RESUME,',
  },
  {
    id: 'M21',
    file: PIPELINE,
    what: 'reviewAndLand: the approval record is never written',
    find: '  if (parkedApproval) {\n    mutate(',
    replace: '  if (false) {\n    mutate(',
  },
  {
    id: 'M22',
    file: PIPELINE,
    what: 'reviewAndLand: the first pass still catches up before the review when an approval stands',
    find: 'const current = landOn\n      ? null\n      : (caughtAtLanding',
    replace: 'const current = false\n      ? null\n      : (caughtAtLanding',
  },
  {
    id: 'M23',
    file: PIPELINE,
    what: 'reviewAndLand: the approval a park carries is dropped before the record',
    find: '      parkedApproval = outcome.approved;\n',
    replace: '',
  },
  {
    id: 'M24',
    file: PIPELINE,
    what: 'approvedAtHead: the first look reads the check suites again (skipSuites false)',
    find: '      skipSuites: true,\n',
    replace: '      skipSuites: false,\n',
  },
  {
    id: 'M25',
    file: PIPELINE,
    what: 'awaitGreenChecks: skipSuites is never honoured',
    find: 'if (expect.skipSuites) return null;',
    replace: 'if (false) return null;',
  },
  {
    id: 'M26',
    file: PIPELINE,
    what: 'awaitGreenChecks: every caller leaves the check suites unread',
    find: 'if (expect.skipSuites) return null;',
    replace: 'if (true) return null;',
  },
  {
    id: 'M27',
    file: PIPELINE,
    what: "land: the landing's own checks gate leaves the check suites unread (skipSuites true)",
    find: 'bestRun: ctx.landPastBoundary === issue.number,',
    replace: 'bestRun: ctx.landPastBoundary === issue.number,\n        skipSuites: true,',
  },
  {
    id: 'M28',
    file: PIPELINE,
    what: 'awaitGreenChecks: with skipSuites, an expected check that is missing no longer refuses',
    find: '    if (!expect) return null;\n    const present = new Set(rollup.map(nameOf));',
    replace:
      '    if (!expect) return null;\n    if (expect.skipSuites) return null;\n    const present = new Set(rollup.map(nameOf));',
  },
  {
    id: 'M29',
    file: PIPELINE,
    what: 'awaitGreenChecks: with skipSuites, a name that was only skipped or cancelled no longer refuses',
    find: '    const mustRun = new Set([',
    replace: '    if (expect?.skipSuites) return null;\n    const mustRun = new Set([',
  },
  {
    id: 'M30',
    file: PIPELINE,
    what: 'awaitGreenChecks: the stuck-in-queue rule reads the whole rollup, so a second run queued under a name a run passed counts as stuck under --land',
    find: 'const stuck = stuckInQueue(judged);',
    replace: 'const stuck = stuckInQueue(rollup);',
  },
  {
    id: 'M31',
    file: PIPELINE,
    what: 'awaitGreenChecks: unfinished checks are read from the whole rollup, so a second run of a passed check is waited on under --land',
    find: "const pending = judged.filter((c) => classify(c) === 'pending');",
    replace: "const pending = rollup.filter((c) => classify(c) === 'pending');",
  },
  {
    id: 'M32',
    file: PIPELINE,
    what: 'awaitGreenChecks: failed checks are read from the whole rollup, so a failed second run of a passed check refuses under --land',
    find: "const failed = judged.filter((c) => classify(c) === 'failed');",
    replace: "const failed = rollup.filter((c) => classify(c) === 'failed');",
  },
  {
    id: 'M33',
    file: PIPELINE,
    what: 'awaitGreenChecks: the stuck-in-queue rule never refuses (the rule main added)',
    find: 'if (stuck.length > 0) {',
    replace: 'if (false) {',
  },
  {
    id: 'M34',
    file: PIPELINE,
    what: 'awaitGreenChecks: no queued check is ever counted as stuck (the rule main added)',
    find: 'if (sat >= stuckAfterMs) {',
    replace: 'if (false) {',
  },
];

const show = (text: string) => text.split(root).join('<checkout>');
const head = Bun.spawnSync(['git', '-C', root, 'rev-parse', 'HEAD']).stdout.toString().trim();
const only = process.env.ONLY?.split(',');
const WHOLE = process.env.WHOLE_SUITE === '1';
const tally = { killed: 0, survived: 0, 'never ended': 0, 'not applied': 0 };
console.log(`mutants: one edit at a time, then ${WHOLE ? 'every test in the repository' : 'the four focused test files, whole'}`);
console.log(`checkout commit: ${head}`);
console.log(`bun ${Bun.version}`);
console.log(`tests: bun test${WHOLE ? '' : ` ${TESTS.join(' ')}`}`);
console.log('\nid    file         result       what the edit removes or changes');
for (const m of MUTANTS) {
  if (only && !only.includes(m.id)) continue;
  const path = resolve(root, m.file);
  const original = readFileSync(path, 'utf8');
  const short = m.file.split('/').pop() as string;
  const row = (verdict: string) => `${m.id.padEnd(5)} ${short.padEnd(12)} ${verdict.padEnd(12)} ${m.what}`;
  const at = original.indexOf(m.find);
  if (at < 0 || original.indexOf(m.find, at + 1) >= 0) {
    tally['not applied'] += 1;
    console.log(row('not applied') + ` (text found ${at < 0 ? 0 : 'more than 1'} times)`);
    continue;
  }
  let out = '';
  let exitCode: number | null = null;
  try {
    writeFileSync(path, original.replace(m.find, m.replace));
    const run = Bun.spawnSync(['timeout', '-s', 'KILL', WHOLE ? '600' : '120', 'bun', 'test', ...(WHOLE ? [] : TESTS)], {
      cwd: root,
      env: { ...process.env, NO_COLOR: '1' },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    out = `${run.stdout.toString()}${run.stderr.toString()}`;
    exitCode = run.exitCode;
  } finally {
    writeFileSync(path, original);
  }
  const failed = [...new Set(out.split('\n').filter((line) => line.startsWith('(fail)')))].map((line) =>
    line.replace(/ \[[0-9.]+ms\]$/, ''),
  );
  const verdict = exitCode === 0 ? 'survived' : exitCode === null || exitCode === 137 ? 'never ended' : 'killed';
  tally[verdict] += 1;
  console.log(row(verdict));
  if (verdict === 'killed') {
    if (failed.length > 0) {
      console.log(`        first failing test: ${show(failed[0])}`);
      console.log(`        failing tests: ${failed.length}`);
    } else {
      console.log(`        no (fail) line; last output: ${show(out.trim().split('\n').slice(-3).join(' | '))}`);
    }
  }
}
console.log(
  `\nkilled ${tally.killed}, survived ${tally.survived}, never ended ${tally['never ended']}, not applied ${tally['not applied']}`,
);
const dirty = Bun.spawnSync(['git', '-C', root, 'status', '--porcelain', '--', 'skills']).stdout.toString().trim();
console.log(`modified files under skills/ after the pass: ${dirty === '' ? 0 : dirty.split('\n').length}`);
