// live-read.ts <owner/repo> <issue> [<issue> ...]
//
//   cd <checkout> && bun <path to this file> simiancraft/simiancraft-skills 211 213
//
// A read-only run against the real GitHub API with the caller's own gh: for each issue, the
// checkout's synchronous `readTree` over `ghIo`, then its `readTreeWaiting` over `ghIoWaiting`,
// then the same pair for `descendants` of the issue's root ancestor, `sizedAt`, and
// `openPullBranches`. Prints counts, issue numbers, and hashes only, never text from a thread,
// and whether the two answers are the same JSON. Nothing is written: no write or create is called.
// With ARGV_LOG set (live-read.sh sets it and puts a logging gh first on PATH), also prints how
// many gh processes each read started and whether both started the same ones.
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const [repo, ...issues] = process.argv.slice(2);
const lib = (path: string) => import(join(process.cwd(), 'skills', path));
const tree = await lib('carve-github-issue/lib/tree.ts');
const login = Bun.spawnSync(['gh', 'api', 'user', '--jq', '.login']).stdout.toString().trim();
let waited = 0;
const logged: string[] = [];
const ctx = {
  project: { repo },
  repoRoot: process.cwd(),
  botLogin: login,
  runId: 'probe-1-1',
  dryRun: false,
  dryRunLog: [],
  log: (line: string) => logged.push(line),
  sleep: async (ms: number) => {
    waited += ms;
    await Bun.sleep(ms);
  },
};
const hash = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
const log = process.env.ARGV_LOG;
let mark = 0;
/** The gh processes started since the last call, as argument lines. */
const processes = (): string[] => {
  if (!log) return [];
  appendFileSync(log, `# mark ${++mark}\n`);
  const lines = readFileSync(log, 'utf8').trimEnd().split('\n');
  const from = lines.lastIndexOf(`# mark ${mark - 1}`);
  return lines.slice(from + 1, -1);
};
processes();
type T = {
  issue: { number: number; comments: unknown[]; unreconciled?: unknown[]; blockedBy: { nodes: Array<{ number: number; stateReason?: string | null }> } };
  children: unknown[];
  blockers: Array<{ number: number }>;
  ancestors: Array<{ number: number; record: unknown }>;
  recordBlockers: Array<{ node: { number: number }; via: number }>;
  claims: unknown[];
  depth: number;
};
const summary = (t: T) =>
  `comments ${t.issue.comments.length} (unreconciled ${t.issue.unreconciled?.length ?? 0}), children ${t.children.length}, blockers [${t.blockers.map((b) => b.number).join(', ')}], blocked by [${t.issue.blockedBy.nodes.map((b) => `${b.number} reason=${b.stateReason === undefined ? 'not read' : b.stateReason}`).join(', ')}], ancestors [${t.ancestors.map((a) => `${a.number} ${a.record ? 'with a record' : 'no record'}`).join(', ')}], record blockers [${t.recordBlockers.map((r) => `${r.node.number} via ${r.via}`).join(', ')}], claims ${t.claims.length}, depth ${t.depth}`;

async function pair(title: string, sync: () => unknown, waiting: () => Promise<unknown>, show: (v: never) => string) {
  const a = sync();
  const ranA = processes();
  const b = await waiting();
  const ranB = processes();
  console.log(`${title}`);
  console.log(`    synchronous: ${show(a as never)}; sha256 of its JSON ${hash(a)}; gh processes ${ranA.length}`);
  console.log(`    waiting:     ${show(b as never)}; sha256 of its JSON ${hash(b)}; gh processes ${ranB.length}`);
  console.log(`    same JSON: ${JSON.stringify(a) === JSON.stringify(b)}${log ? `; same gh processes in the same order: ${JSON.stringify(ranA) === JSON.stringify(ranB)}` : ''}`);
  return a;
}

console.log(`repository: ${repo}`);
const io = tree.ghIo(ctx);
const waiting = tree.ghIoWaiting(ctx);
for (const text of issues) {
  const n = Number(text);
  const read = (await pair(`readTree(${n}) and readTreeWaiting(${n})`, () => tree.readTree(ctx, n, io), () => tree.readTreeWaiting(ctx, n, waiting), summary)) as T;
  const root = read.ancestors.at(-1)?.number ?? n;
  await pair(`descendants(${root}) and descendantsWaiting(${root})`, () => tree.descendants(root, io), () => tree.descendantsWaiting(root, waiting), (list: number[]) => `[${list.join(', ')}]`);
  await pair(`sizedAt(${n})`, () => io.sizedAt(n), () => waiting.sizedAt(n), (at: string | null) => String(at));
}
await pair('openPullBranches()', () => io.openPullBranches(), () => waiting.openPullBranches(), (list: string[]) => `${list.length} branches`);
console.log(`\nlines the context logged: ${logged.length}; time waited for rate: ${waited / 1000} s`);
