import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WhyWaiting } from './WhyWaiting';
import { json, mockFetch } from '../test/fetch';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const $ = (testid: string) => container.querySelector<HTMLElement>(`[data-testid="${testid}"]`);

async function open() {
  await act(async () => {
    const d = $('why-waiting') as HTMLDetailsElement;
    d.open = true;
    d.dispatchEvent(new Event('toggle'));
  });
}

describe('why a session is waiting', () => {
  it('asks the server only when opened, and answers in words', async () => {
    const calls = mockFetch({
      'GET /api/v1/jobs/41.0%40ap2/match-analysis': () =>
        json({
          job_id: '41.0',
          result: { total_slots: 12, full_matches: 3, predicates: [], narrowing_predicate_index: -1 },
        }),
    });
    act(() => root.render(<WhyWaiting jobId="41.0@ap2" />));
    expect(($('why-waiting') as HTMLDetailsElement).open).toBe(false);
    expect(calls).toHaveLength(0);
    await open();
    expect(calls).toHaveLength(1);
    expect($('why-answer')!.textContent).toContain('3 of the 12 slots in the pool can run this session.');
    expect($('why-job-link')!.getAttribute('href')).toBe('/jobs/41.0%40ap2');
  });

  it('says so when this access point cannot answer', async () => {
    mockFetch({ 'GET /api/v1/jobs/41.0/match-analysis': () => json({ error: 'not found' }, 404) });
    act(() => root.render(<WhyWaiting jobId="41.0" />));
    await open();
    expect($('why-answer')!.textContent).toBe('This access point cannot answer that.');
  });

  it("shows the server's refusal, and can ask again", async () => {
    let status = 503;
    const calls = mockFetch({
      'GET /api/v1/jobs/41.0/match-analysis': () =>
        status === 503
          ? json({ error: 'Match analysis requires a configured collector' }, 503)
          : json({ job_id: '41.0', result: { total_slots: 0, full_matches: 0, predicates: [], narrowing_predicate_index: -1 } }),
    });
    act(() => root.render(<WhyWaiting jobId="41.0" />));
    await open();
    expect($('why-error')!.textContent).toBe('Could not check: Match analysis requires a configured collector');
    status = 200;
    await act(async () => $('why-again')!.click());
    expect(calls).toHaveLength(2);
    expect($('why-answer')!.textContent).toMatch(/^No slots are available/);
  });
});
