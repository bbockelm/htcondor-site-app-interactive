// Riding out a restart of the API server.
//
// A rolling restart makes requests fail for a little while: a network
// error, a 502 or 503 from the ingress, or a 404 from the ingress or
// from a server still starting up. None of that says a session ended.
// So a session that cannot be found counts as gone only when the 404s
// go on -- several in a row, over a span longer than a restart takes,
// with no answer in between -- and everything else is retried, a
// little more slowly each time.

import { ApiError } from './api';

/** Consecutive 404s before a session counts as gone... */
export const GONE_AFTER_MISSES = 3;
/** ...spanning at least this long. */
export const GONE_AFTER_MS = 20_000;
/**
 * A session nobody has seen -- an old or mistyped link -- is gone
 * sooner: after this many of the API's own JSON 404s...
 */
export const UNKNOWN_GONE_AFTER_MISSES = 2;
/** ...at least this far apart. */
export const UNKNOWN_GONE_AFTER_MS = 3_000;
/** How far either way a retry's wait is moved at random, so tabs do not retry in step. */
export const JITTER = 0.25;
/** The longest wait between tries while the server is not answering. */
export const MAX_BACKOFF_MS = 10_000;
/** How long the server may fail to answer before its own words are shown too. */
export const STILL_FAILING_MS = 60_000;

/** A run of 404s for one thing, with no answer in between. */
export interface Absence {
  misses: number;
  /** When the first of them came back. */
  since?: number;
}

export const PRESENT: Absence = { misses: 0 };

/** One more 404. */
export function miss(a: Absence, now: number): Absence {
  return { misses: a.misses + 1, since: a.since ?? now };
}

/** Whether the 404s have gone on long enough to believe. */
export function absentForGood(a: Absence, now: number): boolean {
  return a.misses >= GONE_AFTER_MISSES && a.since !== undefined && now - a.since >= GONE_AFTER_MS;
}

/** The same, for a session never seen, counting only the API's own JSON 404s. */
export function unknownForGood(a: Absence, now: number): boolean {
  return (
    a.misses >= UNKNOWN_GONE_AFTER_MISSES && a.since !== undefined && now - a.since >= UNKNOWN_GONE_AFTER_MS
  );
}

export function isNotFound(e: unknown): boolean {
  return e instanceof ApiError && e.status === 404;
}

/**
 * Whether a failure is the kind a restarting server produces, and so
 * worth retrying quietly: no answer at all, an answer that is not the
 * API's (an HTML page in place of JSON), a 5xx, a 404, or a request to
 * slow down. A 4xx the API itself sends (403, 400) is not.
 */
export function isTransient(e: unknown): boolean {
  if (!(e instanceof ApiError)) return true;
  return e.status >= 500 || e.status === 404 || e.status === 408 || e.status === 429;
}

/** `ms` moved at random by up to JITTER either way. `rand` is Math.random, or a stand-in in tests. */
export function jitter(ms: number, rand: () => number = Math.random): number {
  return Math.round(ms * (1 + (rand() * 2 - 1) * JITTER));
}

/**
 * The wait before the next try, after `failures` in a row: the usual
 * interval when all is well, then doubling up to MAX_BACKOFF_MS (and
 * never below the usual interval), with jitter -- after a restart,
 * every open tab is retrying at once.
 */
export function backoffMs(baseMs: number, failures: number, rand: () => number = Math.random): number {
  if (failures <= 0) return baseMs;
  return jitter(Math.max(baseMs, Math.min(MAX_BACKOFF_MS, baseMs * 2 ** failures)), rand);
}

export function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Run `attempt` until it says it is done, waiting longer after each
 * try that is not (backoffMs). For a read the page cannot do without,
 * made when the page loads -- which may be in the middle of a restart.
 * Returns a function that stops it.
 */
export function keepTrying(attempt: () => Promise<'done' | 'again'>, baseMs: number): () => void {
  let stopped = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = async () => {
    let outcome: 'done' | 'again';
    try {
      outcome = await attempt();
    } catch {
      outcome = 'again';
    }
    if (stopped || outcome === 'done') return;
    failures += 1;
    timer = setTimeout(() => void run(), backoffMs(baseMs, failures));
  };
  void run();
  return () => {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
  };
}
