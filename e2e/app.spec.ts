import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { loginAs, passwordFor, type DemoCredentials } from './fixtures/login';

const creds: DemoCredentials = JSON.parse(
  readFileSync(process.env.DEMO_CREDENTIALS_FILE!, 'utf8'),
);
const APP_ID = process.env.APP_ID ?? 'htcondor-site-app-interactive';
const APP_URL = `/site/${APP_ID}/`;

test.beforeEach(async ({ page }) => {
  await loginAs(page, 'admin', passwordFor(creds, 'admin'));
});

test('the app is served under its own id and knows where it is', async ({ page }) => {
  await page.goto(APP_URL);

  // Not just "something rendered": assert the server injected the
  // mount point. Without it every relative asset still resolves (the
  // browser falls back to the directory) but client-side routing
  // silently builds wrong URLs.
  const injected = await page.evaluate(() => window.__HTCONDOR_APP__);
  expect(injected?.id).toBe(APP_ID);
  expect(injected?.base).toBe(APP_URL);

  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
});

test('the app adds its own way back only when the server has none', async ({ page }) => {
  // A current access point injects <script src="/site/_shell.js">,
  // and that script draws a bar with the way back to the console. An
  // older one injects nothing, and an app served by one is a room
  // with no door -- which is what a site reported.
  //
  // What is asserted here is the APP's half, because it is the only
  // half that does not depend on which server is running. Whether the
  // bar then appears, and for whom, has changed between server
  // releases; this suite runs against whichever image it was pointed
  // at, so asserting the bar would be asserting the age of that image.
  await page.goto(APP_URL);
  const injected = await page.evaluate(
    () => document.querySelector('script[src="/site/_shell.js"]') !== null,
  );
  expect(injected).toBe(true); // this server is a current one
  // So the app must NOT add a second way back.
  await expect(page.getByTestId('back-to-console')).toHaveCount(0);

  // Now an access point from before the bar existed. The tag is
  // stripped as it is parsed, which is what the app sees on such a
  // server, and the request is blocked so nothing can draw a bar
  // behind the test's back.
  await page.route('**/site/_shell.js', (r) => r.abort());
  await page.addInitScript(() => {
    const strip = () =>
      document
        .querySelectorAll('script[src="/site/_shell.js"]')
        .forEach((el) => el.remove());
    strip();
    // `document`, not `document.documentElement`: an init script runs
    // before the document has an <html> at all, so observing
    // documentElement observes null, throws, and the whole init
    // script is abandoned -- leaving the tag in place and the test
    // reporting that the app failed to add a link it was right not to
    // add.
    new MutationObserver(strip).observe(document, { childList: true, subtree: true });
  });
  await page.goto(APP_URL);

  const back = page.getByTestId('back-to-console');
  await expect(back).toBeVisible();
  await expect(back).toHaveAttribute('href', '/');
});
