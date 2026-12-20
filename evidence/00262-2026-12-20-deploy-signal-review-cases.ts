/**
 * Runs readDeployEvidence over injected reads that contradict themselves or throw, and prints what
 * each call returned or threw, so the output at two commits can be compared. No network, no gh.
 *
 * Run from the root of a checkout:  bun review-cases.ts
 */
const dir = `${process.cwd()}/skills/burn-down-github-issues/lib/floor`;
const { readDeployEvidence } = await import(`${dir}/deploy-signal.ts`);
const { checkRun, workflowRun, MERGE_SHA } = await import(`${dir}/deploy-signal.fixture.ts`);

type Reads = {
  workflowRuns(request: { page: number }): unknown;
  checkRuns(request: { page: number }): unknown;
};
const CHECK = { check: 'Deploy to staging' };
const WORKFLOW = { workflow: 'deploy.yml' };
const query = (signal: object) => ({ signal, repo: 'o/floor', baseBranch: 'main', sha: MERGE_SHA });

/** Both reads answer from the same function of the page number. */
const both = (
  checks: (page: number) => unknown,
  runs: (page: number) => unknown = checks,
): Reads => ({
  workflowRuns: ({ page }) => runs(page),
  checkRuns: ({ page }) => checks(page),
});
const throwing = (thrown: unknown): Reads =>
  both(() => {
    throw thrown;
  });

const uninspectable = new Proxy(
  {},
  {
    getPrototypeOf() {
      throw new Error('no prototype for you');
    },
  },
);

const cases: Array<[string, object, Reads]> = [
  // The three count cases and two throw cases the review named.
  ['one successful check run, total_count 0', CHECK, both(() => ({ total_count: 0, check_runs: [checkRun()] }))],
  ['one successful check run, total_count -1', CHECK, both(() => ({ total_count: -1, check_runs: [checkRun()] }))],
  [
    'two pages of one successful check run each, total_count 3 then 2',
    CHECK,
    both((page) => ({ total_count: page === 1 ? 3 : 2, check_runs: [checkRun({ id: page })] })),
  ],
  ["the check read throws the string 'offline'", CHECK, throwing('offline')],
  ['the check read throws null', CHECK, throwing(null)],
  // The same faults in forms the review did not name.
  ['one successful check run, total_count 1.5', CHECK, both(() => ({ total_count: 1.5, check_runs: [checkRun()] }))],
  ['one successful check run, total_count NaN', CHECK, both(() => ({ total_count: Number.NaN, check_runs: [checkRun()] }))],
  [
    'one successful check run, total_count Infinity',
    CHECK,
    both(() => ({ total_count: Number.POSITIVE_INFINITY, check_runs: [checkRun()] })),
  ],
  ['one successful workflow run, total_count 0', WORKFLOW, both(() => ({ total_count: 0, workflow_runs: [workflowRun()] }))],
  ['one successful workflow run, total_count -1', WORKFLOW, both(() => ({ total_count: -1, workflow_runs: [workflowRun()] }))],
  [
    'two successful workflow runs on one page, total_count 1',
    WORKFLOW,
    both(() => ({ total_count: 1, workflow_runs: [workflowRun({ id: 1 }), workflowRun({ id: 2 })] })),
  ],
  [
    'two pages of one successful workflow run each, total_count 2 then 3',
    WORKFLOW,
    both((page) => ({ total_count: page === 1 ? 2 : 3, workflow_runs: [workflowRun({ id: page })] })),
  ],
  [
    'a failed newer check run on page 2, total_count 3 then 2 (the newer failure is past the first total)',
    CHECK,
    both((page) => ({
      total_count: page === 1 ? 3 : 2,
      check_runs: [checkRun(page === 1 ? { id: 1 } : { id: 2, conclusion: 'failure' })],
    })),
  ],
  ["the workflow read throws the string 'offline'", WORKFLOW, throwing('offline')],
  ['the workflow read throws null', WORKFLOW, throwing(null)],
  ['the check read throws undefined', CHECK, throwing(undefined)],
  ['the check read throws the number 7', CHECK, throwing(7)],
  ["the check read throws the empty string ''", CHECK, throwing('')],
  ['the check read throws {}', CHECK, throwing({})],
  ["the check read throws { message: 'not an error' }", CHECK, throwing({ message: 'not an error' })],
  ['the check read throws an object with no prototype', CHECK, throwing(Object.create(null))],
  ["the check read throws new Error('')", CHECK, throwing(new Error(''))],
  ['the check read throws a Proxy whose prototype cannot be read', CHECK, throwing(uninspectable)],
  ["the check read throws new Error('gh: Not Found (HTTP 404)')", CHECK, throwing(new Error('gh: Not Found (HTTP 404)'))],
  [
    'a workflow run whose run_started_at is the JSON object {"toString":1}',
    WORKFLOW,
    both(() => JSON.parse(JSON.stringify({ total_count: 1, workflow_runs: [workflowRun({ run_started_at: { toString: 1 } })] }))),
  ],
  [
    'a workflow run whose run_started_at is a number',
    WORKFLOW,
    both(() => ({ total_count: 1, workflow_runs: [workflowRun({ run_started_at: 1_796_119_200_000 })] })),
  ],
  // Controls: lists that agree with themselves, which must read the same at both commits.
  ['control: one successful check run, total_count 1', CHECK, both(() => ({ total_count: 1, check_runs: [checkRun()] }))],
  ['control: no check run, total_count 0', CHECK, both(() => ({ total_count: 0, check_runs: [] }))],
  [
    'control: three pages of one check run each, total_count 3 on every page, the newest failed',
    CHECK,
    both((page) => ({
      total_count: 3,
      check_runs: page <= 3 ? [checkRun(page === 3 ? { id: 3, conclusion: 'failure' } : { id: page })] : [],
    })),
  ],
  [
    'control: a list that ends at 1 of 2 results',
    CHECK,
    both((page) => ({ total_count: 2, check_runs: page === 1 ? [checkRun()] : [] })),
  ],
  ['control: one running workflow run, total_count 1', WORKFLOW, both(() => ({ total_count: 1, workflow_runs: [workflowRun({ status: 'in_progress', conclusion: null })] }))],
];

let threw = 0;
let success = 0;
cases.forEach(([what, signal, reads], index) => {
  const n = String(index + 1).padStart(2, '0');
  console.log(`${n}  ${what}`);
  try {
    const result = readDeployEvidence(query(signal), reads);
    if (result.state === 'success') success++;
    console.log(`    returned ${JSON.stringify(result)}`);
  } catch (error) {
    threw++;
    let text: string;
    try {
      text = error instanceof Error ? `${error.name}: ${error.message}` : `the value ${String(error)}`;
    } catch {
      text = 'a value that cannot be printed';
    }
    console.log(`    THREW ${text}`);
  }
});
console.log(`\n${cases.length} calls: ${threw} threw, ${success} returned success`);
