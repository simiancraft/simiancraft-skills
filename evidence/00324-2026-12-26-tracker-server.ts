// tracker-server.ts <socket path> <table file> <refusal file> <request log>
//
// A stand-in API endpoint on a Unix socket that holds a small table of issues and answers every
// request the production tracker's `gh` commands make of it, so the real `gh` (pointed here with
// `http_unix_socket` in a private GH_CONFIG_DIR) reads, comments, and creates against it. No
// request leaves the machine.
//
// The table file is JSON: { issues: [{ number, state?, stateReason?, labels?, parent?,
// subIssues?, blockedBy?, comments?: [{ id, author, body }], sizedAt?, resizedAt? }],
// pulls: [branch names] }. `sizedAt` is when a `size: 2` label was applied and `resizedAt` when a
// later `size: 3` was; the timeline is served a page an event.
// It is read on every request. A comment listing is served ONE comment a page, with a
// `Link: rel="next"` header, so a thread of two comments is two pages for `gh api --paginate`.
//
// Each request has a name:
//   view-<n>             the GraphQL query of `gh issue view <n> --json ...`
//   lookup-<n>           the GraphQL query `gh issue comment <n>` makes to find the issue
//   comments-<n>-p<p>    GET /repos/<owner>/<repo>/issues/<n>/comments, page <p>
//   timeline-<n>-p<p>    GET /repos/<owner>/<repo>/issues/<n>/timeline, page <p>
//   blockers             the GraphQL query of `gh api graphql` for blocker state reasons (logged
//                        with the number of issues it asks about)
//   pulls                the GraphQL query of `gh pr list`
//   search               the GraphQL query of `gh issue list --search`
//   search-types         the question `gh issue list --search` asks first: which search types
//                        exist (gh keeps the answer for a day, so it is asked once a run)
//   comment              the addComment mutation
//   repo                 the repository query `gh issue create` makes first
//   create               the createIssue mutation
//   other                anything else (answered 404, with the start of its text logged)
//
// The refusal file holds lines `<name> <times> <kind>`: the first <times> requests of that name
// are answered with <kind>, counted from the moment the file's text last changed:
//   secondary   403, GitHub's secondary rate limit message, as JSON
//   primary     403, GitHub's primary rate limit message, as JSON
//   quickly     200 with an `errors` entry: was submitted too quickly
//   502         502 with a small JSON body (not a refusal for rate)
// A view or a lookup of a number the table does not hold is answered with the NOT_FOUND error
// GitHub sends for a number that is no issue.
// The message texts are GitHub's documented wording, typed in here; they were not captured from a
// live refusal. What the server adds is how the real `gh` frames them.
// Every request is appended to the request log as `<name> <answer>`; a created issue is numbered
// 42, 43, ... and an accepted comment or create is also logged as `TAKEN <name> ...`.
import { appendFileSync, readFileSync } from 'node:fs';

const [socketPath, tableFile, refusalFile, requestLog] = process.argv.slice(2);
const SECONDARY =
  'You have exceeded a secondary rate limit. Please wait a few minutes before you try again. If you reach out to GitHub Support for help, please include the request ID 0000:000000:0000000:0000000:00000000.';
const PRIMARY = 'API rate limit exceeded for user ID 1.';
const DOCS = 'https://docs.github.com/rest/overview/rate-limits-for-the-rest-api';
const STATUS: Record<string, string> = {
  '200': 'OK',
  '403': 'Forbidden',
  '404': 'Not Found',
  '502': 'Bad Gateway',
};
const NOW = '2026-09-03T12:00:00Z';

type Comment = { id: number; author: string; body: string };
type Row = {
  number: number;
  state?: string;
  stateReason?: string | null;
  labels?: string[];
  parent?: number;
  subIssues?: number[];
  blockedBy?: number[];
  comments?: Comment[];
  sizedAt?: string;
  resizedAt?: string;
};
type Socket = { write(s: string): unknown; end(): unknown };

const send = (socket: Socket, status: string, body: unknown, headers = '') => {
  const text = JSON.stringify(body);
  socket.write(
    `HTTP/1.1 ${status} ${STATUS[status]}\r\nContent-Type: application/json; charset=utf-8\r\n${headers}Content-Length: ${Buffer.byteLength(text)}\r\nConnection: close\r\n\r\n${text}`,
  );
  socket.end();
};

let lastRefusals = '';
let counts = new Map<string, number>();
let created = 41;
const pending = new Map<unknown, string>();

/** The kind this request of `name` is refused with, or null when it is answered. */
function refusal(name: string): string | null {
  const text = readFileSync(refusalFile, 'utf8').trim();
  if (text !== lastRefusals) {
    lastRefusals = text;
    counts = new Map();
  }
  const asked = (counts.get(name) ?? 0) + 1;
  counts.set(name, asked);
  for (const line of text.split('\n')) {
    const [target, times, kind] = line.trim().split(/\s+/);
    if (target === name && asked <= Number(times)) return kind;
  }
  return null;
}

function refuse(socket: Socket, kind: string, mutation: string | null) {
  if (kind === 'secondary')
    return send(
      socket,
      '403',
      { message: SECONDARY, documentation_url: `${DOCS}#about-secondary-rate-limits` },
      'Retry-After: 60\r\n',
    );
  if (kind === 'primary')
    return send(
      socket,
      '403',
      { message: PRIMARY, documentation_url: DOCS },
      'X-RateLimit-Remaining: 0\r\n',
    );
  if (kind === 'quickly')
    return send(socket, '200', {
      data: mutation ? { [mutation]: null } : null,
      errors: [
        {
          type: 'UNPROCESSABLE',
          path: mutation ? [mutation] : [],
          locations: [{ line: 1, column: 1 }],
          message: 'was submitted too quickly',
        },
      ],
    });
  return send(socket, '502', { message: 'Server Error' });
}

const url = (n: number) => `https://github.com/o/r/issues/${n}`;
function issueNode(row: Row, table: Map<number, Row>) {
  const subs = row.subIssues ?? [];
  const blockers = row.blockedBy ?? [];
  const comments = row.comments ?? [];
  return {
    __typename: 'Issue',
    id: `I_${row.number}`,
    number: row.number,
    title: `issue ${row.number}`,
    author: { login: 'person', id: 'U_1', name: '' },
    assignees: { nodes: [], totalCount: 0 },
    body: `body of ${row.number}`,
    state: row.state ?? 'OPEN',
    stateReason: row.stateReason ?? null,
    labels: {
      nodes: (row.labels ?? []).map((name) => ({ id: `L_${name}`, name, description: '', color: 'ededed' })),
      totalCount: (row.labels ?? []).length,
    },
    createdAt: NOW,
    closedAt: null,
    parent: row.parent === undefined ? null : { id: `I_${row.parent}`, number: row.parent, title: `issue ${row.parent}`, url: url(row.parent) },
    subIssues: {
      nodes: subs.map((number) => ({ id: `I_${number}`, number, title: `issue ${number}`, url: url(number) })),
      totalCount: subs.length,
    },
    subIssuesSummary: { total: subs.length, completed: 0, percentCompleted: 0 },
    // As GitHub answers a blocker here: its state, and no reason.
    blockedBy: {
      nodes: blockers.map((number) => ({
        id: `I_${number}`,
        number,
        title: `issue ${number}`,
        state: table.get(number)?.state ?? 'OPEN',
        url: url(number),
      })),
      totalCount: blockers.length,
    },
    comments: {
      nodes: comments.map((c) => ({
        id: `IC_${c.id}`,
        author: { login: c.author },
        authorAssociation: 'NONE',
        body: c.body,
        createdAt: NOW,
        url: `${url(row.number)}#issuecomment-${c.id}`,
      })),
      totalCount: comments.length,
      pageInfo: { hasNextPage: false, endCursor: '' },
    },
    url: url(row.number),
  };
}

function answer(socket: Socket, raw: string) {
  const split = raw.indexOf('\r\n\r\n');
  const body = raw.slice(split + 4);
  const [method, target] = raw.slice(0, split).split('\r\n')[0].split(' ');
  const data = JSON.parse(readFileSync(tableFile, 'utf8')) as { issues: Row[]; pulls: string[] };
  const table = new Map(data.issues.map((row) => [row.number, row]));
  const log = (name: string, said: string) => appendFileSync(requestLog, `${name} ${said}\n`);

  const thread = /\/repos\/o\/r\/issues\/(\d+)\/(comments|timeline)(?:\?(.*))?$/.exec(target);
  if (method === 'GET' && thread) {
    const page = Number(/(?:^|&)page=(\d+)/.exec(thread[3] ?? '')?.[1] ?? '1');
    const name = `${thread[2]}-${thread[1]}-p${page}`;
    const kind = refusal(name);
    if (kind) {
      log(name, `refused:${kind}`);
      return refuse(socket, kind, null);
    }
    const row = table.get(Number(thread[1]));
    const pages: unknown[][] =
      thread[2] === 'timeline'
        ? [
            [{ event: 'labeled', label: { name: 'bug' }, created_at: '2026-09-01T00:00:00Z' }],
            row?.sizedAt ? [{ event: 'labeled', label: { name: 'size: 2' }, created_at: row.sizedAt }] : [],
            ...(row?.resizedAt ? [[{ event: 'labeled', label: { name: 'size: 3' }, created_at: row.resizedAt }]] : []),
          ]
        : (row?.comments ?? []).map((c) => [
            { id: c.id, node_id: `IC_${c.id}`, user: { login: c.author }, body: c.body },
          ]);
    const more = page < pages.length;
    const base = target.replace(/[?&]page=\d+/, '');
    const next = more
      ? `Link: <https://api.github.com${base}${base.includes('?') ? '&' : '?'}page=${page + 1}>; rel="next"\r\n`
      : '';
    log(name, `ok:${(pages[page - 1] ?? []).length}-item${more ? ':more' : ''}`);
    return send(socket, '200', pages[page - 1] ?? [], next);
  }

  if (method === 'POST' && target.endsWith('/graphql')) {
    const parsed = JSON.parse(body) as { query?: string; variables?: Record<string, unknown> };
    const query = parsed.query ?? '';
    const variables = parsed.variables ?? {};
    const number = Number(variables.number ?? variables.issue_number ?? 0);
    let name = 'other';
    let mutation: string | null = null;
    if (/\bmutation\b/.test(query) && /addComment/.test(query)) {
      name = 'comment';
      mutation = 'addComment';
    } else if (/\bmutation\b/.test(query) && /createIssue/.test(query)) {
      name = 'create';
      mutation = 'createIssue';
    } else if (/SearchType_enumValues/.test(query)) name = 'search-types';
    else if (/\bi\d+: issue\(number:/.test(query)) name = 'blockers';
    else if (/pullRequests\(/.test(query)) name = 'pulls';
    else if (/\bsearch\(/.test(query)) name = 'search';
    else if (number > 0) name = `${/subIssues|title/.test(query) ? 'view' : 'lookup'}-${number}`;
    else if (/repository\(/.test(query)) name = 'repo';

    const kind = refusal(name);
    if (kind) {
      log(name, `refused:${kind}`);
      return refuse(socket, kind, mutation);
    }
    if (name === 'comment') {
      log(name, 'ok');
      log('TAKEN', `comment ${JSON.stringify((variables.input as { body?: string })?.body ?? '')}`);
      return send(socket, '200', {
        data: { addComment: { commentEdge: { node: { url: `${url(7)}#issuecomment-99` } } } },
      });
    }
    if (name === 'create') {
      created += 1;
      log(name, 'ok');
      log('TAKEN', `create ${JSON.stringify((variables.input as { title?: string })?.title ?? '')} as ${created}`);
      return send(socket, '200', {
        data: { createIssue: { issue: { id: `I_${created}`, url: url(created) } } },
      });
    }
    if (name === 'search-types') {
      log(name, 'ok');
      return send(socket, '200', {
        data: {
          SearchType: {
            enumValues: ['ISSUE', 'ISSUE_ADVANCED', 'REPOSITORY', 'USER', 'DISCUSSION'].map(
              (value) => ({ name: value }),
            ),
          },
        },
      });
    }
    if (name === 'blockers') {
      const repository: Record<string, unknown> = {};
      for (const [, n] of query.matchAll(/issue\(number: (\d+)\)/g)) {
        const row = table.get(Number(n));
        repository[`i${n}`] = row
          ? { number: row.number, state: row.state ?? 'OPEN', stateReason: row.stateReason ?? null }
          : null;
      }
      log(name, `ok:${Object.keys(repository).length}`);
      return send(socket, '200', { data: { repository } });
    }
    if (name === 'pulls') {
      log(name, 'ok');
      return send(socket, '200', {
        data: {
          repository: {
            pullRequests: {
              totalCount: data.pulls.length,
              nodes: data.pulls.map((headRefName) => ({ headRefName })),
              pageInfo: { hasNextPage: false, endCursor: '' },
            },
          },
        },
      });
    }
    if (name === 'search') {
      log(name, 'ok');
      return send(socket, '200', {
        data: {
          repository: { hasIssuesEnabled: true },
          search: {
            issueCount: data.issues.length,
            nodes: data.issues.map((row) => issueNode(row, table)),
            pageInfo: { hasNextPage: false, endCursor: '' },
          },
        },
      });
    }
    if (name === 'repo') {
      log(name, 'ok');
      return send(socket, '200', {
        data: {
          repository: {
            id: 'R_1',
            name: 'r',
            owner: { login: 'o' },
            hasIssuesEnabled: true,
            description: '',
            hasWikiEnabled: false,
            viewerPermission: 'WRITE',
            defaultBranchRef: { name: 'main' },
            parent: null,
            mergeCommitAllowed: true,
            rebaseMergeAllowed: true,
            squashMergeAllowed: true,
          },
        },
      });
    }
    if (name.startsWith('view-') || name.startsWith('lookup-')) {
      const row = table.get(number);
      if (!row) {
        log(name, 'not-found');
        return send(socket, '200', {
          data: { repository: { hasIssuesEnabled: true, issue: null } },
          errors: [
            {
              type: 'NOT_FOUND',
              path: ['repository', 'issue'],
              locations: [{ line: 1, column: 1 }],
              message: `Could not resolve to an issue or pull request with the number of ${number}.`,
            },
          ],
        });
      }
      log(name, 'ok');
      return send(socket, '200', {
        data: { repository: { hasIssuesEnabled: true, issue: issueNode(row, table) } },
      });
    }
    log('other', `404 POST graphql ${query.replace(/\s+/g, ' ').slice(0, 160)}`);
    return send(socket, '404', { message: 'Not Found' });
  }
  log('other', `404 ${method} ${target}`);
  send(socket, '404', { message: 'Not Found' });
}

Bun.listen({
  unix: socketPath,
  socket: {
    data(socket, chunk) {
      // Buffer until the whole request (headers and Content-Length bytes of body) has arrived.
      const soFar = (pending.get(socket) ?? '') + chunk.toString();
      const headEnd = soFar.indexOf('\r\n\r\n');
      if (headEnd < 0) {
        pending.set(socket, soFar);
        return;
      }
      const length = Number(/content-length: (\d+)/i.exec(soFar.slice(0, headEnd))?.[1] ?? 0);
      if (Buffer.byteLength(soFar.slice(headEnd + 4)) < length) {
        pending.set(socket, soFar);
        return;
      }
      pending.delete(socket);
      try {
        answer(socket as unknown as Socket, soFar);
      } catch (error) {
        appendFileSync(requestLog, `other server-error ${(error as Error).message}\n`);
        send(socket as unknown as Socket, '502', { message: 'stand-in server error' });
      }
    },
  },
});
console.log('listening');
