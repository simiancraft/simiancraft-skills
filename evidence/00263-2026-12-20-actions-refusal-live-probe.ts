/**
 * Live, read-only probe of readActionsRefusal against real check runs on GitHub.
 *
 * Run from the root of a checkout of simiancraft/simiancraft-skills at the commit under test:
 *
 *   bun run <path to this file>
 *
 * It imports skills/fix-github-issue/lib/actions-refusal.ts from the working directory and hands it
 * a tracker read that starts the real `gh`. The read refuses anything that is not a `gh api` GET
 * (no method flag, no field flag, no input), prints every argv it is asked for with the number of
 * lines gh answered and each annotation line, and throws on a non-zero exit as the default read of awaitGreenChecks does.
 * Nothing here writes to any repository.
 */
import { resolve } from 'node:path';

type Refusal = {
  provider: string;
  causes: string[];
  reason: string;
  evidence: Array<{ check: string; checkRunId: number; cause: string; message: string }>;
  unevidenced: string[];
};
type Query = { repo: string; sha: string; failedChecks: string[] };
type Module = {
  readActionsRefusal: (query: Query, read: (argv: string[]) => string) => Refusal | null;
};

const { readActionsRefusal } = (await import(
  resolve(process.cwd(), 'skills/fix-github-issue/lib/actions-refusal.ts')
)) as Module;

const WRITES = new Set(['-X', '--method', '-f', '-F', '--field', '--raw-field', '--input']);

function liveRead(argv: string[]): string {
  if (argv[0] !== 'gh' || argv[1] !== 'api' || argv.some((arg) => WRITES.has(arg)))
    throw new Error(`refused, not a gh api GET: ${argv.join(' ')}`);
  const proc = Bun.spawnSync(argv, { stderr: 'pipe' });
  const out = proc.stdout.toString();
  const lines = out.split('\n').filter((line) => line.trim() !== '').length;
  if (proc.exitCode !== 0) {
    const why = proc.stderr.toString().trim().split('\n')[0];
    console.log(`  read: ${argv.join(' ')}\n        -> exit ${proc.exitCode}: ${why}`);
    throw new Error(why);
  }
  console.log(`  read: ${argv.join(' ')}\n        -> exit 0, ${lines} line(s)`);
  // The annotation messages gh answered, so the transcript shows what the reader was given.
  if (argv.some((arg) => arg.includes('/annotations')))
    for (const line of out.split('\n').filter((l) => l.trim() !== ''))
      console.log(`           | ${line}`);
  return out;
}

const CASES: Array<{ title: string; query: Query }> = [
  {
    title:
      'L1 a head whose jobs GitHub refused for payments or the spending limit; all eight failed checks named',
    query: {
      repo: 'Dawe583/nomo',
      sha: '30bb1ca8777521fbef7da4768413026b28d94ae0',
      failedChecks: [
        'gates (24)',
        'apple',
        'hosted-mcp',
        'manifest (windows-latest, 26)',
        'manifest (windows-latest, 24)',
        'isolated-postgres',
        'manifest (ubuntu-latest, 24)',
        'manifest (ubuntu-latest, 26)',
      ],
    },
  },
  {
    title: 'L2 the same head, one failed check named: the other seven refused runs are never read',
    query: {
      repo: 'Dawe583/nomo',
      sha: '30bb1ca8777521fbef7da4768413026b28d94ae0',
      failedChecks: ['hosted-mcp'],
    },
  },
  {
    title: 'L3 a head whose jobs GitHub refused because the account was locked',
    query: {
      repo: 'Oleksii-Bidiak/case-store',
      sha: '7b019914a2de0e1375f53c998591c2bc7da44239',
      failedChecks: ['Env Drift Gate', 'npm audit'],
    },
  },
  {
    title: 'L4 a second repository with the locked-account refusal',
    query: {
      repo: 'gbrennon/rats_navigation',
      sha: 'cabb349778f7a061b6cb7d987f6896c5ff8f4da5',
      failedChecks: ['Quality checks'],
    },
  },
  {
    title: 'L5 an ordinary code failure (a step exited 1)',
    query: {
      repo: 'alebarojas2026/echo',
      sha: 'e0af0dc94ed0a8ddee606f0ec1a7f38467268728',
      failedChecks: ['python'],
    },
  },
  {
    title: 'L6 an ordinary failure of the required check in this repository',
    query: {
      repo: 'simiancraft/simiancraft-skills',
      sha: 'eb8022aaa5fb3a2badcdf8680469ea12ce37786a',
      failedChecks: ['Lint, Typecheck, Test'],
    },
  },
  {
    title:
      'L7 a refused head asked about a check it does not carry: nothing but the listing is read',
    query: {
      repo: 'Dawe583/nomo',
      sha: '30bb1ca8777521fbef7da4768413026b28d94ae0',
      failedChecks: ['Lint, Typecheck, Test'],
    },
  },
  {
    title:
      'L8 a mixed failure: an earlier head of the same repository where one job was refused and three failed on code',
    query: {
      repo: 'Dawe583/nomo',
      sha: 'becca2d5b87758534d73fb83f04ebfb0bca2ee84',
      failedChecks: [
        'apple',
        'gates (26)',
        'manifest (windows-latest, 24)',
        'manifest (windows-latest, 26)',
      ],
    },
  },
  {
    title: 'L8b the same head asked about two checks that passed there: a passed run is never read',
    query: {
      repo: 'Dawe583/nomo',
      sha: 'becca2d5b87758534d73fb83f04ebfb0bca2ee84',
      failedChecks: ['hosted-mcp', 'isolated-postgres'],
    },
  },
  {
    title:
      'L9 a head with several hundred check runs, the failed one far past the first page of 100',
    query: {
      repo: 'pytorch/pytorch',
      sha: 'ebe6272a1b947b14158b75c6ad662c3be82813fd',
      failedChecks: ['linux-jammy-aarch64-cuda13.4-py3.12-gcc13-sm100 / build'],
    },
  },
  {
    title: 'L10 a repository that does not exist: the read fails',
    query: {
      repo: 'octocat/no-such-repository-for-this-probe',
      sha: '30bb1ca8777521fbef7da4768413026b28d94ae0',
      failedChecks: ['build'],
    },
  },
  {
    title: 'L11 a commit that does not exist in a real repository: the read fails',
    query: {
      repo: 'Dawe583/nomo',
      sha: '0000000000000000000000000000000000000000',
      failedChecks: ['hosted-mcp'],
    },
  },
  {
    title: 'L12 the refused head of L1 given as an abbreviated SHA: the head comparison is exact',
    query: {
      repo: 'Dawe583/nomo',
      sha: '30bb1ca87775',
      failedChecks: ['hosted-mcp'],
    },
  },
];

let refusals = 0;
let nulls = 0;
for (const { title, query } of CASES) {
  console.log(`\n== ${title}`);
  console.log(`  query: ${JSON.stringify(query)}`);
  let answer: Refusal | null;
  try {
    answer = readActionsRefusal(query, liveRead);
  } catch (error) {
    console.log(`  THREW ${String(error)}`);
    continue;
  }
  if (answer === null) {
    nulls++;
    console.log('  returned null');
  } else {
    refusals++;
    console.log(`  returned ${JSON.stringify(answer, null, 2).replaceAll('\n', '\n  ')}`);
  }
}
console.log(`\n${CASES.length} case(s): ${refusals} refusal(s), ${nulls} null(s)`);
