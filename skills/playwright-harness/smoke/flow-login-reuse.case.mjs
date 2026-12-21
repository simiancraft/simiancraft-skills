// flows.md, "Log in once, reuse the session": sign in through the form, save the storage state,
// and open the dashboard in a second context made from that state. The second context must be
// signed in as the same account while the site has accepted one login, and a context made without
// the state must be turned away, so the dashboard is shown to be gated.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ACCOUNT, withFlowSite } from './flow-site.mjs';

export default {
  run: ({ page, newContext, screenshot, scratch, note }) =>
    withFlowSite(async (site) => {
      const TARGET_URL = site.url;
      const state = join(scratch, 'pw-auth.json');

      // The recipe, with the site's account in place of the environment's.
      await page.goto(`${TARGET_URL}/login`);
      await page.getByLabel('Email').fill(ACCOUNT.email);
      await page.getByLabel('Password').fill(ACCOUNT.password);
      await page.getByRole('button', { name: 'Sign in' }).click();
      await page.waitForURL('**/dashboard**');
      await page.context().storageState({ path: state });

      const saved = JSON.parse(readFileSync(state, 'utf8')).cookies.map((cookie) => cookie.name);
      note(`first context: ${page.url()}, ${site.logins} login, state holds [${saved.join(', ')}]`);
      if (site.logins !== 1) throw new Error(`the site accepted ${site.logins} logins; expected 1`);
      if (saved.join() !== 'session') throw new Error('the saved state holds no session cookie');

      // Later runs reuse it and start authenticated, skipping the login entirely.
      const asked = site.requests.length;
      const ctx = await newContext({ storageState: state });
      const second = await ctx.newPage();
      await second.goto(`${TARGET_URL}/dashboard`); // already signed in
      // Read the identity only where there is one: turned away, the page is the login form.
      const landed = new URL(second.url()).pathname;
      const who = landed === '/dashboard' ? await second.locator('#who').textContent() : null;
      const since = site.requests.slice(asked).map(({ method, path }) => `${method} ${path}`);
      note(`second context: ${second.url()}, "${who}", ${site.logins} login, asked [${since}]`);
      if (landed !== '/dashboard' || who !== `Signed in as ${ACCOUNT.email}`)
        throw new Error('the second context did not start signed in');
      if (site.logins !== 1 || since.join() !== 'GET /dashboard')
        throw new Error('the second context signed in again instead of reusing the session');
      (await screenshot(second.locator('#who'), 'second-context')).expectPixel(
        350,
        50,
        [0, 110, 90],
      );

      // Without the saved state the same address is the login form.
      const stranger = await (await newContext()).newPage();
      await stranger.goto(`${TARGET_URL}/dashboard`);
      note(`context without the state: ${stranger.url()}`);
      if (new URL(stranger.url()).pathname !== '/login')
        throw new Error('the dashboard opened without a session; the reuse proves nothing');
    }),
};
