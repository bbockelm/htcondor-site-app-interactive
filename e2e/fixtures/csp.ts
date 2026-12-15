import type { Page } from '@playwright/test';

/**
 * Record every Content-Security-Policy violation the page reports.
 *
 * A blocked script, stylesheet, image or fetch does not throw anywhere
 * a test would see: the browser drops it and fires this event. Reading
 * the list at the end of a test is the only way to know the bundle did
 * everything it meant to under the server's real policy.
 */
export async function watchCsp(page: Page): Promise<() => Promise<string[]>> {
  const fromConsole: string[] = [];
  page.on('console', (m) => {
    if (/Content Security Policy/i.test(m.text())) fromConsole.push(m.text());
  });
  await page.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      window.__cspViolations!.push(`${e.violatedDirective} blocked ${e.blockedURI || '(inline)'}`);
    });
  });
  return async () => {
    const inPage = await page.evaluate(() => window.__cspViolations ?? []).catch(() => []);
    return [...inPage, ...fromConsole];
  };
}
