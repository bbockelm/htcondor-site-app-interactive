// Watching one session, for the progress view, across restarts of the
// API server.
//
// Each read is one of three answers: the session, "no such session",
// or no answer. Only two things end the watch: the server reporting the
// session ended or removed, or "no such session" going on for a while
// with nothing else in between (reconnect.ts). Anything else is asked
// again, more slowly while the server is not answering.
//
// "A while" is shorter for a session nothing has ever shown -- an old
// or mistyped link -- when the API itself says so: two of its own JSON
// 404s a few seconds apart. A session this page launched or picked
// from the list is known to have existed, so it gets the long rule,
// as does any 404 that is not the API's.

import {
  PRESENT,
  STILL_FAILING_MS,
  absentForGood,
  backoffMs,
  unknownForGood,
  isNotFound,
  isTransient,
  messageOf,
  miss,
  type Absence,
} from './reconnect';
import { isNotFoundResult, lookupSession, type Kind, type NotFound, type Session } from './sessions';

export interface Watch {
  /** What the server last said about it, or what the launch returned. */
  session?: Session;
  /** The server has reported it, at least once. */
  seen: boolean;
  /** It is known to have existed: seen, or launched or listed before the watch began. */
  known: boolean;
  /** It ended: the server said so, or the 404s went on. */
  ended: boolean;
  /** The run of "no such session" answers since the last sighting. */
  absence: Absence;
  /** Of those, the API's own: what ends a session not known to have existed sooner. */
  apiAbsence: Absence;
  /** Reads in a row that did not find it, of any kind. */
  failures: number;
  /** When that run began. */
  failingSince?: number;
  /** The last read failed the way a restarting server does. */
  reconnecting: boolean;
  /** The last read failed otherwise, or a restart has gone on a long time: what the server said. */
  error?: string;
}

/** `initial`: what a launch returned, or the list showed. Either way, it existed. */
export function startWatch(initial?: Session): Watch {
  return {
    session: initial,
    seen: false,
    known: initial !== undefined,
    ended: false,
    absence: PRESENT,
    apiAbsence: PRESENT,
    failures: 0,
    reconnecting: false,
  };
}

/** Read the session once more and say where the watch stands. */
export async function pollSession(w: Watch, kind: Kind, id: string, now = Date.now()): Promise<Watch> {
  let r: Session | NotFound;
  try {
    r = await lookupSession(kind, id, now);
  } catch (e) {
    if (!isNotFound(e)) return failed(w, e, now);
    r = { notFound: true, fromApi: false };
  }
  if (!isNotFoundResult(r)) {
    return {
      // A launch knows when it was sent; a read may not carry it yet.
      session: { ...r, submittedAt: r.submittedAt ?? w.session?.submittedAt },
      seen: true,
      known: true,
      ended: r.phase === 'ended',
      absence: PRESENT,
      apiAbsence: PRESENT,
      failures: 0,
      reconnecting: false,
    };
  }
  const absence = miss(w.absence, now);
  const apiAbsence = r.fromApi ? miss(w.apiAbsence, now) : w.apiAbsence;
  return {
    ...w,
    absence,
    apiAbsence,
    ended: absentForGood(absence, now) || (!w.known && unknownForGood(apiAbsence, now)),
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

/** How long to wait before the next read. `rand` for the jitter; Math.random but in tests. */
export function nextPollMs(w: Watch, baseMs: number, rand?: () => number): number {
  return backoffMs(baseMs, w.failures, rand);
}
