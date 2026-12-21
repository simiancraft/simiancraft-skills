// empty-pages-probe.ts
//
// Run from the root of a checkout. Calls the checkout's own `awaitGreenChecks` with a read that
// answers the pull request read with a green check and the check-suites read with the text given
// as each case, a sleep that only advances a clock, and a six second checks timeout. Prints what
// the wait said and returned. For the one mutant no test catches (M40, `pages.length > 0` removed):
// run it unedited and with that edit, and compare.
import { resolve } from 'node:path';

const pipeline = await import(resolve(process.cwd(), 'skills/fix-github-issue/lib/pipeline.ts'));
const SHA = '1111111111111111111111111111111111111111';
const src = await Bun.file(resolve(process.cwd(), 'skills/fix-github-issue/lib/pipeline.ts')).text();
console.log(`pages.length > 0 present in openSuites: ${src.includes('        pages.length > 0 &&\n        pages.every(')}`);
for (const [title, answer] of [
  ['an array of no pages', '[]'],
  ['an empty answer', ''],
  ['one page, no suites, total 0', '[{"total_count":0,"check_suites":[]}]'],
] as const) {
  let clock = 0;
  const said: string[] = [];
  const ctx = {
    repoRoot: process.cwd(),
    project: { repo: 'example-owner/example-repo', baseBranch: 'main', remote: 'origin' },
    knobs: { checksTimeoutMinutes: 0.1, checks: 'required', requiredChecks: ['build'], idleCheckSuiteApps: [], maxAttempts: 3 },
    dryRun: false,
    dryRunLog: [],
    log: () => {},
  };
  const result = await pipeline.awaitGreenChecks(ctx, 1, (m: string) => said.push(m), { sha: SHA, required: ['build'] }, {
    read: (argv: string[]) =>
      argv[1] === 'pr'
        ? JSON.stringify({ headRefOid: SHA, statusCheckRollup: [{ __typename: 'CheckRun', name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS' }] })
        : answer,
    sleep: async (ms: number) => {
      clock += ms;
    },
    now: () => clock,
  });
  console.log(`${title} (${JSON.stringify(answer)}):`);
  console.log(`  said: ${JSON.stringify([...new Set(said)])}`);
  console.log(`  returned: ${JSON.stringify(result)}`);
}
