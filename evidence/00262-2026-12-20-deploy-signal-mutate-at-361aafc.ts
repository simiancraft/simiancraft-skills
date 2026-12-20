/**
 * Changes one line of the deploy-signal reader or its config validation at a time, runs the floor
 * tests against each change, and reports which tests fail. A change no test fails on is printed as
 * SURVIVED. Every file is put back after its run.
 *
 * Run from the root of a clean checkout of the commit under proof:  bun mutate-at-361aafc.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';

const DIR = 'skills/burn-down-github-issues/lib/floor';
const READER = `${DIR}/deploy-signal.ts`;
const CONFIG = `${DIR}/config.ts`;
type Mutant = { id: string; file: string; what: string; find: string; put: string };

const mutants: Mutant[] = [
  { id: 'R01', file: READER, what: 'a workflow run on any branch counts', find: 'headBranch === query.baseBranch &&', put: 'true &&' },
  { id: 'R02', file: READER, what: 'a workflow run on any commit counts', find: 'sameSha(headSha, query.sha) &&\n      headBranch', put: 'true &&\n      headBranch' },
  { id: 'R03', file: READER, what: 'a run of any workflow counts', find: '(path === file || path.startsWith(`${file}@`))', put: 'true' },
  { id: 'R04', file: READER, what: 'a check run of any name counts', find: 'sameSha(headSha, query.sha) && name === query.check', put: 'sameSha(headSha, query.sha)' },
  { id: 'R05', file: READER, what: 'a check run on any commit counts', find: 'sameSha(headSha, query.sha) && name === query.check', put: 'name === query.check' },
  { id: 'R06', file: READER, what: 'the oldest attempt decides, not the newest', find: '.sort(newer)\n    .at(-1)', put: '.sort(newer)\n    .at(0)' },
  { id: 'R07', file: READER, what: 'workflow runs are not ordered by start time', find: 'rank: [started, attempt, id]', put: 'rank: [0, attempt, id]' },
  { id: 'R08', file: READER, what: 'workflow runs are not ordered by attempt', find: 'rank: [started, attempt, id]', put: 'rank: [started, 0, id]' },
  { id: 'R09', file: READER, what: 'workflow runs are not ordered by run id', find: 'rank: [started, attempt, id]', put: 'rank: [started, attempt, 0]' },
  { id: 'R10', file: READER, what: 'check runs are not ordered by id', find: 'rank: [0, 0, id]', put: 'rank: [0, 0, 0]' },
  { id: 'R11', file: READER, what: 'only the first page is read', find: 'if (rows.length === total) return rows;', put: 'return rows;' },
  { id: 'R12', file: READER, what: 'a list that ends short of its total is judged anyway', find: 'if (batch.length === 0) return `the ${key} list ended at ${rows.length} of ${total} results`;', put: 'if (batch.length === 0) return rows;' },
  { id: 'R13', file: READER, what: 'a list past the page cap is judged on what was read', find: 'return `the ${key} list runs past ${MAX_PAGES} pages of ${PER_PAGE}`;', put: 'return rows;' },
  { id: 'R14', file: READER, what: 'a row that is not shaped like a result is skipped, not refused', find: 'if (attempts.includes(null))', put: 'if (false)' },
  { id: 'R15', file: READER, what: 'an attempt that has not completed is judged by its conclusion', find: "if (newest.status !== 'completed')", put: 'if (false)' },
  { id: 'R16', file: READER, what: 'any conclusion but failure reads success', find: "if (newest.conclusion === 'success')", put: "if (newest.conclusion !== 'failure')" },
  { id: 'R17', file: READER, what: 'a short SHA is accepted', find: 'const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;', put: 'const FULL_SHA = /^[0-9a-f]+$/;' },
  { id: 'R18', file: READER, what: 'the reader does not validate the selector', find: 'if (fault) return unreadable(fault);', put: '' },
  { id: 'R19', file: READER, what: 'a failed read throws instead of reading unreadable', find: 'return unreadable(`could not read ${where}: ${thrownReason(error)}`);', put: 'throw error;' },
  { id: 'R20', file: READER, what: 'the gh read is not a GET', find: "'-X',\n        'GET',", put: "'-X',\n        'POST'," },
  { id: 'R21', file: READER, what: 'the check read asks for the latest attempt only', find: "filter: 'all',", put: '' },
  { id: 'R22', file: READER, what: 'a repository that is not owner/name is accepted', find: '!REPO.test(repo)', put: 'false' },
  { id: 'R23', file: READER, what: 'SHA comparison is case-sensitive', find: 'value.toLowerCase() === sha.toLowerCase()', put: 'value === sha' },
  { id: 'R24', file: READER, what: 'a workflow signal with no base branch is read anyway', find: "if (typeof baseBranch !== 'string' || baseBranch === '')", put: 'if (false)' },
  // The lines the revision at 361aafc added or rewrote.
  { id: 'N01', file: READER, what: 'a total that changes between pages is accepted', find: '    if (total !== undefined && count !== total)\n      return `the ${key} list changed its total_count from ${total} to ${count} between pages`;\n', put: '' },
  { id: 'N02', file: READER, what: 'more rows than the total are judged (=== back to >=)', find: 'if (rows.length === total) return rows;', put: 'if (rows.length >= total) return rows;' },
  { id: 'N03', file: READER, what: 'a negative total is not refused as a count', find: '!Number.isSafeInteger(count) || count < 0', put: '!Number.isSafeInteger(count)' },
  { id: 'N04', file: READER, what: 'a fractional, NaN, or infinite total is not refused as a count', find: '!Number.isSafeInteger(count) || count < 0', put: 'count < 0' },
  { id: 'N05', file: READER, what: 'no total is refused as a count', find: '    if (!Number.isSafeInteger(count) || count < 0)\n      return `the ${key} list reported a total_count of ${count}, which is not a count`;\n', put: '' },
  { id: 'N06', file: READER, what: 'more rows than the total are not refused by their own check', find: '    if (rows.length > total)\n      return `the ${key} list held more results (${rows.length}) than its total_count of ${total}`;\n', put: '' },
  { id: 'N07', file: READER, what: 'a thrown string is not used as the reason', find: "    if (typeof thrown === 'string' && thrown.trim() !== '') return thrown;\n", put: '' },
  { id: 'N08', file: READER, what: 'a thrown blank string is used as the reason', find: "typeof thrown === 'string' && thrown.trim() !== ''", put: "typeof thrown === 'string'" },
  { id: 'N09', file: READER, what: 'the message is read off any thrown value', find: "thrown instanceof Error && typeof thrown.message === 'string' && thrown.message !== ''", put: "typeof (thrown as Error).message === 'string' && (thrown as Error).message !== ''" },
  { id: 'N10', file: READER, what: 'an empty Error message is used as the reason', find: "typeof thrown.message === 'string' && thrown.message !== ''", put: "typeof thrown.message === 'string'" },
  { id: 'N11', file: READER, what: 'a thrown value that cannot be inspected escapes', find: "  } catch {\n    // A thrown value that cannot even be inspected says nothing; fall through.\n  }", put: "  } finally {\n    // nothing\n  }" },
  { id: 'N12', file: READER, what: 'the catch hands a message to rows.map as the reviewed commit did', find: 'return unreadable(`could not read ${where}: ${thrownReason(error)}`);', put: 'rows = (error as Error).message;' },
  { id: 'N13', file: READER, what: 'any start time is made a string before it is parsed', find: "typeof startedAt === 'string' ? Date.parse(startedAt) : Number.NaN", put: 'Date.parse(String(startedAt))' },
  { id: 'N14', file: READER, what: 'a list entry that is not an object is passed on as a row', find: '    if (!batch.every(isRow)) return `the ${key} list held something that is not an object`;\n', put: '' },
  { id: 'C01', file: CONFIG, what: 'resolveFloor does not validate the selector', find: 'if (environment.deploySignal !== undefined)\n    faults.push(...deploySignalFaults(environment.deploySignal));', put: '' },
  { id: 'C02', file: CONFIG, what: 'a selector naming both a workflow and a check is accepted', find: 'if (hasWorkflow && hasCheck) faults.push(`${at} must name a workflow or a check, not both`);', put: '' },
  { id: 'C03', file: CONFIG, what: 'an unknown selector key is accepted', find: "if (unknown.length > 0) faults.push(`${at} has unknown key(s): ${unknown.join(', ')}`);", put: '' },
  { id: 'C04', file: CONFIG, what: 'a workflow given with a directory is accepted', find: 'const WORKFLOW_FILE = /^[A-Za-z0-9._-]+\\.ya?ml$/;', put: 'const WORKFLOW_FILE = /\\.ya?ml$/;' },
  { id: 'C05', file: CONFIG, what: 'a check name of only spaces is accepted', find: "selector.check.trim() === ''", put: "selector.check === ''" },
  { id: 'C06', file: CONFIG, what: 'a selector naming neither is accepted', find: 'if (!hasWorkflow && !hasCheck) faults.push(shape);', put: '' },
  { id: 'C07', file: CONFIG, what: 'an array is taken as a selector object', find: "if (typeof signal !== 'object' || signal === null || Array.isArray(signal)) return [shape];", put: "if (typeof signal !== 'object' || signal === null) return [shape];" },
];

function run(): { pass: number; fail: number; failed: string[]; exit: number } {
  const env = { ...process.env, NO_COLOR: '1' };
  const proc = Bun.spawnSync(['bun', 'test', `${DIR}/`], { stdout: 'pipe', stderr: 'pipe', env });
  const out = proc.stdout.toString() + proc.stderr.toString();
  return {
    pass: Number(/^\s*(\d+) pass$/m.exec(out)?.[1] ?? -1),
    fail: Number(/^\s*(\d+) fail$/m.exec(out)?.[1] ?? -1),
    failed: [...out.matchAll(/^\(fail\) (.+?)(?: \[[\d.]+ms\])?$/gm)].map((m) => m[1]),
    exit: proc.exitCode ?? -1,
  };
}

const clean = run();
console.log(`unchanged: ${clean.pass} pass, ${clean.fail} fail, exit ${clean.exit}`);
if (clean.fail !== 0 || clean.exit !== 0) process.exit(1);
let survived = 0;
for (const m of mutants) {
  const original = readFileSync(m.file, 'utf8');
  const count = original.split(m.find).length - 1;
  if (count !== 1) {
    console.log(`\n${m.id} NOT APPLIED: the line occurs ${count} times in ${m.file}`);
    process.exitCode = 1;
    continue;
  }
  writeFileSync(m.file, original.replace(m.find, () => m.put));
  let result: ReturnType<typeof run>;
  try {
    result = run();
  } finally {
    writeFileSync(m.file, original);
  }
  const killed = result.fail > 0 || result.exit !== 0;
  if (!killed) survived++;
  console.log(`\n${m.id} ${killed ? 'caught  ' : 'SURVIVED'} ${m.what}`);
  console.log(`    ${m.file.split('/').pop()}: ${JSON.stringify(m.find)} -> ${JSON.stringify(m.put)}`);
  console.log(`    ${result.pass} pass, ${result.fail} fail, exit ${result.exit}`);
  for (const name of result.failed) console.log(`    fails: ${name}`);
}
console.log(`\n${mutants.length} changes, ${mutants.length - survived} caught, ${survived} survived`);
