// gh-rate-server.ts <socket path> <mode file> <request log>
//
// A stand-in API endpoint on a Unix socket, for reading what the real `gh` prints when the server
// refuses a request for rate. `gh` is pointed at it with `http_unix_socket` in a private
// GH_CONFIG_DIR, so no request leaves the machine.
//
// The mode file holds words separated by spaces, read on every request. Request N of a mode (the
// count starts again whenever the file's text changes) is answered by word N, and by the last
// word once the words run out. When the first word starts with `comment-`, a GraphQL query (the
// issue lookup `gh issue comment` makes before it writes) is answered as found, logged as
// `lookup`, and not counted, so the words answer the mutation alone.
//   secondary, comment-secondary   403 with GitHub's secondary rate limit message, as JSON
//   primary                        403 with GitHub's primary rate limit message, as JSON
//   primary-429                    429 with the same message
//   comment-quick                  200 with an `errors` entry: was submitted too quickly (addComment)
//   graphql-primary                200 with an `errors` entry of type RATE_LIMITED
//   notfound                       200 with a NOT_FOUND `errors` entry for repository.issue
//   ok, comment-ok                 200: `[{"name":"bug"}]` for REST, `{"labels":...}` data for a
//                                  query, a created comment for a mutation
// Every request is appended to the request log as `<word> <method> <path> <query|mutation|->`.
// The message texts are GitHub's documented wording, typed in here; they were not captured from a
// live refusal. What the server adds is how the real `gh` frames them on stderr.
import { appendFileSync } from 'node:fs';

const [socketPath, modeFile, requestLog] = process.argv.slice(2);
const SECONDARY =
  'You have exceeded a secondary rate limit. Please wait a few minutes before you try again. If you reach out to GitHub Support for help, please include the request ID 0000:000000:0000000:0000000:00000000.';
const PRIMARY = 'API rate limit exceeded for user ID 1.';
const DOCS = 'https://docs.github.com/rest/overview/rate-limits-for-the-rest-api';
const STATUS: Record<string, string> = {
  '200': 'OK',
  '403': 'Forbidden',
  '429': 'Too Many Requests',
};
type Socket = { write(s: string): unknown; end(): unknown };
const send = (socket: Socket, status: string, body: unknown, headers = '') => {
  const text = JSON.stringify(body);
  socket.write(
    `HTTP/1.1 ${status} ${STATUS[status]}\r\nContent-Type: application/json; charset=utf-8\r\n${headers}Content-Length: ${Buffer.byteLength(text)}\r\nConnection: close\r\n\r\n${text}`,
  );
  socket.end();
};

let lastMode = '';
let count = 0;
const pending = new Map<unknown, string>();

Bun.listen({
  unix: socketPath,
  socket: {
    async data(socket, data) {
      // Buffer until the whole request (headers and Content-Length bytes of body) has arrived.
      const soFar = (pending.get(socket) ?? '') + data.toString();
      const headEnd = soFar.indexOf('\r\n\r\n');
      if (headEnd < 0) {
        pending.set(socket, soFar);
        return;
      }
      const length = Number(/content-length: (\d+)/i.exec(soFar.slice(0, headEnd))?.[1] ?? 0);
      const body = soFar.slice(headEnd + 4);
      if (Buffer.byteLength(body) < length) {
        pending.set(socket, soFar);
        return;
      }
      pending.delete(socket);

      const [method, target] = soFar.split('\r\n')[0].split(' ');
      const modeText = (await Bun.file(modeFile).text()).trim();
      if (modeText !== lastMode) {
        lastMode = modeText;
        count = 0;
      }
      const words = modeText.split(/\s+/);
      const graphql = target.endsWith('/graphql');
      const kind = graphql ? (/\bmutation\b/.test(body) ? 'mutation' : 'query') : '-';

      if (kind === 'query' && words[0].startsWith('comment-')) {
        appendFileSync(requestLog, `lookup ${method} ${target} query\n`);
        return send(socket, '200', {
          data: {
            repository: {
              hasIssuesEnabled: true,
              issue: { __typename: 'Issue', id: 'I_7', url: 'https://github.com/o/r/issues/7' },
            },
          },
        });
      }

      const word = words[Math.min(count, words.length - 1)];
      count += 1;
      appendFileSync(requestLog, `${word} ${method} ${target} ${kind}\n`);
      switch (word) {
        case 'secondary':
        case 'comment-secondary':
          return send(
            socket,
            '403',
            { message: SECONDARY, documentation_url: `${DOCS}#about-secondary-rate-limits` },
            'Retry-After: 60\r\n',
          );
        case 'primary':
          return send(
            socket,
            '403',
            { message: PRIMARY, documentation_url: DOCS },
            'X-RateLimit-Remaining: 0\r\n',
          );
        case 'primary-429':
          return send(
            socket,
            '429',
            { message: PRIMARY, documentation_url: DOCS },
            'X-RateLimit-Remaining: 0\r\n',
          );
        case 'comment-quick':
          return send(socket, '200', {
            data: { addComment: null },
            errors: [
              {
                type: 'UNPROCESSABLE',
                path: ['addComment'],
                locations: [{ line: 1, column: 1 }],
                message: 'was submitted too quickly',
              },
            ],
          });
        case 'graphql-primary':
          return send(socket, '200', { errors: [{ type: 'RATE_LIMITED', message: PRIMARY }] });
        case 'notfound':
          return send(socket, '200', {
            data: { repository: { hasIssuesEnabled: true, issue: null } },
            errors: [
              {
                type: 'NOT_FOUND',
                path: ['repository', 'issue'],
                locations: [{ line: 1, column: 1 }],
                message: 'Could not resolve to an issue or pull request with the number of 7.',
              },
            ],
          });
        default:
          if (kind === 'mutation')
            return send(socket, '200', {
              data: {
                addComment: {
                  commentEdge: {
                    node: { url: 'https://github.com/o/r/issues/7#issuecomment-1' },
                  },
                },
              },
            });
          if (kind === 'query')
            return send(socket, '200', {
              data: {
                repository: {
                  hasIssuesEnabled: true,
                  issue: {
                    __typename: 'Issue',
                    labels: { nodes: [{ name: 'bug' }], totalCount: 1 },
                  },
                },
              },
            });
          return send(socket, '200', [{ name: 'bug' }]);
      }
    },
  },
});
console.log('listening');
