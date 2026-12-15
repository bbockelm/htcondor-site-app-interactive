import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppSummary, JupyterInstance, TerminalSummary } from './api';
import {
  compareSessions,
  consolePath,
  fetchSession,
  fromApp,
  fromJupyter,
  fromTerminal,
  jobPagePath,
  launch,
  launchRequest,
  listSessions,
  offeredKinds,
  openPath,
  stopSession,
  type Session,
} from './sessions';
import { json, mockFetch } from '../test/fetch';

afterEach(() => {
  vi.unstubAllGlobals();
});

function jupyter(over: Partial<JupyterInstance> = {}): JupyterInstance {
  return {
    instance_id: 'j1',
    cluster_id: '41',
    job_id: '41.0',
    owner: 'alice',
    created_at: '2026-12-14T10:00:00Z',
    connected: false,
    proxy_path: '/api/v1/jupyter/instances/j1/proxy/',
    ...over,
  };
}

function app(over: Partial<AppSummary> = {}): AppSummary {
  return { id: 'a1', type: 'code-server', job_id: '42.0', state: 'waiting', submitted: 1765706400, ...over };
}

function terminal(over: Partial<TerminalSummary> = {}): TerminalSummary {
  return {
    instance_id: 't1',
    job_id: '43.0',
    cluster_id: 43,
    proc_id: 0,
    batch_name: 'interactive-t1',
    job_status: 1,
    kind: 'terminal',
    submitted_at: '2026-12-14T09:00:00Z',
    ...over,
  };
}

describe('which kinds this access point offers', () => {
  it('lists what /auth/me names, in its order', () => {
    expect(offeredKinds({ interactive: ['terminal', 'jupyter'] })).toEqual(['terminal', 'jupyter']);
  });

  it('offers a desktop only where the server names one', () => {
    expect(offeredKinds({ interactive: ['jupyter', 'vscode', 'terminal'] })).not.toContain('desktop');
    expect(offeredKinds({ interactive: ['jupyter', 'vscode', 'terminal', 'desktop'] })).toContain(
      'desktop',
    );
  });

  it('reads an absent field as an old server, which offered its three', () => {
    // Not as "offers none": that hid every app from callers of an old server.
    expect(offeredKinds({})).toEqual(['jupyter', 'vscode', 'terminal']);
    expect(offeredKinds({ interactive: null })).toEqual(['jupyter', 'vscode', 'terminal']);
    expect(offeredKinds(null)).toEqual(['jupyter', 'vscode', 'terminal']);
  });

  it('reads an empty list as a site that offers none', () => {
    expect(offeredKinds({ interactive: [] })).toEqual([]);
  });

  it('ignores names it does not know, and repeats', () => {
    expect(offeredKinds({ interactive: ['rstudio', 'vscode', 'vscode'] })).toEqual(['vscode']);
  });
});

describe('turning each family into one shape', () => {
  it('JupyterLab: queued, starting, connected, held', () => {
    expect(fromJupyter(jupyter({ job_status: 1 })).phase).toBe('waiting');
    expect(fromJupyter(jupyter({ job_status: 2 })).phase).toBe('starting');
    // Executing, but the helper has not dialed back: nothing to open yet.
    expect(fromJupyter(jupyter({ job_status: 2, job_current_start_executing_date: 5 })).phase).toBe(
      'starting',
    );
    expect(
      fromJupyter(jupyter({ job_status: 2, job_current_start_executing_date: 5, connected: true })).phase,
    ).toBe('running');
    const held = fromJupyter(jupyter({ job_status: 5, hold_reason: 'Image pull failed', hold_reason_code: 13 }));
    expect(held.phase).toBe('held');
    expect(held.detail).toBe('Image pull failed');
  });

  it('JupyterLab: a hold for spooling input is the submit still going', () => {
    expect(fromJupyter(jupyter({ job_status: 5, hold_reason_code: 16 })).phase).toBe('submitted');
  });

  it('JupyterLab: no job status yet is "submitted", and the job id comes from the cluster', () => {
    const s = fromJupyter(jupyter({ job_id: undefined }));
    expect(s.phase).toBe('submitted');
    expect(s.jobId).toBe('41.0');
    expect(s.submittedAt).toBe(Date.parse('2026-12-14T10:00:00Z'));
  });

  it('apps: code-server is VS Code, desktop is a desktop, anything else is not ours', () => {
    expect(fromApp(app())?.kind).toBe('vscode');
    expect(fromApp(app({ type: 'desktop' }))?.kind).toBe('desktop');
    expect(fromApp(app({ type: 'rstudio' }))).toBeUndefined();
  });

  it('apps: states, and the queue date in milliseconds', () => {
    expect(fromApp(app({ state: 'running' }))?.phase).toBe('running');
    expect(fromApp(app({ state: 'starting' }))?.phase).toBe('starting');
    expect(fromApp(app({ state: 'ended' }))?.phase).toBe('ended');
    const held = fromApp(app({ state: 'held', detail: 'Over memory' }))!;
    expect(held.phase).toBe('held');
    expect(held.detail).toBe('Over memory');
    expect(fromApp(app())?.submittedAt).toBe(1765706400 * 1000);
  });

  it('terminals: by job id, and a named session carries its name', () => {
    const t = fromTerminal(terminal({ job_status: 2, job_current_start_executing_date: 9 }));
    expect(t.id).toBe('43.0');
    expect(t.phase).toBe('running');
    expect(fromTerminal(terminal({ kind: 'session', name: 'build' })).name).toBe('build');
    // Matched but still copying input.
    expect(fromTerminal(terminal({ job_status: 2 })).phase).toBe('starting');
    expect(fromTerminal(terminal({ job_status: 4 })).phase).toBe('ended');
  });
});

describe('the order of the list', () => {
  const s = (id: string, submittedAt?: number): Session => ({ kind: 'vscode', id, phase: 'running', submittedAt });

  it('is newest first, with a session not yet dated at the top', () => {
    const sorted = [s('old', 1), s('new', 3), s('undated'), s('mid', 2)].sort(compareSessions);
    expect(sorted.map((x) => x.id)).toEqual(['undated', 'new', 'mid', 'old']);
  });

  it('is total: ties do not depend on arrival order', () => {
    const a = [s('b', 5), s('a', 5), s('c', 5)].sort(compareSessions).map((x) => x.id);
    const b = [s('c', 5), s('b', 5), s('a', 5)].sort(compareSessions).map((x) => x.id);
    expect(a).toEqual(b);
  });
});

describe('listing every session', () => {
  it('asks all three families, merges, drops ended, and sorts', async () => {
    mockFetch({
      'GET /api/v1/jupyter/instances': () =>
        json({ instances: [jupyter({ job_status: 1, created_at: '2026-12-14T11:00:00Z' })] }),
      'GET /api/v1/apps': () =>
        json({
          apps: [
            app({ id: 'd1', type: 'desktop', submitted: Date.parse('2026-12-14T12:00:00Z') / 1000 }),
            app({ id: 'gone', state: 'ended' }),
            app({ id: 'x', type: 'something-new' }),
          ],
        }),
      'GET /api/v1/interactive/terminal': () => json({ terminals: [terminal()] }),
    });
    const r = await listSessions();
    expect(r.errors).toEqual([]);
    expect(r.sessions.map((s) => `${s.kind}:${s.id}`)).toEqual(['desktop:d1', 'jupyter:j1', 'terminal:43.0']);
  });

  it('shows what it could read when one family fails, and says which', async () => {
    mockFetch({
      'GET /api/v1/jupyter/instances': () => json({ error: 'registry unavailable' }, 500),
      'GET /api/v1/apps': () => json({ apps: [app()] }),
      'GET /api/v1/interactive/terminal': () => json({ terminals: [] }),
    });
    const r = await listSessions();
    expect(r.sessions).toHaveLength(1);
    expect(r.errors).toEqual(['Could not list JupyterLab sessions: registry unavailable']);
  });

  it('says nothing about a family the server does not have at all', async () => {
    mockFetch({
      'GET /api/v1/jupyter/instances': () => json({ instances: [] }),
      'GET /api/v1/apps': () => json({ error: 'not found' }, 404),
      'GET /api/v1/interactive/terminal': () => json({ terminals: [] }),
    });
    expect((await listSessions()).errors).toEqual([]);
  });
});

describe('opening a session', () => {
  // The console's routes: webapi/frontend/src/app/interactive/<kind>/[id].
  it('goes to the console page for its kind, by the id that page takes', () => {
    expect(consolePath(fromJupyter(jupyter()))).toBe('/interactive/jupyter/j1');
    expect(consolePath(fromApp(app())!)).toBe('/interactive/vscode/a1');
    expect(consolePath(fromApp(app({ id: 'd9', type: 'desktop' }))!)).toBe('/interactive/desktop/d9');
    expect(consolePath(fromTerminal(terminal()))).toBe('/interactive/terminal/43.0');
  });

  it('encodes a multi-AP id', () => {
    expect(consolePath({ kind: 'vscode', id: 'abc@ap2.example.org' })).toBe(
      '/interactive/vscode/abc%40ap2.example.org',
    );
  });

  it('opens full-frame, on the same page', () => {
    expect(openPath(fromJupyter(jupyter()))).toBe('/interactive/jupyter/j1?frame=full');
    expect(openPath({ kind: 'desktop', id: 'd@ap2' })).toBe('/interactive/desktop/d%40ap2?frame=full');
  });

  it("links a job to the console's job page, encoded", () => {
    expect(jobPagePath('41.0')).toBe('/jobs/41.0');
    expect(jobPagePath('41.0@ap2.example.org')).toBe('/jobs/41.0%40ap2.example.org');
    expect(jobPagePath('1.0/../x')).toBe('/jobs/1.0%2F..%2Fx');
  });
});

describe('stopping a session', () => {
  it('ends an app through its own route', async () => {
    const calls = mockFetch({ 'DELETE /api/v1/apps/d1': () => json(app({ id: 'd1', state: 'ended' })) });
    await stopSession(fromApp(app({ id: 'd1', type: 'desktop' }))!);
    expect(calls).toHaveLength(1);
  });

  it('removes the job of a JupyterLab session or a terminal', async () => {
    const calls = mockFetch({
      'DELETE /api/v1/jobs/41.0': () => json({}),
      'DELETE /api/v1/jobs/43.0': () => json({}),
    });
    await stopSession(fromJupyter(jupyter()));
    await stopSession(fromTerminal(terminal()));
    expect(calls.map((c) => c.url)).toEqual(['/api/v1/jobs/41.0', '/api/v1/jobs/43.0']);
  });

  it('refuses, in words, to stop a session with no job yet', async () => {
    await expect(
      stopSession(fromJupyter(jupyter({ job_id: undefined, cluster_id: undefined }))),
    ).rejects.toThrow(/no job yet/);
  });
});

describe('watching one session start', () => {
  it('JupyterLab is ready only when the lab answers, not when the helper connects', async () => {
    let status = 502;
    mockFetch({
      'GET /api/v1/jupyter/instances/j1': () =>
        json(jupyter({ job_status: 2, job_current_start_executing_date: 1, connected: true })),
      'GET /api/v1/jupyter/instances/j1/proxy/api/status': () => new Response('', { status }),
    });
    expect((await fetchSession('jupyter', 'j1'))?.phase).toBe('starting');
    status = 200;
    expect((await fetchSession('jupyter', 'j1'))?.phase).toBe('ready');
  });

  it('a JupyterLab session the server has reaped is gone', async () => {
    mockFetch({ 'GET /api/v1/jupyter/instances/j1': () => json({ error: 'Jupyter instance has ended' }, 404) });
    expect(await fetchSession('jupyter', 'j1')).toBeUndefined();
  });

  it('an app that the probing GET calls running is ready', async () => {
    mockFetch({
      'GET /api/v1/apps/d1': () => json(app({ id: 'd1', type: 'desktop', state: 'running' })),
    });
    expect((await fetchSession('desktop', 'd1'))?.phase).toBe('ready');
  });

  it('an app still binding its socket is starting', async () => {
    mockFetch({
      'GET /api/v1/apps/a1': () => json(app({ state: 'starting' })),
    });
    expect((await fetchSession('vscode', 'a1'))?.phase).toBe('starting');
  });

  it('a running terminal is ready, and a missing one is gone', async () => {
    mockFetch({
      'GET /api/v1/interactive/terminal': () =>
        json({ terminals: [terminal({ job_status: 2, job_current_start_executing_date: 3 })] }),
    });
    expect((await fetchSession('terminal', '43.0'))?.phase).toBe('ready');
    expect(await fetchSession('terminal', '99.0')).toBeUndefined();
  });

  it('lets other failures through, for the view to report and retry', async () => {
    mockFetch({ 'GET /api/v1/apps/a1': () => json({ error: 'schedd query failed' }, 502) });
    await expect(fetchSession('vscode', 'a1')).rejects.toThrow('schedd query failed');
  });
});

describe('starting a session', () => {
  it('a desktop goes to /apps in the agreed shape', () => {
    expect(
      launchRequest({
        kind: 'desktop',
        image: 'docker://hub.osg-htc.org/bbockelm_public/qgis-desktop-poc:20261214',
        cpus: 2,
        memory_mb: 8192,
        disk_mb: 30000,
      }),
    ).toEqual({
      path: '/apps',
      body: {
        type: 'desktop',
        image: 'docker://hub.osg-htc.org/bbockelm_public/qgis-desktop-poc:20261214',
        cpus: 2,
        memory_mb: 8192,
        disk_mb: 30000,
        submit_lines: undefined,
      },
    });
  });

  it('VS Code is the app type code-server, and an app is never sent a GPU', () => {
    const r = launchRequest({ kind: 'vscode', cpus: 1, memory_mb: 4096, disk_mb: 10240, gpus: 1 });
    expect(r.path).toBe('/apps');
    expect(r.body.type).toBe('code-server');
    expect(r.body).not.toHaveProperty('gpus');
    expect(r.body.image).toBeUndefined();
  });

  it('JupyterLab and terminals take a GPU; a terminal takes no image', () => {
    const j = launchRequest({ kind: 'jupyter', image: 'img', cpus: 4, memory_mb: 16384, disk_mb: 20480, gpus: 1 });
    expect(j.path).toBe('/jupyter/instances');
    expect(j.body.gpus).toBe(1);
    const t = launchRequest({ kind: 'terminal', image: 'ignored', cpus: 1, memory_mb: 2048, disk_mb: 8192, gpus: 2 });
    expect(t.path).toBe('/interactive/terminal');
    expect(t.body.gpus).toBe(2);
    expect(t.body).not.toHaveProperty('image');
  });

  it('sends extra submit lines trimmed, and none when blank', () => {
    expect(
      launchRequest({ kind: 'terminal', cpus: 1, memory_mb: 1, disk_mb: 1, submit_lines: '  +Project = "x"\n' }).body
        .submit_lines,
    ).toBe('+Project = "x"');
    expect(
      launchRequest({ kind: 'terminal', cpus: 1, memory_mb: 1, disk_mb: 1, submit_lines: '  ' }).body.submit_lines,
    ).toBeUndefined();
  });

  it('a server profile is sent by name, with nothing it controls', () => {
    expect(launchRequest({ kind: 'jupyter', profile: 'jupyter_gpu' })).toEqual({
      path: '/jupyter/instances',
      body: { profile: 'jupyter_gpu' },
    });
    expect(launchRequest({ kind: 'desktop', profile: 'qgis' })).toEqual({
      path: '/apps',
      body: { type: 'desktop', profile: 'qgis' },
    });
    expect(launchRequest({ kind: 'vscode', profile: 'code' })).toEqual({
      path: '/apps',
      body: { type: 'code-server', profile: 'code' },
    });
    expect(launchRequest({ kind: 'terminal', profile: 'shell' })).toEqual({
      path: '/interactive/terminal',
      body: { profile: 'shell' },
    });
  });

  it('puts exactly the profile name on the wire for a server profile', async () => {
    const calls = mockFetch({
      'POST /api/v1/apps': () => json(app({ id: 'd8', type: 'desktop', job_id: '80.0' }), 201),
      'POST /api/v1/jupyter/instances': () =>
        json({ instance_id: 'j8', cluster_id: '81', proxy_path: '/api/v1/jupyter/instances/j8/proxy/' }, 201),
    });
    await launch({ kind: 'desktop', profile: 'qgis' });
    const { session: j } = await launch({ kind: 'jupyter', profile: 'lab' });
    expect(calls.map((c) => c.init?.body)).toEqual([
      '{"type":"desktop","profile":"qgis"}',
      '{"profile":"lab"}',
    ]);
    expect(j.image).toBeUndefined();
  });

  it('returns the id each kind is watched and opened by', async () => {
    const calls = mockFetch({
      'POST /api/v1/jupyter/instances': () =>
        json({ instance_id: 'j7', cluster_id: '70', proxy_path: '/api/v1/jupyter/instances/j7/proxy/' }, 201),
      'POST /api/v1/apps': () => json(app({ id: 'd7', type: 'desktop', job_id: '71.0' }), 201),
      'POST /api/v1/interactive/terminal': () =>
        json({ instance_id: 't7', cluster_id: 72, proc_id: 0, job_id: '72.0', batch_name: 'b' }, 201),
    });
    const { session: j } = await launch({ kind: 'jupyter', cpus: 2, memory_mb: 4096, disk_mb: 4096 });
    expect([j.id, j.jobId]).toEqual(['j7', '70.0']);
    const { session: d } = await launch({
      kind: 'desktop',
      image: 'x.sif',
      cpus: 2,
      memory_mb: 8192,
      disk_mb: 30000,
    });
    expect([d.kind, d.id, d.jobId]).toEqual(['desktop', 'd7', '71.0']);
    const { session: t } = await launch({ kind: 'terminal', cpus: 1, memory_mb: 1024, disk_mb: 8192 });
    expect([t.id, t.jobId]).toEqual(['72.0', '72.0']);
    expect(calls.map((c) => c.body)).toEqual([
      { cpus: 2, memory_mb: 4096, disk_mb: 4096 },
      { type: 'desktop', image: 'x.sif', cpus: 2, memory_mb: 8192, disk_mb: 30000 },
      { cpus: 1, memory_mb: 1024, disk_mb: 8192 },
    ]);
  });
});

describe('naming a session', () => {
  const unknownField = () => json({ error: 'invalid JSON: json: unknown field "display_name"' }, 400);

  it('sends a name only when there is one, trimmed', () => {
    const named = launchRequest({ kind: 'jupyter', profile: 'lab', display_name: '  thesis plots ' });
    expect(named.body).toEqual({ profile: 'lab', display_name: 'thesis plots' });
    expect(launchRequest({ kind: 'jupyter', profile: 'lab', display_name: '   ' }).body).toEqual({
      profile: 'lab',
    });
    const app = launchRequest({ kind: 'desktop', cpus: 1, memory_mb: 1, disk_mb: 1, display_name: 'maps' });
    expect(app.body.display_name).toBe('maps');
    const term = launchRequest({ kind: 'terminal', cpus: 1, memory_mb: 1, disk_mb: 1 });
    expect(term.body).not.toHaveProperty('display_name');
  });

  it('reads the name each family reports, and none where there is none', () => {
    expect(fromJupyter(jupyter({ display_name: 'a' })).displayName).toBe('a');
    expect(fromApp(app({ display_name: 'b' }))?.displayName).toBe('b');
    expect(fromTerminal(terminal({ display_name: 'c' })).displayName).toBe('c');
    expect(fromJupyter(jupyter()).displayName).toBeUndefined();
    expect(fromApp(app({ display_name: '' }))?.displayName).toBeUndefined();
  });

  it('keeps the session when an older server refuses the name: once more, without it', async () => {
    const calls = mockFetch({
      'POST /api/v1/jupyter/instances': (init) =>
        String(init?.body).includes('display_name')
          ? unknownField()
          : json({ instance_id: 'j9', cluster_id: '90', proxy_path: '/p/' }, 201),
    });
    const r = await launch({ kind: 'jupyter', profile: 'lab', display_name: 'thesis' });
    expect(calls.map((c) => c.body)).toEqual([{ profile: 'lab', display_name: 'thesis' }, { profile: 'lab' }]);
    expect(r.nameNotSaved).toBe(true);
    expect(r.session.id).toBe('j9');
    expect(r.session.displayName).toBeUndefined();
  });

  it('does the same for a terminal', async () => {
    const calls = mockFetch({
      'POST /api/v1/interactive/terminal': (init) =>
        String(init?.body).includes('display_name')
          ? unknownField()
          : json({ instance_id: 't9', cluster_id: 91, proc_id: 0, job_id: '91.0', batch_name: 'b' }, 201),
    });
    const r = await launch({ kind: 'terminal', cpus: 1, memory_mb: 1024, disk_mb: 8192, display_name: 'x' });
    expect(calls).toHaveLength(2);
    expect(r).toMatchObject({ nameNotSaved: true, session: { id: '91.0' } });
  });

  it('retries only a refusal of the name, and only once', async () => {
    let calls = mockFetch({
      'POST /api/v1/jupyter/instances': () => json({ error: 'cpus must be between 1 and 64' }, 400),
    });
    await expect(launch({ kind: 'jupyter', profile: 'lab', display_name: 'n' })).rejects.toThrow('cpus');
    expect(calls).toHaveLength(1);
    // Refused again without the name: that refusal is the one shown.
    calls = mockFetch({
      'POST /api/v1/jupyter/instances': (init) =>
        String(init?.body).includes('display_name')
          ? unknownField()
          : json({ error: 'JupyterLab sessions are not offered' }, 503),
    });
    await expect(launch({ kind: 'jupyter', profile: 'lab', display_name: 'n' })).rejects.toThrow(
      'not offered',
    );
    expect(calls).toHaveLength(2);
    // No name asked for: a 400 that happens to mention the field is not retried.
    calls = mockFetch({ 'POST /api/v1/jupyter/instances': () => unknownField() });
    await expect(launch({ kind: 'jupyter', profile: 'lab' })).rejects.toThrow('display_name');
    expect(calls).toHaveLength(1);
  });

  it('reports a stored name as saved', async () => {
    mockFetch({
      'POST /api/v1/apps': () => json(app({ id: 'd5', type: 'desktop', display_name: 'maps' }), 201),
    });
    const r = await launch({ kind: 'desktop', profile: 'qgis', display_name: 'maps' });
    expect(r.nameNotSaved).toBe(false);
    expect(r.session.displayName).toBe('maps');
  });
});
