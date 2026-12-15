import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSummary } from '../lib/api';
import { Progress } from './Progress';
import { json, mockFetch } from '../test/fetch';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-14T12:00:00Z') });
  // No jitter: the waits below are counted out.
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  localStorage.clear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const $ = (testid: string) => container.querySelector<HTMLElement>(`[data-testid="${testid}"]`);

function app(over: Partial<AppSummary> = {}): AppSummary {
  return { id: 'a1', type: 'code-server', job_id: '42.0', state: 'waiting', submitted: 1765706400, ...over };
}

/** The progress view of app a1, with /apps/a1 answering `reply.current` and its job `job.current`. */
async function show(reply: { current: () => Response | Promise<Response> }, job: Record<string, unknown> = {}) {
  let apps = 0;
  mockFetch({
    'GET /api/v1/apps/a1': () => {
      apps += 1;
      return reply.current();
    },
    'GET /api/v1/jobs/42.0': () => json({ QDate: 1765706400, ...job }),
  });
  await act(async () => {
    root.render(<Progress kind="vscode" id="a1" onDone={() => {}} />);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  return { asked: () => apps };
}

const wait = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

describe('the progress view through a restart of the server', () => {
  it('says it is reconnecting, keeps asking, and does not call the session ended', async () => {
    const reply: { current: () => Response | Promise<Response> } = { current: () => json(app()) };
    const v = await show(reply);
    expect($('progress-phase')?.textContent).toMatch(/Waiting for a slot/);

    reply.current = () => json({ error: 'Bad Gateway' }, 502);
    await wait(3_000);
    expect($('reconnecting')?.textContent).toBe('Reconnecting to the server…');
    expect($('ended')).toBeNull();

    reply.current = () => json({ error: 'not found' }, 404);
    await wait(6_000);
    await wait(10_000);
    expect($('ended')).toBeNull();
    expect($('reconnecting')).not.toBeNull();
    const asked = v.asked();

    reply.current = () => json(app({ state: 'starting' }));
    await wait(10_000);
    expect(v.asked()).toBeGreaterThan(asked);
    expect($('reconnecting')).toBeNull();
    expect($('progress-phase')?.textContent).toMatch(/starting up/);
  });

  it('calls it ended once the 404s go on', async () => {
    const reply: { current: () => Response | Promise<Response> } = { current: () => json(app()) };
    await show(reply);
    reply.current = () => json({ error: 'not found' }, 404);
    for (let i = 0; i < 6; i++) await wait(10_000);
    expect($('ended')).not.toBeNull();
    expect($('reconnecting')).toBeNull();
  });
});

describe('the progress view of an old or mistyped link', () => {
  it('says within seconds that there is no such session', async () => {
    await show({ current: () => json({ error: 'app not found' }, 404) });
    expect($('ended')).toBeNull();
    await wait(6_000);
    expect($('ended')?.textContent).toBe(
      'There is no such session here. It may have ended, or the link may be old.',
    );
  });
});

describe('the progress view of a session sending its files', () => {
  it('reads as submitting, not as held', async () => {
    await show(
      { current: () => json(app({ state: 'held', detail: 'Spooling input data files' })) },
      { JobStatus: 5, HoldReasonCode: 16, QDate: Date.now() / 1000 - 60 },
    );
    expect($('held')).toBeNull();
    expect($('progress-phase')?.textContent).toBe('Submitted. Sending the session’s files…');
    expect(container.querySelector('[aria-current="step"]')?.textContent).toMatch(/Submitted/);
  });

  it('shows files that never finished as a hold, with Stop', async () => {
    await show(
      { current: () => json(app({ state: 'held', detail: 'Spooling input data files' })) },
      { JobStatus: 5, HoldReasonCode: 16, QDate: Date.now() / 1000 - 20 * 60 },
    );
    expect($('held')?.textContent).toMatch(/The session’s files never finished uploading\./);
    expect(container.querySelector('.actions button')?.textContent).toMatch(/Stop/);
  });

  it('still shows a real hold, in the server’s words', async () => {
    await show(
      { current: () => json(app({ state: 'held', detail: 'Over the memory it asked for' })) },
      { JobStatus: 5, HoldReasonCode: 34 },
    );
    expect($('held')?.textContent).toMatch(/Over the memory it asked for/);
  });
});
