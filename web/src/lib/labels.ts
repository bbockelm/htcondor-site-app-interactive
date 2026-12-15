// Which profile a session was started from.
//
// The server does not know: a profile is this app's idea, and what
// reaches the API is an image and some numbers. So the label is kept in
// this browser's storage, keyed by session, and a session started
// elsewhere -- the console, another browser -- is shown by its kind.
// Nothing in here is secret or needed; losing it costs a nicer name.

const KEY = 'htcondor-interactive-labels';
// Bounded, so a browser used for a year does not grow it forever.
const MAX = 100;

type Labels = Record<string, string>;

function read(storage: Storage | undefined): Labels {
  try {
    const v = JSON.parse(storage?.getItem(KEY) ?? '{}') as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Labels) : {};
  } catch {
    return {};
  }
}

function write(storage: Storage | undefined, labels: Labels): void {
  try {
    storage?.setItem(KEY, JSON.stringify(labels));
  } catch {
    /* storage full or refused: the label was a nicety */
  }
}

function defaultStorage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

export function rememberLabel(key: string, label: string, storage = defaultStorage()): void {
  const labels = read(storage);
  delete labels[key];
  labels[key] = label;
  const keys = Object.keys(labels);
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX))) delete labels[k];
  write(storage, labels);
}

export function labelFor(key: string, storage = defaultStorage()): string | undefined {
  const v = read(storage)[key];
  return typeof v === 'string' ? v : undefined;
}
