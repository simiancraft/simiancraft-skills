// A local stand-in remote for `git ls-remote` over HTTP: each first path segment answers one fault.
// Usage: bun fault-server.ts <port> <request log>
// Listens on 127.0.0.1 only: <port> answers HTTP, <port>+1 closes every connection without a word,
// <port>+2 accepts and never answers.
import { appendFileSync, writeFileSync } from 'node:fs';

const port = Number(process.argv[2]);
const logPath = process.argv[3];
writeFileSync(logPath, '');

const html = (title: string) =>
  `<html><head><title>${title}</title></head><body><h1>${title}</h1></body></html>\n`;
const ADVERT = 'application/x-git-upload-pack-advertisement';
const SERVICE = '001e# service=git-upload-pack\n';

function answer(kind: string): Response {
  switch (kind) {
    case 's401':
      return new Response('Unauthorized\n', {
        status: 401,
        headers: { 'WWW-Authenticate': 'Basic realm="probe"' },
      });
    case 's403':
      return new Response('Forbidden\n', { status: 403 });
    case 's404':
      return new Response('Not Found\n', { status: 404 });
    case 's429':
      return new Response('Too Many Requests\n', { status: 429, headers: { 'Retry-After': '60' } });
    case 's500':
      return new Response(html('500 Internal Server Error'), {
        status: 500,
        headers: { 'Content-Type': 'text/html' },
      });
    case 's503':
      return new Response(html('503 Service Unavailable'), {
        status: 503,
        headers: { 'Content-Type': 'text/html' },
      });
    case 'html':
      // A captive portal or a sign-in page: 200, and not a git answer.
      return new Response(html('Sign in'), { status: 200, headers: { 'Content-Type': 'text/html' } });
    case 'cut-header':
      // The answer stops after the service line.
      return new Response(SERVICE, { status: 200, headers: { 'Content-Type': ADVERT } });
    case 'cut-refs':
      // The answer stops inside the first ref line: the length says 0x00a0 bytes, 20 arrive.
      return new Response(`${SERVICE}000000a0abcdef0123456789`, {
        status: 200,
        headers: { 'Content-Type': ADVERT },
      });
    default:
      return new Response('no such scene\n', { status: 418 });
  }
}

Bun.serve({
  port,
  hostname: '127.0.0.1',
  fetch(request) {
    const url = new URL(request.url);
    const kind = url.pathname.split('/')[1] ?? '';
    const response = answer(kind);
    appendFileSync(
      logPath,
      `${request.method} ${url.pathname}${url.search} authorization=${request.headers.has('authorization') ? 'sent' : 'none'} -> ${response.status}\n`,
    );
    return response;
  },
});

Bun.listen({
  hostname: '127.0.0.1',
  port: port + 1,
  socket: {
    open() {},
    data(socket) {
      appendFileSync(logPath, `connection on ${port + 1}: closed without an answer\n`);
      socket.end();
    },
  },
});

Bun.listen({
  hostname: '127.0.0.1',
  port: port + 2,
  socket: {
    open() {
      appendFileSync(logPath, `connection on ${port + 2}: accepted, never answered\n`);
    },
    data() {},
  },
});

console.log(`listening on 127.0.0.1:${port}, ${port + 1}, ${port + 2}; pid ${process.pid}`);
