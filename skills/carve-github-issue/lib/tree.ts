/**
 * The tracker as the knife sees it: one issue with its children, blockers, ancestors, claims,
 * announcements, and the newest carving record, read through an injectable `TrackerIo` so the
 * same code runs against GitHub, a dry run, and a fake.
 */

import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import {
  type Blocker,
  enrichBlockers,
  enrichBlockersWaiting,
} from '../../fix-github-issue/lib/blockers.ts';
import type { Context } from '../../fix-github-issue/lib/context.ts';
import { HOLD_LABELS } from '../../fix-github-issue/lib/labels.ts';
import type { Issue } from '../../fix-github-issue/lib/pipeline.ts';
import {
  api,
  apiWaiting,
  ghWaiting,
  RateLimited,
  RateLimitWaitExhausted,
  RunStopping,
  sh,
  TransportFailure,
  throughRateLimit,
} from '../../fix-github-issue/lib/shell.ts';
import { parseRecord, type Record } from './record.ts';

export type Comment = {
  /** The GraphQL node id, which is also the REST `node_id`: the join key between the two reads. */
  id: string;
  databaseId: number;
  author: string;
  body: string;
  createdAt: string;
};
export type Seam = 'domain' | 'tier' | 'route' | 'area' | 'file' | 'unit' | 'material';
export type Relation = 'shards' | 'layers' | 'mixed' | 'waiting';
export type OrderRung = 'dependency' | 'source-of-truth' | 'risk' | 'size';

export type Node = Issue & {
  author: string;
  assignees: string[];
  body: string;
  state: 'OPEN' | 'CLOSED' | 'DELETED';
  stateReason: string | null;
  closedAt: string | null;
  subIssues: number[];
  comments: Comment[];
  /**
   * Comments only one of the two reads listed (GraphQL or REST): they hold no claim or record
   * until both agree, but their text is still the issue's history, which provenance reads.
   */
  unreconciled?: Array<{ author: string; body: string }>;
  bodyHash: string;
  /** The newest valid record on this issue's thread, by the bot. */
  record: Record | null;
  /**
   * Set only when the number names a pull request. An issue read answers for one too, with a
   * state an issue never has (MERGED), and a pull request can be neither a sub-issue nor a blocker.
   */
  pullRequest?: 'open' | 'closed' | 'merged';
};

/** `token` names one acquisition: a run claims an issue more than once, and only the token tells its claims apart. */
export type Claim = {
  kind: 'carving' | 'working';
  runId: string;
  at: string;
  expires: string;
  commentId: number;
  released: boolean;
  token: string | null;
};

export type IntentKind = 'applying' | 'released' | 'carve-handoff' | 'appraise-handoff' | 'close';
export type Intent = {
  kind: IntentKind;
  generation: number | null;
  commentId: number;
  createdAt: string;
  payload: unknown;
  finished: boolean;
};

export type Fingerprint = {
  title: string;
  bodyHash: string;
  size: number | null;
  /** Non-loop labels, sorted. */
  labels: string[];
  /** The hold labels present, sorted; a hold's removal is a difference. */
  holds: string[];
  parent: number | null;
  /** Comments by people, sorted by id; the bot's marker comments are excluded. */
  comments: Array<{ id: string; bodyHash: string }>;
  children: Array<{
    number: number;
    state: string;
    stateReason: string | null;
    title: string;
    bodyHash: string;
    labels: string[];
    blockedBy: number[];
    comments: Array<{ id: string; bodyHash: string }>;
    recordAt: string | null;
  }>;
  blockers: Array<{ number: number; state: string; stateReason: string | null }>;
};

export type Tree = {
  issue: Node;
  children: Node[];
  blockers: Node[];
  ancestors: Array<{ number: number; labels: string[]; record: Record | null }>;
  /** Blockers an ancestor's record commands for this issue, read live, whether or not the tracker still carries the edge. */
  recordBlockers: Array<{ via: number; node: Node }>;
  /** The root is 0. */
  depth: number;
  record: Record | null;
  /** The larger of the newest record's generation and the `loop/carve-gen: N` label. */
  generation: number;
  epoch: number;
  claims: Claim[];
  intents: Intent[];
};

export type TrackerWrite = { description: string; argv: string[] };

/** Everything the knife reads from or writes to a tracker. `ghIo` in production; a fake in tests. */
export type TrackerIo = {
  view: (n: number) => Node | null;
  search: (q: string) => Issue[];
  /** The head branches of the repository's open pull requests; the loop's own end in `-<issue>`. */
  openPullBranches: () => string[];
  write: (op: TrackerWrite) => void;
  /** `gh issue create ...`, answering the new issue's number (gh prints its URL). */
  create: (op: TrackerWrite) => number;
  /** When the issue's newest `size:` label was applied, or null when it carries none that was. */
  sizedAt?: (n: number) => string | null;
};

type Waiting<F> = F extends (...args: infer A) => infer R ? (...args: A) => Promise<R> : never;
/**
 * `TrackerIo` for a caller that can wait: the same calls, each answering a promise. `ghIoWaiting`
 * in production, which waits out a refusal for rate; `waitingIo` over an injected tracker.
 */
export type WaitingTrackerIo = { [K in keyof TrackerIo]: Waiting<TrackerIo[K]> };

export const SIZE_LABEL = /^size:\s*(\d+)$/;

export function pointsOf(labels: Array<{ name: string }>): number | null {
  let points: number | null = null;
  for (const label of labels) {
    const match = SIZE_LABEL.exec(label.name);
    if (match) points = Math.max(points ?? 0, Number(match[1]));
  }
  return points;
}

export function hashText(text: string): string {
  return createHash('sha256').update(text.replace(/\r\n/g, '\n').trim()).digest('hex').slice(0, 16);
}

// ---------------------------------------------------------------------------
// Markers
// ---------------------------------------------------------------------------

/** Every marker the collection writes; a comment carrying one, by the bot, is not a person's word. */
export const MARKER =
  /<!--\s*(carve-record|carve-rollup|carve-claim|carve-unclaim|carve-handoff|appraise-handoff|carve-answer|carve-pause|carve-unpause|loop-close|loop-step|loop-note|appraise-stamp|appraise-close-disputed|carve)\b([^>]*)-->/;

export function parseMarker(
  text: string,
): { name: string; fields: { [key: string]: string } } | null {
  const match = MARKER.exec(text);
  if (!match) return null;
  const fields: { [key: string]: string } = {};
  for (const pair of match[2].trim().split(/\s+/)) {
    const eq = pair.indexOf('=');
    if (eq > 0) fields[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  return { name: match[1], fields };
}

export function isBotMarker(comment: Comment, botLogin: string): boolean {
  return comment.author === botLogin && MARKER.test(comment.body);
}

// ---------------------------------------------------------------------------
// GitHub
// ---------------------------------------------------------------------------

const VIEW_FIELDS =
  'number,title,author,assignees,body,state,stateReason,labels,createdAt,closedAt,parent,subIssues,subIssuesSummary,blockedBy,comments,url';
const LIST_FIELDS = 'number,title,createdAt,labels,parent,subIssuesSummary,blockedBy';

type RawView = {
  number: number;
  title: string;
  author: { login: string } | null;
  assignees?: Array<{ login: string }>;
  body: string;
  state: string;
  stateReason: string | null;
  labels: Array<{ name: string }>;
  createdAt: string;
  closedAt: string | null;
  parent: { number: number } | null;
  subIssues: { nodes: Array<{ number: number }>; totalCount: number } | Array<{ number: number }>;
  subIssuesSummary: { total: number; completed: number };
  blockedBy: { nodes: Blocker[] } | Blocker[];
  comments: Array<{
    id: string;
    author: { login: string } | null;
    body: string;
    createdAt: string;
  }>;
  /** `.../pull/<n>` for a pull request; absent from recorded answers that predate the field. */
  url?: string;
};

type RawRestComment = {
  id: number;
  node_id: string;
  user: { login: string } | null;
  body?: string;
};

/** The arguments after `gh` of each read the production tracker makes. */
const viewArgs = (n: number) => ['issue', 'view', String(n), '--json', VIEW_FIELDS];
const EVERY_PAGE = ['--paginate', '--slurp', '-X', 'GET', '-f', 'per_page=100'];
const PULL_BRANCH_ARGS = [
  'pr',
  'list',
  '--state',
  'open',
  '--limit',
  '5000',
  '--json',
  'headRefName',
  '--jq',
  '.[].headRefName',
];
const searchArgs = (q: string) => [
  'issue',
  'list',
  '--search',
  q,
  '--state',
  'all',
  '--limit',
  '5000',
  '--json',
  LIST_FIELDS,
];

/**
 * A failure that says nothing about the issue asked for: the tracker could not be reached, it
 * refused the read for rate (once, or through every wait), or the run began stopping. Each is
 * thrown as it came, so whatever settles the step can still tell it from a failure of the work.
 */
function saysNothing(error: unknown): boolean {
  return (
    error instanceof TransportFailure ||
    error instanceof RateLimited ||
    error instanceof RateLimitWaitExhausted ||
    error instanceof RunStopping
  );
}

/**
 * Whether a failed `gh issue view` means the issue does not exist. Never for a failure that says
 * nothing about the issue: a host that did not resolve is not an issue that does not exist, and
 * the command line in the message can hold a 404.
 */
function missing(error: unknown): boolean {
  return !saysNothing(error) && /could not resolve|not found|404/i.test((error as Error).message);
}

type TimelineEvent = { event?: string; created_at?: string; label?: { name?: string } };
/** When the newest `size:` label in a slurped timeline was applied. */
function sizedIn(pages: string): string | null {
  const sized = (JSON.parse(pages) as TimelineEvent[][])
    .flat()
    .filter((e) => e.event === 'labeled' && SIZE_LABEL.test(e.label?.name ?? '') && e.created_at);
  return sized.at(-1)?.created_at ?? null;
}

/** The number of the issue `gh issue create` made, read from the URL it prints. */
function createdNumber(url: string): number {
  const number = Number(/(\d+)\s*$/.exec(url)?.[1]);
  if (!Number.isInteger(number) || number <= 0)
    throw new Error(`could not read the new issue number from: ${url}`);
  return number;
}

/**
 * The production tracker. A 404 is a deleted issue, not an error; a tracker that could not be
 * reached or that refused for rate is neither, and its failure is thrown as it came.
 */
export function ghIo(ctx: Context): TrackerIo {
  return {
    view(n) {
      let raw: RawView;
      try {
        raw = JSON.parse(sh(ctx, ['gh', ...viewArgs(n)])) as RawView;
      } catch (error) {
        if (missing(error)) return null;
        throw error;
      }
      // Every comment is keyed by its REST id, so a thread read without them has no claims and no
      // records: an issue another run holds would read as free. The read fails instead.
      let rest: RawRestComment[];
      try {
        const pages = api(ctx, `repos/{repo}/issues/${n}/comments`, EVERY_PAGE);
        rest = (JSON.parse(pages) as RawRestComment[][]).flat();
      } catch (error) {
        // Thrown as it came: whatever settles the step must still tell an outage from a failure.
        if (saysNothing(error)) throw error;
        throw new Error(
          `could not list the comments on #${n} through the REST api, so its claims and records cannot be read: ${(error as Error).message.split('\n')[0]}`,
        );
      }
      return enrichBlockers(ctx, [toNode(raw, rest, ctx.botLogin, ctx.log)])[0];
    },
    sizedAt(n) {
      return sizedIn(api(ctx, `repos/{repo}/issues/${n}/timeline`, EVERY_PAGE));
    },
    openPullBranches() {
      return sh(ctx, ['gh', ...PULL_BRANCH_ARGS])
        .split('\n')
        .filter(Boolean);
    },
    search(q) {
      return enrichBlockers(ctx, JSON.parse(sh(ctx, ['gh', ...searchArgs(q)])) as Issue[]);
    },
    write(op) {
      sh(ctx, op.argv);
    },
    create(op) {
      return createdNumber(sh(ctx, op.argv));
    },
  };
}

/** The arguments after `gh` of a tracker write, which is always a `gh` command. */
function ghArgs(op: TrackerWrite): string[] {
  if (op.argv[0] !== 'gh') throw new Error(`not a gh command: ${op.argv.join(' ')}`);
  return op.argv.slice(1);
}

/**
 * A `gh issue create` command split at its `--parent`: the creation alone, and the parent it
 * names (null when it names none). `gh` makes the issue first and resolves and attaches the parent
 * after, in the same process, and a failure there prints no URL: asked again whole, the command
 * would make a second issue and the first one's number would be lost. Every flag of a create that
 * runs unattended takes a value (`--web` and `--editor`, which do not, open a browser or an
 * editor), so the arguments are read in pairs and a title or a body that reads `--parent` stays
 * one.
 */
function splitParent(args: string[]): { creation: string[]; parent: string | null } {
  const creation: string[] = [];
  let parent: string | null = null;
  for (let at = 0; at < args.length; at++) {
    const arg = args[at];
    if (arg.startsWith('--parent=')) parent = arg.slice('--parent='.length);
    else if (arg === '--parent') parent = args[++at] ?? null;
    else {
      creation.push(arg);
      // Any other flag's value, kept whatever it reads.
      if (arg.startsWith('-') && !arg.includes('=') && at + 1 < args.length)
        creation.push(args[++at]);
    }
  }
  return { creation, parent };
}

/**
 * The production tracker for a caller that can wait: `ghIo`, with every `gh` and `gh api` command
 * waited on through a refusal for rate (`ghWaiting`, `apiWaiting`). Only the refused command is
 * asked again, so a view that was answered is not read twice for its comments, and a write or a
 * create that GitHub took is never made twice. A create that names a parent is two commands for
 * that reason (`splitParent`): the creation, then the attachment of the issue it made. A refusal
 * that outlasts every wait (`RateLimitWaitExhausted`) and a stopping run (`RunStopping`) are
 * thrown as they came: neither is a missing issue, an unreadable thread, or an unknown blocker.
 */
export function ghIoWaiting(ctx: Context): WaitingTrackerIo {
  return {
    async view(n) {
      let raw: RawView;
      try {
        raw = JSON.parse(await ghWaiting(ctx, viewArgs(n))) as RawView;
      } catch (error) {
        if (missing(error)) return null;
        throw error;
      }
      let rest: RawRestComment[];
      try {
        const pages = await apiWaiting(ctx, `repos/{repo}/issues/${n}/comments`, EVERY_PAGE);
        rest = (JSON.parse(pages) as RawRestComment[][]).flat();
      } catch (error) {
        // As in `ghIo`: a thread without its comments is not returned, and what says nothing
        // about the thread is thrown as it came.
        if (saysNothing(error)) throw error;
        throw new Error(
          `could not list the comments on #${n} through the REST api, so its claims and records cannot be read: ${(error as Error).message.split('\n')[0]}`,
        );
      }
      return (await enrichBlockersWaiting(ctx, [toNode(raw, rest, ctx.botLogin, ctx.log)]))[0];
    },
    async sizedAt(n) {
      return sizedIn(await apiWaiting(ctx, `repos/{repo}/issues/${n}/timeline`, EVERY_PAGE));
    },
    async openPullBranches() {
      return (await ghWaiting(ctx, PULL_BRANCH_ARGS)).split('\n').filter(Boolean);
    },
    async search(q) {
      const listed = JSON.parse(await ghWaiting(ctx, searchArgs(q))) as Issue[];
      return enrichBlockersWaiting(ctx, listed);
    },
    async write(op) {
      await ghWaiting(ctx, ghArgs(op));
    },
    async create(op) {
      const { creation, parent } = splitParent(ghArgs(op));
      const created = createdNumber(await ghWaiting(ctx, creation));
      if (parent === null) return created;
      // Its own command, so a refusal here asks for the attachment again and never the creation.
      // The attachment is the last thing `gh issue edit --parent` asks of GitHub, so a refused
      // command attached nothing.
      try {
        await ghWaiting(ctx, ['issue', 'edit', String(created), '--parent', parent]);
      } catch (error) {
        // Thrown as it came, with the one fact only this call holds: the issue exists.
        if (error instanceof Error)
          error.message += `\n#${created} was created; attaching it under ${parent} did not finish`;
        throw error;
      }
      return created;
    },
  };
}

/**
 * A synchronous tracker (a fake a test injected) for a caller that can wait. Each call is one ask,
 * waited on the way a `gh` command is when the tracker throws `RateLimited`, so a test can refuse
 * a read, a write, or a create for rate and see it made again, exhausted, or stopped.
 */
export function waitingIo(ctx: Context, io: TrackerIo): WaitingTrackerIo {
  const waiting: WaitingTrackerIo = {
    view: (n) => throughRateLimit(ctx, () => io.view(n)),
    search: (q) => throughRateLimit(ctx, () => io.search(q)),
    openPullBranches: () => throughRateLimit(ctx, () => io.openPullBranches()),
    write: (op) => throughRateLimit(ctx, () => io.write(op)),
    create: (op) => throughRateLimit(ctx, () => io.create(op)),
  };
  if (io.sizedAt) waiting.sizedAt = (n) => throughRateLimit(ctx, () => io.sizedAt?.(n) ?? null);
  return waiting;
}

/** Maps one `gh issue view` answer plus its REST comment listing onto a Node. Exported for the recorded-output tests. */
/** True when an issue read answered for a pull request. */
function isPullRequest(raw: RawView): boolean {
  return /\/pull\/\d+$/.test(raw.url ?? '');
}

export function toNode(
  raw: RawView,
  rest: RawRestComment[],
  botLogin: string,
  log: (m: string) => void = () => {},
): Node {
  const byNodeId = new Map(rest.map((c) => [c.node_id, c]));
  const comments: Comment[] = [];
  const unreconciled: Array<{ author: string; body: string }> = [];
  for (const c of raw.comments) {
    const match = byNodeId.get(c.id);
    if (!match) {
      log(
        `  #${raw.number}  comment ${c.id} seen by GraphQL only; held as unreconciled until the next read`,
      );
      unreconciled.push({ author: c.author?.login ?? 'ghost', body: c.body });
      continue;
    }
    comments.push({
      id: c.id,
      databaseId: match.id,
      author: c.author?.login ?? match.user?.login ?? 'ghost',
      body: c.body,
      createdAt: c.createdAt,
    });
  }
  comments.sort((a, b) => a.databaseId - b.databaseId);
  const graphIds = new Set(raw.comments.map((c) => c.id));
  for (const c of rest) {
    if (graphIds.has(c.node_id) || typeof c.body !== 'string') continue;
    log(
      `  #${raw.number}  comment ${c.node_id} seen by REST only; held as unreconciled until the next read`,
    );
    unreconciled.push({ author: c.user?.login ?? 'ghost', body: c.body });
  }
  const subIssues = Array.isArray(raw.subIssues) ? raw.subIssues : raw.subIssues.nodes;
  const blockedBy = Array.isArray(raw.blockedBy) ? { nodes: raw.blockedBy } : raw.blockedBy;
  const node: Node = {
    number: raw.number,
    title: raw.title,
    createdAt: raw.createdAt,
    labels: raw.labels,
    parent: raw.parent,
    subIssuesSummary: raw.subIssuesSummary,
    blockedBy,
    author: raw.author?.login ?? 'ghost',
    assignees: (raw.assignees ?? []).map((a) => a.login),
    body: raw.body ?? '',
    // A pull request's MERGED reads as finished work and an unmerged close as dropped work, so
    // every later read of it agrees with how the record settled it.
    state: raw.state === 'CLOSED' || raw.state === 'MERGED' ? 'CLOSED' : 'OPEN',
    stateReason:
      raw.state === 'MERGED'
        ? 'COMPLETED'
        : isPullRequest(raw) && raw.state === 'CLOSED'
          ? 'NOT_PLANNED'
          : (raw.stateReason ?? null),
    closedAt: raw.closedAt ?? null,
    subIssues: subIssues.map((s) => s.number),
    comments,
    bodyHash: hashText(raw.body ?? ''),
    record: null,
    ...(unreconciled.length > 0 ? { unreconciled } : {}),
  };
  if (isPullRequest(raw))
    node.pullRequest =
      raw.state === 'MERGED' ? 'merged' : raw.state === 'CLOSED' ? 'closed' : 'open';
  node.record = latestRecord(node, botLogin, log);
  return node;
}

export function deletedNode(number: number): Node {
  return {
    number,
    title: '',
    createdAt: '',
    assignees: [],
    labels: [],
    author: 'ghost',
    body: '',
    state: 'DELETED',
    stateReason: null,
    closedAt: null,
    subIssues: [],
    comments: [],
    bodyHash: hashText(''),
    record: null,
  };
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/** The newest comment by the bot carrying a valid record marker and JSON; anything else is not a record. */
export function latestRecord(
  node: Node,
  botLogin: string,
  log: (m: string) => void = () => {},
): Record | null {
  return latestRecordWhere(node, botLogin, () => true, log);
}

/** The newest valid record by the bot that also satisfies `test`. */
export function latestRecordWhere(
  node: Node,
  botLogin: string,
  test: (record: Record) => boolean,
  log: (m: string) => void = () => {},
): Record | null {
  for (let i = node.comments.length - 1; i >= 0; i--) {
    const c = node.comments[i];
    if (c.author !== botLogin || !c.body.includes('<!-- carve-record')) continue;
    const record = parseRecord(c, botLogin, log);
    if (record && test(record)) return record;
  }
  return null;
}

export function generationLabel(labels: Array<{ name: string }>): number {
  let gen = 0;
  for (const { name } of labels) {
    const match = /^loop\/carve-gen:\s*(\d+)$/.exec(name);
    if (match) gen = Math.max(gen, Number(match[1]));
  }
  return gen;
}

/**
 * A read made of views: it yields each issue number to view, is handed the node back (null for an
 * issue that does not exist), and returns what the views add up to. Who makes the views is the
 * caller's, so the synchronous read and the one that waits make the same views in the same order.
 */
type Views<T> = Generator<number, T, Node | null>;

function viewed<T>(views: Views<T>, io: TrackerIo): T {
  let step = views.next();
  while (!step.done) step = views.next(io.view(step.value));
  return step.value;
}

async function viewedWaiting<T>(views: Views<T>, io: WaitingTrackerIo): Promise<T> {
  let step = views.next();
  while (!step.done) step = views.next(await io.view(step.value));
  return step.value;
}

function* treeViews(ctx: Context, number: number): Views<Tree> {
  const issue = yield number;
  if (!issue) throw new Error(`#${number} does not exist`);
  const children: Node[] = [];
  for (const n of issue.subIssues) children.push((yield n) ?? deletedNode(n));
  const blockers: Node[] = [];
  for (const b of issue.blockedBy?.nodes ?? [])
    blockers.push((yield b.number) ?? deletedNode(b.number));
  const ancestors: Tree['ancestors'] = [];
  const seen = new Set<number>([number]);
  let parent = issue.parent?.number ?? null;
  while (parent !== null && !seen.has(parent)) {
    seen.add(parent);
    const node = yield parent;
    if (!node) break;
    ancestors.push({
      number: node.number,
      labels: node.labels.map((l) => l.name),
      record: node.record,
    });
    parent = node.parent?.number ?? null;
  }
  const recordBlockers: Tree['recordBlockers'] = [];
  for (const ancestor of ancestors) {
    const rec = ancestor.record;
    if (!rec || rec.state === 'released') continue;
    const me = rec.children.find((c) => c.number === number);
    if (!me) continue;
    for (const dep of me.dependsOn) {
      const target = rec.children.find((c) => c.piece === dep);
      if (!target || target.number === null || target.number === number) continue;
      if (recordBlockers.some((b) => b.node.number === target.number)) continue;
      recordBlockers.push({
        via: ancestor.number,
        node: (yield target.number) ?? deletedNode(target.number),
      });
    }
  }
  const record = issue.record;
  return {
    issue,
    children,
    blockers,
    recordBlockers,
    ancestors,
    depth: ancestors.length,
    record,
    generation: Math.max(record?.generation ?? 0, generationLabel(issue.labels)),
    epoch: record?.epoch ?? 1,
    claims: claimsOf(issue, ctx.botLogin),
    intents: intentsOf(issue, ctx.botLogin),
  };
}

export function readTree(ctx: Context, number: number, io: TrackerIo = ghIo(ctx)): Tree {
  return viewed(treeViews(ctx, number), io);
}

/**
 * `readTree` for a caller that can wait: the same views in the same order, each awaited. A view
 * that throws (a refusal that outlasted every wait, a stopping run) ends the read as it came; only
 * a view that answered null is a deleted issue.
 */
export function readTreeWaiting(
  ctx: Context,
  number: number,
  io: WaitingTrackerIo = ghIoWaiting(ctx),
): Promise<Tree> {
  return viewedWaiting(treeViews(ctx, number), io);
}

function* descendantViews(number: number): Views<number[]> {
  const out: number[] = [];
  const seen = new Set<number>([number]);
  const queue = [number];
  while (queue.length > 0) {
    const n = queue.shift() as number;
    const node = yield n;
    if (!node) continue;
    for (const child of node.subIssues) {
      if (seen.has(child)) continue;
      seen.add(child);
      out.push(child);
      queue.push(child);
    }
  }
  return out;
}

/** Every sub-issue under `number`, transitively, through `io.view`. */
export function descendants(number: number, io: TrackerIo): number[] {
  return viewed(descendantViews(number), io);
}

/** `descendants` for a caller that can wait: the same views, each awaited. */
export function descendantsWaiting(number: number, io: WaitingTrackerIo): Promise<number[]> {
  return viewedWaiting(descendantViews(number), io);
}

// ---------------------------------------------------------------------------
// Claims and intents
// ---------------------------------------------------------------------------

export function claimsOf(node: Node, botLogin: string): Claim[] {
  const claims: Claim[] = [];
  // Thread order is the order of events: an unclaim releases the claims its run had made of that
  // kind up to that point, never one the same run posts afterwards. A run claims an issue more
  // than once (a redrive, a revisit, a release appraisal), and a set keyed by run alone read every
  // later claim as already released, so the second claim was no lock at all.
  for (const c of [...node.comments].sort((a, b) => a.databaseId - b.databaseId)) {
    if (c.author !== botLogin) continue;
    const marker = parseMarker(c.body);
    if (!marker) continue;
    if (
      marker.name === 'carve-claim' &&
      (marker.fields.kind === 'carving' || marker.fields.kind === 'working')
    ) {
      claims.push({
        kind: marker.fields.kind,
        runId: marker.fields.run ?? '',
        at: marker.fields.at ?? c.createdAt,
        expires: marker.fields.expires ?? c.createdAt,
        commentId: c.databaseId,
        released: false,
        token: marker.fields.token ?? null,
      });
    } else if (marker.name === 'carve-unclaim') {
      for (const claim of claims) {
        if (claim.kind === marker.fields.kind && claim.runId === marker.fields.run)
          claim.released = true;
      }
    }
  }
  return claims;
}

/**
 * The earliest (by databaseId) unreleased, unexpired claim of either kind that is not ours. Two
 * runs that both claimed see the same winner, because both read the same order.
 */
export function liveClaim(
  tree: Tree,
  now: string,
  ours?: string,
  isDead: (runId: string) => boolean = deadOnThisHost,
): Claim | null {
  const nowMs = Date.parse(now);
  const live = tree.claims
    .filter(
      (c) => !c.released && Date.parse(c.expires) > nowMs && c.runId !== ours && !isDead(c.runId),
    )
    .sort((a, b) => a.commentId - b.commentId);
  return live[0] ?? null;
}

/**
 * A claim by a process on this host that no longer exists is stale at once, expiry or not: the
 * runId carries the hostname and pid, and a killed run cannot renew. Another host's claim is
 * trusted until it expires, since its liveness cannot be read from here.
 */
export function deadOnThisHost(runId: string): boolean {
  const match = /^(.*)-(\d+)-\d+$/.exec(runId);
  if (!match) return false;
  const [, host, pid] = match;
  if (host !== hostname()) return false;
  try {
    process.kill(Number(pid), 0);
    return false;
  } catch {
    return true;
  }
}

function fencedJson(body: string): unknown {
  const match = /```json\s*\n([\s\S]*?)\n```/.exec(body);
  if (!match) return null;
  try {
    return JSON.parse(match[1]);
  } catch {
    return null;
  }
}

/** Every announcement on the thread by the bot, with whether its completion predicate holds now. */
export function intentsOf(node: Node, botLogin: string): Intent[] {
  const labels = new Set(node.labels.map((l) => l.name));
  const intents: Intent[] = [];
  const records: Array<{ record: Record; comment: Comment }> = [];
  for (const c of node.comments) {
    if (c.author !== botLogin) continue;
    const marker = parseMarker(c.body);
    if (!marker) continue;
    if (marker.name === 'carve-record') {
      const record = parseRecord(c, botLogin);
      if (record) records.push({ record, comment: c });
    }
  }
  const liveAfter = (comment: Comment, test: (r: Record) => boolean) =>
    records.some(
      (r) =>
        r.comment.databaseId > comment.databaseId && r.record.state === 'live' && test(r.record),
    );

  for (const c of node.comments) {
    if (c.author !== botLogin) continue;
    const marker = parseMarker(c.body);
    if (!marker) continue;
    const base = { commentId: c.databaseId, createdAt: c.createdAt };
    switch (marker.name) {
      case 'carve-record': {
        const entry = records.find((r) => r.comment.databaseId === c.databaseId);
        if (!entry) break;
        const { record } = entry;
        if (record.state === 'applying') {
          intents.push({
            ...base,
            kind: 'applying',
            generation: record.generation,
            payload: record,
            finished: liveAfter(c, (r) => r.generation === record.generation),
          });
        } else if (record.state === 'released') {
          // Consumed by the label, by the release appraisal that took the label off again (a size
          // label, a newer record, or a close), never resurrected by a later reopen.
          const newer = records.some((r) => r.comment.databaseId > c.databaseId);
          // A size is evidence only once the trunk labels are gone: the release takes the old size
          // and then `loop/carved` off before anything else, so a size beside `loop/carved` is the
          // old one surviving a crash, not the release appraisal's new one.
          const stillCarved =
            labels.has('loop/carved') || [...labels].some((l) => l.startsWith('loop/carve-gen:'));
          const finished =
            labels.has('loop/released') ||
            newer ||
            node.state !== 'OPEN' ||
            (pointsOf(node.labels) !== null && !stillCarved);
          intents.push({
            ...base,
            kind: 'released',
            generation: record.generation,
            payload: record,
            finished,
          });
        }
        break;
      }
      case 'carve-handoff': {
        const verdict = marker.fields.verdict ?? '';
        const gen = marker.fields.gen ? Number(marker.fields.gen) : null;
        intents.push({
          ...base,
          kind: 'carve-handoff',
          generation: gen,
          payload: { verdict, ...(fencedJson(c.body) as object | null) },
          finished: liveAfter(c, (r) => r.verdict === verdict),
        });
        break;
      }
      case 'appraise-handoff': {
        const verdict = marker.fields.verdict ?? '';
        const hold = verdict === 'needs-decision' ? 'needs-decision' : 'needs-human';
        intents.push({
          ...base,
          kind: 'appraise-handoff',
          generation: null,
          payload: { verdict, ...(fencedJson(c.body) as object | null) },
          finished: labels.has(hold),
        });
        break;
      }
      case 'loop-close': {
        // Finished by a close with the reason the verdict names, not by any close.
        const verdict = marker.fields.verdict ?? '';
        const wanted = /^(obsolete|superseded|not-planned)/.test(verdict)
          ? 'NOT_PLANNED'
          : 'COMPLETED';
        const finished =
          node.state === 'DELETED' ||
          (node.state === 'CLOSED' && (node.stateReason ?? 'COMPLETED') === wanted);
        intents.push({
          ...base,
          kind: 'close',
          generation: null,
          payload: { verdict, by: marker.fields.by },
          finished,
        });
        break;
      }
      default:
        break;
    }
  }
  return intents;
}

// ---------------------------------------------------------------------------
// Fingerprint
// ---------------------------------------------------------------------------

const byNumber = <T extends { number: number }>(a: T, b: T) => a.number - b.number;
const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function peopleComments(node: Node, botLogin: string): Array<{ id: string; bodyHash: string }> {
  return node.comments
    .filter((c) => !isBotMarker(c, botLogin))
    .map((c) => ({ id: c.id, bodyHash: hashText(c.body) }))
    .sort(byId);
}

/** What the tracker looked like, canonically ordered, so two reads of one state hash the same. */
export function fingerprint(tree: Tree, botLogin: string): Fingerprint {
  const names = tree.issue.labels.map((l) => l.name);
  return {
    title: tree.issue.title,
    bodyHash: tree.issue.bodyHash,
    size: pointsOf(tree.issue.labels),
    labels: names.filter((n) => !n.startsWith('loop/')).sort(),
    holds: names.filter((n) => HOLD_LABELS.includes(n)).sort(),
    parent: tree.issue.parent?.number ?? null,
    comments: peopleComments(tree.issue, botLogin),
    children: tree.children
      .map((c) => ({
        number: c.number,
        state: c.state,
        stateReason: c.stateReason,
        title: c.title,
        bodyHash: c.bodyHash,
        labels: c.labels.map((l) => l.name).sort(),
        blockedBy: (c.blockedBy?.nodes ?? []).map((b) => b.number).sort((a, b) => a - b),
        comments: peopleComments(c, botLogin),
        recordAt: c.record?.at ?? null,
      }))
      .sort(byNumber),
    blockers: tree.blockers
      .map((b) => ({ number: b.number, state: b.state, stateReason: b.stateReason }))
      .sort(byNumber),
  };
}

/**
 * The first field of the fingerprint that differs from what the record saw; `no-record` when there
 * is none; never anything for a released record, whose trunk is not revisited.
 */
export function needsRevisit(record: Record | null, tree: Tree, botLogin: string): string | null {
  if (!record) return 'no-record';
  if (record.state === 'released') return null;
  const now = fingerprint(tree, botLogin);
  const seen = record.seen;
  for (const key of Object.keys(now) as Array<keyof Fingerprint>) {
    if (JSON.stringify(now[key]) !== JSON.stringify(seen?.[key])) return key;
  }
  return null;
}
