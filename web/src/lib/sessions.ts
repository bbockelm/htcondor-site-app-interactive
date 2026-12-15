// One model for four kinds of session.
//
// The server has three families of routes for interactive work (see
// lib/api.ts), each with its own idea of an id, a state and how to end
// it. Everything above this file deals in Session and nothing else.

import {
  api,
  ApiError,
  type AppCreateRequest,
  type AppSummary,
  type JupyterCreateRequest,
  type JupyterInstance,
  type TerminalCreateRequest,
  type TerminalSummary,
} from './api';
import type { Identity } from './htcondor';
import { KINDS, isKind, type Kind, type LaunchSpec } from './kinds';
import {
  PRESENT,
  STILL_FAILING_MS,
  absentForGood,
  isNotFound,
  isTransient,
  messageOf,
  miss,
  type Absence,
} from './reconnect';

export {
  KINDS,
  KIND_INFO,
  displayNameError,
  isKind,
  type Kind,
  type LaunchSpec,
  type ProfileLaunch,
  type ResourceLaunch,
} from './kinds';

/** The `type` POST /apps takes, and GET /apps reports, for the kinds that are apps. */
const APP_TYPE: Partial<Record<Kind, string>> = {
  vscode: 'code-server',
  desktop: 'desktop',
};

/** What every server before /auth/me's `interactive` field offered. */
const LEGACY_OFFER: readonly Kind[] = ['jupyter', 'vscode', 'terminal'];

/**
 * The kinds a new session may be started in, in the server's order.
 *
 * Desktop appears only when the server names it, so against a server
 * that has no desktops it is simply not offered. A name this app does
 * not know is ignored. An ABSENT field is an old server, which offered
 * the three it had; an empty list is a site that offers none.
 */
export function offeredKinds(me: Pick<Identity, 'interactive'> | null | undefined): Kind[] {
  const said = me?.interactive;
  if (!Array.isArray(said)) return [...LEGACY_OFFER];
  const out: Kind[] = [];
  for (const k of said) if (isKind(k) && !out.includes(k)) out.push(k);
  return out;
}

/**
 * Where a session is, in the order a launch passes through them.
 *
 * `running` is "the job is running", which is as much as a list can
 * say cheaply. `ready` is "the server in it answers", which only the
 * progress view asks, because asking costs a probe into the job.
 */
export type Phase = 'submitted' | 'waiting' | 'starting' | 'running' | 'ready' | 'held' | 'ended';

export interface Session {
  kind: Kind;
  /** The id the console's page for this kind takes. */
  id: string;
  /** cluster.proc, or the complete id in multi-AP mode. */
  jobId?: string;
  phase: Phase;
  /** A hold reason, or what a wait is for. Server text, to be shown as is. */
  detail?: string;
  /**
   * Its input files are still being sent to the access point. The job
   * is held while they are (HoldReasonCode 16), but that is part of
   * submitting, so the phase is `submitted`, never `held`.
   */
  spooling?: boolean;
  /** Why it is held, where known: HoldReasonCode. Never shown. */
  holdCode?: number;
  /** When it was submitted, in milliseconds. */
  submittedAt?: number;
  /** When its program started, in milliseconds, where the route reports it. */
  executingAt?: number;
  image?: string;
  /** What the user called it, where the server stored a name. */
  displayName?: string;
  /** A named terminal session's name. */
  name?: string;
  /** JupyterLab only: where the readiness probe goes. */
  proxyPath?: string;
}

/** A stable key for a session across polls: kind and id. */
export function sessionKey(s: Pick<Session, 'kind' | 'id'>): string {
  return `${s.kind}:${s.id}`;
}

// HoldReasonCode 16, SpoolingInput: every spooled job is held under it
// between submit and the end of its input transfer. Not a failure.
export const SPOOLING_INPUT = 16;

/** What a summary says about a hold, for the Session. */
function holdFields(
  phase: Phase,
  status: number | undefined,
  code: number | undefined,
  reason: string | undefined,
): Pick<Session, 'detail' | 'spooling' | 'holdCode'> {
  if (status === 5 && code === SPOOLING_INPUT) return { spooling: true, holdCode: code };
  if (phase !== 'held') return {};
  return { detail: reason || undefined, holdCode: code || undefined };
}

function parseTime(s: string | undefined): number | undefined {
  if (!s) return undefined;
  const t = Date.parse(s);
  return Number.isNaN(t) ? undefined : t;
}

/** Seconds since the epoch to milliseconds; nothing for nothing (or zero). */
function seconds(s: number | undefined): number | undefined {
  return s ? s * 1000 : undefined;
}

/** The phase of a job from its JobStatus, for the kinds that report one. */
function jobPhase(
  status: number | undefined,
  startedExecuting: number | undefined,
  holdCode: number | undefined,
): Phase {
  switch (status) {
    case undefined:
    case 0:
      return 'submitted';
    case 1:
      return 'waiting';
    case 2:
      // Matched, but still copying its inputs until the executable starts.
      return startedExecuting ? 'running' : 'starting';
    case 5:
      return holdCode === SPOOLING_INPUT ? 'submitted' : 'held';
    case 7: // suspended: it has a slot and will carry on
      return 'starting';
    default: // 3 removed, 4 completed, 6 transferring output
      return 'ended';
  }
}

export function fromJupyter(j: JupyterInstance): Session {
  let phase = jobPhase(j.job_status, j.job_current_start_executing_date, j.hold_reason_code);
  // The helper dials back from inside the running job; until it has,
  // there is nothing to open.
  if (phase === 'running' && !j.connected) phase = 'starting';
  // A connected helper on a job the schedd query did not report is
  // still a live session.
  if (phase === 'submitted' && j.connected) phase = 'running';
  if (j.reconnecting && phase === 'running') phase = 'starting';
  return {
    kind: 'jupyter',
    id: j.instance_id,
    jobId: j.job_id || (j.cluster_id ? `${j.cluster_id}.0` : undefined),
    phase,
    ...holdFields(phase, j.job_status, j.hold_reason_code, j.hold_reason),
    submittedAt: parseTime(j.created_at),
    executingAt: seconds(j.job_current_start_executing_date),
    image: j.image,
    displayName: j.display_name || undefined,
    proxyPath: j.proxy_path,
  };
}

/** The kind an app is, from the type the server reports. Unknown types are not ours. */
export function appKind(type: string): Kind | undefined {
  for (const k of KINDS) if (APP_TYPE[k] === type) return k;
  return undefined;
}

export function fromApp(a: AppSummary): Session | undefined {
  const kind = appKind(a.type);
  if (!kind) return undefined;
  let phase: Phase;
  switch (a.state) {
    case 'waiting':
      phase = 'waiting';
      break;
    case 'starting':
      phase = 'starting';
      break;
    case 'running':
      phase = 'running';
      break;
    case 'held':
      // Possibly only sending its files: the summary does not carry the
      // hold's code, so settleHold asks the job.
      phase = 'held';
      break;
    case 'ended':
    case 'removed':
    case 'completed':
      phase = 'ended';
      break;
    default:
      // A state this app does not know is not an end: only the server
      // saying so is.
      phase = 'submitted';
  }
  return {
    kind,
    id: a.id,
    jobId: a.job_id,
    phase,
    detail: phase === 'held' ? a.detail : undefined,
    submittedAt: a.submitted ? a.submitted * 1000 : undefined,
    displayName: a.display_name || undefined,
  };
}

export function fromTerminal(t: TerminalSummary): Session {
  const phase = jobPhase(t.job_status, t.job_current_start_executing_date, t.hold_reason_code);
  return {
    kind: 'terminal',
    id: t.job_id,
    jobId: t.job_id,
    phase,
    ...holdFields(phase, t.job_status, t.hold_reason_code, t.hold_reason),
    submittedAt: parseTime(t.submitted_at),
    executingAt: seconds(t.job_current_start_executing_date),
    displayName: t.display_name || undefined,
    name: t.kind === 'session' ? t.name : undefined,
  };
}

/**
 * Newest first, as a TOTAL order.
 *
 * None of the list routes promises an order, and the list is polled, so
 * anything left to arrival order swaps rows under the user's cursor.
 * A session with no submission time yet is the newest of all.
 */
export function compareSessions(a: Session, b: Session): number {
  const ta = a.submittedAt ?? Number.POSITIVE_INFINITY;
  const tb = b.submittedAt ?? Number.POSITIVE_INFINITY;
  if (ta !== tb) return tb > ta ? 1 : -1;
  const ka = sessionKey(a);
  const kb = sessionKey(b);
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}

/** An integer attribute of a job ad, by any case. */
function adInt(ad: unknown, name: string): number | undefined {
  if (!ad || typeof ad !== 'object' || Array.isArray(ad)) return undefined;
  const want = name.toLowerCase();
  for (const [k, v] of Object.entries(ad as Record<string, unknown>)) {
    if (k.toLowerCase() !== want) continue;
    const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : NaN;
    return Number.isInteger(n) ? n : undefined;
  }
  return undefined;
}

/**
 * How long a hold for sending input files is believed to be that. The
 * schedd runs no periodic expressions on such a hold and aborts it
 * only after 12 hours, so an upload that died -- the API server
 * restarted in the middle of it, say -- would otherwise read as
 * "sending" all that time.
 */
export const SPOOL_WINDOW_MS = 15 * 60_000;

/** What a hold for files that never arrived says. */
export const SPOOL_STUCK = 'The session’s files never finished uploading.';

/**
 * Settle a hold the summary could not: whether it is a job still
 * sending its input files, which is part of submitting, or a hold.
 *
 * - A hold whose code the summary did not give (the app routes never
 *   report HoldReasonCode, and older servers leave it out elsewhere
 *   too) is asked of its job.
 * - A hold for sending files (code 16) is that only while recent:
 *   within SPOOL_WINDOW_MS of StageInStart, else of QDate. Past that it
 *   is a hold, in plain words, to stop and start again. When the
 *   summary's own submission time is past the window, the job is asked
 *   for StageInStart, which can be later.
 *
 * A job that is no longer there is left as the summary says (its end
 * comes on the next read); any other failure is thrown, to be retried,
 * rather than guessed at.
 */
export async function settleHold(s: Session, now = Date.now()): Promise<Session> {
  const unknownHold = s.phase === 'held' && s.holdCode === undefined;
  const oldSpool =
    s.spooling === true && (s.submittedAt === undefined || now - s.submittedAt > SPOOL_WINDOW_MS);
  if (!s.jobId || (!unknownHold && !oldSpool)) return s;
  let ad: unknown;
  try {
    ad = await api.jobs.get(s.jobId);
  } catch (e) {
    if (!isNotFound(e)) throw e;
    ad = undefined;
  }
  const code = ad === undefined ? s.holdCode : adInt(ad, 'HoldReasonCode');
  if (code !== SPOOLING_INPUT) return { ...s, holdCode: code };
  const secs = adInt(ad, 'StageInStart') || adInt(ad, 'QDate');
  const since = secs ? secs * 1000 : s.submittedAt;
  if (since !== undefined && now - since <= SPOOL_WINDOW_MS) {
    return { ...s, phase: 'submitted', spooling: true, detail: undefined, holdCode: code };
  }
  return { ...s, phase: 'held', spooling: undefined, detail: SPOOL_STUCK, holdCode: code };
}

type Family = 'jupyter' | 'apps' | 'terminals';

/** What the list last knew of one family of routes. */
export interface FamilyState {
  sessions: Session[];
  /** It has answered on this page: a 404 from it now is more likely a restart than a server without it. */
  answered: boolean;
  /** A run of 404s since it last answered. */
  absence: Absence;
  /** When it last stopped answering, if it has not answered since. */
  failingSince?: number;
}

export interface SessionList {
  sessions: Session[];
  /** One line per family that could not be read. The rest are still shown. */
  errors: string[];
  /** Some family did not answer, the way a restarting server does not. It is asked again next time. */
  reconnecting: boolean;
  /**
   * Whether `sessions` says anything yet. False while no family has
   * ever answered and the server is not answering: an empty list then
   * would read as "you have none".
   */
  known: boolean;
  /** Each family's last answer, kept for the next read. */
  families: Record<Family, FamilyState>;
}

const FAMILIES: { family: Family; what: string; read: () => Promise<Session[]> }[] = [
  {
    family: 'jupyter',
    what: 'JupyterLab sessions',
    read: async () => (await api.jupyter.list()).map(fromJupyter),
  },
  {
    family: 'apps',
    what: 'VS Code and desktop sessions',
    read: async () =>
      (await api.apps.list()).map(fromApp).filter((s): s is Session => s !== undefined),
  },
  {
    family: 'terminals',
    what: 'terminals',
    read: async () => (await api.terminals.list()).map(fromTerminal),
  },
];

const NOTHING_YET: FamilyState = { sessions: [], answered: false, absence: PRESENT };

/**
 * Every live session of the caller's, of every kind.
 *
 * All three families are asked whatever the site offers: a kind the
 * site has stopped offering can still have sessions running, and they
 * are still the user's to open and to stop. A family that fails is
 * reported and the others are shown -- an old server without /apps
 * should not empty the page.
 *
 * `prev` is the last answer. A family that does not answer this time
 * keeps the sessions it last reported: one failed request during a
 * restart of the server is not every session ending. A family that
 * answered before and now says 404 is believed only once the 404s have
 * gone on (reconnect.ts); one that has never answered and says 404 is
 * a server without it.
 */
export async function listSessions(prev?: SessionList, now = Date.now()): Promise<SessionList> {
  const results = await Promise.allSettled(
    FAMILIES.map(async (f) => Promise.all((await f.read()).map((s) => settleHold(s, now)))),
  );
  const errors: string[] = [];
  let reconnecting = false;
  const families = {} as Record<Family, FamilyState>;
  // No server lacks all three: every one 404ing is a server not up yet.
  const noneThere = results.every((r) => r.status === 'rejected' && isNotFound(r.reason));
  FAMILIES.forEach(({ family, what }, i) => {
    const r = results[i];
    const before = prev?.families[family] ?? NOTHING_YET;
    if (r.status === 'fulfilled') {
      families[family] = {
        sessions: r.value.filter((s) => s.phase !== 'ended'),
        answered: true,
        absence: PRESENT,
      };
      return;
    }
    const e: unknown = r.reason;
    const failingSince = before.failingSince ?? now;
    if (isNotFound(e)) {
      // 404 is a server without that family at all: nothing to report.
      if (!before.answered && !noneThere) {
        families[family] = NOTHING_YET;
        return;
      }
      const absence = miss(before.absence, now);
      if (absentForGood(absence, now)) {
        families[family] = NOTHING_YET;
        return;
      }
      families[family] = { ...before, absence, failingSince };
      reconnecting = true;
      return;
    }
    families[family] = { ...before, failingSince };
    if (isTransient(e)) {
      reconnecting = true;
      // Quiet at first; past a minute, the server's own words too.
      if (now - failingSince < STILL_FAILING_MS) return;
    }
    errors.push(`Could not list ${what}: ${messageOf(e)}`);
  });
  const sessions = FAMILIES.flatMap(({ family }) => families[family].sessions).sort(compareSessions);
  const known = !reconnecting || FAMILIES.some(({ family }) => families[family].answered);
  return { sessions, errors, reconnecting, known, families };
}

/**
 * The console's page for a session.
 *
 * Those pages host the viewers -- JupyterLab and VS Code in a frame,
 * noVNC for a desktop, xterm for a terminal -- so opening a session is
 * going there. The shapes are the console's routes
 * (webapi/frontend/src/app/interactive/<kind>/[id]): JupyterLab by
 * instance id, VS Code and desktops by app id, a terminal by job id.
 */
export function consolePath(s: Pick<Session, 'kind' | 'id'>): string {
  return `/interactive/${s.kind}/${encodeURIComponent(s.id)}`;
}

/**
 * Where Open goes: the console's page for the session, full-frame,
 * without the console's own navigation. A server that does not know
 * `frame=full` ignores it and shows its ordinary page.
 */
export function openPath(s: Pick<Session, 'kind' | 'id'>): string {
  return `${consolePath(s)}?frame=full`;
}

/** The console's page for a job: /jobs/<cluster.proc>, or the complete id in multi-AP mode. */
export function jobPagePath(jobId: string): string {
  return `/jobs/${encodeURIComponent(jobId)}`;
}

/** End a session: remove its job. */
export async function stopSession(s: Session): Promise<void> {
  if (s.kind === 'vscode' || s.kind === 'desktop') {
    await api.apps.remove(s.id);
    return;
  }
  if (!s.jobId) {
    throw new Error('This session has no job yet. Try again in a few seconds.');
  }
  await api.jobs.remove(s.jobId);
}

/** A read that found no such session. */
export interface NotFound {
  notFound: true;
  /**
   * The API itself said so: its own JSON 404, or a list it returned
   * without the session. Not an HTML or plain-text 404 from something
   * in front of it.
   */
  fromApi: boolean;
}

function notFound(e: unknown): NotFound | undefined {
  return isNotFound(e) ? { notFound: true, fromApi: (e as ApiError).fromApi } : undefined;
}

export function isNotFoundResult(r: Session | NotFound): r is NotFound {
  return 'notFound' in r;
}

/**
 * One session, for the progress view, asked as precisely as each family
 * allows -- including whether the server inside is answering yet.
 *
 * A NotFound is one answer of "no such session". That alone does not
 * mean it ended: a server in the middle of a restart can say the same.
 * lib/watch.ts decides. Other failures are thrown.
 */
export async function lookupSession(kind: Kind, id: string, now = Date.now()): Promise<Session | NotFound> {
  switch (kind) {
    case 'jupyter': {
      let inst: JupyterInstance;
      try {
        inst = await api.jupyter.get(id);
      } catch (e) {
        const nf = notFound(e);
        if (nf) return nf;
        throw e;
      }
      const s = await settleHold(fromJupyter(inst), now);
      if (s.phase === 'running' && s.proxyPath) {
        s.phase = (await api.jupyter.ready(s.proxyPath)) ? 'ready' : 'starting';
      }
      return s;
    }
    case 'vscode':
    case 'desktop': {
      let app: AppSummary;
      try {
        app = await api.apps.get(id);
      } catch (e) {
        const nf = notFound(e);
        if (nf) return nf;
        throw e;
      }
      const found = fromApp(app);
      if (!found) return { notFound: true, fromApi: true };
      const s = await settleHold(found, now);
      // This call probes, so "running" here means the server answers.
      if (s.phase === 'running') s.phase = 'ready';
      return s;
    }
    case 'terminal': {
      // No route reads one terminal; the list is the caller's own and short.
      let terms: TerminalSummary[];
      try {
        terms = await api.terminals.list();
      } catch (e) {
        const nf = notFound(e);
        if (nf) return nf;
        throw e;
      }
      const t = terms.find((x) => x.job_id === id);
      if (!t) return { notFound: true, fromApi: true };
      const s = await settleHold(fromTerminal(t), now);
      // A running terminal is attachable at once: there is no server in
      // it to wait for. It also ends about two minutes after nobody is
      // attached, which is why the progress view opens it straight away.
      if (s.phase === 'running') s.phase = 'ready';
      return s;
    }
  }
}

/** lookupSession, with "not found" as undefined. */
export async function fetchSession(kind: Kind, id: string, now = Date.now()): Promise<Session | undefined> {
  const r = await lookupSession(kind, id, now);
  return isNotFoundResult(r) ? undefined : r;
}

/**
 * The request each family takes, for a spec. Exported for the tests.
 *
 * A server profile is named and nothing else is sent: the server fills
 * in the image and resources and answers 400 if they come along too.
 * The apps route still gets `type`, which is how it tells a desktop
 * from VS Code. A name goes only when there is one: older servers
 * refuse a field they do not know on two of the three routes.
 */
export function launchRequest(spec: LaunchSpec): { path: string; body: Record<string, unknown> } {
  const name = spec.display_name?.trim() || undefined;
  const named = name ? { display_name: name } : {};
  if (spec.profile !== undefined) {
    switch (spec.kind) {
      case 'jupyter':
        return { path: '/jupyter/instances', body: { profile: spec.profile, ...named } };
      case 'vscode':
      case 'desktop':
        return {
          path: '/apps',
          body: { type: APP_TYPE[spec.kind], profile: spec.profile, ...named },
        };
      case 'terminal':
        return { path: '/interactive/terminal', body: { profile: spec.profile, ...named } };
    }
  }
  const image = spec.image?.trim() || undefined;
  const lines = spec.submit_lines?.trim() || undefined;
  const gpus = spec.gpus && spec.gpus > 0 ? spec.gpus : undefined;
  const res = { cpus: spec.cpus, memory_mb: spec.memory_mb, disk_mb: spec.disk_mb };
  switch (spec.kind) {
    case 'jupyter':
      return {
        path: '/jupyter/instances',
        body: { ...named, image, ...res, gpus, submit_lines: lines },
      };
    case 'vscode':
    case 'desktop':
      return {
        path: '/apps',
        body: { type: APP_TYPE[spec.kind], ...named, image, ...res, submit_lines: lines },
      };
    case 'terminal':
      return { path: '/interactive/terminal', body: { ...named, ...res, gpus, submit_lines: lines } };
  }
}

/**
 * Whether a refusal is an older server objecting to `display_name`:
 * the JupyterLab and terminal routes reject any field they do not know,
 * with a 400 that names it.
 */
export function refusedName(e: unknown): boolean {
  return e instanceof ApiError && e.status === 400 && e.message.includes('display_name');
}

/**
 * Create, and if the server refuses only the name, create again without
 * it. The session matters more than its name. Exported for the tests.
 */
export async function createNamed<T>(
  body: Record<string, unknown>,
  create: (body: Record<string, unknown>) => Promise<T>,
): Promise<{ created: T; nameSaved: boolean }> {
  try {
    return { created: await create(body), nameSaved: body.display_name !== undefined };
  } catch (e) {
    if (body.display_name === undefined || !refusedName(e)) throw e;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { display_name, ...rest } = body;
    return { created: await create(rest), nameSaved: false };
  }
}

export interface Launched {
  /** What the progress view watches. */
  session: Session;
  /** A name was asked for and this server could not store it. */
  nameNotSaved: boolean;
}

/** Start a session. */
export async function launch(spec: LaunchSpec): Promise<Launched> {
  const { body } = launchRequest(spec);
  const asked = body.display_name !== undefined;
  const now = Date.now();
  let session: Session;
  let nameSaved: boolean;
  switch (spec.kind) {
    case 'jupyter': {
      const { created: r, nameSaved: saved } = await createNamed(body, (b) =>
        api.jupyter.create(b as unknown as JupyterCreateRequest),
      );
      nameSaved = saved;
      session = {
        kind: 'jupyter',
        id: r.instance_id,
        jobId: r.cluster_id ? `${r.cluster_id}.0` : undefined,
        phase: 'submitted',
        submittedAt: now,
        image: spec.profile === undefined ? spec.image : undefined,
        proxyPath: r.proxy_path,
      };
      break;
    }
    case 'vscode':
    case 'desktop': {
      // Lenient: an older server drops the name without a word, so it
      // cannot be told apart here from one that kept it.
      const { created: r, nameSaved: saved } = await createNamed(body, (b) =>
        api.apps.create(b as unknown as AppCreateRequest),
      );
      nameSaved = saved;
      session = {
        ...(fromApp(r) ?? { kind: spec.kind, id: r.id, phase: 'submitted' }),
        submittedAt: now,
      };
      break;
    }
    case 'terminal': {
      const { created: r, nameSaved: saved } = await createNamed(body, (b) =>
        api.terminals.create(b as unknown as TerminalCreateRequest),
      );
      nameSaved = saved;
      session = { kind: 'terminal', id: r.job_id, jobId: r.job_id, phase: 'submitted', submittedAt: now };
      break;
    }
  }
  if (nameSaved) session.displayName ??= body.display_name as string;
  return { session, nameNotSaved: asked && !nameSaved };
}
