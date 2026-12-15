// Typed client for the HTCondor HTTP API: the interactive-session routes.
//
// Three rules, all of which this file already follows for you:
//
//   1. Every request sends `credentials: 'include'`. The app is served
//      from the same origin as the API, so the browser already holds a
//      session cookie; there is no token to manage and no Authorization
//      header to build.
//   2. A 401 means the session expired. Go to /login. Do not try to
//      refresh anything.
//   3. Errors come back as JSON with a `message` or `error` field.
//      Surface that text -- it is written to be read.
//
// Each session type has its own routes on the server, written at
// different times, and they do not agree on shapes:
//
//   JupyterLab  /api/v1/jupyter/instances       handlers_jupyter.go
//   VS Code     /api/v1/apps, type code-server  handlers_apps.go
//   Desktop     /api/v1/apps, type desktop      (newer servers only)
//   Terminal    /api/v1/interactive/terminal    handlers_interactive.go
//
// Each create route also takes `profile`, naming one of the server's
// interactive profiles (GET /interactive/profiles); see
// sessions.launchRequest.
//
// This file mirrors those shapes as they are; lib/sessions.ts turns
// them into one. /interactive/terminal is not in openapi.json; its
// shape is taken from the handler.

import { redirectToLogin, type Identity } from './htcondor';

const BASE = '/api/v1';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    /**
     * The body was the API's own JSON error. A 404 from an ingress or a
     * proxy in front of the server comes as HTML or plain text instead.
     */
    public fromApi = false,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function errorFrom(res: Response): Promise<ApiError> {
  let detail = res.statusText || `HTTP ${res.status}`;
  let fromApi = false;
  try {
    const body = (await res.json()) as { message?: string; error?: string } | null;
    const said = body?.message ?? body?.error;
    if (typeof said === 'string') {
      detail = said;
      fromApi = true;
    }
  } catch {
    /* not JSON; statusText is the best we have */
  }
  return new ApiError(res.status, detail, fromApi);
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    credentials: 'include',
    headers: {
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...init.headers,
    },
  });

  if (res.status === 401) {
    redirectToLogin();
    throw new ApiError(401, 'Session expired');
  }
  if (!res.ok) throw await errorFrom(res);
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

/**
 * GET a route that older servers do not have. Null when this one does
 * not: a 404, or a 2xx HTML page. The web console's catch-all answers
 * any path it does not know, /api/v1/ included, with its own
 * index.html and a 200, so on the servers in use today a missing
 * route looks like that rather than like a 404.
 */
async function optionalRequest(path: string): Promise<unknown> {
  const res = await fetch(`${BASE}${path}`, { credentials: 'include' });
  if (res.status === 401) {
    redirectToLogin();
    throw new ApiError(401, 'Session expired');
  }
  if (res.status === 404) return null;
  if (!res.ok) throw await errorFrom(res);
  if ((res.headers.get('Content-Type') ?? '').toLowerCase().startsWith('text/html')) return null;
  const text = await res.text();
  return text ? JSON.parse(text) : undefined;
}

function post<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, { method: 'POST', body: JSON.stringify(body) });
}

// --- JupyterLab -----------------------------------------------------

/** One JupyterLab session, as GET /jupyter/instances returns it. */
export interface JupyterInstance {
  instance_id: string;
  cluster_id?: string;
  /** cluster.0, or the complete id in multi-AP mode. Empty until submitted. */
  job_id?: string;
  schedd?: string;
  image?: string;
  owner: string;
  /** RFC 3339. */
  created_at: string;
  /** The helper inside the job has dialed back. Not yet "JupyterLab is serving". */
  connected: boolean;
  reconnecting?: boolean;
  /** Where JupyterLab is reached, with a trailing slash. */
  proxy_path: string;
  events_path?: string;
  /** Absent when the schedd could not be asked. */
  job_status?: number;
  job_current_start_executing_date?: number;
  hold_reason_code?: number;
  hold_reason?: string;
  /** What the user called it. Newer servers only. */
  display_name?: string;
}

export interface JupyterCreateRequest {
  /** Newer servers only: an older one refuses the request (it rejects unknown fields). */
  display_name?: string;
  image?: string;
  cpus: number;
  memory_mb: number;
  disk_mb: number;
  gpus?: number;
  submit_lines?: string;
}

export interface JupyterCreateResponse {
  instance_id: string;
  cluster_id: string;
  schedd?: string;
  proxy_path: string;
}

// --- Apps: VS Code and desktops -------------------------------------

/**
 * One app, as GET /apps returns it.
 *
 * `state` is waiting | starting | running | held | ended. The LIST never
 * reports `starting`: only GET /apps/{id} probes whether the server in
 * the job is listening, because the probe costs a connection into the
 * job. So "running" from the list means the job is running.
 */
export interface AppSummary {
  /** In multi-AP mode "<id>@<access point>". */
  id: string;
  /** "code-server" for VS Code, "desktop" for a desktop. */
  type: string;
  job_id: string;
  schedd?: string;
  owner?: string;
  state: string;
  detail?: string;
  url?: string;
  /** QDate, in seconds. */
  submitted?: number;
  /** What the user called it. Newer servers only. */
  display_name?: string;
}

/**
 * The body of POST /apps.
 *
 * There is no GPU field. The server decodes leniently, so a `gpus` sent
 * here would be dropped without a word and the session would start
 * without one -- which is why lib/profiles.ts refuses a GPU on these
 * types rather than sending it.
 */
export interface AppCreateRequest {
  type: string;
  /** Newer servers only. An older one drops it without a word, as it does any field it does not know. */
  display_name?: string;
  image?: string;
  cpus: number;
  memory_mb: number;
  disk_mb: number;
  submit_lines?: string;
}

// --- Match analysis --------------------------------------------------

/**
 * GET /jobs/{id}/match-analysis: the job's requirements tried against
 * every slot in the pool. Only what this app reads; the server sends
 * more (webapi/matchanalyzer/types.go in golang-htcondor).
 */
export interface MatchAnalysis {
  job_id: string;
  result: {
    total_slots: number;
    full_matches: number;
    predicates: MatchPredicate[];
    /** -1 when no single requirement is the one narrowing the most. */
    narrowing_predicate_index: number;
  };
}

export interface MatchPredicate {
  index: number;
  /** The requirement as written. Not for people who do not write them. */
  source: string;
  matched: number;
  not_matched: number;
  /** How many more slots would match without this requirement alone. */
  narrowing_score: number;
  /** For a requirement comparing a slot's resource to the job's request. */
  resource_suggestion?: {
    /** RequestMemory (MB), RequestDisk (KiB), RequestCpus, RequestGPUs. */
    job_attribute: string;
    slot_attribute: string;
    current_value?: string;
    operator: string;
    options: { new_value: string; additional_matches: number }[];
  };
}

// --- Terminals -------------------------------------------------------

/** One terminal, as GET /interactive/terminal returns it. */
export interface TerminalSummary {
  instance_id: string;
  /** cluster.proc, or the complete id in multi-AP mode. */
  job_id: string;
  schedd?: string;
  cluster_id: number;
  proc_id: number;
  batch_name: string;
  job_status: number;
  job_current_start_executing_date?: number;
  hold_reason_code?: number;
  hold_reason?: string;
  /** RFC 3339, from QDate. */
  submitted_at?: string;
  /** "terminal" from a browser, "session" for a named one from ssh or MCP. */
  kind: string;
  name?: string;
  /** What the user called it. Newer servers only. */
  display_name?: string;
}

export interface TerminalCreateRequest {
  /** Newer servers only: an older one refuses the request (it rejects unknown fields). */
  display_name?: string;
  cpus: number;
  memory_mb: number;
  disk_mb: number;
  gpus?: number;
  submit_lines?: string;
}

export interface TerminalCreateResponse {
  instance_id: string;
  cluster_id: number;
  proc_id: number;
  job_id: string;
  batch_name: string;
  schedd?: string;
}

export const api = {
  /** Who is logged in, and which interactive apps this access point offers. */
  me: () => request<Identity>('/auth/me'),

  /**
   * The interactive profiles this caller may use, in display order,
   * already filtered by group and by which apps are enabled. Raw: read
   * it with parseServerProfiles. Null when this server does not serve
   * the route; see optionalRequest.
   */
  profiles: () => optionalRequest('/interactive/profiles'),

  jupyter: {
    list: () =>
      request<{ instances?: JupyterInstance[] }>('/jupyter/instances').then(
        (r) => r?.instances ?? [],
      ),
    /** 404 once the job has gone: the server reaps the session on that read. */
    get: (id: string) => request<JupyterInstance>(`/jupyter/instances/${encodeURIComponent(id)}`),
    create: (req: JupyterCreateRequest) => post<JupyterCreateResponse>('/jupyter/instances', req),
    /**
     * Whether JupyterLab itself answers yet.
     *
     * `connected` only says the helper in the job dialed back; until the
     * lab process has bound its socket, requests through the proxy hang
     * or answer 5xx. This asks jupyter_server's own readiness route, as
     * the console's pages do. A 200 is ready, and so is any other 4xx
     * but 401: something is serving.
     */
    ready: async (proxyPath: string): Promise<boolean> => {
      const url = `${proxyPath.replace(/\/$/, '')}/api/status`;
      try {
        const res = await fetch(url, { credentials: 'include', cache: 'no-store' });
        return res.status === 200 || (res.status >= 400 && res.status < 500 && res.status !== 401);
      } catch {
        return false;
      }
    },
  },

  apps: {
    list: () => request<{ apps?: AppSummary[] }>('/apps').then((r) => r?.apps ?? []),
    /** Probes the server in the job: the one call that can answer "starting". */
    get: (id: string) => request<AppSummary>(`/apps/${encodeURIComponent(id)}`),
    create: (req: AppCreateRequest) => post<AppSummary>('/apps', req),
    remove: (id: string) =>
      request<AppSummary>(`/apps/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  },

  terminals: {
    list: () =>
      request<{ terminals?: TerminalSummary[] }>('/interactive/terminal').then(
        (r) => r?.terminals ?? [],
      ),
    create: (req: TerminalCreateRequest) =>
      post<TerminalCreateResponse>('/interactive/terminal', req),
  },

  jobs: {
    /**
     * One job's whole ad, as attribute name to value. Read for the times
     * it records (QDate, JobCurrentStartDate); see lib/stages.ts.
     */
    get: (jobId: string) => request<Record<string, unknown>>(`/jobs/${encodeURIComponent(jobId)}`),
    /**
     * Why a job has no slot yet. Costly on the server (it reads the
     * whole pool), so only ever on a person's request. Null where the
     * server cannot answer: no such route, or no such job.
     */
    matchAnalysis: (jobId: string) =>
      optionalRequest(`/jobs/${encodeURIComponent(jobId)}/match-analysis`) as Promise<MatchAnalysis | null>,
    /**
     * Remove one job (condor_rm). How a JupyterLab session or a terminal
     * is ended: neither has a DELETE of its own, and the console ends
     * them by removing the job too.
     */
    remove: (jobId: string) =>
      request<unknown>(`/jobs/${encodeURIComponent(jobId)}`, { method: 'DELETE' }),
  },
};
