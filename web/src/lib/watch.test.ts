import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppSummary, TerminalSummary } from './api';
import { MAX_BACKOFF_MS } from './reconnect';
import { nextPollMs, pollSession, startWatch, type Watch } from './watch';
import { json, mockFetch } from '../test/fetch';

afterEach(() => {
  vi.unstubAllGlobals();
});

const T = Date.parse('2026-12-14T12:00:00Z');
const at = (s: number) => T + s * 1000;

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
    ...over,
  };
}

/** /apps/a1 answering whatever `reply` says at the time. */
function appRoute(reply: { current: () => Response | Promise<Response> }) {
  mockFetch({ 'GET /api/v1/apps/a1': () => reply.current() });
}

/** A watch that has seen the app waiting, at `t` seconds. */
async function seenWaiting(reply: { current: () => Response | Promise<Response> }, t = 0) {
  reply.current = () => json(app());
  return pollSession(startWatch(), 'vscode', 'a1', at(t));
}

const notFound = () => json({ error: 'not found' }, 404);

describe('when a session has ended', () => {
  it('not after one 404: a restarting server answers that too', async () => {
    const reply = { current: notFound };
    appRoute(reply);
    let w = await seenWaiting(reply);
    reply.current = notFound;
    w = await pollSession(w, 'vscode', 'a1', at(3));
    expect(w.ended).toBe(false);
    expect(w.reconnecting).toBe(true);
    // What it last was is still shown.
    expect(w.session?.phase).toBe('waiting');
  });

  it('not after three quick 404s either: they must span a while', async () => {
    const reply = { current: notFound };
    appRoute(reply);
    let w = await seenWaiting(reply);
    reply.current = notFound;
    for (const t of [3, 6, 9]) w = await pollSession(w, 'vscode', 'a1', at(t));
    expect(w.ended).toBe(false);
  });

  it('after 404s that go on, three or more over twenty seconds', async () => {
    const reply = { current: notFound };
    appRoute(reply);
    let w = await seenWaiting(reply);
    reply.current = notFound;
    w = await pollSession(w, 'vscode', 'a1', at(3));
    w = await pollSession(w, 'vscode', 'a1', at(13));
    expect(w.ended).toBe(false);
    w = await pollSession(w, 'vscode', 'a1', at(23));
    expect(w.ended).toBe(true);
  });

  it('an answer in between starts the count again', async () => {
    const reply = { current: notFound };
    appRoute(reply);
    let w = await seenWaiting(reply);
    reply.current = notFound;
    w = await pollSession(w, 'vscode', 'a1', at(3));
    w = await pollSession(w, 'vscode', 'a1', at(13));
    reply.current = () => json(app());
    w = await pollSession(w, 'vscode', 'a1', at(18));
    reply.current = notFound;
    w = await pollSession(w, 'vscode', 'a1', at(23));
    w = await pollSession(w, 'vscode', 'a1', at(33));
    expect(w.ended).toBe(false);
  });

  it('other failures in between do not reset the count, nor add to it', async () => {
    const reply = { current: notFound };
    appRoute(reply);
    let w = await seenWaiting(reply);
    reply.current = notFound;
    w = await pollSession(w, 'vscode', 'a1', at(3));
    reply.current = () => json({ error: 'Bad Gateway' }, 502);
    w = await pollSession(w, 'vscode', 'a1', at(8));
    reply.current = notFound;
    w = await pollSession(w, 'vscode', 'a1', at(13));
    expect(w.absence.misses).toBe(2);
    w = await pollSession(w, 'vscode', 'a1', at(23));
    expect(w.ended).toBe(true);
  });

  it('at once when the server reports it ended or removed', async () => {
    const reply = { current: notFound };
    appRoute(reply);
    let w = await seenWaiting(reply);
    reply.current = () => json(app({ state: 'ended', detail: 'removed' }));
    w = await pollSession(w, 'vscode', 'a1', at(3));
    expect(w.ended).toBe(true);

    mockFetch({
      'GET /api/v1/interactive/terminal': () => json({ terminals: [terminal({ job_status: 3 })] }),
    });
    expect((await pollSession(startWatch(), 'terminal', '43.0', at(0))).ended).toBe(true);
  });

  it('a terminal missing from the list counts like a 404', async () => {
    let terms = [terminal()];
    mockFetch({ 'GET /api/v1/interactive/terminal': () => json({ terminals: terms }) });
    let w = await pollSession(startWatch(), 'terminal', '43.0', at(0));
    terms = [];
    w = await pollSession(w, 'terminal', '43.0', at(3));
    expect(w.ended).toBe(false);
    w = await pollSession(w, 'terminal', '43.0', at(13));
    w = await pollSession(w, 'terminal', '43.0', at(23));
    expect(w.ended).toBe(true);
  });

  it('a session just launched may be missing at first, without "reconnecting"', async () => {
    mockFetch({ 'GET /api/v1/interactive/terminal': () => json({ terminals: [] }) });
    const w = await pollSession(startWatch({ kind: 'terminal', id: '43.0', phase: 'submitted' }), 'terminal', '43.0', at(0));
    expect(w.ended).toBe(false);
    expect(w.reconnecting).toBe(false);
  });
});

describe('when the server does not answer', () => {
  it('keeps polling through 5xx, with backoff capped at ten seconds', async () => {
    const reply = { current: notFound };
    appRoute(reply);
    let w: Watch = await seenWaiting(reply);
    expect(nextPollMs(w, 3_000)).toBe(3_000);
    const waits: number[] = [];
    for (const [i, status] of [502, 503, 500, 504, 502].entries()) {
      reply.current = () => json({ error: 'Bad Gateway' }, status);
      w = await pollSession(w, 'vscode', 'a1', at(3 + i * 10));
      expect(w.ended).toBe(false);
      expect(w.reconnecting).toBe(true);
      expect(w.error).toBeUndefined();
      waits.push(nextPollMs(w, 3_000));
    }
    expect(waits).toEqual([6_000, MAX_BACKOFF_MS, MAX_BACKOFF_MS, MAX_BACKOFF_MS, MAX_BACKOFF_MS]);
    expect(w.session?.phase).toBe('waiting');

    reply.current = () => json(app({ state: 'starting' }));
    w = await pollSession(w, 'vscode', 'a1', at(60));
    expect(w.reconnecting).toBe(false);
    expect(w.session?.phase).toBe('starting');
    expect(nextPollMs(w, 3_000)).toBe(3_000);
  });

  it('keeps polling through network errors and pages that are not the API', async () => {
    const reply: { current: () => Response | Promise<Response> } = { current: notFound };
    appRoute(reply);
    let w = await seenWaiting(reply);
    reply.current = () => Promise.reject(new TypeError('Failed to fetch'));
    w = await pollSession(w, 'vscode', 'a1', at(3));
    expect(w.ended).toBe(false);
    expect(w.reconnecting).toBe(true);
    // The console's HTML from a server still starting, with a 200.
    reply.current = () => new Response('<!doctype html><html></html>', { status: 200 });
    w = await pollSession(w, 'vscode', 'a1', at(6));
    expect(w.ended).toBe(false);
    expect(w.reconnecting).toBe(true);
  });

  it("says what the server said once it has not answered for a minute", async () => {
    const reply = { current: notFound };
    appRoute(reply);
    let w = await seenWaiting(reply);
    reply.current = () => json({ error: 'schedd query failed' }, 502);
    w = await pollSession(w, 'vscode', 'a1', at(3));
    expect(w.error).toBeUndefined();
    w = await pollSession(w, 'vscode', 'a1', at(64));
    expect(w.error).toBe('schedd query failed');
    expect(w.ended).toBe(false);
  });

  it('shows a refusal at once: that is not a restart', async () => {
    const reply = { current: notFound };
    appRoute(reply);
    let w = await seenWaiting(reply);
    reply.current = () => json({ error: 'not yours' }, 403);
    w = await pollSession(w, 'vscode', 'a1', at(3));
    expect(w.reconnecting).toBe(false);
    expect(w.error).toBe('not yours');
    expect(w.ended).toBe(false);
  });
});
