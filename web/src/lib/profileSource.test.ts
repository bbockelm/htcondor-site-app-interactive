import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadProfileState } from './profileSource';
import { json, mockFetch, type Handler } from '../test/fetch';

afterEach(() => {
  vi.unstubAllGlobals();
});

const BUNDLE = {
  allow_custom: true,
  profiles: [
    { id: 'lab', type: 'jupyter', label: 'Bundled lab', cpus: 2, memory_mb: 4096, disk_mb: 4096 },
  ],
};

const QGIS = {
  id: 'qgis',
  type: 'desktop',
  label: 'QGIS desktop',
  description: 'A desktop with QGIS.',
  image: 'docker://hub.example.org/qgis:1',
  cpus: 2,
  memory_mb: 8192,
  disk_mb: 30000,
  gpus: 0,
};

function serve(server: Handler, bundle: unknown = BUNDLE) {
  return mockFetch({
    'GET /api/v1/interactive/profiles': server,
    'GET profiles.json': () => json(bundle),
  });
}

describe('where the profiles come from', () => {
  it("uses the server's list, and only that, when it has one", async () => {
    serve(() => json({ profiles: [QGIS] }));
    const s = await loadProfileState();
    expect(s.config.source).toBe('server');
    expect(s.config.profiles).toEqual([
      {
        source: 'server',
        id: 'qgis',
        type: 'desktop',
        label: 'QGIS desktop',
        description: 'A desktop with QGIS.',
        image: 'docker://hub.example.org/qgis:1',
        cpus: 2,
        memory_mb: 8192,
        disk_mb: 30000,
        gpus: undefined,
      },
    ]);
    expect(s.serverError).toBeUndefined();
  });

  it('uses the bundle when the server has the feature and lists no profiles', async () => {
    serve(() => json({ profiles: [] }));
    const s = await loadProfileState();
    expect(s.config.source).toBe('bundle');
    expect(s.config.profiles.map((p) => p.id)).toEqual(['lab']);
    expect(s.errors).toEqual([]);
    expect(s.serverError).toBeUndefined();
  });

  it('does not use the bundle when the server lists only profiles this app cannot read', async () => {
    serve(() => json({ profiles: [{ id: 'r', type: 'rstudio', label: 'RStudio' }] }));
    const s = await loadProfileState();
    expect(s.config.source).toBe('server');
    expect(s.config.profiles).toEqual([]);
  });

  it('falls back to the bundle on a 404, a server without the feature', async () => {
    serve(() => json({ error: 'no such endpoint' }, 404));
    const s = await loadProfileState();
    expect(s.config.source).toBe('bundle');
    expect(s.config.profiles.map((p) => p.id)).toEqual(['lab']);
    expect(s.errors).toEqual([]);
  });

  it("falls back to the bundle on the web console's page, which older servers answer an unknown path with", async () => {
    serve(
      () =>
        new Response('<!DOCTYPE html><html><head></head><body></body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        }),
    );
    const s = await loadProfileState();
    expect(s.config.source).toBe('bundle');
    expect(s.config.profiles.map((p) => p.id)).toEqual(['lab']);
    expect(s.serverError).toBeUndefined();
  });

  it('shows a 200 that is neither JSON nor the console page', async () => {
    serve(() => new Response('not json', { status: 200, headers: { 'Content-Type': 'text/plain' } }));
    const s = await loadProfileState();
    expect(s.config.source).toBe('server');
    expect(s.serverError).toMatch(/^Could not read this access point's profiles: /);
  });

  it('keeps reporting a broken bundle when the bundle is what is used', async () => {
    serve(() => json({}, 404), { profiles: [{ id: 'x' }] });
    const s = await loadProfileState();
    expect(s.config.source).toBe('bundle');
    expect(s.errors.length).toBeGreaterThan(0);
  });

  it('shows any other failure, and does not fall back', async () => {
    serve(() => json({ error: 'schedd query failed' }, 500));
    const s = await loadProfileState();
    expect(s.serverError).toBe("Could not read this access point's profiles: schedd query failed");
    expect(s.config.source).toBe('server');
    expect(s.config.profiles).toEqual([]);
  });

  it('asks again after a failure a restarting server gives, and not after a refusal', async () => {
    serve(() => json({ error: 'Bad Gateway' }, 502));
    expect((await loadProfileState()).retry).toBe(true);
    serve(() => json({ error: 'not yours' }, 403));
    expect((await loadProfileState()).retry).toBe(false);
  });

  it("governs Custom by the bundle's allow_custom, whatever the source", async () => {
    serve(() => json({ profiles: [QGIS] }), { ...BUNDLE, allow_custom: false });
    expect((await loadProfileState()).config.allowCustom).toBe(false);
    serve(() => json({ profiles: [QGIS] }));
    expect((await loadProfileState()).config.allowCustom).toBe(true);
    serve(() => json({}, 503));
    expect((await loadProfileState()).config.allowCustom).toBe(true);
  });
});
