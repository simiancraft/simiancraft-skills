// sync-probe.ts: what the synchronous shell does with a refused command, at whatever commit the
// current directory is a checkout of. Run it unchanged in a checkout of the base and of the head:
//
//   cd <checkout> && bun <path to this file>
//
// It imports skills/fix-github-issue/lib/shell.ts from the current directory, replaces
// Bun.spawnSync (no process is started) and Bun.sleepSync (no time passes), and prints, for each
// failure text, how many times the command was run, the sleeps between runs, and the class of the
// error thrown. Nothing is written anywhere and nothing reaches GitHub.
import { join } from 'node:path';

const shell = await import(join(process.cwd(), 'skills/fix-github-issue/lib/shell.ts'));

let runs = 0;
let argvSeen: string[][] = [];
let sleeps: number[] = [];
let answer: (run: number) => { exitCode: number; stdout: Buffer; stderr: Buffer };
const fail = (stderr: string) => ({
  exitCode: 1,
  stdout: Buffer.from(''),
  stderr: Buffer.from(`${stderr}\n`),
});
const ok = (stdout: string) => ({
  exitCode: 0,
  stdout: Buffer.from(`${stdout}\n`),
  stderr: Buffer.from(''),
});
(Bun as unknown as { spawnSync: unknown }).spawnSync = (argv: string[]) => {
  runs += 1;
  argvSeen.push(argv);
  return answer(runs);
};
(Bun as unknown as { sleepSync: unknown }).sleepSync = (ms: number) => {
  sleeps.push(ms);
};

const lines: string[] = [];
const ctx = {
  project: { repo: 'o/r' },
  repoRoot: '.',
  dryRun: false,
  dryRunLog: [],
  log: (line: string) => lines.push(line),
};

function scene(label: string, respond: typeof answer, act: () => unknown): void {
  runs = 0;
  argvSeen = [];
  sleeps = [];
  answer = respond;
  let outcome: string;
  try {
    outcome = `returned ${JSON.stringify(act())}`;
  } catch (error) {
    outcome = `threw ${(error as Error).constructor.name}`;
  }
  console.log(`${label}\n    runs=${runs} sleeps=${JSON.stringify(sleeps)} ${outcome}`);
}

console.log(`CONTENTION = ${JSON.stringify(shell.CONTENTION)}`);
console.log(`RATE_LIMIT = ${JSON.stringify(shell.RATE_LIMIT ?? 'not exported')}`);
for (const name of [
  'rateLimitedIn',
  'RateLimited',
  'RateLimitWaitExhausted',
  'RATE_LIMIT_WAITS_MS',
  'ghWaiting',
  'apiWaiting',
  'mutateWaiting',
])
  console.log(`export ${name}: ${name in shell ? typeof shell[name] : 'absent'}`);

console.log('\n== a gh command GitHub refuses for rate, every time it is asked ==');
const REFUSALS = [
  'GraphQL: was submitted too quickly (addComment)',
  'HTTP 403: You have exceeded a secondary rate limit. Please wait a few minutes before you try again. (https://api.github.com/repos/o/r/issues/7/labels)',
  'gh: API rate limit exceeded for user ID 1. (HTTP 403)',
  'GRAPHQL: WAS SUBMITTED TOO QUICKLY (ADDCOMMENT)',
  'HTTP 403: You have exceeded a Secondary Rate Limit.',
  'gh: api rate limit exceeded for user id 1. (HTTP 403)',
];
for (const text of REFUSALS)
  scene(
    `sh gh issue view 7: ${text}`,
    () => fail(text),
    () => shell.sh(ctx, ['gh', 'issue', 'view', '7']),
  );
scene(
  'api repos/{repo}/issues/7/labels: gh: API rate limit exceeded for user ID 1. (HTTP 403)',
  () => fail(REFUSALS[2]),
  () => shell.api(ctx, 'repos/{repo}/issues/7/labels'),
);
scene(
  'mutate gh issue comment 7: GraphQL: was submitted too quickly (addComment)',
  () => fail(REFUSALS[0]),
  () => shell.mutate(ctx, 'announce', ['gh', 'issue', 'comment', '7', '--body', 'coded']),
);

console.log('\n== a gh command that fails for another reason ==');
scene(
  'sh gh issue view 99999: GraphQL: Could not resolve to an Issue with the number of 99999. (repository.issue)',
  () => fail('GraphQL: Could not resolve to an Issue with the number of 99999. (repository.issue)'),
  () => shell.sh(ctx, ['gh', 'issue', 'view', '99999']),
);
scene(
  'sh gh issue view 7: error connecting to api.github.com',
  () => fail('error connecting to api.github.com'),
  () => shell.sh(ctx, ['gh', 'issue', 'view', '7']),
);

scene(
  'mutate gh issue comment 99999 --body "GitHub answered: API rate limit exceeded; secondary rate limit": GraphQL: Could not resolve to an Issue with the number of 99999. (repository.issue)',
  () => fail('GraphQL: Could not resolve to an Issue with the number of 99999. (repository.issue)'),
  () =>
    shell.mutate(ctx, 'announce', [
      'gh',
      'issue',
      'comment',
      '99999',
      '--body',
      'GitHub answered: API rate limit exceeded; secondary rate limit',
    ]),
);

console.log('\n== git lock contention: three failures, then the command works ==');
const LOCKS = [
  "fatal: Unable to create '/repo/.git/index.lock': File exists.",
  "error: cannot lock ref 'refs/heads/fix/thing-1': is at 1111 but expected 2222",
  "fatal: unable to create '/repo/.git/worktrees/issue-1/HEAD.lock'",
  "fatal: update_ref failed for ref 'refs/heads/x': reference already exists",
];
for (const text of LOCKS)
  scene(
    `sh git worktree add lane: ${text}`,
    (run) => (run <= 3 ? fail(text) : ok('done')),
    () => shell.sh(ctx, ['git', 'worktree', 'add', 'lane']),
  );
scene(
  'sh git fetch origin: error: cannot lock ref (every time)',
  () => fail('error: cannot lock ref'),
  () => shell.sh(ctx, ['git', 'fetch', 'origin']),
);

console.log('\n== a command that is not gh and prints a rate-limit phrase ==');
scene(
  'sh git push origin HEAD: pre-push hook: the API rate limit test failed (every time)',
  () => fail('pre-push hook: the API rate limit test failed'),
  () => shell.sh(ctx, ['git', 'push', 'origin', 'HEAD']),
);

console.log('\n== what a gh command is run as ==');
scene(
  'sh gh issue view 7 --json labels (answered)',
  () => ok('  {"labels":[]}  '),
  () => shell.sh(ctx, ['gh', 'issue', 'view', '7', '--json', 'labels']),
);
console.log(`    argv=${JSON.stringify(argvSeen[0])}`);
scene(
  'api repos/{repo}/issues/7/labels (answered)',
  () => ok('[]'),
  () => shell.api(ctx, 'repos/{repo}/issues/7/labels'),
);
console.log(`    argv=${JSON.stringify(argvSeen[0])}`);
