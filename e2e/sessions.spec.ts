import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { loginAs, passwordFor, type DemoCredentials } from './fixtures/login';
import { watchCsp } from './fixtures/csp';

// Against the real API server in demo mode. Its pool is a minicondor
// with no container runtime, so a terminal (vanilla universe) really
// starts, and a JupyterLab or VS Code session (container universe)
// really waits for a slot it will never get -- which is a state this
// app has to describe, so both are useful.

const creds: DemoCredentials = JSON.parse(
  readFileSync(process.env.DEMO_CREDENTIALS_FILE!, 'utf8'),
);
const APP_ID = process.env.APP_ID ?? 'htcondor-site-app-interactive';
const APP_URL = `/site/${APP_ID}/`;

test.beforeEach(async ({ page }) => {
  await loginAs(page, 'admin', passwordFor(creds, 'admin'));
});

async function offered(page: Page): Promise<string[] | undefined> {
  const me = await (await page.request.get('/api/v1/auth/me')).json();
  return me.interactive ?? undefined;
}

async function stopAllSessions(page: Page) {
  // Leave the queue as it was found, whatever a test did.
  const [jup, apps, terms] = await Promise.all([
    page.request.get('/api/v1/jupyter/instances').then((r) => r.json()),
    page.request.get('/api/v1/apps').then((r) => r.json()),
    page.request.get('/api/v1/interactive/terminal').then((r) => r.json()),
  ]);
  for (const j of jup.instances ?? []) {
    if (j.job_id) await page.request.delete(`/api/v1/jobs/${j.job_id}`);
  }
  for (const a of apps.apps ?? []) await page.request.delete(`/api/v1/apps/${encodeURIComponent(a.id)}`);
  for (const t of terms.terminals ?? []) await page.request.delete(`/api/v1/jobs/${t.job_id}`);
}

test.afterEach(async ({ page }) => {
  await stopAllSessions(page);
});

test('the server sends the CSP this app is built for, and the app breaks none of it', async ({
  page,
}) => {
  const violations = await watchCsp(page);
  const res = await page.goto(APP_URL);
  const csp = res!.headers()['content-security-policy'] ?? '';
  expect(csp).toContain("default-src 'self'");
  expect(csp).not.toContain('unsafe-eval');

  // Everything the page loads on its own: the session list, the
  // profiles, the Start form and its Custom fields.
  await expect(page.getByTestId('start-form')).toBeVisible();
  await expect(page.getByText(/Nothing running|Your sessions/).first()).toBeVisible();
  await page.getByTestId('profile-custom').check();
  await expect(page.getByTestId('custom-fields')).toBeVisible();
  expect(await violations()).toEqual([]);
});

test('the app list holds only what this access point offers', async ({ page }) => {
  await page.goto(APP_URL);
  const select = page.getByTestId('kind');
  await expect(select).toBeVisible();
  const options = await select.locator('option').evaluateAll((os) =>
    os.map((o) => (o as HTMLOptionElement).value),
  );
  const known = ['jupyter', 'vscode', 'desktop', 'terminal'];
  const said = await offered(page);
  const expected = (said ?? ['jupyter', 'vscode', 'terminal']).filter((k) => known.includes(k));
  expect(options).toEqual(expected);
  if (!said?.includes('desktop')) expect(options).not.toContain('desktop');
});

test('a terminal starts, is listed as running, and is stopped from the list', async ({ page }) => {
  test.skip(!((await offered(page)) ?? ['terminal']).includes('terminal'), 'no terminals here');
  test.setTimeout(240_000);
  const violations = await watchCsp(page);

  await page.goto(APP_URL);
  await page.getByTestId('kind').selectOption('terminal');
  await page.getByTestId('profile-terminal').check();
  await page.getByTestId('start').click();

  // The progress view: four steps, one current, a live status line.
  await expect(page.getByTestId('progress')).toBeVisible();
  await expect(page.getByTestId('steps').locator('[aria-current="step"]')).toHaveCount(1);
  const watched = new URL(page.url()).searchParams.get('session') ?? '';
  expect(watched).toMatch(/^terminal:\d+\.\d+$/);
  const jobId = watched.slice('terminal:'.length);

  // Not opened this time: a terminal is removed as soon as its console
  // page lets go of it, and this test wants it to outlive the visit.
  await page.getByTestId('auto-open').uncheck();
  await expect(page.getByRole('heading', { name: /is ready$/ })).toBeVisible({ timeout: 180_000 });
  await expect(page.getByTestId('open')).toHaveAttribute('href', `/interactive/terminal/${jobId}`);
  expect(await violations()).toEqual([]);

  // In the list it is running, and opens at the console's page for it.
  await page.getByRole('link', { name: '← All sessions' }).click();
  const row = page.locator(`[data-testid="session-row"][data-kind="terminal"]`);
  await expect(row).toHaveCount(1);
  await expect(row.getByTestId('session-state')).toHaveText('Running');
  await expect(row.getByTestId('open')).toHaveAttribute('href', `/interactive/terminal/${jobId}`);
  await expect(row).toContainText('Terminal'); // the profile it was started from

  // Stop asks first, and Escape backs out.
  await row.getByTestId('stop').click();
  await expect(row.getByTestId('stop-confirm')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(row.getByTestId('stop-confirm')).toHaveCount(0);
  await expect(row.getByTestId('stop')).toBeFocused();
  await row.getByTestId('stop').click();
  await row.getByTestId('stop-confirm').click();
  await expect(row).toHaveCount(0);

  // And the job really went.
  await expect
    .poll(
      async () => {
        const r = await page.request.get('/api/v1/interactive/terminal');
        const { terminals } = await r.json();
        return (terminals ?? []).filter(
          (t: { job_id: string; job_status: number }) => t.job_id === jobId && t.job_status !== 3,
        ).length;
      },
      { timeout: 30_000 },
    )
    .toBe(0);
});

test('a terminal opens in the console on its own once it is ready', async ({ page }) => {
  test.skip(!((await offered(page)) ?? ['terminal']).includes('terminal'), 'no terminals here');
  test.setTimeout(240_000);

  await page.goto(APP_URL);
  await page.getByTestId('kind').selectOption('terminal');
  await page.getByTestId('start').click();
  await expect(page.getByTestId('progress')).toBeVisible();
  const jobId = (new URL(page.url()).searchParams.get('session') ?? '').slice('terminal:'.length);

  await page.waitForURL(`**/interactive/terminal/${jobId}`, { timeout: 180_000 });
});

test('a session with no slot says it is waiting, for how long, and can be stopped', async ({
  page,
}) => {
  const kinds = (await offered(page)) ?? ['jupyter', 'vscode', 'terminal'];
  const kind = ['vscode', 'jupyter'].find((k) => kinds.includes(k));
  test.skip(!kind, 'neither VS Code nor JupyterLab is offered here');

  await page.goto(APP_URL);
  await page.getByTestId('kind').selectOption(kind!);
  // Custom, typed in by keyboard as a person would.
  await page.getByTestId('profile-custom').check();
  const cpus = page.getByTestId('custom-cpus');
  await cpus.fill('');
  await cpus.pressSequentially('12');
  await expect(cpus).toHaveValue('12');
  await cpus.fill('');
  await cpus.pressSequentially('1');
  await page.getByTestId('custom-memory').fill('1');
  await page.getByTestId('custom-disk').fill('1');
  await page.getByTestId('start').click();

  await expect(page.getByTestId('progress')).toBeVisible();
  // This pool cannot run a container, so the session waits.
  const current = page.getByTestId('steps').locator('[aria-current="step"]');
  await expect(current).toContainText('Waiting for a slot', { timeout: 60_000 });
  await expect(current).toContainText(/\d+:\d\d/);
  await expect(page.getByTestId('progress-phase')).toContainText('Waiting for a machine');

  // The list says the same, and offers progress rather than Open.
  await page.getByRole('link', { name: '← All sessions' }).click();
  const row = page.locator(`[data-testid="session-row"][data-kind="${kind}"]`);
  await expect(row).toHaveCount(1);
  await expect(row.getByTestId('session-state')).toContainText('Waiting for a slot');
  await expect(row.getByTestId('open')).toHaveCount(0);
  await row.getByTestId('progress-link').click();
  await expect(page.getByTestId('progress')).toBeVisible();

  // Stopped from the progress view, it goes back to the list without it.
  await page.getByTestId('stop').click();
  await page.getByTestId('stop-confirm').click();
  await expect(page.getByTestId('start-form')).toBeVisible();
  await expect(row).toHaveCount(0);
});

test('a refusal from the server is shown in its own words', async ({ page }) => {
  await page.route('**/api/v1/interactive/terminal', (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Terminal sessions are not offered by this access point.' }),
        })
      : route.continue(),
  );
  await page.goto(APP_URL);
  test.skip(
    !(await page.getByTestId('kind').locator('option[value="terminal"]').count()),
    'no terminals here',
  );
  await page.getByTestId('kind').selectOption('terminal');
  await page.getByTestId('start').click();
  await expect(page.getByTestId('error')).toHaveText(
    'Terminal sessions are not offered by this access point.',
  );
});

// The desktop type is newer than the server this suite may run against,
// so this one stands in for it: /auth/me is told to offer a desktop,
// and the apps routes answer as the desktop contract says. Everything
// else -- the page, its CSP, the routing -- is the real server's.
test('a desktop is offered when the server names it, and opens at its console page', async ({
  page,
}) => {
  const violations = await watchCsp(page);
  await page.route('**/api/v1/auth/me', async (route) => {
    const res = await route.fetch();
    const me = await res.json();
    const interactive = [...(me.interactive ?? ['jupyter', 'vscode', 'terminal']), 'desktop'];
    await route.fulfill({ response: res, json: { ...me, interactive } });
  });
  let posted: unknown;
  let polls = 0;
  const app = { id: 'd0e5', type: 'desktop', job_id: '999.0', submitted: Math.floor(Date.now() / 1000) };
  await page.route('**/api/v1/apps', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    posted = route.request().postDataJSON();
    await route.fulfill({ status: 201, json: { ...app, state: 'waiting' } });
  });
  await page.route('**/api/v1/apps/d0e5', (route) => {
    polls++;
    const state = polls < 2 ? 'waiting' : polls < 3 ? 'starting' : 'running';
    return route.fulfill({ json: { ...app, state } });
  });
  // The console page itself: answered here so the test sees where the
  // browser was sent, whatever this server's console has.
  await page.route('**/interactive/desktop/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<title>desktop</title>' }),
  );

  await page.goto(APP_URL);
  await page.getByTestId('kind').selectOption('desktop');
  await page.getByTestId('profile-qgis-desktop').check();
  await expect(page.getByTestId('start')).toHaveText('Start QGIS desktop');
  await page.getByTestId('start').click();
  await expect(page.getByRole('heading', { name: 'Starting QGIS desktop' })).toBeVisible();
  expect(posted).toEqual({
    type: 'desktop',
    image: 'docker://hub.osg-htc.org/bbockelm_public/qgis-desktop-poc:20261214',
    cpus: 2,
    memory_mb: 8192,
    disk_mb: 30000,
  });
  expect(await violations()).toEqual([]);
  await page.waitForURL('**/interactive/desktop/d0e5', { timeout: 30_000 });
});
