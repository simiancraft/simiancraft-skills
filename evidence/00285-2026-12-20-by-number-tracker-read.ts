/**
 * Reads of a real tracker by issue number; nothing is written. Run from the root of a checkout.
 *
 *   bun tracker-read.ts <owner/repo> <number>...
 *
 * Part A prints, for each number, what the tracker answers to the read the floor now sends
 * (`gh issue view <n> --json number,state,labels`) and what the checkout's own `incidentByNumber`
 * makes of it. Give it an open issue that carries a label meaning a person owns it, an open issue
 * that does not, a closed issue, and a number the tracker does not have.
 *
 * Part B runs only when PRIVATE_TRACKER names a tracker on which the floor has filed incidents. It
 * calls the checkout's own `incidentByNumber` for every incident there that is closed and still
 * carries a label that means a person owns it. That tracker is private: its name, its issue
 * numbers, and its pull request numbers are replaced before anything is printed.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = process.cwd();
const [repo, ...numbers] = process.argv.slice(2);
const raw = (...args: string[]) => {
  const proc = Bun.spawnSync(['gh', ...args], { stdout: 'pipe', stderr: 'pipe' });
  return { exitCode: proc.exitCode, stdout: proc.stdout.toString().trim(), stderr: proc.stderr.toString().trim() };
};
const { incidentByNumber } = await import(join(root, 'skills/burn-down-github-issues/lib/floor/incident.ts'));
const { createContext } = await import(join(root, 'skills/fix-github-issue/lib/context.ts'));
const contextFor = (name: string) =>
  createContext({
    project: { name: 'Read', repo: name, remote: 'origin', baseBranch: 'main', worktreeRoot: 'wt' },
    knobs: { autoMerge: 'never', maxReviewRounds: 3, checksTimeoutMinutes: 1, smokeTimeoutMinutes: 1 },
    seats: { worker: { engine: 'fixture' }, reviewer: { engine: 'fixture2' } },
    repoRoot: root,
    invokeRoot: root,
    promptsDirs: [],
    dryRun: false,
    runDir: mkdtempSync(join(tmpdir(), 'tracker-read-')),
    botLogin: 'reader',
    log: () => {},
    step: () => {},
  });
const answer = (ctx: unknown, number: number) => {
  try {
    return JSON.stringify(incidentByNumber(ctx, number));
  } catch (error) {
    return `throws (${(error as Error).message.trim().split('\n').pop()})`;
  }
};

console.log(`checkout commit: ${Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { cwd: root }).stdout.toString().trim()}`);
console.log(`\nPart A: ${repo}`);
const ctx = contextFor(repo);
for (const number of numbers) {
  const read = raw('issue', 'view', number, '--json', 'number,state,labels', '-R', repo);
  console.log(`$ gh issue view ${number} --json number,state,labels -R ${repo}`);
  if (read.exitCode === 0) {
    const row = JSON.parse(read.stdout) as { number: number; state: string; labels: Array<{ name: string }> };
    console.log(`  exit 0: #${row.number} ${row.state} [${row.labels.map((l) => l.name).join(', ')}]`);
  } else console.log(`  exit ${read.exitCode}: ${read.stderr}`);
  console.log(`  incidentByNumber(ctx, ${number}) = ${answer(ctx, Number(number))}`);
}

const hidden = process.env.PRIVATE_TRACKER;
if (hidden) {
  console.log(`\nPart B: the checkout's incidentByNumber against <a private tracker> (names and numbers replaced)`);
  const PERSON = new Set(['loop/parked', 'needs-human', 'needs-decision', 'loop/skip']);
  const list = raw('issue', 'list', '-R', hidden, '--state', 'closed', '--label', 'floor/incident', '--limit', '50', '--json', 'number,state,title,labels');
  if (list.exitCode !== 0) throw new Error(list.stderr);
  const incidents = JSON.parse(list.stdout) as Array<{ number: number; state: string; title: string; labels: Array<{ name: string }> }>;
  const owned = incidents.filter((row) => row.labels.some((l) => PERSON.has(l.name)));
  console.log(`closed issues labelled floor/incident: ${incidents.length}; of those, still carrying a person's label: ${owned.length}`);
  const hiddenCtx = contextFor(hidden);
  const names = 'ABCDEFGHIJ';
  owned.forEach((row, i) => {
    const shown = (text: string) => text.replace(/\d+/g, '<n>');
    console.log(
      `  incident ${names[i]}: ${row.state} [${row.labels.map((l) => l.name).join(', ')}] "${shown(row.title)}" -> incidentByNumber(ctx, <n>) = ${shown(answer(hiddenCtx, row.number))}`,
    );
  });
}
