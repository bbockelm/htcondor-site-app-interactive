// What this browser remembers about its sessions.
//
// Which profile a session was started from: the server does not know --
// a profile is this app's idea, and what reaches the API is an image and
// some numbers. And the name the user gave it, for a server too old to
// store one. Both are kept in this browser's storage, keyed by session,
// and a session started elsewhere -- the console, another browser -- is
// shown by what the server says. Nothing in here is secret or needed;
// losing it costs a nicer name.

// Bounded, so a browser used for a year does not grow it forever.
const MAX = 100;

type Memo = Record<string, unknown>;

function read(key: string, storage: Storage | undefined): Memo {
  try {
    const v = JSON.parse(storage?.getItem(key) ?? '{}') as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Memo) : {};
  } catch {
    return {};
  }
}

function write(key: string, storage: Storage | undefined, memo: Memo): void {
  try {
    storage?.setItem(key, JSON.stringify(memo));
  } catch {
    /* storage full or refused: this was a nicety */
  }
}

export function defaultStorage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

/** Remember one value per session under `key`, newest last, at most MAX of them. */
export function remember(key: string, session: string, value: unknown, storage = defaultStorage()): void {
  const memo = read(key, storage);
  delete memo[session];
  memo[session] = value;
  const keys = Object.keys(memo);
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX))) delete memo[k];
  write(key, storage, memo);
}

export function recall(key: string, session: string, storage = defaultStorage()): unknown {
  return read(key, storage)[session];
}

const LABELS = 'htcondor-interactive-labels';
const NAMES = 'htcondor-interactive-names';

export function rememberLabel(session: string, label: string, storage = defaultStorage()): void {
  remember(LABELS, session, label, storage);
}

export function labelFor(session: string, storage = defaultStorage()): string | undefined {
  const v = recall(LABELS, session, storage);
  return typeof v === 'string' ? v : undefined;
}

/** The name the user gave a session here, for when the server could not keep it. */
export function rememberName(session: string, name: string, storage = defaultStorage()): void {
  remember(NAMES, session, name, storage);
}

export function nameFor(session: string, storage = defaultStorage()): string | undefined {
  const v = recall(NAMES, session, storage);
  return typeof v === 'string' && v ? v : undefined;
}
