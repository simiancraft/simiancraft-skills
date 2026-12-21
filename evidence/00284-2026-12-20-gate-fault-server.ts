// gate-fault-server.ts <socket path> <mode file>
//
// A stand-in API endpoint on a Unix socket, for the three reads the live gate's production tracker
// makes of one issue, so the real `gh` (pointed here with `http_unix_socket` in a private
// GH_CONFIG_DIR) prints its own text for each answer. No request leaves the machine.
//
// The mode file holds words of the form `<read>=<answer>`, read on every request:
//   issue=...      the GraphQL request `gh issue view <n> --json ...` makes
//   comments=...   GET /repos/<owner>/<repo>/issues/<n>/comments
//   blockers=...   the GraphQL request of `gh api graphql` (the blocker state reasons)
// A read with no word is answered `ok`. The answers:
//   ok                                   200: an open issue with no label, no parent, no child, no
//                                        blocker, and no comment; an empty page of comments
//   blocked                              (issue only) 200: as ok, blocked by the open issue #2
//   blockeddone                          (issue only) 200: as ok, blocked by #2, and #2 itself is
//                                        answered as closed and completed
//   missing                              (issue only) 200 with the GraphQL NOT_FOUND error GitHub
//                                        sends for a number that is no issue
//   500 | 502 | 503 | 504 | 403 | 401 | 404   that status with a small JSON body
//   html502 | html503                    that status with an HTML body, as a gateway sends
//   notfound502                          502 whose JSON message is `upstream not found` (a message
//                                        written for this probe, not one seen from GitHub)
//   close                                close the connection without answering
// Every request is written to stdout as `<method> <target> -> <read>=<answer>`.
const [socketPath, modeFile] = process.argv.slice(2);
const TEXT: Record<string, string> = {
  '200': 'OK',
  '500': 'Internal Server Error',
  '502': 'Bad Gateway',
  '503': 'Service Unavailable',
  '504': 'Gateway Timeout',
  '404': 'Not Found',
  '403': 'Forbidden',
  '401': 'Unauthorized',
};
const BODY: Record<string, string> = {
  '500': '{"message":"Server Error"}',
  '502': '{"message":"Server Error"}',
  '503': '{"message":"Service unavailable"}',
  '504': '{"message":"We couldn\'t respond to your request in time. Sorry about that."}',
  '404': '{"message":"Not Found","status":"404"}',
  '403': '{"message":"Resource not accessible by integration","status":"403"}',
  '401': '{"message":"Bad credentials","status":"401"}',
};
const JSON_TYPE = 'application/json; charset=utf-8';
const htmlBody = (status: string) =>
  `<html><head><title>${status} ${TEXT[status]}</title></head><body><center><h1>${status} ${TEXT[status]}</h1></center></body></html>`;
type Sock = { write(s: string): unknown; end(): unknown; data: { buffer: string } };
const send = (socket: Sock, status: string, type: string, body: string) => {
  socket.write(
    `HTTP/1.1 ${status} ${TEXT[status] ?? 'OK'}\r\nContent-Type: ${type}\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
  );
  socket.end();
};
const issueNode = (number: number, blocked: boolean, done = false, mode = '') => ({
  __typename: 'Issue',
  id: `I_${number}`,
  number,
  title: 'an approved landing',
  author: { login: 'a-reporter', id: 'U_1', name: '' },
  assignees: { nodes: [], totalCount: 0 },
  body: 'The body of the issue.',
  state: done ? 'CLOSED' : 'OPEN',
  stateReason: done ? 'COMPLETED' : null,
  labels: { nodes: [], totalCount: 0 },
  createdAt: '2026-12-01T00:00:00Z',
  closedAt: done ? '2026-12-02T00:00:00Z' : null,
  parent: null,
  subIssues: { nodes: [], totalCount: 0 },
  subIssuesSummary: { total: 0, completed: 0, percentCompleted: 0 },
  blockedBy: blocked
    ? {
        nodes: [
          {
            number: 2,
            title: 'the blocker',
            state: mode === 'blockeddone' ? 'CLOSED' : 'OPEN',
            url: 'https://github.com/example-owner/example-repo/issues/2',
          },
        ],
        totalCount: 1,
      }
    : { nodes: [], totalCount: 0 },
  comments: { nodes: [], totalCount: 0, pageInfo: { hasNextPage: false, endCursor: '' } },
  url: `https://github.com/example-owner/example-repo/issues/${number}`,
});
function answer(socket: Sock, raw: string) {
  const head = raw.slice(0, raw.indexOf('\r\n\r\n'));
  const body = raw.slice(raw.indexOf('\r\n\r\n') + 4);
  const [method, target] = head.split('\r\n')[0].split(' ');
  const modes = Object.fromEntries(
    require('node:fs')
      .readFileSync(modeFile, 'utf8')
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((word: string) => word.split('=')),
  ) as Record<string, string>;
  let read = 'other';
  let number = 0;
  if (/\/issues\/\d+\/comments/.test(target)) read = 'comments';
  else if (target.endsWith('/graphql')) {
    let variables: { number?: number } = {};
    let query = '';
    try {
      const parsed = JSON.parse(body) as { query?: string; variables?: { number?: number } };
      variables = parsed.variables ?? {};
      query = parsed.query ?? '';
    } catch {
      // a body that is not JSON is answered as the issue read
    }
    read = /\bi\d+: issue\(number:/.test(query) ? 'blockers' : 'issue';
    number = Number(variables.number ?? 0);
  }
  const mode = modes[read] ?? 'ok';
  console.log(`${method} ${target} -> ${read}=${mode}`);
  if (mode === 'close') {
    socket.end();
    return;
  }
  if (mode === 'ok' || mode === 'blocked' || mode === 'blockeddone') {
    if (read === 'comments') return send(socket, '200', JSON_TYPE, '[]');
    if (read === 'blockers')
      return send(
        socket,
        '200',
        JSON_TYPE,
        JSON.stringify({
          data: {
            repository: {
              i2:
                modes.issue === 'blockeddone'
                  ? { number: 2, state: 'CLOSED', stateReason: 'COMPLETED' }
                  : { number: 2, state: 'OPEN', stateReason: null },
            },
          },
        }),
      );
    return send(
      socket,
      '200',
      JSON_TYPE,
      JSON.stringify({
        data: {
          repository: {
            hasIssuesEnabled: true,
            issue:
              mode === 'blockeddone' && number === 2
                ? issueNode(2, false, true)
                : issueNode(number, mode !== 'ok', false, mode),
          },
        },
      }),
    );
  }
  if (mode === 'missing')
    return send(
      socket,
      '200',
      JSON_TYPE,
      JSON.stringify({
        data: { repository: { hasIssuesEnabled: true, issue: null } },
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
  if (mode === 'notfound502') return send(socket, '502', JSON_TYPE, '{"message":"upstream not found"}');
  const html = mode.startsWith('html');
  const status = html ? mode.slice(4) : mode;
  send(socket, status, html ? 'text/html' : JSON_TYPE, html ? htmlBody(status) : (BODY[status] ?? '{}'));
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
