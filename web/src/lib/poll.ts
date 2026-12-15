// Polling that stops when nobody is looking.
//
// Each tick asks the schedd something, on behalf of a person who may
// have left this tab open in the background all afternoon. So a tick
// runs only while the page is visible, the next one is scheduled after
// the last has finished (a slow schedd never has two queries from one
// tab in flight), and coming back to the tab refreshes at once rather
// than showing whatever was true when it was hidden.

import { useEffect, useRef } from 'react';

export interface PollerDeps {
  /** Whether the page is hidden. */
  hidden: () => boolean;
  onVisibilityChange: (fn: () => void) => () => void;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

const browserDeps: PollerDeps = {
  hidden: () => document.visibilityState === 'hidden',
  onVisibilityChange: (fn) => {
    document.addEventListener('visibilitychange', fn);
    return () => document.removeEventListener('visibilitychange', fn);
  },
  setTimeout: (fn, ms) => window.setTimeout(fn, ms),
  clearTimeout: (h) => window.clearTimeout(h as number),
};

/**
 * The wait between ticks: a number, or a function asked after each tick
 * finishes -- which is how a caller backs off while the server is not
 * answering.
 */
export type Interval = number | (() => number);

const waitOf = (i: Interval) => (typeof i === 'function' ? i() : i);

/**
 * Run `tick` now and then every `intervalMs` while the page is visible.
 * Returns a function that stops it. Errors from `tick` are the caller's
 * to handle; one that escapes does not stop the polling.
 */
export function startPolling(
  tick: () => Promise<unknown> | unknown,
  intervalMs: Interval,
  deps: PollerDeps = browserDeps,
): () => void {
  let stopped = false;
  let running = false;
  let timer: unknown = null;

  const schedule = () => {
    if (stopped || deps.hidden()) return;
    timer = deps.setTimeout(run, waitOf(intervalMs));
  };

  async function run() {
    timer = null;
    if (stopped || running || deps.hidden()) return;
    running = true;
    try {
      await tick();
    } catch {
      /* the caller shows its own errors */
    } finally {
      running = false;
    }
    schedule();
  }

  const unlisten = deps.onVisibilityChange(() => {
    if (deps.hidden()) {
      if (timer !== null) deps.clearTimeout(timer);
      timer = null;
    } else if (timer === null && !running) {
      void run();
    }
  });

  void run();

  return () => {
    stopped = true;
    if (timer !== null) deps.clearTimeout(timer);
    unlisten();
  };
}

/**
 * startPolling for a component. `tick` and `intervalMs` may change
 * between renders; the latest of each is used, without restarting.
 */
export function usePolling(
  tick: () => Promise<unknown> | unknown,
  intervalMs: Interval,
  enabled = true,
): void {
  const latest = useRef(tick);
  latest.current = tick;
  const interval = useRef(intervalMs);
  interval.current = intervalMs;
  useEffect(() => {
    if (!enabled) return undefined;
    return startPolling(
      () => latest.current(),
      () => waitOf(interval.current),
    );
  }, [enabled]);
}
