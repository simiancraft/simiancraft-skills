// A probe, not a shipped case: the shipped draw and renderer read (smoke/webgl.mjs, unchanged)
// under launch arguments given in the ARGS variable, so other ways of landing on a software
// renderer can be read on the same host. It notes what the shipped hardware check says about the
// string; it does not fail on the answer, so each launch's output is printed in full.
//
// usage (from the root of a checkout):
//   ARGS='--use-gl=angle --use-angle=gl --ignore-gpu-blocklist --disable-gpu' \
//     node skills/playwright-harness/smoke/run.mjs <install>/node_modules other-launches.case.mjs
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const { drawAndReadRenderer, requireRenderer } = await import(
  pathToFileURL(resolve('skills/playwright-harness/smoke/webgl.mjs')).href
);
const args = (process.env.ARGS ?? '').split(' ').filter(Boolean);

export default {
  launch: { args },

  async run({ page, screenshot, note }) {
    note(`launch: chromium.launch({ headless: true, args: ${JSON.stringify(args)} })`);
    const renderer = await drawAndReadRenderer({ page, screenshot, note });
    try {
      note(`requireRenderer(string, 'hardware') accepts it: ${requireRenderer(renderer, 'hardware')}`);
    } catch (error) {
      note(`requireRenderer(string, 'hardware') refuses it: ${error.message}`);
    }
  },
};
