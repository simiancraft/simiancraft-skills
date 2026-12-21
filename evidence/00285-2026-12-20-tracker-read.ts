/**
 * Reads of a real tracker, all of them lists; nothing is written. Run from the root of a checkout.
 *
 *   bun tracker-read.ts <owner/repo> '<label>'
 *
 * Part A asks the question the change leans on: does an issue list with `--state open` leave out a
 * closed issue that still carries the label asked for? It uses the argument shape the floor sends
 * (`--state open --label <label> --limit 50 --json number,title,labels`) with a label that has
 * both open and closed issues on the named tracker.
 *
 * Part B runs only when PRIVATE_TRACKER names a tracker on which the floor has filed incidents. It
 * calls the checkout's own `openIncidentFor` for every incident there that is closed and still
 * carries a label that means a person owns it. That tracker is private: its name, its issue
 * numbers, and its pull request numbers are replaced before anything is printed.
 */
import { join } from 'node:path';

const root = process.cwd();
const [repo, label] = process.argv.slice(2);
const gh = (...args: string[]) => {
  const proc = Bun.spawnSync(['gh', ...args], { stdout: 'pipe', stderr: 'pipe' });
  if (proc.exitCode !== 0) throw new Error(proc.stderr.toString());
  return JSON.parse(proc.stdout.toString());
};
type Row = { number: number; state?: string; title?: string; labels?: Array<{ name: string }> };

console.log(`Part A: ${repo}, label '${label}'`);
const closed: Row[] = gh('issue', 'list', '-R', repo, '--state', 'closed', '--label', label, '--limit', '5', '--json', 'number,state,labels');
console.log(`$ gh issue list -R ${repo} --state closed --label '${label}' --limit 5 --json number,state,labels`);
for (const row of closed)
  console.log(`  #${row.number} ${row.state} [${row.labels?.map((l) => l.name).join(', ')}]`);
const open: Row[] = gh('issue', 'list', '-R', repo, '--state', 'open', '--label', label, '--limit', '50', '--json', 'number,title,labels');
console.log(`$ gh issue list -R ${repo} --state open --label '${label}' --limit 50 --json number,title,labels`);
console.log(`  rows: ${open.length}: ${open.map((row) => `#${row.number}`).join(' ')}`);
const states: Row[] = gh('issue', 'list', '-R', repo, '--state', 'open', '--label', label, '--limit', '50', '--json', 'number,state');
const tally = new Map<string, number>();
for (const row of states) tally.set(row.state ?? '?', (tally.get(row.state ?? '?') ?? 0) + 1);
console.log(`  states of those rows: ${[...tally].map(([state, n]) => `${state} x${n}`).join(', ')}`);
const leaked = closed.filter((row) => open.some((o) => o.number === row.number));
console.log(`  closed issues above that the open list returned: ${leaked.length}`);
console.log(`  every row carries the label: ${open.every((row) => row.labels?.some((l) => l.name === label))}`);

const hidden = process.env.PRIVATE_TRACKER;
if (hidden) {
  console.log(`\nPart B: the checkout's openIncidentFor against <a private tracker> (names and numbers replaced)`);
  console.log(`checkout commit: ${Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { cwd: root }).stdout.toString().trim()}`);
  const { openIncidentFor } = await import(join(root, 'skills/burn-down-github-issues/lib/floor/incident.ts'));
  const { createContext } = await import(join(root, 'skills/fix-github-issue/lib/context.ts'));
  const ctx = createContext({
    project: { name: 'Read', repo: hidden, remote: 'origin', baseBranch: 'main', worktreeRoot: 'wt' },
    knobs: { autoMerge: 'never', maxReviewRounds: 3, checksTimeoutMinutes: 1, smokeTimeoutMinutes: 1 },
    seats: { worker: { engine: 'fixture' }, reviewer: { engine: 'fixture2' } },
    repoRoot: root,
    invokeRoot: root,
    promptsDirs: [],
    dryRun: false,
    runDir: join(root, 'node_modules', '.proof-274-runs'),
    botLogin: 'reader',
    log: () => {},
    step: () => {},
  });
  const PERSON = new Set(['loop/parked', 'needs-human', 'needs-decision', 'loop/skip']);
  const incidents: Row[] = gh('issue', 'list', '-R', hidden, '--state', 'closed', '--label', 'floor/incident', '--limit', '50', '--json', 'number,state,title,labels');
  const owned = incidents.filter((row) => row.labels?.some((l) => PERSON.has(l.name)));
  console.log(`closed issues labelled floor/incident: ${incidents.length}; of those, still carrying a person's label: ${owned.length}`);
  const names = 'ABCDEFGHIJ';
  owned.forEach((row, i) => {
    const match = /^floor: (.+) is (absent|down)$/.exec(row.title ?? '');
    if (!match) {
      console.log(`  incident ${names[i]}: title is not the floor's form; skipped`);
      return;
    }
    const answer = openIncidentFor(ctx, match[1]);
    const shown = (text: string) => text.replace(/\d+/g, '<n>');
    console.log(
      `  incident ${names[i]}: ${row.state} [${row.labels?.map((l) => l.name).join(', ')}] "${shown(row.title ?? '')}" -> openIncidentFor(ctx, '${shown(match[1])}') = ${JSON.stringify(answer)}`,
    );
  });
}
