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

/**
 * Answer GET /interactive/profiles as a server without the feature does,
 * for tests that pick the bundle's profiles by id: a server that has the
 * feature would otherwise replace them.
 */
async function useBundledProfiles(page: Page) {
  await page.route('**/api/v1/interactive/profiles', (route) =>
    route.fulfill({ status: 404, json: { error: 'not found' } }),
  );
}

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
  await useBundledProfiles(page);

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
  await expect(page.getByRole('heading', { name: /is ready$/ })).toBeVisible({ timeout: 180_000 });
  await expect(page.getByTestId('open')).toHaveAttribute(
    'href',
    `/interactive/terminal/${jobId}?frame=full`,
  );
  await expect(page.getByTestId('job-link')).toHaveAttribute(
    'href',
    `/jobs/${encodeURIComponent(jobId)}`,
  );
  // How long each step took, from the job's own times: the same after a reload.
  const times = /^Waited for a slot: \d+[hms].* · Started in: \d+[hms]/;
  await expect(page.getByTestId('stage-times')).toHaveText(times);
  const before = await page.getByTestId('stage-times').textContent();
  await page.reload();
  await expect(page.getByTestId('stage-times')).toHaveText(before!);
  expect(await violations()).toEqual([]);

  // In the list it is running, and opens at the console's page for it.
  await page.getByRole('link', { name: '← All sessions' }).click();
  const row = page.locator(`[data-testid="session-row"][data-kind="terminal"]`);
  await expect(row).toHaveCount(1);
  await expect(row.getByTestId('session-state')).toHaveText('Running');
  await expect(row.getByTestId('open')).toHaveAttribute(
    'href',
    `/interactive/terminal/${jobId}?frame=full`,
  );
  await expect(row.getByTestId('open')).toHaveAttribute('target', '_blank');
  await expect(row.getByTestId('job-link')).toHaveText(`Job ${jobId}`);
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

test('a ready terminal offers Open, which opens it full-frame in a new tab', async ({ page }) => {
  test.skip(!((await offered(page)) ?? ['terminal']).includes('terminal'), 'no terminals here');
  test.setTimeout(240_000);

  await page.goto(APP_URL);
  await page.getByTestId('kind').selectOption('terminal');
  await page.getByTestId('start').click();
  await expect(page.getByTestId('progress')).toBeVisible();
  const jobId = (new URL(page.url()).searchParams.get('session') ?? '').slice('terminal:'.length);

  // Nothing opens by itself: a tab opened without a click is a popup.
  const open = page.getByTestId('open');
  await expect(open).toBeFocused({ timeout: 180_000 });
  await expect(page).toHaveTitle(/^Ready: /);
  expect(page.url()).toContain('?session=');
  const [tab] = await Promise.all([page.waitForEvent('popup'), page.keyboard.press('Enter')]);
  await tab.waitForLoadState('domcontentloaded');
  expect(new URL(tab.url()).pathname + new URL(tab.url()).search).toBe(
    `/interactive/terminal/${jobId}?frame=full`,
  );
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
  await page.getByTestId('advanced').locator('summary').click();
  await page.getByTestId('custom-submit-lines').fill('+SiteAppE2E = "extra lines"');
  await page.getByTestId('start').click();

  await expect(page.getByTestId('progress')).toBeVisible();
  // This pool cannot run a container, so the session waits.
  const current = page.getByTestId('steps').locator('[aria-current="step"]');
  await expect(current).toContainText('Waiting for a slot', { timeout: 60_000 });
  await expect(current).toContainText(/\d+:\d\d/);
  await expect(page.getByTestId('progress-phase')).toContainText('Waiting for a slot to match the requested session');

  // Why: closed until asked, then the server's analysis of the pool, in words.
  const why = page.getByTestId('why-waiting');
  await expect(why).not.toHaveAttribute('open');
  await why.getByText('Why is this taking a while?').click();
  const answer = why.getByTestId('why-answer');
  await expect(answer).toBeVisible({ timeout: 45_000 });
  await expect(answer).toContainText(/slots? (in the pool|are available)|cannot answer/);
  await expect(answer).not.toContainText(/TARGET|MY\.|Request[A-Z]/);
  const jobHref = await page.getByTestId('job-link').getAttribute('href');
  await expect(why.getByTestId('why-job-link')).toHaveAttribute('href', jobHref!);

  // The extra submit line reached the job.
  const jobId = decodeURIComponent(jobHref!.slice('/jobs/'.length));
  const ad = await (await page.request.get(`/api/v1/jobs/${encodeURIComponent(jobId)}`)).json();
  const extra = Object.entries(ad).find(([k]) => k.toLowerCase() === 'siteappe2e')?.[1];
  expect(extra).toBe('extra lines');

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

test('a named session shows its name, even where the server cannot store it', async ({ page }) => {
  const kinds = (await offered(page)) ?? ['jupyter', 'vscode', 'terminal'];
  test.skip(!kinds.includes('jupyter'), 'JupyterLab is not offered here');
  await useBundledProfiles(page);
  const posts: unknown[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/api/v1/jupyter/instances')) posts.push(r.postDataJSON());
  });

  await page.goto(APP_URL);
  await page.getByTestId('kind').selectOption('jupyter');
  await page.getByTestId('profile-jupyterlab').check();
  await page.getByTestId('name').fill('thesis plots');
  await page.getByTestId('start').click();
  await expect(page.getByRole('heading', { name: 'Starting thesis plots' })).toBeVisible();
  expect(posts[0]).toMatchObject({ display_name: 'thesis plots' });

  // A server without names refuses the field; the app starts the
  // session again without it and says so. A server with names keeps it.
  const id = (new URL(page.url()).searchParams.get('session') ?? '').slice('jupyter:'.length);
  const inst = await (await page.request.get(`/api/v1/jupyter/instances/${id}`)).json();
  if (inst.display_name === undefined) {
    expect(posts).toHaveLength(2);
    expect(posts[1]).not.toHaveProperty('display_name');
    await expect(page.getByTestId('name-not-saved')).toBeVisible();
  } else {
    expect(inst.display_name).toBe('thesis plots');
    await expect(page.getByTestId('name-not-saved')).toHaveCount(0);
  }

  await page.getByRole('link', { name: '← All sessions' }).click();
  const row = page.locator('[data-testid="session-row"][data-kind="jupyter"]');
  await expect(row.locator('.name')).toHaveText('thesis plots');
  await expect(row).toContainText('JupyterLab');
});

// A rolling restart of the API server: for a few seconds the session's
// own route answers 502s and 404s. Neither the progress view nor the
// list may take that for the session ending.
test('a restart of the server does not end a session', async ({ page }) => {
  const kinds = (await offered(page)) ?? ['jupyter', 'vscode', 'terminal'];
  const kind = ['vscode', 'jupyter'].find((k) => kinds.includes(k));
  test.skip(!kind, 'neither VS Code nor JupyterLab is offered here');
  test.setTimeout(180_000);

  await page.goto(APP_URL);
  await page.getByTestId('kind').selectOption(kind!);
  await page.getByTestId('profile-custom').check();
  await page.getByTestId('custom-cpus').fill('1');
  await page.getByTestId('custom-memory').fill('1');
  await page.getByTestId('custom-disk').fill('1');
  await page.getByTestId('start').click();
  const current = page.getByTestId('steps').locator('[aria-current="step"]');
  await expect(current).toContainText('Waiting for a slot', { timeout: 60_000 });

  // The session's own route goes away, the way it does mid-restart.
  const one = kind === 'vscode' ? '**/api/v1/apps/*' : '**/api/v1/jupyter/instances/*';
  let n = 0;
  await page.route(one, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    n += 1;
    return route.fulfill({ status: n % 2 ? 502 : 404, json: { error: 'unavailable' } });
  });
  await expect(page.getByTestId('reconnecting')).toHaveText('Reconnecting to the server…', {
    timeout: 15_000,
  });
  await page.waitForTimeout(8_000);
  await expect(page.getByTestId('ended')).toHaveCount(0);
  await expect(current).toContainText('Waiting for a slot');

  // Back: the note goes, and the session is where it was.
  await page.unroute(one);
  await expect(page.getByTestId('reconnecting')).toHaveCount(0, { timeout: 15_000 });
  await expect(current).toContainText('Waiting for a slot');

  // The list keeps a family that does not answer for a moment.
  await page.getByRole('link', { name: '← All sessions' }).click();
  const row = page.locator(`[data-testid="session-row"][data-kind="${kind}"]`);
  await expect(row).toHaveCount(1);
  const list = kind === 'vscode' ? '**/api/v1/apps' : '**/api/v1/jupyter/instances';
  await page.route(list, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ status: 503, json: { error: 'unavailable' } })
      : route.continue(),
  );
  await expect(page.getByTestId('reconnecting')).toBeVisible({ timeout: 15_000 });
  await expect(row).toHaveCount(1);
  await page.unroute(list);
  await expect(page.getByTestId('reconnecting')).toHaveCount(0, { timeout: 15_000 });
  await expect(row).toHaveCount(1);
});

test('an old or mistyped progress link says there is no such session, quickly', async ({ page }) => {
  const kinds = (await offered(page)) ?? ['jupyter', 'vscode', 'terminal'];
  const kind = ['vscode', 'jupyter', 'terminal'].find((k) => kinds.includes(k))!;
  const id = kind === 'terminal' ? '999999.0' : 'no-such-session';
  await page.goto(`${APP_URL}?session=${kind}:${id}`);
  await expect(page.getByTestId('ended')).toHaveText(
    'There is no such session here. It may have ended, or the link may be old.',
    { timeout: 15_000 },
  );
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
  await useBundledProfiles(page);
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
  // browser was sent, whatever this server's console has. On the
  // context, because it opens in a new tab.
  await page.context().route('**/interactive/desktop/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<title>desktop</title>' }),
  );

  await page.goto(APP_URL);
  await page.getByTestId('kind').selectOption('desktop');
  await page.getByTestId('profile-qgis-desktop').check();
  await expect(page.getByTestId('start')).toHaveText('Start QGIS desktop');
  await page.getByTestId('start').click();
  await expect(page.getByRole('heading', { name: 'Starting QGIS desktop' })).toBeVisible();
  // Starting has its clock too, and once ready both steps say how long
  // they took: here from what the browser saw, as there is no such job.
  const current = page.getByTestId('steps').locator('[aria-current="step"]');
  await expect(current).toContainText(/Starting · \d+:\d\d/);
  await expect(page.getByTestId('stage-times')).toHaveText(
    /^Waited for a slot: \d+s · Started in: \d+s$/,
  );
  expect(posted).toEqual({
    type: 'desktop',
    image: 'docker://hub.osg-htc.org/bbockelm_public/qgis-desktop-poc:20261214',
    cpus: 2,
    memory_mb: 8192,
    disk_mb: 30000,
  });
  expect(await violations()).toEqual([]);
  await expect(page.getByTestId('open')).toBeVisible({ timeout: 30_000 });
  const [tab] = await Promise.all([page.waitForEvent('popup'), page.getByTestId('open').click()]);
  await tab.waitForLoadState('domcontentloaded');
  expect(new URL(tab.url()).pathname + new URL(tab.url()).search).toBe(
    '/interactive/desktop/d0e5?frame=full',
  );
  await expect(page.getByTestId('job-link')).toHaveAttribute('href', '/jobs/999.0');
});

test("profiles come from the server when it has them, and from the bundle when it does not", async ({
  page,
}) => {
  const res = await page.request.get('/api/v1/interactive/profiles');
  await page.goto(APP_URL);
  await expect(page.getByTestId('start-form')).toBeVisible();
  // A server from before the feature answers 404, or with the web
  // console's index.html and a 200: its catch-all takes any path it
  // does not know. Either way, the bundle's profiles.json.
  const served =
    res.status() !== 404 && !(res.headers()['content-type'] ?? '').startsWith('text/html');
  if (!served) {
    await expect(page.getByTestId('profile-jupyterlab')).toBeVisible();
  } else {
    expect(res.status()).toBe(200);
    const { profiles } = await res.json();
    const first = (profiles ?? []).find((p: { type: string }) =>
      ['jupyter', 'vscode', 'desktop', 'terminal'].includes(p.type),
    );
    if (first) {
      await page.getByTestId('kind').selectOption(first.type);
      await expect(page.getByTestId(`profile-${first.id}`)).toBeVisible();
    }
    await expect(page.getByTestId('profile-jupyterlab')).toHaveCount(0);
  }
  await expect(page.getByTestId('profiles-error')).toHaveCount(0);
});

// The server-profile contract is newer than the server this suite runs
// against, so the two tests below answer GET /interactive/profiles and
// the launch themselves.
test("a server profile replaces the bundle's and is launched by name", async ({ page }) => {
  await page.route('**/api/v1/auth/me', async (route) => {
    const res = await route.fetch();
    const me = await res.json();
    await route.fulfill({ response: res, json: { ...me, interactive: ['jupyter', 'desktop'] } });
  });
  await page.route('**/api/v1/interactive/profiles', (route) =>
    route.fulfill({
      json: {
        profiles: [
          {
            id: 'qgis',
            type: 'desktop',
            label: 'QGIS desktop',
            description: 'From the server.',
            image: 'docker://hub.example.org/qgis:1',
            cpus: 2,
            memory_mb: 8192,
            disk_mb: 30000,
          },
        ],
      },
    }),
  );
  let posted: unknown;
  await page.route('**/api/v1/apps', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    posted = route.request().postDataJSON();
    await route.fulfill({
      status: 201,
      json: { id: 'srv1', type: 'desktop', job_id: '998.0', state: 'waiting' },
    });
  });
  await page.route('**/api/v1/apps/srv1', (route) =>
    route.fulfill({ json: { id: 'srv1', type: 'desktop', job_id: '998.0', state: 'waiting' } }),
  );

  await page.goto(APP_URL);
  // Only the server's profiles: the bundle's JupyterLab ones are gone,
  // and JupyterLab, with no server profile, is listed only for Custom.
  await page.getByTestId('kind').selectOption('desktop');
  const choice = page.getByTestId('profile-qgis').locator('xpath=ancestor::label');
  await expect(choice).toContainText('From the server.');
  await expect(choice).toContainText('2 CPUs · 8 GB memory · 29.3 GB disk');
  await expect(choice).toContainText('docker://hub.example.org/qgis:1');
  await expect(page.getByTestId('profile-qgis-desktop')).toHaveCount(0);
  await page.getByTestId('kind').selectOption('jupyter');
  await expect(page.getByTestId('profile-jupyterlab')).toHaveCount(0);
  await page.getByTestId('kind').selectOption('desktop');

  await page.getByTestId('start').click();
  await expect(page.getByTestId('progress')).toBeVisible();
  expect(posted).toEqual({ type: 'desktop', profile: 'qgis' });
});

test("a failure reading the server's profiles is shown, not papered over", async ({ page }) => {
  await page.route('**/api/v1/interactive/profiles', (route) =>
    route.fulfill({ status: 500, json: { error: 'profile configuration unreadable' } }),
  );
  await page.goto(APP_URL);
  await expect(page.getByTestId('profiles-error')).toContainText('profile configuration unreadable');
  await expect(page.getByTestId('profile-jupyterlab')).toHaveCount(0);
});

/**
 * Stand in for the site's settings, as a server with site-app settings
 * passes them: merged into the global the server assigns, whatever
 * this server's age.
 */
async function withSettings(page: Page, settings: Record<string, string>) {
  await page.addInitScript((s) => {
    let v: unknown;
    Object.defineProperty(window, '__HTCONDOR_APP__', {
      configurable: true,
      get: () => v,
      set: (x: { settings?: Record<string, string> }) => {
        v = { ...x, settings: { ...(x.settings ?? {}), ...s } };
      },
    });
  }, settings);
}

test("the site's settings order the menu, add a profile to it and fill in Custom", async ({
  page,
}) => {
  const violations = await watchCsp(page);
  const logged: string[] = [];
  page.on('console', (m) => logged.push(`${m.type()}: ${m.text()}`));
  await page.route('**/api/v1/auth/me', async (route) => {
    const res = await route.fetch();
    const me = await res.json();
    await route.fulfill({ response: res, json: { ...me, interactive: ['jupyter', 'desktop', 'terminal'] } });
  });
  await page.route('**/api/v1/interactive/profiles', (route) =>
    route.fulfill({
      json: { profiles: [{ id: 'qgis', type: 'desktop', label: 'QGIS desktop', cpus: 2 }] },
    }),
  );
  let posted: unknown;
  await page.route('**/api/v1/apps', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    posted = route.request().postDataJSON();
    await route.fulfill({ status: 201, json: { id: 'q1', type: 'desktop', job_id: '997.0', state: 'waiting' } });
  });
  await page.route('**/api/v1/apps/q1', (route) =>
    route.fulfill({ json: { id: 'q1', type: 'desktop', job_id: '997.0', state: 'waiting' } }),
  );
  await withSettings(page, {
    APPS: 'qgis, terminal, nonesuch, jupyter',
    JUPYTER_MEMORY: '3',
    JUPYTER_SUBMIT_LINES: '+ProjectName = "lab"',
    TERMINAL_CPUS: 'lots',
  });

  await page.goto(APP_URL);
  const select = page.getByTestId('kind');
  const values = () => select.locator('option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
  await expect.poll(values).toEqual(['profile:qgis', 'terminal', 'jupyter']);
  await expect(select.locator('option').first()).toHaveText('QGIS desktop');

  // Custom starts from the site's values; a bad one is the built-in default.
  await select.selectOption('jupyter');
  await page.getByTestId('profile-custom').check();
  await expect(page.getByTestId('custom-memory')).toHaveValue('3');
  await expect(page.getByTestId('custom-submit-lines')).toHaveValue('+ProjectName = "lab"');
  await select.selectOption('terminal');
  await page.getByTestId('profile-custom').check();
  await expect(page.getByTestId('custom-cpus')).toHaveValue('1');

  // For the administrator, in the console only.
  expect(logged.some((l) => l.startsWith('warning:') && l.includes('TERMINAL_CPUS'))).toBe(true);
  expect(logged.some((l) => l.includes('"nonesuch" left out'))).toBe(true);
  await expect(page.getByText('nonesuch')).toHaveCount(0);

  // The profile on its own entry launches by name.
  await select.selectOption('profile:qgis');
  await page.getByTestId('start').click();
  await expect(page.getByTestId('progress')).toBeVisible();
  expect(posted).toEqual({ type: 'desktop', profile: 'qgis' });
  expect(await violations()).toEqual([]);
});
