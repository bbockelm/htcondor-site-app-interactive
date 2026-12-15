import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from './api';
import { json, mockFetch } from '../test/fetch';

const realLocation = window.location;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Object.defineProperty(window, 'location', { value: realLocation, configurable: true });
});

describe('the API client', () => {
  it('sends the session cookie and asks the same origin', async () => {
    const calls = mockFetch({ 'GET /api/v1/auth/me': () => json({ authenticated: true }) });
    await api.me();
    expect(calls[0].url).toBe('/api/v1/auth/me');
    expect(calls[0].init?.credentials).toBe('include');
  });

  it('sends JSON with a JSON content type', async () => {
    const calls = mockFetch({
      'POST /api/v1/apps': () => json({ id: 'a1', type: 'desktop', job_id: '7.0', state: 'waiting' }, 201),
    });
    await api.apps.create({ type: 'desktop', cpus: 2, memory_mb: 8192, disk_mb: 30000 });
    const headers = calls[0].init?.headers as Record<string, string>;
    expect(headers['Content-Type']).toBe('application/json');
    expect(calls[0].body).toEqual({ type: 'desktop', cpus: 2, memory_mb: 8192, disk_mb: 30000 });
  });

  it("surfaces the server's own message on failure", async () => {
    mockFetch({
      'POST /api/v1/jupyter/instances': () =>
        json({ error: 'JupyterLab sessions are not offered by this access point.' }, 503),
    });
    const err = await api.jupyter
      .create({ cpus: 2, memory_mb: 4096, disk_mb: 4096 })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(503);
    expect((err as ApiError).message).toBe('JupyterLab sessions are not offered by this access point.');
  });

  it('falls back to the status when the body is not JSON', async () => {
    mockFetch({
      'GET /api/v1/apps': () => new Response('<html>bad gateway</html>', { status: 502, statusText: 'Bad Gateway' }),
    });
    await expect(api.apps.list()).rejects.toThrow('Bad Gateway');
  });

  it('sends the browser to log in on a 401', async () => {
    mockFetch({ 'GET /api/v1/apps': () => json({ error: 'no session' }, 401) });
    const assign = vi.fn();
    const loc = { pathname: '/site/x/', search: '?session=a', set href(v: string) { assign(v); } };
    Object.defineProperty(window, 'location', { value: loc, configurable: true });
    await expect(api.apps.list()).rejects.toThrow('Session expired');
    expect(assign).toHaveBeenCalledWith('/login?return_to=%2Fsite%2Fx%2F%3Fsession%3Da');
  });

  it('encodes ids into paths', async () => {
    const calls = mockFetch({
      'DELETE /api/v1/apps/abc%40ap1.example.org': () =>
        json({ id: 'abc@ap1.example.org', type: 'code-server', job_id: '1.0', state: 'ended' }),
      'DELETE /api/v1/jobs/12.0': () => json({}),
    });
    await api.apps.remove('abc@ap1.example.org');
    await api.jobs.remove('12.0');
    expect(calls.map((c) => c.method)).toEqual(['DELETE', 'DELETE']);
  });

  it('reads the lists out of their envelopes, and tolerates a missing one', async () => {
    mockFetch({
      'GET /api/v1/jupyter/instances': () => json({ instances: null }),
      'GET /api/v1/apps': () => json({}),
      'GET /api/v1/interactive/terminal': () => json({ terminals: [{ job_id: '3.0' }] }),
    });
    expect(await api.jupyter.list()).toEqual([]);
    expect(await api.apps.list()).toEqual([]);
    expect((await api.terminals.list())[0].job_id).toBe('3.0');
  });

  describe('JupyterLab readiness', () => {
    const proxy = '/api/v1/jupyter/instances/i1/proxy/';
    const probe = (status: number) =>
      mockFetch({ 'GET /api/v1/jupyter/instances/i1/proxy/api/status': () => new Response('', { status }) });

    it('asks jupyter_server’s status route through the proxy', async () => {
      const calls = probe(200);
      expect(await api.jupyter.ready(proxy)).toBe(true);
      expect(calls[0].url).toBe('/api/v1/jupyter/instances/i1/proxy/api/status');
    });

    it('counts a 4xx other than 401 as serving', async () => {
      probe(403);
      expect(await api.jupyter.ready(proxy)).toBe(true);
    });

    it('is not ready on 401, 5xx or a network error', async () => {
      probe(401);
      expect(await api.jupyter.ready(proxy)).toBe(false);
      probe(502);
      expect(await api.jupyter.ready(proxy)).toBe(false);
      vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('network'))));
      expect(await api.jupyter.ready(proxy)).toBe(false);
    });
  });
});
