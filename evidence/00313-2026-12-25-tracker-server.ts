// 00313-2026-12-25-tracker-server.ts <socket path> <state file> [<request log>]
//
// A stand-in API endpoint on a Unix socket that answers the GraphQL request the real
// `gh issue view <n>` makes, from a state file holding fixture issues. The real `gh`, pointed here
// with `http_unix_socket` in a private GH_CONFIG_DIR, then prints a fixture thread in its own
// words: `--json body,comments`, the plain form, and `--comments` are all gh's output, not text
// written for a sheet. No request leaves the machine.
//
// State file: { "issues": [ { number, title, body, state, stateReason, author, labels: [name],
//   parentNumber, createdAt, comments: [ { id, databaseId, author, body, createdAt } ] } ] }
// Every request is appended to the request log as `<method> <target> issue=<n> fields=<list>`,
// where the list is the top-level fields the read asked for (`project-items` for the follow-up
// read the plain and `--comments` forms make).
import { appendFileSync, readFileSync } from 'node:fs';

const [socketPath, stateFile, logFile] = process.argv.slice(2);
type C = { id: string; databaseId: number; author: string; body: string; createdAt: string };
type I = {
  number: number;
  title: string;
  body: string;
  state: string;
  stateReason: string | null;
  author: string;
  labels: string[];
  parentNumber: number | null;
  createdAt: string;
  comments: C[];
};
const JSON_TYPE = 'application/json; charset=utf-8';
type Sock = { write(s: string): unknown; end(): unknown; data: { buffer: string } };
const send = (socket: Sock, body: string) => {
  socket.write(
    `HTTP/1.1 200 OK\r\nContent-Type: ${JSON_TYPE}\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
  );
  socket.end();
};
const url = (n: number) => `https://github.com/o/r/issues/${n}`;
const node = (i: I, all: I[]) => {
  const kids = all.filter((k) => k.parentNumber === i.number);
  const closed = i.state.toUpperCase() === 'CLOSED';
  const reason = i.stateReason ? i.stateReason.toUpperCase().replace(/ /g, '_') : null;
  const parent = all.find((p) => p.number === i.parentNumber);
  return {
    __typename: 'Issue',
    id: `I_${i.number}`,
    number: i.number,
    title: i.title,
    author: { login: i.author, id: `U_${i.author}`, name: '' },
    assignees: { nodes: [], totalCount: 0 },
    body: i.body,
    state: closed ? 'CLOSED' : 'OPEN',
    stateReason: closed ? (reason ?? 'COMPLETED') : null,
    labels: {
      nodes: i.labels.map((name) => ({ id: `LA_${name}`, name, description: '', color: 'ededed' })),
      totalCount: i.labels.length,
    },
    createdAt: i.createdAt,
    updatedAt: i.createdAt,
    closedAt: closed ? i.createdAt : null,
    closed,
    isPinned: false,
    milestone: null,
    reactionGroups: [],
    projectItems: { nodes: [], totalCount: 0 },
    projectCards: { nodes: [], totalCount: 0 },
    parent: parent
      ? { id: `I_${parent.number}`, number: parent.number, title: parent.title, url: url(parent.number), state: parent.state.toUpperCase(), repository: { nameWithOwner: 'o/r' } }
      : null,
    subIssues: {
      nodes: kids.map((k) => ({ id: `I_${k.number}`, number: k.number, title: k.title, url: url(k.number), state: k.state.toUpperCase(), repository: { nameWithOwner: 'o/r' } })),
      totalCount: kids.length,
    },
    subIssuesSummary: {
      total: kids.length,
      completed: kids.filter((k) => k.state.toUpperCase() === 'CLOSED').length,
      percentCompleted: 0,
    },
    blockedBy: { nodes: [], totalCount: 0 },
    blocking: { nodes: [], totalCount: 0 },
    comments: {
      nodes: i.comments.map((c) => ({
        id: c.id,
        databaseId: c.databaseId,
        author: { login: c.author, id: `U_${c.author}`, name: '' },
        authorAssociation: 'MEMBER',
        body: c.body,
        createdAt: c.createdAt,
        includesCreatedEdit: false,
        isMinimized: false,
        minimizedReason: '',
        reactionGroups: [],
        url: `${url(i.number)}#issuecomment-${c.databaseId}`,
        viewerDidAuthor: false,
      })),
      totalCount: i.comments.length,
      pageInfo: { hasNextPage: false, endCursor: '' },
    },
    url: url(i.number),
  };
};
function answer(socket: Sock, raw: string) {
  const head = raw.slice(0, raw.indexOf('\r\n\r\n'));
  const body = raw.slice(raw.indexOf('\r\n\r\n') + 4);
  const [method, target] = head.split('\r\n')[0].split(' ');
  let number = 0;
  let query = '';
  try {
    const parsed = JSON.parse(body) as { query?: string; variables?: { number?: number } };
    number = Number(parsed.variables?.number ?? 0);
    query = parsed.query ?? '';
  } catch {
    number = 0;
  }
  // gh's follow-up reads (the comment pages of `--comments`) decode into a struct with no
  // `hasIssuesEnabled` field, so that field is sent only to a request that names it.
  const enabled = query.includes('hasIssuesEnabled') ? { hasIssuesEnabled: true } : {};
  // What the read asked for: the top-level fields of the issue selection. `gh issue view <n>
  // --json a,b` asks for exactly a and b; the plain and `--comments` forms ask for gh's whole
  // default list and follow it with a read of the project items.
  const fields = (() => {
    if (/^\s*query IssueProjectItems\b/.test(query)) return 'project-items';
    const at = query.indexOf('...on Issue{');
    if (at < 0) return 'unrecognised';
    const names: string[] = [];
    let depth = 0;
    let word = '';
    for (const ch of query.slice(at + '...on Issue{'.length)) {
      if (ch === '{' || ch === '(') depth++;
      else if (ch === '}' || ch === ')') {
        if (depth === 0) break;
        depth--;
      } else if (depth === 0 && /[A-Za-z_]/.test(ch)) {
        word += ch;
        continue;
      }
      if (word) names.push(word);
      word = '';
    }
    if (word) names.push(word);
    return names.join(',');
  })();
  if (logFile) appendFileSync(logFile, `${method} ${target} issue=${number} fields=${fields}\n`);
  if (process.env.TRACKER_QUERIES) appendFileSync(process.env.TRACKER_QUERIES, `${query}\n=====\n`);
  // The plain and `--comments` forms follow the issue read with a read of its project items.
  if (/^\s*query IssueProjectItems\b/.test(query))
    return send(
      socket,
      JSON.stringify({
        data: {
          repository: {
            issue: {
              projectItems: {
                totalCount: 0,
                nodes: [],
                pageInfo: { hasNextPage: false, endCursor: '' },
              },
            },
          },
        },
      }),
    );
  const all = (JSON.parse(readFileSync(stateFile, 'utf8')) as { issues: I[] }).issues;
  const found = all.find((i) => i.number === number);
  if (!target.endsWith('/graphql') || !found)
    return send(
      socket,
      JSON.stringify({
        data: { repository: { ...enabled, issue: null } },
        errors: [
          {
            type: 'NOT_FOUND',
            path: ['repository', 'issue'],
            locations: [{ line: 1, column: 1 }],
            message: `Could not resolve to an issue or pull request with the number of ${number}.`,
          },
        ],
      }),
    );
  send(
    socket,
    JSON.stringify({ data: { repository: { ...enabled, issue: node(found, all) } } }),
  );
}
Bun.listen<{ buffer: string }>({
  unix: socketPath,
  socket: {
    open(socket) {
      socket.data = { buffer: '' };
    },
    data(socket, data) {
      socket.data.buffer += data.toString();
      const raw = socket.data.buffer;
      const split = raw.indexOf('\r\n\r\n');
      if (split < 0) return;
      const length = Number(/content-length:\s*(\d+)/i.exec(raw.slice(0, split))?.[1] ?? '0');
      if (Buffer.byteLength(raw.slice(split + 4)) < length) return;
      socket.data.buffer = '';
      answer(socket as unknown as Sock, raw);
    },
  },
});
console.log('listening');
