// A probe, not a shipped case: what the shipped webgl-angle steps do when the run is started in an
// environment that asks Mesa for a software renderer whose name holds neither documented marker
// (softpipe). It launches with the documented ANGLE arguments (the shipped ANGLE_ARGS) and prints
// the renderer string even when the draw's own checks fail, in one of two orders:
//   ORDER=renderer-first (default): reads the renderer with the shipped snippet on an empty page,
//     then runs the shipped draw and reads (drawAndReadRenderer, unchanged).
//   ORDER=draw-first: runs the shipped draw and reads first, as webgl-angle does, then reads the
//     renderer on the same page whether or not the draw threw.
// It notes what the shipped classifier and hardware check say about the string, whether the draw
// threw, and closes with one line: what those steps add up to for webgl-angle in that order.
// The probe itself fails only when no screenshot is read.
//
// usage (from the root of a checkout, Linux with Mesa installed):
//   __EGL_VENDOR_LIBRARY_FILENAMES=/usr/share/glvnd/egl_vendor.d/50_mesa.json GALLIUM_DRIVER=softpipe \
//     node skills/playwright-harness/smoke/run.mjs <install>/node_modules unmarked-software.case.mjs
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const { ANGLE_ARGS, READ_RENDERER, classifyRenderer, drawAndReadRenderer, requireRenderer } =
  await import(pathToFileURL(resolve('skills/playwright-harness/smoke/webgl.mjs')).href);

export default {
  launch: { args: ANGLE_ARGS },

  async run({ page, screenshot, note }) {
    note(`launch: chromium.launch({ headless: true, args: ${JSON.stringify(ANGLE_ARGS)} })`);
    note(`environment: __EGL_VENDOR_LIBRARY_FILENAMES=${process.env.__EGL_VENDOR_LIBRARY_FILENAMES ?? '(unset)'} GALLIUM_DRIVER=${process.env.GALLIUM_DRIVER ?? '(unset)'}`);
    const order = process.env.ORDER ?? 'renderer-first';
    note(`order: ${order}`);
    const runDraw = async () => {
      try {
        await drawAndReadRenderer({ page, screenshot, note });
        return 'returned';
      } catch (error) {
        return `THREW: ${error.message}`;
      }
    };
    let draw;
    if (order === 'draw-first') draw = await runDraw();
    const renderer = await page.evaluate(`(${READ_RENDERER})()`);
    note(
      `renderer read ${order === 'draw-first' ? 'after the draw, on the same page' : 'first, on an empty page'}: ${JSON.stringify(renderer)}`,
    );
    note(`classifyRenderer says: ${JSON.stringify(classifyRenderer(renderer))}`);
    let check;
    try {
      check = `passes: ${requireRenderer(renderer, 'hardware')}`;
    } catch (error) {
      check = `refuses: ${error.message}`;
    }
    note(`requireRenderer(string, 'hardware') ${check}`);
    if (order !== 'draw-first') draw = await runDraw();
    note(`the shipped draw and reads (drawAndReadRenderer) ${draw}`);
    const ends =
      draw !== 'returned'
        ? 'FAIL, on the draw or the screenshot, before its hardware check is reached'
        : check.startsWith('passes')
          ? 'ok: the hardware check passes this string'
          : 'FAIL, on the hardware check';
    note(`in this order the steps of webgl-angle end: ${ends}`);
  },
};
