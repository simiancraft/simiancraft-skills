// tracker-probe.ts: the checkout's production tracker, with nothing replaced, over the real `gh`
// binary and the stand-in server (tracker-server.ts). Started by tracker-run.sh, which sets
// PROOF_DIR (the server's table, refusal file, and request log live there) and points `gh` at the
// server's Unix socket.
//
//   cd <checkout> && PROOF_DIR=<dir> bun <path to this file>
//
// Part S gives the table to the checkout's synchronous `ghIo`, `readTree`, and `descendants`; it
// runs at any commit, so the base and the head can be compared line by line.
// Part W (skipped where the checkout does not export them) gives the same table to `ghIoWaiting`,
// `readTreeWaiting`, `descendantsWaiting`, `trackerIoWaiting`, and `liveGateWaiting`, with the
// wait on a counted clock (`ctx.sleep`), so 180 s of waiting takes no time. Every `gh` is a real
// process making real HTTP requests to the server.
//
// A scene prints what the call returned or threw, the counted clock, and the requests the server
// saw, in order; `name!kind` is a request it refused. A tree is printed as a summary and a hash of
// its whole JSON.
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.env.PROOF_DIR as string;
const lib = (path: string) => import(join(process.cwd(), 'skills', path));
const shell = await lib('fix-github-issue/lib/shell.ts');
const tree = await lib('carve-github-issue/lib/tree.ts');
const claims = await lib('carve-github-issue/lib/claims.ts');
const { renderRecord } = await lib('carve-github-issue/lib/record.ts');

const BOT = 'loop-bot';
const NOW = '2026-09-03T12:00:00Z';
const record = (children: Array<{ number: number; piece: number; dependsOn: number[] }>) => ({
  generation: 1,
  epoch: 1,
  state: 'live',
  verdict: 'carve',
  reason: '',
  cut: null,
  children: children.map((child, index) => ({
    ...child,
    kind: 'author',
    link: 'sub-issue',
    points: 1,
    order: index + 1,
    orderRung: 'dependency',
    status: 'open',
    paused: false,
    role: 'work',
    title: `piece ${child.piece}`,
  })),
  supersedes: [],
  affected: [],
  ledger: [],
  revisits: 0,
  seen: {
    title: '',
    bodyHash: '',
    size: null,
    labels: [],
    holds: [],
    parent: null,
    comments: [],
    children: [],
    blockers: [],
  },
  at: NOW,
});
// The tree of the change's own test: 7 under the carved trunk 1, with a child (8), a blocker the
// tracker carries (9, closed and completed), and one the trunk's record commands (10). Added
// here: 404 (an issue whose number is 404), 20, whose only child (21) is no issue, 30, sized
// twice, and 40, blocked by 150 issues.
const TABLE = {
  pulls: ['fix/one-7', 'fix/two-8'],
  issues: [
    {
      number: 1,
      labels: ['loop/carved'],
      subIssues: [10, 7],
      comments: [
        {
          id: 30,
          author: BOT,
          body: renderRecord(
            record([
              { number: 10, piece: 0, dependsOn: [] },
              { number: 7, piece: 1, dependsOn: [0] },
            ]),
          ),
        },
      ],
    },
    {
      number: 7,
      labels: ['size: 2'],
      parent: 1,
      subIssues: [8],
      blockedBy: [9],
      sizedAt: '2026-09-02T00:00:00Z',
      comments: [
        {
          id: 10,
          author: BOT,
          body: `<!-- carve-claim kind=working run=other-9-1 at=${NOW} expires=2099-01-01T00:00:00Z token=t -->`,
        },
        { id: 20, author: 'person', body: 'a word from a person' },
      ],
    },
    { number: 8, parent: 7 },
    { number: 9, state: 'CLOSED', stateReason: 'COMPLETED' },
    { number: 10, parent: 1 },
    { number: 404 },
    { number: 20, subIssues: [21] },
    // Sized twice: `size: 2`, then `size: 3` a day later.
    { number: 30, sizedAt: '2026-09-02T00:00:00Z', resizedAt: '2026-09-03T00:00:00Z' },
    // Blocked by 150 issues, none of them in the table.
    { number: 40, blockedBy: Array.from({ length: 150 }, (_, i) => 1000 + i) },
  ],
};
writeFileSync(join(dir, 'table.json'), JSON.stringify(TABLE));

let clock = 0;
let at: { ms: number; act: () => void } | undefined;
let logged: string[] = [];
const ctx = {
  project: { repo: 'o/r' },
  repoRoot: process.cwd(),
  botLogin: BOT,
  runId: 'probe-1-1',
  dryRun: false,
  dryRunLog: [],
  log: (line: string) => logged.push(line),
  sleep: async (ms: number) => {
    clock += ms;
    if (at && clock >= at.ms) {
      at.act();
      at = undefined;
    }
  },
};

let scenes = 0;
/** Sets what the server refuses from here on; every scene's text differs, so its counts start again. */
const refusing = (id: string, lines: string[]) => {
  writeFileSync(join(dir, 'refusals'), `# scene ${id}\n${lines.join('\n')}\n`);
  appendFileSync(join(dir, 'req.log'), `# scene ${id}\n`);
  appendFileSync(join(dir, 'argv.log'), `# scene ${id}\n`);
  clock = 0;
  at = undefined;
  logged = [];
  scenes += 1;
};
/** The requests the server saw since the scene began, and what it took. */
const requests = (): { names: string[]; taken: string[] } => {
  const log = readFileSync(join(dir, 'req.log'), 'utf8').trimEnd().split('\n');
  const since = log.slice(log.findLastIndex((line) => line.startsWith('# scene')) + 1);
  const names: string[] = [];
  const taken: string[] = [];
  for (const line of since) {
    const [name, said] = [line.slice(0, line.indexOf(' ')), line.slice(line.indexOf(' ') + 1)];
    if (name === 'TAKEN') taken.push(said);
    else if (said.startsWith('refused:')) names.push(`${name}!${said.slice(8)}`);
    else if (said === 'not-found') names.push(`${name}(no such issue)`);
    else names.push(name === 'blockers' ? `blockers(${said.slice(3)})` : name);
  }
  return { names, taken };
};
/** The arguments of every gh process a scene started, one line a process. */
const argvOf = (id: string): string[] => {
  const log = readFileSync(join(dir, 'argv.log'), 'utf8').trimEnd().split('\n');
  const from = log.indexOf(`# scene ${id}`);
  const rest = log.slice(from + 1);
  const to = rest.findIndex((line) => line.startsWith('# scene'));
  return (to < 0 ? rest : rest.slice(0, to)).map((line) => line.split('\x1f').slice(0, -1).join(' '));
};
const cut = (text: string, most = 170) => (text.length > most ? `${text.slice(0, most)}...` : text);
const thrown = (error: unknown): string => {
  const e = error as Error;
  const lines = e.message.trim().split('\n');
  const cause = e.cause ? ` (cause ${(e.cause as Error).constructor.name})` : '';
  return `THREW ${e.constructor.name}${cause}: ${cut(lines.length > 1 ? `${cut(lines[0], 60)} | ${lines.at(-1)}` : lines[0])}`;
};
const hash = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
type AnyNode = {
  number: number;
  state?: string;
  comments?: Array<{ databaseId: number }>;
  unreconciled?: unknown[];
  blockedBy?: { nodes: Array<{ number: number; state: string; stateReason?: string | null }> };
};
const node = (n: AnyNode | null) =>
  n === null
    ? 'null (no such issue)'
    : `node ${n.number}; comments by REST id [${(n.comments ?? []).map((c) => c.databaseId).join(', ')}]; unreconciled ${(n.unreconciled ?? []).length}; blocked by [${(n.blockedBy?.nodes ?? []).map((b) => `${b.number} ${b.state} reason=${b.stateReason === undefined ? 'not read' : b.stateReason}`).join(', ')}]`;
type AnyTree = {
  issue: AnyNode;
  children: Array<AnyNode & { deleted?: boolean; title?: string }>;
  blockers: AnyNode[];
  ancestors: Array<{ number: number; record: unknown }>;
  recordBlockers: Array<{ via: number; node: AnyNode }>;
  claims: unknown[];
  depth: number;
  generation: number;
};
const summary = (t: AnyTree) =>
  `tree of ${t.issue.number}: children [${t.children.map((c) => `${c.number}${/deleted/i.test(JSON.stringify(c)) ? ' (deleted)' : ''}`).join(', ')}], blockers [${t.blockers.map((b) => `${b.number} ${b.state}`).join(', ')}], blocked by [${(t.issue.blockedBy?.nodes ?? []).map((b) => `${b.number} reason=${b.stateReason === undefined ? 'not read' : b.stateReason}`).join(', ')}], ancestors [${t.ancestors.map((a) => `${a.number} ${a.record ? 'with a record' : 'no record'}`).join(', ')}], record blockers [${t.recordBlockers.map((r) => `${r.node.number} via ${r.via}`).join(', ')}], claims ${t.claims.length}, comments [${(t.issue.comments ?? []).map((c) => c.databaseId).join(', ')}], depth ${t.depth}; sha256 of its JSON ${hash(t)}`;

const results = new Map<string, string>();
async function scene(
  id: string,
  title: string,
  refusals: string[],
  run: () => unknown,
  show: (value: never) => string = (value) => JSON.stringify(value),
  stopAt?: number,
): Promise<void> {
  refusing(id, refusals);
  if (stopAt !== undefined) at = { ms: stopAt, act: () => shell.beginStop() };
  let said: string;
  try {
    const value = await run();
    said = `returned ${show(value as never)}`;
  } catch (error) {
    said = thrown(error);
  }
  shell.resetStop?.();
  const { names, taken } = requests();
  results.set(id, said);
  console.log(`${id}. ${title}`);
  console.log(`    refused: ${refusals.length ? refusals.join('; ') : 'nothing'}${stopAt !== undefined ? `; a stop begins ${stopAt / 1000} s into the wait` : ''}`);
  console.log(`    ${said}`);
  console.log(`    counted clock: ${clock / 1000} s; lines logged: ${logged.length}${logged.length ? ` (first: ${cut(logged[0].trim(), 120)})` : ''}`);
  console.log(`    requests (${names.length}): ${names.join(' ')}`);
  if (taken.length || /comment|create/.test(names.join(' '))) console.log(`    taken by the server: ${taken.length ? taken.join('; ') : 'nothing'}`);
}

const COMMENT = { description: 'note #7', argv: ['gh', 'issue', 'comment', '7', '--body', 'noted'] };
const SECOND = { description: 'note #7 again', argv: ['gh', 'issue', 'comment', '7', '--body', 'noted again'] };
const CREATE = { description: 'create a child', argv: ['gh', 'issue', 'create', '--title', 'a child', '--body', 'b'] };
const branches = (list: string[]) => `[${list.join(', ')}]`;
const listed = (issues: Array<{ number: number; blockedBy?: { nodes: Array<{ number: number; stateReason?: string | null }> } | Array<{ number: number; stateReason?: string | null }> }>) =>
  `${issues.length} issues [${issues.map((i) => i.number).join(', ')}]; blockers of 7: [${((b) => (Array.isArray(b) ? b : (b?.nodes ?? [])))(issues.find((i) => i.number === 7)?.blockedBy).map((b) => `${b.number} reason=${b.stateReason === undefined ? 'not read' : b.stateReason}`).join(', ')}]`;

console.log('== S. the synchronous tracker (ghIo) over the real gh ==');
const io = tree.ghIo(ctx);
await scene('S1', 'readTree(7)', [], () => tree.readTree(ctx, 7, io), summary);
const syncTree = results.get('S1');
const syncRequests = requests().names.join(' ');
await scene('S2', 'descendants(1)', [], () => tree.descendants(1, io));
await scene('S3', 'search("is:open")', [], () => io.search('is:open'), listed);
await scene('S4', 'sizedAt(7)', [], () => io.sizedAt(7));
await scene('S5', 'openPullBranches()', [], () => io.openPullBranches(), branches);
await scene('S6', 'write(gh issue comment 7)', [], () => io.write(COMMENT), () => 'nothing');
await scene('S7', 'create(gh issue create)', [], () => io.create(CREATE));
await scene('S8', 'view(77), a number that is no issue', [], () => io.view(77), node);
await scene('S9', 'view(404), an issue that exists, refused for rate', ['view-404 1 secondary'], () => io.view(404), node);
await scene('S10', 'view(7), refused for rate', ['view-7 1 secondary'], () => io.view(7), node);
await scene('S11', 'view(7), the second page of its comment listing refused for rate', ['comments-7-p2 1 secondary'], () => io.view(7), node);
await scene('S12', 'view(7), the blocker read refused for rate', ['blockers 1 primary'], () => io.view(7), node);
await scene('S13', 'readTree(77), a number that is no issue', [], () => tree.readTree(ctx, 77, io), summary);
await scene('S14', 'readTree(20), whose only child is no issue', [], () => tree.readTree(ctx, 20, io), summary);
await scene('S15', 'liveGate(7, ceiling 5) over trackerIo(ctx)', [], () => claims.liveGate(ctx, claims.trackerIo(ctx), 7, 5), (g: { ok: boolean; outcome?: string; why?: string }) => (g.ok ? 'ok' : `a refusal (${g.outcome}): ${g.why?.replace(/until \S+/, 'until <time>')}`));
await scene('S16', 'sizedAt(30), an issue sized twice', [], () => io.sizedAt(30));
await scene('S17', 'view(40), an issue blocked by 150 issues', [], () => io.view(40), (n: AnyNode) => `node ${n.number}; ${n.blockedBy?.nodes.length} blockers`);
{
  const ids = Array.from({ length: 17 }, (_, i) => `S${i + 1}`);
  const all = ids.flatMap((id) => argvOf(id));
  console.log(`\ngh processes in part S: ${all.length}; sha256 of their arguments, in order: ${hash(all)}`);
  console.log('the arguments of the gh processes of S1 (readTree(7)), S3 to S7, and S16:');
  for (const id of ['S1', 'S3', 'S4', 'S5', 'S6', 'S7', 'S16'])
    for (const line of argvOf(id)) console.log(`    ${id}: gh ${cut(line.replace(/query=query.*(?= -f owner=)/, 'query=<query>'), 230)}`);
}

if (typeof tree.ghIoWaiting !== 'function') {
  console.log('\n== W. skipped: this checkout exports no ghIoWaiting ==');
  console.log(`\nscenes: ${scenes}`);
  process.exit(0);
}

console.log('\n== W. the tracker for a caller that can wait (ghIoWaiting) over the real gh ==');
const waiting = tree.ghIoWaiting(ctx);
const same = (id: string, other: string) =>
  console.log(`    same answer as ${other}: ${results.get(id) === results.get(other)}`);

await scene('W1', 'readTreeWaiting(7), nothing refused', [], () => tree.readTreeWaiting(ctx, 7, waiting), summary);
same('W1', 'S1');
console.log(`    same requests in the same order as S1: ${requests().names.join(' ') === syncRequests}`);
console.log(`    same gh arguments, process for process, as S1: ${JSON.stringify(argvOf('W1')) === JSON.stringify(argvOf('S1'))} (${argvOf('W1').length} processes)`);
await scene('W2', 'readTreeWaiting(7): the second page of the comment listing refused once, the blocker read twice', ['comments-7-p2 1 secondary', 'blockers 2 primary'], () => tree.readTreeWaiting(ctx, 7, waiting), summary);
same('W2', 'S1');
{
  const names = requests().names;
  const answered = names.filter((name) => !name.includes('!'));
  const once = (name: string) => answered.filter((n) => n === name).length;
  console.log(`    answered once each: views ${['view-7', 'view-8', 'view-9', 'view-1', 'view-10'].map((n) => `${n}=${once(n)}`).join(' ')}; blockers=${once('blockers(1)')}; comment listings of 7 answered whole: ${once('comments-7-p2')} (page one read ${once('comments-7-p1')} times)`);
}
await scene('W3', 'descendantsWaiting(1), the view of 8 refused once', ['view-8 1 secondary'], () => tree.descendantsWaiting(1, waiting));
same('W3', 'S2');
await scene('W4', 'search("is:open"), refused once', ['search 1 secondary'], () => waiting.search('is:open'), listed);
same('W4', 'S3');
await scene('W5', 'sizedAt(7), the first page of the timeline refused once', ['timeline-7-p1 1 primary'], () => waiting.sizedAt(7));
same('W5', 'S4');
await scene('W6', 'openPullBranches(), refused once', ['pulls 1 secondary'], () => waiting.openPullBranches(), branches);
same('W6', 'S5');
await scene('W7', 'write(gh issue comment 7) refused twice, then a second write', ['comment 2 secondary'], async () => {
  await waiting.write(COMMENT);
  const before = requests().taken.length;
  await waiting.write(SECOND);
  return before;
}, (before: number) => `nothing; the server had taken ${before} comment when the second write began`);
await scene('W8', 'write(gh issue comment 7) refused once as submitted too quickly', ['comment 1 quickly'], () => waiting.write(COMMENT), () => 'nothing');
await scene('W9', 'create(gh issue create) refused once', ['create 1 secondary'], () => waiting.create(CREATE));
await scene('W10', 'create(gh issue create): the repository read before the create refused once', ['repo 1 secondary'], () => waiting.create(CREATE));
await scene('W11', 'view(77), a number that is no issue', [], () => waiting.view(77), node);
await scene('W12', 'readTreeWaiting(77), a number that is no issue', [], () => tree.readTreeWaiting(ctx, 77, waiting), summary);
same('W12', 'S13');
await scene('W13', 'readTreeWaiting(20), whose only child is no issue', [], () => tree.readTreeWaiting(ctx, 20, waiting), summary);
same('W13', 'S14');
await scene('W14', 'view(404), an issue that exists, refused once', ['view-404 1 secondary'], () => waiting.view(404), node);
await scene('W15', 'view(404), refused through every wait', ['view-404 99 secondary'], () => waiting.view(404), node);
await scene('W16', 'view(7): the blocker read answers 502, which is no refusal for rate', ['blockers 1 502'], () => waiting.view(7), node);
await scene('W17', 'view(7): the comment listing answers 502, which is no refusal for rate', ['comments-7-p1 1 502'], () => waiting.view(7), node);
await scene('W18', 'write of a command that is not gh', [], () => waiting.write({ description: 'x', argv: ['git', 'status'] }), () => 'nothing');
await scene('W19', 'liveGateWaiting(7, ceiling 5) over trackerIoWaiting(ctx), the view of 7 refused once', ['view-7 1 secondary'], () => claims.liveGateWaiting(ctx, claims.trackerIoWaiting(ctx), 7, 5), (g: { ok: boolean; outcome?: string; why?: string }) => (g.ok ? 'ok' : `a refusal (${g.outcome}): ${g.why?.replace(/until \S+/, 'until <time>')}`));
same('W19', 'S15');
await scene('W20', 'sizedAt(30), an issue sized twice', [], () => waiting.sizedAt(30));
same('W20', 'S16');
await scene('W21', 'view(40), an issue blocked by 150 issues, the first batch of the blocker read refused twice', ['blockers 2 primary'], () => waiting.view(40), (n: AnyNode) => `node ${n.number}; ${n.blockedBy?.nodes.length} blockers`);
same('W21', 'S17');
for (const [w, s] of [['W4', 'S3'], ['W5', 'S4'], ['W6', 'S5'], ['W20', 'S16']]) {
  const answered = (id: string) => JSON.stringify([...new Set(argvOf(id))]);
  console.log(`    ${w} ran the gh arguments of ${s}: ${answered(w) === answered(s)}`);
}

// Each call of the tracker that reaches the server, and the request refused to reach it.
const CALLS: Array<[string, string, () => unknown]> = [
  ['view(7): its view', 'view-7', () => waiting.view(7)],
  ['view(7): its comment listing', 'comments-7-p1', () => waiting.view(7)],
  ['view(7): its blocker read', 'blockers', () => waiting.view(7)],
  ['readTreeWaiting(7): the view of the child', 'view-8', () => tree.readTreeWaiting(ctx, 7, waiting)],
  ['readTreeWaiting(7): the view of the blocker', 'view-9', () => tree.readTreeWaiting(ctx, 7, waiting)],
  ['readTreeWaiting(7): the view of the ancestor', 'view-1', () => tree.readTreeWaiting(ctx, 7, waiting)],
  ['readTreeWaiting(7): the view of the blocker a record commands', 'view-10', () => tree.readTreeWaiting(ctx, 7, waiting)],
  ['descendantsWaiting(1): a view', 'view-10', () => tree.descendantsWaiting(1, waiting)],
  ['search("is:open"): the listing', 'search', () => waiting.search('is:open')],
  ['search("is:open"): its blocker read', 'blockers', () => waiting.search('is:open')],
  ['sizedAt(7): the second page of the timeline', 'timeline-7-p2', () => waiting.sizedAt(7)],
  ['openPullBranches()', 'pulls', () => waiting.openPullBranches()],
  ['write(gh issue comment 7)', 'comment', () => waiting.write(COMMENT)],
  ['create(gh issue create)', 'create', () => waiting.create(CREATE)],
  ['liveGateWaiting(7)', 'view-7', () => claims.liveGateWaiting(ctx, claims.trackerIoWaiting(ctx), 7, 5)],
];
const tally = { exhausted: 0, stopped: 0 };
console.log('\n-- a refusal that outlasts both waits --');
let n = 0;
for (const [title, refused, call] of CALLS) {
  n += 1;
  await scene(`X${n}`, title, [`${refused} 99 secondary`], call, () => 'a value');
  const { names, taken } = requests();
  const asks = names.filter((name) => name === `${refused}!secondary`).length;
  const ok = results.get(`X${n}`)?.startsWith('THREW RateLimitWaitExhausted') && asks === 3 && clock === 180_000 && taken.length === 0;
  if (ok) tally.exhausted += 1;
  console.log(`    RateLimitWaitExhausted after 3 asks of ${refused} and 180 s, nothing taken: ${ok}`);
}
console.log('\n-- a stop begun 30 s into the first wait --');
n = 0;
for (const [title, refused, call] of CALLS) {
  n += 1;
  await scene(`Y${n}`, title, [`${refused} 99 secondary`], call, () => 'a value', 30_000);
  const { names, taken } = requests();
  const asks = names.filter((name) => name === `${refused}!secondary`).length;
  const ok = results.get(`Y${n}`)?.startsWith('THREW RunStopping') && asks === 1 && clock <= 31_000 && taken.length === 0;
  if (ok) tally.stopped += 1;
  console.log(`    RunStopping after 1 ask of ${refused}, nothing taken: ${ok}`);
}

// Part F: a synchronous tracker (the repository's FakeTracker) through `waitingIo`, as
// `trackerIoWaiting` hands it to a caller when a context carries one. No gh process is started.
console.log('\n== F. an injected tracker (FakeTracker) for a caller that can wait ==');
const { FakeTracker, fakeIssue } = await lib('carve-github-issue/lib/fake-tracker.ts');
const fake = new FakeTracker(BOT, [fakeIssue(7, { subIssues: [8] }), fakeIssue(8, { parent: 7 })]);
fake.openPulls = ['fix/one-7'];
fake.sizedAtByIssue.set(7, '2026-09-02T00:00:00Z');
const injected = claims.trackerIoWaiting({ ...ctx, io: fake });
const FAKE_CALLS: Array<[string, string, () => unknown]> = [
  ['view(7)', 'view 7', () => injected.view(7)],
  ['search("issue")', 'search issue', () => injected.search('issue')],
  ['openPullBranches()', 'openPullBranches', () => injected.openPullBranches()],
  ['sizedAt(7)', 'sizedAt 7', () => injected.sizedAt(7)],
  ['readTreeWaiting(7): the view of the child', 'view 8', () => tree.readTreeWaiting({ ...ctx, io: fake }, 7, injected)],
  ['descendantsWaiting(7): the view of the child', 'view 8', () => tree.descendantsWaiting(7, injected)],
];
const fakeTally = { once: 0, exhausted: 0, stopped: 0 };
const asksOf = async (id: string, title: string, target: string, times: number, call: () => unknown, stopAt?: number) => {
  let asks = 0;
  fake.refuseForRate = (name: string) => name === target && ++asks <= times;
  await scene(id, title, [`${target} ${times} (the fake's refuseForRate)`], call, (value: unknown) => cut(JSON.stringify(value) ?? 'undefined', 80), stopAt);
  fake.refuseForRate = null;
  console.log(`    asks of "${target}": ${asks}`);
  return asks;
};
n = 0;
for (const [title, target, call] of FAKE_CALLS) {
  n += 1;
  const once = await asksOf(`F${n}a`, `${title}, refused once`, target, 1, call);
  if (results.get(`F${n}a`)?.startsWith('returned') && once === 2 && clock === 60_000) fakeTally.once += 1;
  const all = await asksOf(`F${n}b`, `${title}, refused through every wait`, target, 99, call);
  if (results.get(`F${n}b`)?.startsWith('THREW RateLimitWaitExhausted') && all === 3 && clock === 180_000) fakeTally.exhausted += 1;
  const stop = await asksOf(`F${n}c`, `${title}, refused, a stop 30 s into the wait`, target, 99, call, 30_000);
  if (results.get(`F${n}c`)?.startsWith('THREW RunStopping') && stop === 1) fakeTally.stopped += 1;
}
console.log(`\nscenes: ${scenes}`);
console.log(`fake scenes that held: refused once then answered after 60 s ${fakeTally.once} of ${FAKE_CALLS.length}; exhaustion ${fakeTally.exhausted} of ${FAKE_CALLS.length}; stop ${fakeTally.stopped} of ${FAKE_CALLS.length}`);
console.log(`exhaustion scenes that held: ${tally.exhausted} of ${CALLS.length}`);
console.log(`stop scenes that held: ${tally.stopped} of ${CALLS.length}`);
