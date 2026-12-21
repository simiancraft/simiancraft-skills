// gh-fault-server.ts <socket path> <mode file>
//
// A stand-in API endpoint on a Unix socket, for reading what the real `gh` prints when the server
// answers badly. `gh` is pointed at it with `http_unix_socket` in a private GH_CONFIG_DIR, so no
// request leaves the machine. The mode file holds one word, read on every connection:
//   500 | 502 | 503 | 504 | 404 | 422 | 401   answer with that status and a small body
//   422plain                                   a 422 whose error text quotes nothing
//   html502                                    a 502 with an HTML body, as a gateway sends
//   close                                      close the connection without answering
const [socketPath, modeFile] = process.argv.slice(2);
const TEXT: Record<string, string> = {
  '500': 'Internal Server Error',
  '502': 'Bad Gateway',
  '503': 'Service Unavailable',
  '504': 'Gateway Timeout',
  '404': 'Not Found',
  '422': 'Unprocessable Entity',
  '401': 'Unauthorized',
};
const BODY: Record<string, string> = {
  '500': '{"message":"Server Error"}',
  '502': '{"message":"Server Error"}',
  '503': '{"message":"Service unavailable"}',
  '504': '{"message":"We couldn\'t respond to your request in time. Sorry about that."}',
  '404': '{"message":"Not Found","status":"404"}',
  '422': '{"message":"Validation Failed","errors":[{"resource":"PullRequest","code":"custom","message":"error connecting to api.github.com: connection refused, HTTP 502"}],"status":"422"}',
  '401': '{"message":"Bad credentials","status":"401"}',
};
Bun.listen({
  unix: socketPath,
  socket: {
    async data(socket) {
      const mode = (await Bun.file(modeFile).text()).trim();
      if (mode === 'close') {
        socket.end();
        return;
      }
      const html = mode === 'html502';
      const status = html ? '502' : mode === '422plain' ? '422' : mode;
      const body = html
        ? '<html><head><title>502 Bad Gateway</title></head><body><center><h1>502 Bad Gateway</h1></center></body></html>'
        : mode === '422plain'
          ? '{"message":"Validation Failed","errors":[{"resource":"PullRequest","code":"custom","message":"No commits between main and main"}],"status":"422"}'
          : BODY[status];
      socket.write(
        `HTTP/1.1 ${status} ${TEXT[status]}\r\nContent-Type: ${html ? 'text/html' : 'application/json; charset=utf-8'}\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
      );
      socket.end();
    },
  },
});
console.log('listening');
