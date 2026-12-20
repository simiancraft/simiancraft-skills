/**
 * Offline probe of the account-refusal classifier and reader, written to be run unchanged at
 * several commits so the outputs can be compared line by line.
 *
 * Run from the root of a checkout of simiancraft/simiancraft-skills at the commit under test:
 *
 *   bun run <path to this file>
 *
 * It imports skills/fix-github-issue/lib/actions-refusal.ts from the working directory. Every read
 * is answered from the tables below; nothing touches the network.
 *
 * Part C calls refusalCause on a message. Part R calls readActionsRefusal with an injected read
 * that serves failed GitHub Actions check runs on the asked head and the annotations given.
 *
 * This is the second version of the script. C01 to C27 and R01 to R07 are the cases of the first
 * version (00263-2026-12-20-refusal-classifier-before-after.ts), unchanged in id, title, and input.
 * C28 to C46 and R08 to R16 are new: the Actions budget message, as GitHub writes it and as an
 * ordinary failure might carry it.
 */
import { resolve } from 'node:path';

type Query = { repo: string; sha: string; failedChecks: string[] };
type Module = {
  refusalCause: (message: string) => string | null;
  readActionsRefusal: (query: Query, read: (argv: string[]) => string) => unknown;
};
const { refusalCause, readActionsRefusal } = (await import(
  resolve(process.cwd(), 'skills/fix-github-issue/lib/actions-refusal.ts')
)) as Module;

const BILLING =
  "The job was not started because recent account payments have failed or your spending limit needs to be increased. Please check the 'Billing & plans' section in your settings";
const LOCKED = 'The job was not started because your account is locked due to a billing issue.';
/** The annotation read from live refused check runs (larszu/lz-media-station, MWest2020/roguelite). */
const BUDGET = 'The job was not started because an Actions budget is preventing further use.';
/** The second annotation GitHub left beside the refusal on the live runs of larszu/lz-media-station. */
const RUNNER_NOTICE =
  '"The ubuntu-latest label will migrate to Ubuntu 26 beginning October 19, 2026. For more information, see https://github.com/actions/runner-images/issues/14748"';
const ORDINARY = 'Process completed with exit code 1.';

/** The two messages the review of 6266be8 named. */
const REVIEW_QUOTED = `AssertionError: expected "${LOCKED}" to equal "ok"`;
const REVIEW_RULED_OUT =
  'The job was not started because no runner matched, not because your account is locked due to a billing issue.';

const BUDGET_QUOTED = `AssertionError: expected "${BUDGET}" to equal "ok"`;
const BUDGET_RULED_OUT =
  'The job was not started because no runner matched, not because an Actions budget is preventing further use.';

const MESSAGES: Array<{ id: string; title: string; message: string }> = [
  // Genuine refusals, as GitHub writes them, and the whitespace and letter-case handling.
  { id: 'C01', title: 'the payments or spending-limit refusal, with its advice', message: BILLING },
  { id: 'C02', title: 'the locked-account refusal', message: LOCKED },
  {
    id: 'C03',
    title: 'the locked-account refusal wrapped across lines',
    message: LOCKED.replace(/ /g, '\n  '),
  },
  {
    id: 'C04',
    title: 'the locked-account refusal with tabs for spaces and whitespace around it',
    message: `\n\t ${LOCKED.replace(/ /g, '\t')} \n`,
  },
  {
    id: 'C05',
    title: 'the payments refusal in upper case',
    message: BILLING.toUpperCase(),
  },
  {
    id: 'C06',
    title: 'the payments refusal alone, with no advice after it',
    message:
      'The job was not started because recent account payments have failed or your spending limit needs to be increased.',
  },
  {
    id: 'C07',
    title: 'the locked-account refusal with no full stop',
    message: LOCKED.slice(0, -1),
  },

  // The two messages the review named.
  { id: 'C08', title: 'review case 1: a failed assertion quoting the whole refusal', message: REVIEW_QUOTED },
  { id: 'C09', title: 'review case 2: the account cause named to rule it out', message: REVIEW_RULED_OUT },

  // Other ordinary failures that carry the refusal's words.
  {
    id: 'C10',
    title: 'a failed assertion quoting the payments refusal',
    message: `AssertionError: expected "${BILLING}" to be null`,
  },
  {
    id: 'C11',
    title: 'a test diff whose received value is the refusal',
    message: `- Expected\n+ Received\n\n- ok\n+ ${LOCKED}`,
  },
  { id: 'C12', title: 'the refusal behind an "Error: " prefix', message: `Error: ${LOCKED}` },
  { id: 'C13', title: 'the whole refusal inside quotation marks', message: `"${LOCKED}"` },
  {
    id: 'C14',
    title: 'an ordinary failure, then the refusal, in one message',
    message: `${ORDINARY} ${LOCKED}`,
  },
  {
    id: 'C15',
    title: 'the payments cause named to rule it out',
    message:
      'The job was not started because no runner matched, not because recent account payments have failed or your spending limit needs to be increased.',
  },
  {
    id: 'C16',
    title: 'the job was not started because of a test that mentions the cause',
    message:
      'The job was not started because the step that checks "your account is locked due to a billing issue" failed.',
  },
  {
    id: 'C17',
    title: 'the sentence runs on past the cause with no punctuation',
    message:
      'The job was not started because your account is locked due to a billing issue is the text the fixture must not match',
  },
  {
    id: 'C18',
    title: 'the sentence runs on past the cause after a comma',
    message:
      'The job was not started because your account is locked due to a billing issue, or so the stub says',
  },
  {
    id: 'C19',
    title: 'a full stop after the cause that starts a file extension',
    message:
      'The job was not started because your account is locked due to a billing issue.txt was not found',
  },
  {
    id: 'C20',
    title: 'the job started; only the account wording is present',
    message: 'Billing check: your account is locked due to a billing issue.',
  },
  { id: 'C21', title: 'an ordinary failure', message: ORDINARY },
  { id: 'C22', title: 'an empty message', message: '' },

  // Where the stricter match gives up a refusal the looser one took (false negatives by design).
  {
    id: 'C23',
    title: 'the locked-account refusal ending in an exclamation mark',
    message: `${LOCKED.slice(0, -1)}!`,
  },
  {
    id: 'C24',
    title: 'the payments refusal with no space before its advice',
    message: BILLING.replace('increased. Please', 'increased.Please'),
  },
  {
    id: 'C25',
    title: 'the locked-account refusal behind a "GitHub Actions: " prefix',
    message: `GitHub Actions: ${LOCKED}`,
  },
  {
    id: 'C26',
    title: 'the locked-account refusal without the word "your"',
    message: 'The job was not started because account is locked due to a billing issue.',
  },

  // What the message text alone cannot tell apart: an ordinary failure that opens with the sentence.
  {
    id: 'C27',
    title: 'a message that opens with the whole refusal sentence and then says it is a fixture',
    message: `${LOCKED} That is the text the test expected; it received "ok".`,
  },

  // The Actions budget refusal, as GitHub writes it, and the whitespace and letter-case handling.
  { id: 'C28', title: 'the Actions budget refusal, as read from live check runs', message: BUDGET },
  { id: 'C29', title: 'the budget refusal with no full stop', message: BUDGET.slice(0, -1) },
  {
    id: 'C30',
    title: 'the budget refusal wrapped across lines',
    message: BUDGET.replace(/ /g, '\n  '),
  },
  {
    id: 'C31',
    title: 'the budget refusal in upper case, with tabs for spaces and whitespace around it',
    message: `\n\t ${BUDGET.toUpperCase().replace(/ /g, '\t')} \n`,
  },
  {
    id: 'C32',
    title: 'the budget refusal followed by a sentence of advice (GitHub was not seen to add one)',
    message: `${BUDGET} Please check the 'Billing & plans' section in your settings`,
  },

  // Ordinary failures that carry the budget refusal's words.
  { id: 'C33', title: 'a failed assertion quoting the whole budget refusal', message: BUDGET_QUOTED },
  { id: 'C34', title: 'the budget refusal behind an "error: " prefix', message: `error: ${BUDGET}` },
  { id: 'C35', title: 'the whole budget refusal inside quotation marks', message: `"${BUDGET}"` },
  { id: 'C36', title: 'the budget cause named to rule it out', message: BUDGET_RULED_OUT },
  {
    id: 'C37',
    title: 'the budget sentence runs on past the cause with no punctuation',
    message:
      'The job was not started because an Actions budget is preventing further use of the runner pool',
  },
  {
    id: 'C38',
    title: 'the budget sentence runs on past the cause after a comma',
    message:
      'The job was not started because an Actions budget is preventing further use, or so the stub says',
  },
  {
    id: 'C39',
    title: 'a full stop after the budget cause that starts a file extension',
    message:
      'The job was not started because an Actions budget is preventing further use.txt was not found',
  },
  {
    id: 'C40',
    title: 'the job started; only the budget wording is present',
    message: 'Warning: an Actions budget is preventing further use.',
  },
  {
    id: 'C41',
    title: 'an ordinary failure, then the budget refusal, in one message',
    message: `${ORDINARY} ${BUDGET}`,
  },

  // Where the direct-statement rule gives up a budget refusal worded another way.
  {
    id: 'C42',
    title: 'the budget refusal ending in an exclamation mark',
    message: `${BUDGET.slice(0, -1)}!`,
  },
  {
    id: 'C43',
    title: 'the budget refusal with "the" for "an"',
    message: 'The job was not started because the Actions budget is preventing further use.',
  },
  {
    id: 'C44',
    title: 'the budget refusal without the word "Actions"',
    message: 'The job was not started because a budget is preventing further use.',
  },
  {
    id: 'C45',
    title: 'the budget refusal behind a "GitHub Actions: " prefix',
    message: `GitHub Actions: ${BUDGET}`,
  },

  // What the message text alone cannot tell apart, for the budget wording.
  {
    id: 'C46',
    title: 'a message that opens with the whole budget sentence and then says it is a fixture',
    message: `${BUDGET} That is the text the test expected; it received "ok".`,
  },
];

const SHA = 'a'.repeat(40);
const QUERY: Query = { repo: 'o/r', sha: SHA, failedChecks: ['build'] };

type Run = { id: number; name: string };
/** A reader over fixed tables: failed Actions check runs for the one head, annotations by run id. */
function reader(runs: Run[], annotations: Record<number, unknown[]>) {
  return (argv: string[]): string => {
    const path = argv.find((arg) => arg.startsWith('repos/')) ?? '';
    const lines = (rows: unknown[]) => rows.map((row) => JSON.stringify(row)).join('\n');
    if (path.includes('/commits/'))
      return lines(
        runs.map((run) => ({ ...run, sha: SHA, conclusion: 'failure', app: 'github-actions' })),
      );
    const id = Number(path.match(/check-runs\/(\d+)\/annotations/)?.[1]);
    return lines(annotations[id] ?? []);
  };
}

const BUILD: Run[] = [{ id: 7, name: 'build' }];
const BUILD_AND_LINT: Run[] = [
  { id: 7, name: 'build' },
  { id: 8, name: 'lint' },
];
const READS: Array<{ id: string; title: string; query: Query; read: (argv: string[]) => string }> = [
  {
    id: 'R01',
    title: 'review case 1 as the only annotation of the failed run',
    query: QUERY,
    read: reader(BUILD, { 7: [{ message: REVIEW_QUOTED }] }),
  },
  {
    id: 'R02',
    title: 'review case 2 as the only annotation of the failed run',
    query: QUERY,
    read: reader(BUILD, { 7: [{ message: REVIEW_RULED_OUT }] }),
  },
  {
    id: 'R03',
    title: 'the genuine payments refusal',
    query: QUERY,
    read: reader(BUILD, { 7: [{ message: BILLING }] }),
  },
  {
    id: 'R04',
    title: 'the genuine locked-account refusal, wrapped across lines with whitespace around it',
    query: QUERY,
    read: reader(BUILD, { 7: [{ message: `  ${LOCKED.replace(/ /g, '\n ')}\n` }] }),
  },
  {
    id: 'R05',
    title: 'review case 1, then the genuine locked-account refusal, on one run',
    query: QUERY,
    read: reader(BUILD, { 7: [{ message: REVIEW_QUOTED }, { message: LOCKED }] }),
  },
  {
    id: 'R06',
    title: 'two failed checks: build failed on a test that quotes a refusal, lint was refused',
    query: { ...QUERY, failedChecks: ['build', 'lint'] },
    read: reader(BUILD_AND_LINT, { 7: [{ message: REVIEW_QUOTED }], 8: [{ message: BILLING }] }),
  },
  {
    id: 'R07',
    title: 'an ordinary failure, then review case 2, on one run',
    query: QUERY,
    read: reader(BUILD, { 7: [{ message: ORDINARY }, { message: REVIEW_RULED_OUT }] }),
  },

  // The Actions budget refusal through the reader.
  {
    id: 'R08',
    title: 'the genuine budget refusal as the only annotation of the failed run',
    query: QUERY,
    read: reader(BUILD, { 7: [{ message: BUDGET }] }),
  },
  {
    id: 'R09',
    title: 'the budget refusal beside the runner notice, the two annotations the live runs carry',
    query: QUERY,
    read: reader(BUILD, { 7: [{ message: BUDGET }, { message: RUNNER_NOTICE }] }),
  },
  {
    id: 'R10',
    title: 'the genuine budget refusal, wrapped across lines with whitespace around it',
    query: QUERY,
    read: reader(BUILD, { 7: [{ message: `  ${BUDGET.replace(/ /g, '\n ')}\n` }] }),
  },
  {
    id: 'R11',
    title: 'a failed assertion quoting the budget refusal as the only annotation',
    query: QUERY,
    read: reader(BUILD, { 7: [{ message: BUDGET_QUOTED }] }),
  },
  {
    id: 'R12',
    title: 'the budget cause named to rule it out, as the only annotation',
    query: QUERY,
    read: reader(BUILD, { 7: [{ message: BUDGET_RULED_OUT }] }),
  },
  {
    id: 'R13',
    title: 'a quoted budget refusal, then the genuine one, on one run',
    query: QUERY,
    read: reader(BUILD, { 7: [{ message: BUDGET_QUOTED }, { message: BUDGET }] }),
  },
  {
    id: 'R14',
    title: 'two failed checks: build refused for a budget, lint failed on code',
    query: { ...QUERY, failedChecks: ['build', 'lint'] },
    read: reader(BUILD_AND_LINT, { 7: [{ message: BUDGET }], 8: [{ message: ORDINARY }] }),
  },
  {
    id: 'R15',
    title: 'two failed checks refused for different causes: build for a budget, lint for payments',
    query: { ...QUERY, failedChecks: ['build', 'lint'] },
    read: reader(BUILD_AND_LINT, { 7: [{ message: BUDGET }], 8: [{ message: BILLING }] }),
  },
  {
    id: 'R16',
    title: 'two failed checks refused for a budget: one cause, two evidence entries',
    query: { ...QUERY, failedChecks: ['build', 'lint'] },
    read: reader(BUILD_AND_LINT, { 7: [{ message: BUDGET }], 8: [{ message: BUDGET }] }),
  },
];

const show = (value: unknown) => JSON.stringify(value);
let causes = 0;
let nulls = 0;
let threw = 0;

console.log('== Part C: refusalCause(message)');
for (const { id, title, message } of MESSAGES) {
  console.log(`\n${id} ${title}`);
  console.log(`  message: ${show(message)}`);
  try {
    const answer = refusalCause(message);
    if (answer === null) nulls++;
    else causes++;
    console.log(`  returned ${show(answer)}`);
  } catch (error) {
    threw++;
    console.log(`  THREW ${String(error)}`);
  }
}
console.log(`\n${MESSAGES.length} message(s): ${causes} cause(s), ${nulls} null(s), ${threw} threw`);

let refusals = 0;
nulls = 0;
threw = 0;
console.log('\n== Part R: readActionsRefusal(query, read)');
for (const { id, title, query, read } of READS) {
  console.log(`\n${id} ${title}`);
  console.log(`  failedChecks: ${show(query.failedChecks)}`);
  try {
    const answer = readActionsRefusal(query, read);
    if (answer === null) nulls++;
    else refusals++;
    console.log(`  returned ${show(answer)}`);
  } catch (error) {
    threw++;
    console.log(`  THREW ${String(error)}`);
  }
}
console.log(`\n${READS.length} read(s): ${refusals} refusal(s), ${nulls} null(s), ${threw} threw`);
