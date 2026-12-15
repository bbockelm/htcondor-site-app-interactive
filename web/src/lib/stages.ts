// How long each step of a launch took, and how long the current one
// has been going.
//
// Server times first, because they survive a reload and agree across
// browsers: QDate is when it was submitted, JobCurrentStartDate when it
// got a slot, JobCurrentStartExecutingDate when its program started.
// What the server cannot say -- when JupyterLab or a desktop began
// answering -- is what this browser saw, kept in its storage so a
// reload does not lose it. A step neither knows is left out rather
// than guessed.

import { recall, remember, defaultStorage } from './labels';
import type { Phase } from './sessions';

/** Milliseconds since the epoch, each where known. */
export interface StageTimes {
  /** Submitted (QDate). */
  submittedAt?: number;
  /** Got a slot (JobCurrentStartDate). */
  slotAt?: number;
  /** Ready to open. */
  readyAt?: number;
}

/** One step's time: finished (`done`), or still going. */
export interface StageClock {
  ms: number;
  done: boolean;
}

export interface StageClocks {
  waiting?: StageClock;
  starting?: StageClock;
}

/** How far along a phase is, for comparing phases. -1: off the path. */
export function phaseRank(p: Phase | undefined): number {
  switch (p) {
    case 'submitted':
      return 0;
    case 'waiting':
      return 1;
    case 'starting':
    case 'running':
      return 2;
    case 'ready':
      return 3;
    default:
      return -1;
  }
}

/**
 * The clocks to show for a session in `phase`, at `now`.
 *
 * The wait for a slot runs from submission until the slot; starting
 * runs from the slot until ready. A time that would be negative (a
 * clock skewed between the server and this browser) is shown as zero,
 * and a step with a missing end is left out once it is over.
 */
export function stageClocks(phase: Phase, t: StageTimes, now: number): StageClocks {
  const rank = phaseRank(phase);
  const out: StageClocks = {};
  const span = (from: number, to: number) => Math.max(0, to - from);
  if (rank === 0 || rank === 1) {
    if (t.submittedAt !== undefined) out.waiting = { ms: span(t.submittedAt, now), done: false };
  } else if (rank >= 2) {
    if (t.submittedAt !== undefined && t.slotAt !== undefined) {
      out.waiting = { ms: span(t.submittedAt, t.slotAt), done: true };
    }
    if (rank === 2 && t.slotAt !== undefined) {
      out.starting = { ms: span(t.slotAt, now), done: false };
    }
    if (rank === 3 && t.slotAt !== undefined && t.readyAt !== undefined) {
      out.starting = { ms: span(t.slotAt, t.readyAt), done: true };
    }
  }
  return out;
}

// --- From the job ---------------------------------------------------

/** One attribute of a job, as the job GET returns it, in seconds. Names are case-insensitive. */
function seconds(ad: Record<string, unknown>, name: string): number | undefined {
  const want = name.toLowerCase();
  for (const [k, v] of Object.entries(ad)) {
    if (k.toLowerCase() !== want) continue;
    const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : NaN;
    return Number.isFinite(n) && n > 0 ? n : undefined;
  }
  return undefined;
}

/** The times a job records, in milliseconds. */
export interface JobTimes {
  submittedAt?: number;
  slotAt?: number;
  executingAt?: number;
}

export function jobTimes(ad: unknown): JobTimes {
  if (!ad || typeof ad !== 'object' || Array.isArray(ad)) return {};
  const a = ad as Record<string, unknown>;
  const ms = (n: number | undefined) => (n === undefined ? undefined : n * 1000);
  return {
    submittedAt: ms(seconds(a, 'QDate')),
    slotAt: ms(seconds(a, 'JobCurrentStartDate')),
    executingAt: ms(seconds(a, 'JobCurrentStartExecutingDate')),
  };
}

// --- What this browser saw -------------------------------------------

/** When this browser saw a session reach a step. */
export interface Seen {
  starting?: number;
  ready?: number;
}

/**
 * What to remember after seeing a session go from `prev` to `next` at
 * `now`. Only a step seen HAPPENING is recorded: a page opened on a
 * session that is already starting does not know when it began, and
 * saying "now" would be wrong by however long it has been.
 */
export function observe(prev: Phase | undefined, next: Phase, now: number, seen: Seen): Seen {
  const from = phaseRank(prev);
  const to = phaseRank(next);
  if (from < 0 || to <= from) return seen;
  const out = { ...seen };
  if (from < 2 && to >= 2 && to < 3 && out.starting === undefined) out.starting = now;
  if (to === 3 && out.ready === undefined) out.ready = now;
  return out;
}

const SEEN = 'htcondor-interactive-seen';

export function seenFor(session: string, storage = defaultStorage()): Seen {
  const v = recall(SEEN, session, storage);
  if (!v || typeof v !== 'object') return {};
  const o = v as Record<string, unknown>;
  const n = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);
  return { starting: n(o.starting), ready: n(o.ready) };
}

export function rememberSeen(session: string, seen: Seen, storage = defaultStorage()): void {
  remember(SEEN, session, seen, storage);
}

/**
 * Put the sources together, server first.
 *
 * `fromSession` is what the session's own route reports (its queue
 * date, and for a terminal when its program started). A terminal is
 * ready when its program runs, so the server dates that too; the
 * other kinds are ready when what is in them answers, which only this
 * browser saw.
 */
export function stageTimes(
  kind: string,
  phase: Phase,
  fromSession: { submittedAt?: number; executingAt?: number },
  job: JobTimes,
  seen: Seen,
): StageTimes {
  const rank = phaseRank(phase);
  // A JobCurrentStartDate on a job back in the queue is the last run's.
  const slotAt = rank >= 2 ? (job.slotAt ?? seen.starting) : undefined;
  const executingAt = job.executingAt ?? fromSession.executingAt;
  const readyAt = kind === 'terminal' ? (executingAt ?? seen.ready) : seen.ready;
  return {
    submittedAt: job.submittedAt ?? fromSession.submittedAt,
    slotAt,
    readyAt: rank === 3 ? readyAt : undefined,
  };
}
