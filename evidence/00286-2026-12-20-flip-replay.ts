// flip-replay.ts: run from the root of a checkout: `bun <path>/flip-replay.ts <polls.jsonl>`
//
// <polls.jsonl> is what flip-polls.sh recorded: the answers the real `gh pr view <n> --json
// statusCheckRollup,headRefOid` gave, about a second apart, while a pull request left draft.
// Part 1 prints, per recorded answer, each check's name, status, conclusion, and whether it has a
// details link. Part 2 hands recorded answers to the checkout's own `awaitGreenChecks` on a clock
// the script owns: (a) the first answer that shows a QUEUED check run, repeated for ever, as if
// that run never started; (b) the last recorded answer, repeated, as the run was after it started.
// Nothing is read from GitHub here.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const { awaitGreenChecks } = await import(
  resolve(process.cwd(), 'skills/fix-github-issue/lib/pipeline.ts')
);
type Node = { name?: string; status?: string; conclusion?: string; detailsUrl?: string };
type Poll = { at: number; answer: { headRefOid: string; statusCheckRollup: Node[] | null } };
const polls: Poll[] = readFileSync(process.argv[2], 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((line) => JSON.parse(line));

console.log(`recorded answers: ${polls.length}`);
console.log('\npart 1: the recorded answers (a line is printed when it differs from the one before)');
let before = '';
for (const poll of polls) {
  const line = (poll.answer.statusCheckRollup ?? [])
    .map(
      (c) =>
        `${JSON.stringify(c.name)} status=${JSON.stringify(c.status)} conclusion=${JSON.stringify(c.conclusion)} detailsUrl=${c.detailsUrl ? `present (${new URL(c.detailsUrl).pathname.replace(/[0-9]{6,}/g, '<id>')})` : 'absent'}`,
    )
    .join(' | ');
  if (line !== before) console.log(`  at ${poll.at.toFixed(1)}s  head ${poll.answer.headRefOid.slice(0, 12)}  ${line || '(no checks)'}`);
  before = line;
}
const queued = polls.find((p) => (p.answer.statusCheckRollup ?? []).some((c) => c.status === 'QUEUED'));
const queuedNode = queued?.answer.statusCheckRollup?.find((c) => c.status === 'QUEUED');
console.log(`\nanswers showing a QUEUED check run: ${polls.filter((p) => (p.answer.statusCheckRollup ?? []).some((c) => c.status === 'QUEUED')).length}`);
if (queuedNode) {
  console.log(`keys of the QUEUED node as gh printed it: ${Object.keys(queuedNode).join(', ')}`);
  console.log(`its conclusion is the empty string: ${queuedNode.conclusion === ''}`);
}

async function replay(title: string, answer: Poll['answer'], knobs: Record<string, unknown>): Promise<void> {
  let clock = 0;
  const said: string[] = [];
  const ctx = { project: { repo: 'o/r', baseBranch: 'main' }, knobs: { checks: 'required', ...knobs } };
  const io = {
    now: () => clock,
    sleep: async (ms: number) => {
      clock += ms;
    },
    read: () => JSON.stringify(answer),
  };
  let outcome: string;
  try {
    const refusal = await awaitGreenChecks(ctx, 1, (line: string) => said.push(line), undefined, io);
    outcome = refusal === null ? 'returned null (green)' : `returned: ${refusal}`;
  } catch (error) {
    outcome = `THREW ${(error as Error).message}`;
  }
  console.log(`\n${title}`);
  console.log(`  knobs: ${JSON.stringify(knobs)}`);
  console.log(`  ${outcome}`);
  console.log(`  clock minutes passed: ${clock / 60_000}`);
  if (said.length > 0) console.log(`  first status line: ${said[0]}`);
}
console.log('\npart 2: recorded answers handed to awaitGreenChecks');
if (queued) {
  await replay('(a) the first QUEUED answer, repeated: default threshold', queued.answer, { checksTimeoutMinutes: 45 });
  await replay('(a) the first QUEUED answer, repeated: stuckCheckMinutes 5', queued.answer, { checksTimeoutMinutes: 45, stuckCheckMinutes: 5 });
} else {
  console.log('\nno recorded answer shows a QUEUED check run; part 2 (a) not run');
}
await replay('(b) the last recorded answer, repeated', polls[polls.length - 1].answer, { checksTimeoutMinutes: 20, stuckCheckMinutes: 5 });
