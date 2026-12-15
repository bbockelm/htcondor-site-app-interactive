// Watching one session, for the progress view, across restarts of the
// API server.
//
// Each read is one of three answers: the session, "no such session",
// or no answer. Only two things end the watch: the server reporting the
// session ended or removed, or "no such session" going on for a while
// with nothing else in between (reconnect.ts). Anything else is asked
// again, more slowly while the server is not answering.

import {
  PRESENT,
  STILL_FAILING_MS,
  absentForGood,
  backoffMs,
  isNotFound,
  isTransient,
  messageOf,
  miss,
  type Absence,
} from './reconnect';
import { fetchSession, type Kind, type Session } from './sessions';

export interface Watch {
  /** What the server last said about it, or what the launch returned. */
  session?: Session;
  /** The server has reported it, at least once. */
  seen: boolean;
  /** It ended: the server said so, or the 404s went on. */
  ended: boolean;
  /** The run of "no such session" answers since the last sighting. */
  absence: Absence;
  /** Reads in a row that did not find it, of any kind. */
  failures: number;
  /** When that run began. */
  failingSince?: number;
  /** The last read failed the way a restarting server does. */
  reconnecting: boolean;
  /** The last read failed otherwise, or a restart has gone on a long time: what the server said. */
  error?: string;
}

export function startWatch(initial?: Session): Watch {
  return { session: initial, seen: false, ended: false, absence: PRESENT, failures: 0, reconnecting: false };
}

/** Read the session once more and say where the watch stands. */
export async function pollSession(w: Watch, kind: Kind, id: string, now = Date.now()): Promise<Watch> {
  let s: Session | undefined;
  try {
    s = await fetchSession(kind, id);
  } catch (e) {
    // The terminal list route itself not being there is a 404 like any other.
    if (!isNotFound(e)) return failed(w, e, now);
  }
  if (s) {
    return {
      // A launch knows when it was sent; a read may not carry it yet.
      session: { ...s, submittedAt: s.submittedAt ?? w.session?.submittedAt },
      seen: true,
      ended: s.phase === 'ended',
      absence: PRESENT,
      failures: 0,
      reconnecting: false,
    };
  }
  const absence = miss(w.absence, now);
  return {
    ...w,
    absence,
    ended: absentForGood(absence, now),
    failures: w.failures + 1,
    failingSince: w.failingSince ?? now,
    // A session just launched can be missing from the first reads
    // without anything being wrong; one the server has shown cannot.
    reconnecting: w.seen,
    error: undefined,
  };
}

function failed(w: Watch, e: unknown, now: number): Watch {
  const failingSince = w.failingSince ?? now;
  const transient = isTransient(e);
  return {
    ...w,
    failures: w.failures + 1,
    failingSince,
    reconnecting: transient,
    error: !transient || now - failingSince >= STILL_FAILING_MS ? messageOf(e) : undefined,
  };
}

/** How long to wait before the next read. */
export function nextPollMs(w: Watch, baseMs: number): number {
  return backoffMs(baseMs, w.failures);
}
