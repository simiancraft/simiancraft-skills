// A `data:` page, with no server: the case's own launch options reach Chromium, and the error
// gate observes a page error and a console error the case declares. Declaring them is what lets
// the case pass; the same two errors undeclared fail the run (see broken/).

const PAGE = `data:text/html,${encodeURIComponent(`<!doctype html>
<title>Data page</title>
<style>body { margin: 0 } #root { width: 160px; height: 80px; background: rgb(200, 0, 100) }</style>
<div id="root"></div>
<script>
  console.error('expected console error');
  throw new Error('expected page error');
</script>`)}`;
const USER_AGENT = 'playwright-harness-smoke';

export default {
  launch: { args: [`--user-agent=${USER_AGENT}`] },
  context: { viewport: { width: 320, height: 240 } },
  expectErrors: ['console: expected console error', 'pageerror: expected page error'],

  async run({ page, screenshot, note }) {
    await page.goto(PAGE, { waitUntil: 'load' });
    const seen = await page.evaluate(() => ({
      userAgent: navigator.userAgent,
      width: window.innerWidth,
    }));
    note(`launch arg: navigator.userAgent is ${seen.userAgent}`);
    note(`context option: window.innerWidth is ${seen.width}`);
    if (seen.userAgent !== USER_AGENT) throw new Error('the launch option did not reach Chromium');
    if (seen.width !== 320) throw new Error('the context option did not reach the page');

    (await screenshot(page.locator('#root'), 'root')).expectPixel(80, 40, [200, 0, 100]);
  },
};
