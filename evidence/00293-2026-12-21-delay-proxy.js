// A TCP relay that holds back each request for a JavaScript bundle by a fixed time, so a development build
// sees a slow bundle from an otherwise fast Metro. usage: node delay-proxy.js <listen port> <Metro port> <delay ms>
const net = require('net');
const [listen, target, delay] = process.argv.slice(2).map(Number);
net
  .createServer((client) => {
    const upstream = net.connect(target, '127.0.0.1');
    client.on('data', (chunk) => {
      const line = chunk.toString('latin1').split('\r\n')[0];
      const slow = /^GET \S*\.bundle\?/.test(line);
      if (/^(GET|POST) /.test(line)) console.log(`${Date.now()} ${slow ? `held ${delay} ms` : 'passed'} ${line.slice(0, 60)}`);
      if (!slow || delay === 0) return void upstream.write(chunk);
      client.pause();
      setTimeout(() => {
        upstream.write(chunk);
        client.resume();
      }, delay);
    });
    upstream.on('data', (chunk) => client.write(chunk));
    client.on('end', () => upstream.end());
    upstream.on('end', () => client.end());
    client.on('error', () => upstream.destroy());
    upstream.on('error', () => client.destroy());
  })
  .listen(listen, '127.0.0.1');
