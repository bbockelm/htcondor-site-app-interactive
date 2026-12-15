// A fetch stand-in for unit tests: routes keyed by "METHOD /path",
// every call recorded. A request no route answers fails the test
// loudly rather than returning something plausible.

import { vi } from 'vitest';

export type Handler = (init: RequestInit | undefined, url: string) => Response | Promise<Response>;

export interface Call {
  method: string;
  url: string;
  init?: RequestInit;
  body?: unknown;
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export function mockFetch(routes: Record<string, Handler>): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      const path = url.split('?')[0];
      let body: unknown;
      if (typeof init?.body === 'string') body = JSON.parse(init.body);
      calls.push({ method, url, init, body });
      const h = routes[`${method} ${path}`];
      if (!h) throw new Error(`unexpected request: ${method} ${url}`);
      return h(init, url);
    }),
  );
  return calls;
}
