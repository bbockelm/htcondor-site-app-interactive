// Site settings: what an operator configures for this app without
// touching its code.
//
// The app declares each setting in app.yaml; the operator sets
// HTTP_API_SITE_APP_<ID>_<NAME> in the access point's configuration;
// the server hands the page the ones that are set, as raw strings, in
// window.__HTCONDOR_APP__.settings. An older server hands it nothing,
// which reads exactly as "nothing set".
//
// Every value is parsed here. One that does not parse is ignored, with
// a warning for whoever opens the browser console, and the built-in
// default stands: a typo must not take the Start form away.
//
// No imports that touch `window`: the tests load this directly.

import { KIND_INFO, KINDS, isKind, type Kind } from './kinds';
import {
  LIMITS,
  parseGB,
  parseWhole,
  profilesFor,
  startableKinds,
  type CustomFields,
  type Profile,
  type ProfileConfig,
} from './profiles';

/** The per-kind defaults for the Custom form, and the field each fills. */
const FIELDS = {
  IMAGE: 'image',
  CPUS: 'cpus',
  MEMORY: 'memoryGB',
  DISK: 'diskGB',
  GPUS: 'gpus',
  SUBMIT_LINES: 'submitLines',
} as const satisfies Record<string, keyof CustomFields>;

type FieldName = keyof typeof FIELDS;

/** The settings each kind takes: only the fields its form has. */
export function fieldsFor(kind: Kind): FieldName[] {
  const info = KIND_INFO[kind];
  return (Object.keys(FIELDS) as FieldName[]).filter(
    (f) => (f !== 'IMAGE' || info.takesImage) && (f !== 'GPUS' || info.takesGpus),
  );
}

/** Every setting this app reads, as app.yaml must declare them. */
export const SETTING_NAMES: readonly string[] = [
  'APPS',
  ...KINDS.flatMap((k) => fieldsFor(k).map((f) => `${k.toUpperCase()}_${f}`)),
];

export interface SiteSettings {
  /**
   * APPS: what the Start form's menu offers, in its order -- kinds and
   * profile ids, lower-cased. Undefined when unset, which is the
   * built-in behavior: every kind this access point offers.
   */
  apps?: string[];
  /** Custom-form defaults per kind, as the form's own text. */
  defaults: Partial<Record<Kind, Partial<CustomFields>>>;
}

/** Check one per-kind value, as the Custom form would. A string is a reason it is unusable. */
function checkField(field: FieldName, raw: string): string | { value: string } {
  const t = raw.trim();
  switch (field) {
    case 'IMAGE':
      return /\s/.test(t) ? 'It must be one image name, with no spaces.' : { value: t };
    case 'CPUS': {
      const n = parseWhole(t, 'CPUs', LIMITS.cpus.min, LIMITS.cpus.max);
      return typeof n === 'string' ? n : { value: String(n) };
    }
    case 'GPUS': {
      const n = parseWhole(t, 'GPUs', LIMITS.gpus.min, LIMITS.gpus.max);
      return typeof n === 'string' ? n : { value: String(n) };
    }
    case 'MEMORY':
    case 'DISK': {
      const lim = field === 'MEMORY' ? LIMITS.memory_mb : LIMITS.disk_mb;
      const n = parseGB(t, field === 'MEMORY' ? 'memory' : 'disk', lim.min, lim.max);
      return typeof n === 'string' ? n : { value: t };
    }
    case 'SUBMIT_LINES':
      // A configuration value is one line; "\n" in it starts the next.
      return {
        value: raw
          .split(/\\n|\n/)
          .map((l) => l.trim())
          .filter(Boolean)
          .join('\n'),
      };
  }
}

/**
 * Read the settings the server passed. Never throws; what cannot be
 * used is left out and explained in `warnings`.
 */
export function parseSettings(raw: unknown): { settings: SiteSettings; warnings: string[] } {
  const settings: SiteSettings = { defaults: {} };
  const warnings: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { settings, warnings };
  const values = raw as Record<string, unknown>;
  const get = (name: string): string | undefined => {
    const v = values[name];
    if (v === undefined || v === null) return undefined;
    if (typeof v !== 'string') {
      warnings.push(`Setting ${name}: expected text, got ${JSON.stringify(v)}. Using the built-in default.`);
      return undefined;
    }
    return v.trim() ? v : undefined;
  };

  const apps = get('APPS');
  if (apps !== undefined) {
    const entries = apps
      .toLowerCase()
      .split(/[\s,]+/)
      .filter(Boolean);
    if (entries.length) settings.apps = entries;
    else warnings.push(`Setting APPS ("${apps}") names nothing. Using the built-in default.`);
  }

  for (const kind of KINDS) {
    for (const field of fieldsFor(kind)) {
      const name = `${kind.toUpperCase()}_${field}`;
      const v = get(name);
      if (v === undefined) continue;
      const r = checkField(field, v);
      if (typeof r === 'string') {
        warnings.push(`Setting ${name} ("${v}"): ${r} Using the built-in default.`);
        continue;
      }
      (settings.defaults[kind] ??= {})[FIELDS[field]] = r.value;
    }
  }
  return { settings, warnings };
}

// --- The Start form's menu ---------------------------------------------

/** One entry in the Start form's menu: a kind with its profiles, or one profile alone. */
export type Entry =
  | { type: 'kind'; kind: Kind; profiles: Profile[] }
  | { type: 'profile'; profile: Profile };

/** The value an entry has in the menu: the kind's name, or "profile:<id>". */
export function entryValue(e: Entry): string {
  return e.type === 'kind' ? e.kind : `profile:${e.profile.id}`;
}

export function entryKind(e: Entry): Kind {
  return e.type === 'kind' ? e.kind : e.profile.type;
}

/**
 * The Start form's menu.
 *
 * With APPS unset: every kind this access point offers that has
 * something to start under it, in the server's order -- today's
 * behavior, desktop included wherever the server names it.
 *
 * With APPS set: its entries, in its order. A kind's name is the kind,
 * with its profiles and Custom; any other name is a profile, which then
 * has an entry of its own and is not repeated under its kind. An entry
 * this access point cannot serve -- a kind it does not offer, a profile
 * it does not have -- is left out, and `skipped` says why, for the
 * console.
 */
export function resolveEntries(
  offered: readonly Kind[],
  config: ProfileConfig,
  apps: readonly string[] | undefined,
): { entries: Entry[]; skipped: string[] } {
  if (!apps) {
    return {
      entries: startableKinds(offered, config).map((kind) => ({
        type: 'kind',
        kind,
        profiles: profilesFor(kind, config),
      })),
      skipped: [],
    };
  }
  const skipped: string[] = [];
  const byId = (id: string) => config.profiles.find((p) => p.id.toLowerCase() === id);
  const own = new Set(
    apps.filter((a) => !isKind(a) && byId(a) && offered.includes(byId(a)!.type)).map((a) => byId(a)!.id),
  );
  const entries: Entry[] = [];
  const seen = new Set<string>();
  for (const name of apps) {
    if (seen.has(name)) continue;
    seen.add(name);
    if (isKind(name)) {
      if (!offered.includes(name)) {
        skipped.push(`APPS: "${name}" left out: this access point does not offer ${KIND_INFO[name].title}.`);
        continue;
      }
      const profiles = profilesFor(name, config).filter((p) => !own.has(p.id));
      if (!profiles.length && !config.allowCustom) {
        skipped.push(`APPS: "${name}" left out: it has no profiles here, and Custom is off.`);
        continue;
      }
      entries.push({ type: 'kind', kind: name, profiles });
      continue;
    }
    const profile = byId(name);
    if (!profile) {
      skipped.push(`APPS: "${name}" left out: it is neither an app nor a profile this access point has.`);
    } else if (!offered.includes(profile.type)) {
      skipped.push(
        `APPS: "${name}" left out: it is a ${KIND_INFO[profile.type].title} profile, which this access point does not offer.`,
      );
    } else {
      entries.push({ type: 'profile', profile });
    }
  }
  return { entries, skipped };
}
