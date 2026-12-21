// The port probe of flows.md, cut from the file at the checkout's head and run as written over
// three kinds of port: one that accepts (the flow site), one that refuses (the site's down port),
// and one that does neither. The third is a listener that never accepts and whose queue is full,
// so the kernel drops a new connection request without answering it; the probe's 300 ms timer is
// then the only thing that can end it. Start it from the root of a checkout: node probe-timeout.mjs
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import net from 'node:net';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const flows = readFileSync(resolve('skills/playwright-harness/references/flows.md'), 'utf8');
const block = /```js\nimport net from 'node:net';\n(const probe = [\s\S]*?\n\}\);)\n/.exec(flows)?.[1];
if (!block) throw new Error('the probe was not found in flows.md');
console.log('the probe, as flows.md has it:');
console.log(block.replace(/^/gm, '    '));
const probe = new Function('net', `${block}\nreturn probe;`)(net);

const { startFlowSite } = await import(pathToFileURL(resolve('skills/playwright-harness/smoke/flow-site.mjs')).href);
const site = await startFlowSite();

// A listener with a queue of one that never accepts; two idle connections fill the queue.
const silent = spawn('python3', ['-I', '-c', `
import socket, sys, time
s = socket.socket(); s.bind(('127.0.0.1', 0)); s.listen(0)
port = s.getsockname()[1]
held = []
for _ in range(2):
    c = socket.socket(); c.setblocking(False)
    try: c.connect(('127.0.0.1', port))
    except BlockingIOError: pass
    held.append(c)
time.sleep(0.2)
print(port, flush=True)
sys.stdin.read()
`], { stdio: ['pipe', 'pipe', 'inherit'] });
const silentPort = Number(await new Promise((got) => silent.stdout.once('data', (data) => got(String(data).trim()))));

// What a plain connection sees on each port in two seconds, without the probe.
const plain = (port) => new Promise((done) => {
  const started = Date.now();
  const s = net.connect(port, '127.0.0.1');
  const end = (what) => { clearTimeout(t); s.destroy(); done(`${what} after ${Date.now() - started} ms`); };
  const t = setTimeout(() => end('no connect and no error'), 2000);
  s.on('connect', () => end('connect'));
  s.on('error', (error) => end(`error ${error.code}`));
});

let wrong = 0;
for (const [kind, port, expected] of [['accepts', site.port, true], ['refuses', site.downPort, false], ['neither accepts nor refuses', silentPort, false]]) {
  const seen = await plain(port);
  const results = [];
  for (let n = 0; n < 5; n += 1) {
    const started = performance.now();
    const up = await probe(port);
    results.push(`${up} in ${Math.round(performance.now() - started)} ms`);
    if (up !== expected) wrong += 1;
  }
  console.log(`\na port that ${kind}: a plain connection sees ${seen}`);
  console.log(`    probe(port), five times: ${results.join('; ')}`);
}
silent.stdin.end();
silent.kill();
await site.stop();
console.log(`\n${wrong === 0 ? 'every probe answered as expected (true, false, false)' : `${wrong} probes answered otherwise`}`);
process.exit(wrong === 0 ? 0 : 1);
