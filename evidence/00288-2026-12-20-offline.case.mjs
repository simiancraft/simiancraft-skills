// The shipped person case, unchanged, in a browser whose proxy is a closed loopback port: any
// request that leaves the machine fails. Every request the page makes is listed with its status.
// Run by path from the root of a checkout:
//   node skills/playwright-harness/smoke/run.mjs <install>/node_modules <this file>
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const shipped = (await import(pathToFileURL(resolve('skills/playwright-camera-mask-testing/smoke/person.case.mjs')).href)).default;

export default {
  ...shipped,
  launch: { args: [...shipped.launch.args, '--proxy-server=http://127.0.0.1:9'] },
  async run(given) {
    const seen = [];
    given.page.on('response', (response) => {
      const url = new URL(response.url());
      seen.push(`${response.status()} ${url.hostname} ${url.pathname}`);
    });
    given.page.on('requestfailed', (request) => seen.push(`FAILED ${request.url()}`));
    try {
      await shipped.run(given);
    } finally {
      for (const line of seen) given.note(`request: ${line}`);
      const away = seen.filter((line) => !/^\d+ 127\.0\.0\.1 /.test(line));
      given.note(`${seen.length} requests, ${away.length} not answered by 127.0.0.1`);
    }
  },
};
