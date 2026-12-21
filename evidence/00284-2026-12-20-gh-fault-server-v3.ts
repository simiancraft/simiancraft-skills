// gh-fault-server-v3.ts <socket path> <mode file>
//
// A stand-in API endpoint on a Unix socket, for reading what the real `gh` prints when the server
// answers badly. `gh` is pointed at it with `http_unix_socket` in a private GH_CONFIG_DIR, so no
// request leaves the machine. The mode file holds one word, read on every connection:
//   500 | 502 | 503 | 504 | 404 | 403 | 422 | 401   answer with that status and a small JSON body
//   422plain                                         a 422 whose error text quotes nothing
//   html502 | html503                                that status with an HTML body, as a gateway sends
//   close                                            close the connection without answering
// v3 adds 200 answers for the check-suites read, in the shape GitHub gives a page
// (`total_count`, `check_suites[]` with `status`, `app.slug`, `latest_check_runs_count`):
//   ok1            one page: one completed suite
//   open1          one page: a completed suite and a queued suite of app `slow-ci` with one run
//   nullapp        one page: a completed suite and a queued suite whose `app` is null, with one run
//   twopages       two pages (a `Link: rel="next"` header on the first): a completed suite on page
//                  one, a queued suite of app `page-two-ci` with one run on page two
//   twopagesdone   two pages, a completed suite on each
//   page2html503   page one as in twopages; page two is a 503 with an HTML body
// Every other answer is the second version's, unchanged.
const [socketPath, modeFile] = process.argv.slice(2);
const TEXT: Record<string, string> = {
  '500': 'Internal Server Error',
  '502': 'Bad Gateway',
  '503': 'Service Unavailable',
  '504': 'Gateway Timeout',
  '404': 'Not Found',
  '403': 'Forbidden',
  '422': 'Unprocessable Entity',
  '401': 'Unauthorized',
};
const BODY: Record<string, string> = {
  '500': '{"message":"Server Error"}',
  '502': '{"message":"Server Error"}',
  '503': '{"message":"Service unavailable"}',
  '504': '{"message":"We couldn\'t respond to your request in time. Sorry about that."}',
  '404': '{"message":"Not Found","status":"404"}',
  '403': '{"message":"Resource not accessible by integration","status":"403"}',
  '422': '{"message":"Validation Failed","errors":[{"resource":"PullRequest","code":"custom","message":"error connecting to api.github.com: connection refused, HTTP 502"}],"status":"422"}',
  '401': '{"message":"Bad credentials","status":"401"}',
};
const suite = (id: number, status: string, slug: string | null, runs: number) => ({
  id,
  node_id: `CS_${id}`,
  head_branch: 'a-branch',
  head_sha: '1111111111111111111111111111111111111111',
  status,
  conclusion: status === 'completed' ? 'success' : null,
  app: slug === null ? null : { id: 1, slug, name: slug },
  latest_check_runs_count: runs,
});
const DONE = suite(1, 'completed', 'github-actions', 1);
const page = (total: number, suites: unknown[]) => JSON.stringify({ total_count: total, check_suites: suites });
const send = (socket: { write(s: string): unknown; end(): unknown }, status: string, type: string, body: string, link = '') => {
  socket.write(
    `HTTP/1.1 ${status} ${TEXT[status] ?? 'OK'}\r\nContent-Type: ${type}\r\n${link}Content-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
  );
  socket.end();
};
const JSON_TYPE = 'application/json; charset=utf-8';
const htmlBody = (status: string) =>
  `<html><head><title>${status} ${TEXT[status]}</title></head><body><center><h1>${status} ${TEXT[status]}</h1></center></body></html>`;
Bun.listen({
  unix: socketPath,
  socket: {
    async data(socket, data) {
      const mode = (await Bun.file(modeFile).text()).trim();
      const target = data.toString().split('\r\n')[0].split(' ')[1] ?? '';
      const second = /[?&]page=2\b/.test(target);
      const next = `Link: <https://api.github.com${target}${target.includes('?') ? '&' : '?'}page=2>; rel="next"\r\n`;
      if (mode === 'close') {
        socket.end();
        return;
      }
      if (mode === 'ok1') return send(socket, '200', JSON_TYPE, page(1, [DONE]));
      if (mode === 'open1') return send(socket, '200', JSON_TYPE, page(2, [DONE, suite(2, 'queued', 'slow-ci', 1)]));
      if (mode === 'nullapp') return send(socket, '200', JSON_TYPE, page(2, [DONE, suite(2, 'queued', null, 1)]));
      if (mode === 'twopages' || mode === 'twopagesdone' || mode === 'page2html503') {
        if (!second) return send(socket, '200', JSON_TYPE, page(2, [DONE]), next);
        if (mode === 'page2html503') return send(socket, '503', 'text/html', htmlBody('503'));
        return send(
          socket,
          '200',
          JSON_TYPE,
          page(2, [mode === 'twopages' ? suite(2, 'queued', 'page-two-ci', 1) : suite(2, 'completed', 'page-two-ci', 1)]),
        );
      }
      const html = mode.startsWith('html');
      const status = html ? mode.slice(4) : mode === '422plain' ? '422' : mode;
      const body = html
        ? htmlBody(status)
        : mode === '422plain'
          ? '{"message":"Validation Failed","errors":[{"resource":"PullRequest","code":"custom","message":"No commits between main and main"}],"status":"422"}'
          : BODY[status];
      send(socket, status, html ? 'text/html' : JSON_TYPE, body);
    },
  },
});
console.log('listening');
