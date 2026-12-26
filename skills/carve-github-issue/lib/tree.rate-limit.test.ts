import { afterEach, describe, expect, test } from 'bun:test';
import type { Context } from '../../fix-github-issue/lib/context.ts';
import { type GhAnswer, scriptedGh } from '../../fix-github-issue/lib/scripted-gh.fixture.ts';
import {
  beginStop,
  RATE_LIMIT_WAITS_MS,
  RateLimited,
  RateLimitWaitExhausted,
  RunStopping,
  resetStop,
} from '../../fix-github-issue/lib/shell.ts';
import { trackerIoWaiting } from './claims.ts';
import { FakeTracker, fakeIssue } from './fake-tracker.ts';
import { type Record, renderRecord } from './record.ts';
import {
  descendants,
  descendantsWaiting,
  ghIo,
  ghIoWaiting,
  readTree,
  readTreeWaiting,
  type TrackerIo,
  type TrackerWrite,
  type WaitingTrackerIo,
  waitingIo,
} from './tree.ts';

const BOT = 'loop-bot';
const NOW = '2026-09-03T12:00:00Z';
const ALL_WAITS = RATE_LIMIT_WAITS_MS.reduce((sum, ms) => sum + ms, 0);

/** The three refusals for rate, as `gh` words them. */
const TOO_QUICKLY = 'GraphQL: was submitted too quickly (addComment)';
const SECONDARY =
  'HTTP 403: You have exceeded a secondary rate limit. Please wait a few minutes before you try again. (https://api.github.com/repos/o/r/issues/7/comments)';
const PRIMARY = 'gh: API rate limit exceeded for user ID 1. (HTTP 403)';
const notFound = (n: string) =>
  `GraphQL: Could not resolve to an Issue with the number of ${n}. (repository.issue)`;
/** A refusal of a request `gh` makes of the API while it resolves or attaches a parent. */
const LOOKUP_REFUSED =
  'HTTP 403: You have exceeded a secondary rate limit. Please wait a few minutes before you try again. (https://api.github.com/graphql)';
const ATTACH_REFUSED =
  'non-200 OK status code: 403 Forbidden body: "{\\"message\\":\\"You have exceeded a secondary rate limit. Please wait a few minutes before you try again.\\"}"';
const ATTACH_TOO_QUICKLY = 'GraphQL: was submitted too quickly (addSubIssue)';

type ThreadComment = { id: number; author: string; body: string };
type GitHubIssue = {
  number: number;
  state?: string;
  stateReason?: string | null;
  labels?: string[];
  parent?: number;
  subIssues?: number[];
  blockedBy?: number[];
  comments?: ThreadComment[];
  sizedAt?: string;
};

/**
 * A stand-in GitHub behind the scripted `gh`: it answers the reads and writes the production
 * tracker makes from a table of issues, in the shapes `gh` prints. `refuse` is asked first, with
 * the arguments and how many times that same command has now been asked; a line it answers is what
 * `gh` fails with. `taken` lists the commands GitHub answered, in order.
 *
 * A command that names a parent (`gh issue create --parent`, `gh issue edit <n> --parent`) is more
 * than one request, made in the order gh 2.108.0 makes them: a create makes the issue, numbered
 * from 42, before anything else; then the parent is looked up (`lookup <parent>`), then the issue
 * is attached (`attach`). `refuseInside` is asked before each of those two, with how many times
 * that request has now been made, and a line it answers fails the command there, with no URL
 * printed. `created` and `attached` list what GitHub took, whatever became of the command.
 */
function github(
  issues: GitHubIssue[],
  refuse: (args: string[], asks: number) => string | null = () => null,
  refuseInside: (request: string, asks: number) => string | null = () => null,
) {
  const table = new Map(issues.map((issue) => [issue.number, issue]));
  const counts = new Map<string, number>();
  const taken: string[][] = [];
  const created: number[] = [];
  const attached: Array<[child: number, parent: number]> = [];
  /** The parent steps of a command, each worded as `failed` words a refusal of it. */
  const attach = (
    child: number,
    parent: string,
    failed: (line: string, step: string) => string,
  ) => {
    for (const step of [`lookup ${parent}`, 'attach']) {
      const asks = (counts.get(step) ?? 0) + 1;
      counts.set(step, asks);
      const refusal =
        refuseInside(step, asks) ??
        (step !== 'attach' && !table.has(Number(parent)) ? notFound(parent) : null);
      if (refusal === null) continue;
      const line =
        step === 'attach' ? refusal : `resolving --parent reference "${parent}": ${refusal}`;
      throw new Error(failed(line, step));
    }
    attached.push([child, Number(parent)]);
  };
  const view = (issue: GitHubIssue) => ({
    number: issue.number,
    title: `issue ${issue.number}`,
    author: { login: 'person' },
    assignees: [],
    body: `body of ${issue.number}`,
    state: issue.state ?? 'OPEN',
    stateReason: issue.stateReason ?? null,
    labels: (issue.labels ?? []).map((name) => ({ name })),
    createdAt: NOW,
    closedAt: null,
    parent: issue.parent === undefined ? null : { number: issue.parent },
    subIssues: {
      nodes: (issue.subIssues ?? []).map((number) => ({ number })),
      totalCount: (issue.subIssues ?? []).length,
    },
    subIssuesSummary: { total: (issue.subIssues ?? []).length, completed: 0 },
    // As gh prints a blocker: its state, and no reason.
    blockedBy: {
      nodes: (issue.blockedBy ?? []).map((number) => ({
        number,
        state: table.get(number)?.state ?? 'OPEN',
        url: `https://github.com/o/r/issues/${number}`,
      })),
    },
    comments: (issue.comments ?? []).map((c) => ({
      id: `IC_${c.id}`,
      author: { login: c.author },
      body: c.body,
      createdAt: NOW,
    })),
    url: `https://github.com/o/r/issues/${issue.number}`,
  });
  const answer = (args: string[]): string => {
    const [a, b, c] = args;
    if (a === 'issue' && b === 'view') {
      const issue = table.get(Number(c));
      if (!issue) throw new Error(notFound(c));
      return JSON.stringify(view(issue));
    }
    const thread = /^repos\/o\/r\/issues\/(\d+)\/(comments|timeline)$/.exec(b ?? '');
    if (a === 'api' && thread) {
      const issue = table.get(Number(thread[1]));
      if (thread[2] === 'timeline')
        return JSON.stringify([
          [{ event: 'labeled', label: { name: 'bug' }, created_at: '2026-09-01T00:00:00Z' }],
          issue?.sizedAt
            ? [{ event: 'labeled', label: { name: 'size: 2' }, created_at: issue.sizedAt }]
            : [],
        ]);
      // Two pages, slurped: the listing is read whole or not at all.
      const rest = (issue?.comments ?? []).map((comment) => ({
        id: comment.id,
        node_id: `IC_${comment.id}`,
        user: { login: comment.author },
        body: comment.body,
      }));
      return JSON.stringify([rest.slice(0, 1), rest.slice(1)]);
    }
    if (a === 'api' && b === 'graphql') {
      const query = args.find((arg) => arg.startsWith('query=')) ?? '';
      const repository: { [alias: string]: unknown } = {};
      for (const [, n] of query.matchAll(/issue\(number: (\d+)\)/g)) {
        const issue = table.get(Number(n));
        repository[`i${n}`] = issue
          ? {
              number: issue.number,
              state: issue.state ?? 'OPEN',
              stateReason: issue.stateReason ?? null,
            }
          : null;
      }
      return JSON.stringify({ data: { repository } });
    }
    if (a === 'pr' && b === 'list') return 'fix/one-7\nfix/two-8';
    if (a === 'issue' && b === 'list')
      return JSON.stringify(
        [...table.values()].map((issue) => {
          const { number, title, createdAt, labels, parent, subIssuesSummary, blockedBy } =
            view(issue);
          return { number, title, createdAt, labels, parent, subIssuesSummary, blockedBy };
        }),
      );
    // Read as gh reads its flags, in pairs: a title or a body that reads `--parent` is a value.
    const flagsFrom = b === 'create' ? 2 : 3;
    const pairs = args.slice(flagsFrom).filter((_, at) => at % 2 === 0);
    const parent = pairs.includes('--parent')
      ? args[flagsFrom + 2 * pairs.indexOf('--parent') + 1]
      : undefined;
    if (a === 'issue' && b === 'create') {
      const number = 42 + created.length;
      created.push(number);
      if (parent !== undefined) attach(number, parent, (line) => line);
      return `https://github.com/o/r/issues/${number}`;
    }
    if (a === 'issue' && b === 'edit' && parent !== undefined) {
      if (!table.has(Number(c)) && !created.includes(Number(c))) throw new Error(notFound(c));
      attach(Number(c), parent, (line, step) =>
        [
          `failed to update https://github.com/o/r/issues/${c}:${step === 'attach' ? '\n' : ' '}${line}`,
          'failed to update 1 issue',
        ].join('\n'),
      );
      return `https://github.com/o/r/issues/${c}`;
    }
    if (a === 'issue' && (b === 'comment' || b === 'edit')) return '';
    throw new Error(`the stand-in GitHub has no answer for: gh ${args.join(' ')}`);
  };
  const gh = scriptedGh((args): GhAnswer => {
    const key = args.join(' ');
    const asks = (counts.get(key) ?? 0) + 1;
    counts.set(key, asks);
    const refusal = refuse(args, asks);
    if (refusal !== null) return { stderr: `${refusal}\n` };
    try {
      const stdout = answer(args);
      taken.push(args);
      return { stdout: `${stdout}\n` };
    } catch (error) {
      return { stderr: `${(error as Error).message}\n` };
    }
  });
  return Object.assign(gh, { taken, created, attached });
}

let gh: ReturnType<typeof github> | undefined;
afterEach(() => {
  gh?.restore();
  gh = undefined;
  resetStop();
});

/** A context on the scripted clock, and every line it logged. */
function context(over: Partial<Context> = {}) {
  const logged: string[] = [];
  const ctx = {
    project: { repo: 'o/r' },
    repoRoot: '.',
    botLogin: BOT,
    runId: 'host-1-1',
    dryRun: false,
    dryRunLog: [],
    log: (line: string) => logged.push(line),
    sleep: (ms: number) => (gh as ReturnType<typeof github>).sleep(ms),
    ...over,
  } as unknown as Context;
  return { ctx, logged };
}

/** What each command is, without its arguments: `view 7`, `comments 7`, `graphql`, `comment 7`. */
const named = (args: string[]): string => {
  const thread = /issues\/(\d+)\/(comments|timeline)$/.exec(args[1] ?? '');
  if (thread) return `${thread[2]} ${thread[1]}`;
  if (args[0] === 'api') return args[1];
  if (args[0] === 'pr') return 'pulls';
  if (args[1] === 'list' || args[1] === 'create') return args[1];
  return `${args[1]} ${args[2]}`;
};

function record(children: Array<{ number: number; piece: number; dependsOn: number[] }>): Record {
  return {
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
  };
}

/**
 * #7 under the carved trunk #1, with a child (#8), a blocker the tracker carries (#9), and one the
 * trunk's record commands (#10): a read of it makes every kind of view a tree read makes.
 */
const TREE: GitHubIssue[] = [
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
        body: `<!-- carve-claim kind=working run=other-9-1 at=${NOW} expires=2026-09-03T12:30:00Z token=t -->`,
      },
      { id: 20, author: 'person', body: 'a word from a person' },
    ],
  },
  { number: 8, parent: 7 },
  { number: 9, state: 'CLOSED', stateReason: 'COMPLETED' },
  { number: 10, parent: 1 },
];

const comment: TrackerWrite = {
  description: 'note #7',
  argv: ['gh', 'issue', 'comment', '7', '--body', 'noted'],
};
const label: TrackerWrite = {
  description: 'label #7',
  argv: ['gh', 'issue', 'edit', '7', '--add-label', 'loop/carved'],
};
const create: TrackerWrite = {
  description: 'create a child',
  argv: ['gh', 'issue', 'create', '--title', 'a child', '--body', 'b'],
};
/** A create as the knife writes one: under a parent, the label after it. */
const createUnder: TrackerWrite = {
  description: 'create a child of #7',
  argv: [...create.argv, '--parent', '7', '--label', 'spike'],
};
const CREATION = [...create.argv.slice(1), '--label', 'spike', '-R', 'o/r'];
const ATTACHMENT = ['issue', 'edit', '42', '--parent', '7', '-R', 'o/r'];
/** Each request `gh` makes for a parent once the issue exists, and how a refusal of it is worded. */
const PARENT_STEPS: Array<{ step: string; refusal: string }> = [
  { step: 'lookup 7', refusal: LOOKUP_REFUSED },
  { step: 'attach', refusal: ATTACH_REFUSED },
  { step: 'attach', refusal: ATTACH_TOO_QUICKLY },
];

/** Each call of the tracker that reaches GitHub, with the command a test refuses to reach it. */
const CALLS: Array<{
  name: string;
  refused: string;
  call: (ctx: Context, io: WaitingTrackerIo) => Promise<unknown>;
}> = [
  { name: 'the view of an issue', refused: 'view 7', call: (_, io) => io.view(7) },
  { name: 'the comment listing', refused: 'comments 7', call: (_, io) => io.view(7) },
  { name: 'the blocker read of a view', refused: 'graphql', call: (_, io) => io.view(7) },
  {
    name: 'the view of a child',
    refused: 'view 8',
    call: (ctx, io) => readTreeWaiting(ctx, 7, io),
  },
  {
    name: 'the view of a blocker',
    refused: 'view 9',
    call: (ctx, io) => readTreeWaiting(ctx, 7, io),
  },
  {
    name: 'the view of an ancestor',
    refused: 'view 1',
    call: (ctx, io) => readTreeWaiting(ctx, 7, io),
  },
  {
    name: 'the view of a blocker a record commands',
    refused: 'view 10',
    call: (ctx, io) => readTreeWaiting(ctx, 7, io),
  },
  {
    name: 'a view under descendants',
    refused: 'view 7',
    call: (_, io) => descendantsWaiting(1, io),
  },
  { name: 'a search', refused: 'list', call: (_, io) => io.search('a child') },
  { name: 'the blocker read of a search', refused: 'graphql', call: (_, io) => io.search('x') },
  {
    name: 'the timeline read',
    refused: 'timeline 7',
    call: (_, io) => io.sizedAt?.(7) ?? Promise.resolve(null),
  },
  { name: 'the pull request listing', refused: 'pulls', call: (_, io) => io.openPullBranches() },
  { name: 'a write', refused: 'comment 7', call: (_, io) => io.write(comment) },
  { name: 'a create', refused: 'create', call: (_, io) => io.create(create) },
  {
    name: 'the attachment of a created issue',
    refused: 'edit 42',
    call: (_, io) => io.create(createUnder),
  },
];

describe('the production tracker, waiting out a refusal for rate', () => {
  test('reads a whole tree through a refused comment listing and a refused blocker read, asking only those again', async () => {
    gh = github(TREE);
    const unrefused = readTree(context().ctx, 7);
    const plain = gh.asked.map(named);
    gh.restore();

    gh = github(TREE, (args, asks) => {
      if (named(args) === 'comments 7' && asks === 1) return SECONDARY;
      if (named(args) === 'graphql' && asks <= 2) return PRIMARY;
      return null;
    });
    const { ctx, logged } = context();
    const tree = await readTreeWaiting(ctx, 7);

    expect(tree).toEqual(unrefused);
    expect(tree.children.map((c) => c.number)).toEqual([8]);
    expect(tree.blockers.map((b) => [b.number, b.state, b.stateReason])).toEqual([
      [9, 'CLOSED', 'COMPLETED'],
    ]);
    expect(tree.issue.blockedBy?.nodes[0]).toMatchObject({ number: 9, stateReason: 'COMPLETED' });
    expect(tree.ancestors.map((a) => a.number)).toEqual([1]);
    expect(tree.recordBlockers.map((b) => [b.via, b.node.number])).toEqual([[1, 10]]);
    expect(tree.claims.map((c) => c.runId)).toEqual(['other-9-1']);
    // Both reads of the thread agreed on both comments, across the two pages of the listing.
    expect(tree.issue.comments.map((c) => c.databaseId)).toEqual([10, 20]);
    expect(tree.issue.unreconciled).toBeUndefined();

    // Every command GitHub answered was asked once, in the order the synchronous read asks them.
    expect(gh.taken.map(named)).toEqual(plain);
    expect(gh.asked.map(named)).toEqual([
      'view 7',
      'comments 7',
      'comments 7',
      'graphql',
      'graphql',
      'graphql',
      'view 8',
      'comments 8',
      'view 9',
      'comments 9',
      'view 1',
      'comments 1',
      'view 10',
      'comments 10',
    ]);
    expect(gh.elapsed).toBe(60_000 + 60_000 + 120_000);
    expect(logged.filter((line) => line.includes('refused for rate'))).toHaveLength(3);
  });

  test('makes a write refused twice once GitHub takes it, and never again', async () => {
    gh = github(TREE, (args, asks) =>
      named(args) === 'comment 7' && asks <= 2 ? TOO_QUICKLY : null,
    );
    const io = ghIoWaiting(context().ctx);
    await io.write(comment);
    await io.write(label);
    // The second write is made only once the first has landed, each of them once.
    expect(gh.asked.map(named)).toEqual(['comment 7', 'comment 7', 'comment 7', 'edit 7']);
    expect(gh.taken).toEqual([
      [...comment.argv.slice(1), '-R', 'o/r'],
      [...label.argv.slice(1), '-R', 'o/r'],
    ]);
    expect(gh.elapsed).toBe(ALL_WAITS);
  });

  test('answers the number of an issue whose create was refused once, from the URL gh prints, and creates it once', async () => {
    gh = github(TREE, (args, asks) =>
      named(args) === 'create' && asks === 1 ? TOO_QUICKLY : null,
    );
    expect(await ghIoWaiting(context().ctx).create(create)).toBe(42);
    expect(gh.asked.map(named)).toEqual(['create', 'create']);
    expect(gh.taken).toEqual([[...create.argv.slice(1), '-R', 'o/r']]);
    expect(gh.elapsed).toBe(60_000);
  });

  test('creates an issue under a parent as two commands: the creation, then the attachment of the issue it made', async () => {
    gh = github(TREE);
    expect(await ghIoWaiting(context().ctx).create(createUnder)).toBe(42);
    expect(gh.taken).toEqual([CREATION, ATTACHMENT]);
    expect(gh.created).toEqual([42]);
    expect(gh.attached).toEqual([[42, 7]]);
    expect(gh.elapsed).toBe(0);
  });

  test('asks again for a refused creation under a parent, and attaches the one issue it made', async () => {
    gh = github(TREE, (args, asks) =>
      named(args) === 'create' && asks === 1 ? TOO_QUICKLY : null,
    );
    expect(await ghIoWaiting(context().ctx).create(createUnder)).toBe(42);
    expect(gh.asked.map(named)).toEqual(['create', 'create', 'edit 42']);
    expect(gh.created).toEqual([42]);
    expect(gh.attached).toEqual([[42, 7]]);
    expect(gh.elapsed).toBe(60_000);
  });

  for (const { step, refusal } of PARENT_STEPS) {
    const worded = `${step} (${refusal.slice(0, 20)})`;

    test(`answers the number first created when a parent step is refused after the creation, and creates nothing again: ${worded}`, async () => {
      for (const times of [1, 2]) {
        gh = github(TREE, undefined, (request, asks) =>
          request === step && asks <= times ? refusal : null,
        );
        const { ctx, logged } = context();
        expect(await ghIoWaiting(ctx).create(createUnder)).toBe(42);
        expect(gh.created).toEqual([42]);
        expect(gh.attached).toEqual([[42, 7]]);
        expect(gh.asked.map(named)).toEqual(['create', ...Array(times + 1).fill('edit 42')]);
        expect(gh.taken).toEqual([CREATION, ATTACHMENT]);
        expect(gh.elapsed).toBe(times === 1 ? 60_000 : ALL_WAITS);
        expect(logged.filter((line) => line.includes('refused for rate'))).toHaveLength(times);
        gh.restore();
      }
    });

    test(`hands back a parent step refused through every wait as exhaustion, with one issue created: ${worded}`, async () => {
      gh = github(TREE, undefined, (request) => (request === step ? refusal : null));
      const error = await ghIoWaiting(context().ctx)
        .create(createUnder)
        .catch((thrown) => thrown);
      expect(error).toBeInstanceOf(RateLimitWaitExhausted);
      expect(error.message).toContain('still refused for rate after 2 waits');
      expect(error.message).toEndWith('#42 was created; attaching it under 7 did not finish');
      expect(gh.created).toEqual([42]);
      expect(gh.attached).toEqual([]);
      expect(gh.asked.map(named)).toEqual(['create', 'edit 42', 'edit 42', 'edit 42']);
      expect(gh.elapsed).toBe(ALL_WAITS);
    });

    test(`hands back a stop signalled while a parent step waits as a stop, with one issue created: ${worded}`, async () => {
      gh = github(TREE, undefined, (request) => (request === step ? refusal : null));
      gh.at(30_000, beginStop);
      const error = await ghIoWaiting(context().ctx)
        .create(createUnder)
        .catch((thrown) => thrown);
      expect(error).toBeInstanceOf(RunStopping);
      expect(error).not.toBeInstanceOf(RateLimitWaitExhausted);
      expect(error.message).toEndWith('#42 was created; attaching it under 7 did not finish');
      expect(gh.created).toEqual([42]);
      expect(gh.attached).toEqual([]);
      expect(gh.asked.map(named)).toEqual(['create', 'edit 42']);
      expect(gh.elapsed).toBe(30_000);
    });
  }

  test('throws any other failure of the attachment at once, with the issue it made named and not made again', async () => {
    gh = github(TREE);
    const error = await ghIoWaiting(context().ctx)
      .create({ ...createUnder, argv: [...create.argv, '--parent', '99'] })
      .catch((thrown) => thrown);
    expect(error.message).toContain(
      'resolving --parent reference "99": GraphQL: Could not resolve',
    );
    expect(error.message).toEndWith('#42 was created; attaching it under 99 did not finish');
    for (const kind of [RateLimited, RateLimitWaitExhausted, RunStopping])
      expect(error).not.toBeInstanceOf(kind);
    expect(gh.created).toEqual([42]);
    expect(gh.asked.map(named)).toEqual(['create', 'edit 42']);
    expect(gh.elapsed).toBe(0);
  });

  test('takes the parent from the flag alone: a title or a body that reads --parent stays in the creation', async () => {
    gh = github(TREE);
    const io = ghIoWaiting(context().ctx);
    const argv = ['gh', 'issue', 'create', '--title', '--parent', '--body', '--parent=9'];
    expect(await io.create({ description: 'odd text', argv: [...argv, '--parent=7'] })).toBe(42);
    expect(await io.create({ description: 'no parent', argv })).toBe(43);
    expect(gh.taken).toEqual([
      [...argv.slice(1), '-R', 'o/r'],
      ATTACHMENT,
      [...argv.slice(1), '-R', 'o/r'],
    ]);
    expect(gh.attached).toEqual([[42, 7]]);
  });

  test('waits on a search, the timeline read, and the pull request listing the same way', async () => {
    gh = github(TREE, (args, asks) =>
      ['list', 'timeline 7', 'pulls'].includes(named(args)) && asks === 1 ? SECONDARY : null,
    );
    const io = ghIoWaiting(context().ctx);
    const found = await io.search('a child');
    expect(found.map((issue) => issue.number)).toEqual([1, 7, 8, 9, 10]);
    expect(found[1].blockedBy?.nodes[0]).toMatchObject({ number: 9, stateReason: 'COMPLETED' });
    expect(await io.sizedAt?.(7)).toBe('2026-09-02T00:00:00Z');
    expect(await io.sizedAt?.(8)).toBeNull();
    expect(await io.openPullBranches()).toEqual(['fix/one-7', 'fix/two-8']);
    expect(gh.asked.map(named)).toEqual([
      'list',
      'list',
      'graphql',
      'timeline 7',
      'timeline 7',
      'timeline 8',
      'pulls',
      'pulls',
    ]);
    expect(gh.elapsed).toBe(180_000);
  });

  test('answers as the synchronous tracker does when nothing is refused: no wait, the same commands', async () => {
    gh = github(TREE);
    const { ctx } = context();
    const sync = ghIo(ctx);
    const expected = [sync.view(7), sync.search('q'), sync.sizedAt?.(7), sync.openPullBranches()];
    const asked = gh.asked.splice(0);
    const io = ghIoWaiting(ctx);
    expect([
      await io.view(7),
      await io.search('q'),
      await io.sizedAt?.(7),
      await io.openPullBranches(),
    ]).toEqual(expected);
    expect(gh.asked).toEqual(asked);
    expect(await descendantsWaiting(1, io)).toEqual(descendants(1, sync));
    expect(gh.elapsed).toBe(0);
  });

  for (const { name, refused, call } of CALLS) {
    test(`hands back a refusal that outlasts every wait as exhaustion: ${name}`, async () => {
      gh = github(TREE, (args) => (named(args) === refused ? SECONDARY : null));
      const { ctx } = context();
      const error = await call(ctx, ghIoWaiting(ctx)).catch((thrown) => thrown);
      expect(error).toBeInstanceOf(RateLimitWaitExhausted);
      expect(gh.asked.map(named).filter((command) => command === refused)).toHaveLength(3);
      expect(gh.taken.map(named)).not.toContain(refused);
      expect(gh.elapsed).toBe(ALL_WAITS);
    });

    test(`hands back a stop signalled during the wait as a stop, and asks nothing more: ${name}`, async () => {
      gh = github(TREE, (args) => (named(args) === refused ? TOO_QUICKLY : null));
      gh.at(30_000, beginStop);
      const { ctx } = context();
      const error = await call(ctx, ghIoWaiting(ctx)).catch((thrown) => thrown);
      expect(error).toBeInstanceOf(RunStopping);
      expect(gh.asked.map(named).at(-1)).toBe(refused);
      expect(gh.asked.map(named).filter((command) => command === refused)).toHaveLength(1);
      expect(gh.elapsed).toBe(30_000);
    });
  }

  test('reads exhaustion as exhaustion for an issue whose number is 404, never as an issue that does not exist', async () => {
    gh = github([{ number: 404 }], () => PRIMARY);
    const { ctx } = context();
    const io = ghIoWaiting(ctx);
    const error = await io.view(404).catch((thrown) => thrown);
    expect(error).toBeInstanceOf(RateLimitWaitExhausted);
    expect(error.message).toContain('gh issue view 404');
    expect(await readTreeWaiting(ctx, 404, io).catch((thrown) => thrown)).toBeInstanceOf(
      RateLimitWaitExhausted,
    );
  });

  test('answers null for an issue that does not exist, at once, and a deleted node for one under a tree', async () => {
    gh = github([{ number: 7, subIssues: [8], blockedBy: [9], parent: 1 }]);
    const { ctx } = context();
    const io = ghIoWaiting(ctx);
    expect(await io.view(8)).toBeNull();
    expect(gh.asked.map(named)).toEqual(['view 8']);

    const tree = await readTreeWaiting(ctx, 7, io);
    expect(tree.children.map((c) => [c.number, c.state])).toEqual([[8, 'DELETED']]);
    expect(tree.blockers.map((b) => [b.number, b.state])).toEqual([[9, 'DELETED']]);
    expect(tree.ancestors).toEqual([]);
    expect(await descendantsWaiting(7, io)).toEqual([8]);

    const error = await readTreeWaiting(ctx, 8, io).catch((thrown) => thrown);
    expect(error.message).toBe('#8 does not exist');
    for (const kind of [RateLimited, RateLimitWaitExhausted, RunStopping])
      expect(error).not.toBeInstanceOf(kind);
    expect(gh.elapsed).toBe(0);
  });

  test('keeps the blocker read best effort for any other failure, and the comment listing a failure of the read', async () => {
    gh = github(TREE, (args) =>
      named(args) === 'graphql' ? 'GraphQL: Something went wrong' : null,
    );
    const unknown = context();
    const node = await ghIoWaiting(unknown.ctx).view(7);
    expect(node?.blockedBy?.nodes[0].stateReason).toBeUndefined();
    expect(unknown.logged).toEqual([
      expect.stringContaining('could not read blocker state reasons for #9'),
    ]);
    expect(gh.asked.map(named)).toEqual(['view 7', 'comments 7', 'graphql']);
    gh.restore();

    gh = github(TREE, (args) => (named(args) === 'comments 7' ? 'HTTP 410: Gone' : null));
    const error = await ghIoWaiting(context().ctx)
      .view(7)
      .catch((thrown) => thrown);
    expect(error.message).toStartWith(
      'could not list the comments on #7 through the REST api, so its claims and records cannot be read:',
    );
    expect(gh.asked.map(named)).toEqual(['view 7', 'comments 7']);
    expect(gh.elapsed).toBe(0);
  });

  test('refuses a write that is not a gh command, before running anything', async () => {
    gh = github(TREE);
    const error = await ghIoWaiting(context().ctx)
      .write({ description: 'not gh', argv: ['git', 'push'] })
      .catch((thrown) => thrown);
    expect(error.message).toBe('not a gh command: git push');
    expect(gh.asked).toEqual([]);
  });
});

describe('the synchronous tracker, for a caller that has not migrated', () => {
  test('throws a refusal for rate as one on the first refusal: never a missing issue, never an unreadable thread', () => {
    gh = github([{ number: 404 }], (args) => (named(args) === 'view 404' ? PRIMARY : null));
    const io = ghIo(context().ctx);
    expect(() => io.view(404)).toThrow(RateLimited);
    gh.restore();

    gh = github(TREE, (args) => (named(args) === 'comments 7' ? SECONDARY : null));
    expect(() => ghIo(context().ctx).view(7)).toThrow(RateLimited);
    expect(gh.asked.map(named)).toEqual(['view 7', 'comments 7']);
    expect(gh.elapsed).toBe(0);
  });

  test('still answers null for an issue that does not exist, and still returns values, not promises', () => {
    gh = github(TREE);
    const { ctx } = context();
    const io = ghIo(ctx);
    expect(io.view(99)).toBeNull();
    expect(io.view(7)?.number).toBe(7);
    expect(readTree(ctx, 7, io).issue.number).toBe(7);
    expect(descendants(1, io)).toEqual([10, 7, 8]);
    expect(io.create(create)).toBe(42);
  });

  test('runs a create under a parent as the one command it was given, and throws a refused parent step at once', () => {
    gh = github(TREE);
    expect(ghIo(context().ctx).create(createUnder)).toBe(42);
    expect(gh.taken).toEqual([[...createUnder.argv.slice(1), '-R', 'o/r']]);
    expect(gh.attached).toEqual([[42, 7]]);
    gh.restore();

    // What makes the command unsafe to ask again: the issue exists by the time the step is refused.
    gh = github(TREE, undefined, (request) => (request === 'lookup 7' ? LOOKUP_REFUSED : null));
    expect(() => ghIo(context().ctx).create(createUnder)).toThrow(RateLimited);
    expect(gh.asked.map(named)).toEqual(['create']);
    expect(gh.created).toEqual([42]);
    expect(gh.attached).toEqual([]);
    expect(gh.elapsed).toBe(0);
  });
});

describe('an injected tracker, for a caller that can wait', () => {
  const issues = () => [
    fakeIssue(1, { subIssues: [2, 3] }),
    fakeIssue(2, { parentNumber: 1, subIssues: [4] }),
    fakeIssue(3, { parentNumber: 1 }),
    fakeIssue(4, { parentNumber: 2 }),
  ];
  /** A fake on the context, and the awaitable tracker the selector makes of it. */
  function injected() {
    gh = github([], () => 'gh must not be asked');
    const fake = new FakeTracker(BOT, issues());
    const { ctx, logged } = context({ io: fake });
    return { fake, ctx, logged, io: trackerIoWaiting(ctx) };
  }

  test('reads the same trees and descendants the synchronous calls read from the same fake', async () => {
    const { fake, ctx, io } = injected();
    for (const n of [1, 2, 4])
      expect(await readTreeWaiting(ctx, n, io)).toEqual(readTree(ctx, n, fake));
    expect(await descendantsWaiting(1, io)).toEqual(descendants(1, fake));
    expect(await io.search('issue')).toEqual(fake.search('issue'));
    expect(await io.openPullBranches()).toEqual([]);
    expect(await io.sizedAt?.(1)).toBeNull();
    expect(gh?.asked).toEqual([]);
    expect(gh?.elapsed).toBe(0);
  });

  test('waits on a fake that refuses a read for rate, then reads the tree it holds', async () => {
    const { fake, ctx, io } = injected();
    const calls: string[] = [];
    fake.refuseForRate = (call) => {
      calls.push(call);
      return call === 'view 3' && calls.filter((c) => c === call).length <= 2;
    };
    const tree = await readTreeWaiting(ctx, 1, io);
    expect(tree.children.map((c) => c.number)).toEqual([2, 3]);
    expect(calls).toEqual(['view 1', 'view 2', 'view 3', 'view 3', 'view 3']);
    expect(gh?.elapsed).toBe(ALL_WAITS);
  });

  test('tells exhaustion, a stop, and an issue that does not exist apart', async () => {
    const exhausted = injected();
    exhausted.fake.refuseForRate = (call) => call === 'view 3';
    expect(
      await readTreeWaiting(exhausted.ctx, 1, exhausted.io).catch((thrown) => thrown),
    ).toBeInstanceOf(RateLimitWaitExhausted);
    expect(gh?.elapsed).toBe(ALL_WAITS);
    gh?.restore();

    const stopped = injected();
    stopped.fake.refuseForRate = (call) => call === 'view 3';
    gh?.at(30_000, beginStop);
    expect(
      await readTreeWaiting(stopped.ctx, 1, stopped.io).catch((thrown) => thrown),
    ).toBeInstanceOf(RunStopping);
    expect(gh?.elapsed).toBe(30_000);
    gh?.restore();
    resetStop();

    const missing = injected();
    missing.fake.issues.delete(3);
    const tree = await readTreeWaiting(missing.ctx, 1, missing.io);
    expect(tree.children.map((c) => [c.number, c.state])).toEqual([
      [2, 'OPEN'],
      [3, 'DELETED'],
    ]);
    expect(await missing.io.view(3)).toBeNull();
    expect(gh?.elapsed).toBe(0);
  });

  test('makes a refused write and a refused create once each, and answers the created number', async () => {
    const { fake, io } = injected();
    const refusals = new Map<string, number>();
    fake.refuseForRate = (call) => {
      if (!call.startsWith('write ')) return false;
      refusals.set(call, (refusals.get(call) ?? 0) + 1);
      return refusals.get(call) === 1;
    };
    await io.write({
      description: 'note #1',
      argv: ['gh', 'issue', 'comment', '1', '--body', 'noted'],
    });
    expect(await io.create(create)).toBe(5);
    expect(fake.writes.map((op) => op.description)).toEqual(['note #1', 'create a child']);
    expect(fake.issues.get(1)?.comments.map((c) => c.body)).toEqual(['noted']);
    expect([...fake.issues.keys()]).toEqual([1, 2, 3, 4, 5]);
    expect(gh?.elapsed).toBe(120_000);
  });

  test('leaves a synchronous caller of the same fake with values, and a refusal thrown at once', () => {
    const { fake, ctx } = injected();
    expect(readTree(ctx, 1, fake).children).toHaveLength(2);
    fake.refuseForRate = (call) => call === 'view 2';
    expect(() => readTree(ctx, 1, fake)).toThrow(RateLimited);
    expect(gh?.elapsed).toBe(0);
  });

  test('wraps any synchronous tracker, with or without a timeline read', async () => {
    const { fake, ctx } = injected();
    const bare: TrackerIo = {
      view: (n) => fake.view(n),
      search: (q) => fake.search(q),
      openPullBranches: () => fake.openPullBranches(),
      write: (op) => fake.write(op),
      create: (op) => fake.create(op),
    };
    expect(waitingIo(ctx, bare).sizedAt).toBeUndefined();
    expect((await waitingIo(ctx, bare).view(1))?.number).toBe(1);
  });
});

describe('the tracker a context reads, for a caller that can wait', () => {
  test('is GitHub, waited on, when no tracker was injected', async () => {
    gh = github(TREE, (args, asks) => (named(args) === 'view 8' && asks === 1 ? PRIMARY : null));
    const { ctx } = context();
    expect((await trackerIoWaiting(ctx).view(8))?.number).toBe(8);
    expect(gh.asked.map(named)).toEqual(['view 8', 'view 8', 'comments 8']);
    expect(gh.elapsed).toBe(60_000);
  });

  test('is GitHub when the injected tracker only takes writes', async () => {
    gh = github(TREE);
    const { ctx } = context({ io: { write: () => {} } });
    expect((await trackerIoWaiting(ctx).view(8))?.number).toBe(8);
    expect(gh.asked.map(named)).toEqual(['view 8', 'comments 8']);
  });
});
