// Site-defined profiles: the choices offered under each kind of session.
//
// They come from one of two places. A server with interactive profiles
// lists them at GET /api/v1/interactive/profiles, and then its list is
// the whole list (see profileSource.ts). Otherwise they come from
// web/public/profiles.json, which the site edits before `make bundle`.
//
// The rest of this header is about the bundled file. The build checks the file with validateProfiles below
// (see vite.config.ts) and refuses to produce a bundle from a broken
// one; the app checks it again when it loads, in case somebody edited
// the copy inside a zip, and leaves out whatever does not pass.
//
// The checks are strict on purpose. A misspelt key ("memory": 8192) is
// an error rather than something ignored, because ignoring it starts
// every session with the server's default memory and nobody finds out
// why their desktop is slow.

import { KIND_INFO, isKind, type Kind, type LaunchSpec } from './kinds';

/**
 * A profile from the bundle's profiles.json. Every resource is set:
 * the launch sends them.
 */
export interface BundleProfile {
  source: 'bundle';
  /** Unique, lower-case letters, digits and hyphens. */
  id: string;
  type: Kind;
  label: string;
  description?: string;
  image?: string;
  cpus: number;
  memory_mb: number;
  disk_mb: number;
  gpus?: number;
  submit_lines?: string;
}

/**
 * A profile from the server. Launched by id; what it sets is shown and
 * never sent, and a field it does not set is simply absent.
 */
export interface ServerProfile {
  source: 'server';
  id: string;
  type: Kind;
  label: string;
  description?: string;
  image?: string;
  cpus?: number;
  memory_mb?: number;
  disk_mb?: number;
  gpus?: number;
}

export type Profile = BundleProfile | ServerProfile;

export interface ProfileConfig {
  /** Where the profiles came from. Server profiles are the whole list when there are any to ask for. */
  source: 'server' | 'bundle';
  profiles: Profile[];
  /** Offer "Custom": the user picks the image and the resources. Always the bundle's setting. */
  allowCustom: boolean;
}

export interface ProfileCheck {
  config: ProfileConfig;
  /** Every problem, each naming the profile and the field. Empty when the file is good. */
  errors: string[];
}

/**
 * The bounds every one of these routes enforces (handlers_jupyter.go,
 * handlers_interactive.go). The apps route checks only the CPU ceiling,
 * but a profile that one route would refuse is not a profile to ship.
 */
export const LIMITS = {
  cpus: { min: 1, max: 64 },
  memory_mb: { min: 256, max: 256 * 1024 },
  disk_mb: { min: 256, max: 1024 * 1024 },
  gpus: { min: 0, max: 16 },
} as const;

const PROFILE_KEYS = new Set([
  'id',
  'type',
  'label',
  'description',
  'image',
  'cpus',
  'memory_mb',
  'disk_mb',
  'gpus',
  'submit_lines',
]);
const TOP_KEYS = new Set(['$comment', 'allow_custom', 'profiles']);

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function checkInt(
  where: string,
  field: keyof typeof LIMITS,
  v: unknown,
  errors: string[],
): number | undefined {
  const { min, max } = LIMITS[field];
  if (typeof v !== 'number' || !Number.isInteger(v)) {
    errors.push(`${where}: ${field} must be a whole number, not ${JSON.stringify(v)}`);
    return undefined;
  }
  if (v < min || v > max) {
    errors.push(`${where}: ${field} must be between ${min} and ${max}, not ${v}`);
    return undefined;
  }
  return v;
}

/** Check a parsed profiles.json. Never throws. */
export function validateProfiles(doc: unknown): ProfileCheck {
  const errors: string[] = [];
  const config: ProfileConfig & { profiles: BundleProfile[] } = {
    source: 'bundle',
    profiles: [],
    allowCustom: false,
  };
  if (!isObject(doc)) {
    return { config, errors: ['profiles.json must hold an object with a "profiles" list'] };
  }
  for (const k of Object.keys(doc)) {
    if (!TOP_KEYS.has(k)) errors.push(`profiles.json: unknown key "${k}"`);
  }
  if (doc.allow_custom !== undefined && typeof doc.allow_custom !== 'boolean') {
    errors.push('profiles.json: allow_custom must be true or false');
  } else {
    config.allowCustom = doc.allow_custom === true;
  }
  if (!Array.isArray(doc.profiles)) {
    errors.push('profiles.json: "profiles" must be a list');
    return { config, errors };
  }

  const seen = new Set<string>();
  doc.profiles.forEach((raw, i) => {
    const before = errors.length;
    let where = `profile ${i + 1}`;
    if (!isObject(raw)) {
      errors.push(`${where}: must be an object`);
      return;
    }
    if (typeof raw.id === 'string' && raw.id) where = `profile "${raw.id}"`;
    for (const k of Object.keys(raw)) {
      if (!PROFILE_KEYS.has(k)) errors.push(`${where}: unknown key "${k}"`);
    }
    const id = raw.id;
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(id)) {
      errors.push(`${where}: id must be lower-case letters, digits and hyphens`);
    } else if (seen.has(id)) {
      errors.push(`${where}: id is used twice`);
    } else {
      seen.add(id);
    }
    const type = raw.type;
    if (!isKind(type)) {
      errors.push(
        `${where}: type must be one of jupyter, vscode, desktop, terminal, not ${JSON.stringify(type)}`,
      );
    }
    if (typeof raw.label !== 'string' || !raw.label.trim()) {
      errors.push(`${where}: label is required`);
    }
    if (raw.description !== undefined && typeof raw.description !== 'string') {
      errors.push(`${where}: description must be text`);
    }
    if (raw.submit_lines !== undefined && typeof raw.submit_lines !== 'string') {
      errors.push(`${where}: submit_lines must be text, one submit command per line`);
    }
    const cpus = checkInt(where, 'cpus', raw.cpus, errors);
    const memory = checkInt(where, 'memory_mb', raw.memory_mb, errors);
    const disk = checkInt(where, 'disk_mb', raw.disk_mb, errors);
    let gpus: number | undefined;
    if (raw.gpus !== undefined) gpus = checkInt(where, 'gpus', raw.gpus, errors);

    let image: string | undefined;
    if (raw.image !== undefined) {
      if (typeof raw.image !== 'string' || /\s/.test(raw.image) || !raw.image) {
        errors.push(`${where}: image must be one image name with no spaces`);
      } else {
        image = raw.image;
      }
    }
    if (isKind(type)) {
      const info = KIND_INFO[type];
      if (image !== undefined && !info.takesImage) {
        errors.push(`${where}: a ${info.title} session runs on the machine as it is and takes no image`);
      }
      if (gpus && !info.takesGpus) {
        errors.push(
          `${where}: the API takes no GPU request for ${info.title} sessions; remove "gpus"`,
        );
      }
    }
    if (errors.length > before) return;
    config.profiles.push({
      source: 'bundle',
      id: id as string,
      type: type as Kind,
      label: (raw.label as string).trim(),
      description: raw.description as string | undefined,
      image,
      cpus: cpus!,
      memory_mb: memory!,
      disk_mb: disk!,
      gpus: gpus || undefined,
      submit_lines: (raw.submit_lines as string | undefined) || undefined,
    });
  });
  return { config, errors };
}

/**
 * Fetch and check the bundle's profiles.json.
 *
 * A relative URL, resolved against the <base href> the access point
 * injects: the app does not know where it is mounted and must not
 * guess.
 */
export async function loadProfiles(url = 'profiles.json'): Promise<ProfileCheck> {
  let doc: unknown;
  try {
    const res = await fetch(url, { credentials: 'include', cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    doc = await res.json();
  } catch (e) {
    return {
      config: { source: 'bundle', profiles: [], allowCustom: true },
      errors: [`profiles.json could not be read (${e instanceof Error ? e.message : e})`],
    };
  }
  return validateProfiles(doc);
}

/**
 * The kinds the start form lists: offered by this access point, and
 * with something to choose under them -- a profile, or Custom.
 */
export function startableKinds(offered: readonly Kind[], config: ProfileConfig): Kind[] {
  return offered.filter((k) => config.allowCustom || config.profiles.some((p) => p.type === k));
}

export function profilesFor(kind: Kind, config: ProfileConfig): Profile[] {
  return config.profiles.filter((p) => p.type === kind);
}

/**
 * Read the server's profile list. Lenient where profiles.json is strict:
 * the server has already checked its own configuration, and a field or
 * a type this app does not know yet is a newer server, not a mistake.
 * An entry with no id, no label or an unknown type is left out.
 */
export function parseServerProfiles(doc: unknown): ServerProfile[] {
  const list = isObject(doc) && Array.isArray(doc.profiles) ? doc.profiles : [];
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined);
  const out: ServerProfile[] = [];
  for (const raw of list) {
    if (!isObject(raw)) continue;
    const id = str(raw.id);
    const label = str(raw.label);
    if (!id || !label || !isKind(raw.type)) continue;
    out.push({
      source: 'server',
      id,
      type: raw.type,
      label: label.trim(),
      description: str(raw.description),
      image: str(raw.image),
      cpus: num(raw.cpus),
      memory_mb: num(raw.memory_mb),
      disk_mb: num(raw.disk_mb),
      gpus: num(raw.gpus) || undefined,
    });
  }
  return out;
}

export function profileSpec(p: Profile): LaunchSpec {
  if (p.source === 'server') return { kind: p.type, profile: p.id };
  return {
    kind: p.type,
    image: p.image,
    cpus: p.cpus,
    memory_mb: p.memory_mb,
    disk_mb: p.disk_mb,
    gpus: p.gpus,
    submit_lines: p.submit_lines,
  };
}

/** Megabytes as a person reads them: "8 GB", "29.3 GB", "512 MB". */
export function formatMB(mb: number): string {
  if (mb < 1024) return `${mb} MB`;
  const gb = mb / 1024;
  return `${Number.isInteger(gb) ? gb : gb.toFixed(1)} GB`;
}

/** "2 CPUs · 8 GB memory · 29.3 GB disk · 1 GPU". A field that is not set is left out. */
export function resourceSummary(r: {
  cpus?: number;
  memory_mb?: number;
  disk_mb?: number;
  gpus?: number;
}): string {
  const parts: string[] = [];
  if (r.cpus) parts.push(`${r.cpus} CPU${r.cpus === 1 ? '' : 's'}`);
  if (r.memory_mb) parts.push(`${formatMB(r.memory_mb)} memory`);
  if (r.disk_mb) parts.push(`${formatMB(r.disk_mb)} disk`);
  if (r.gpus) parts.push(`${r.gpus} GPU${r.gpus === 1 ? '' : 's'}`);
  return parts.join(' · ');
}

// --- The custom form ---------------------------------------------------
//
// Its fields hold exactly what was typed. They are parsed when the form
// is sent and checked as the user goes, but never rewritten: a number
// field that clamps on each keystroke turns "12" into "1" then "12" in
// the best case and "64" in the worst, and a user clearing a field to
// type a new value watches it refill under them.

export interface CustomFields {
  image: string;
  cpus: string;
  /** In GB, as people think about memory. Decimals allowed. */
  memoryGB: string;
  diskGB: string;
  gpus: string;
  /** Extra submit-file lines, one per line, as typed. */
  submitLines: string;
}

export type FieldErrors = Partial<Record<keyof CustomFields, string>>;

/**
 * The custom form's starting values: what the site set for the kind
 * (see settings.ts), else the first profile of the kind, else the
 * server's defaults.
 */
export function customDefaults(
  kind: Kind,
  config: ProfileConfig,
  site: Partial<CustomFields> = {},
): CustomFields {
  const first = profilesFor(kind, config)[0];
  const d = KIND_INFO[kind].defaults;
  const gb = (mb: number) => String(Math.round((mb / 1024) * 10) / 10);
  return {
    image: KIND_INFO[kind].takesImage ? (first ? (first.image ?? '') : (d.image ?? '')) : '',
    cpus: String(first?.cpus ?? d.cpus),
    memoryGB: gb(first?.memory_mb ?? d.memory_mb),
    diskGB: gb(first?.disk_mb ?? d.disk_mb),
    gpus: KIND_INFO[kind].takesGpus ? String(first?.gpus ?? 0) : '0',
    submitLines: '',
    ...site,
  };
}

export function parseWhole(text: string, label: string, min: number, max: number): number | string {
  const t = text.trim();
  if (!t) return `Enter ${label}.`;
  if (!/^\d+$/.test(t)) return `${label[0].toUpperCase()}${label.slice(1)} must be a whole number.`;
  const n = Number(t);
  if (n < min || n > max) return `Between ${min} and ${max}.`;
  return n;
}

export function parseGB(text: string, label: string, minMB: number, maxMB: number): number | string {
  const t = text.trim();
  if (!t) return `Enter ${label} in GB.`;
  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(t)) return 'A number of GB, such as 8 or 0.5.';
  const mb = Math.round(Number(t) * 1024);
  if (mb < minMB || mb > maxMB) {
    return `Between ${formatMB(minMB)} and ${formatMB(maxMB)}.`;
  }
  return mb;
}

/** Turn the custom form into a launch, or say what is wrong with each field. */
export function parseCustom(
  kind: Kind,
  f: CustomFields,
): { spec: LaunchSpec; errors?: undefined } | { spec?: undefined; errors: FieldErrors } {
  const info = KIND_INFO[kind];
  const errors: FieldErrors = {};
  const cpus = parseWhole(f.cpus, 'CPUs', LIMITS.cpus.min, LIMITS.cpus.max);
  const mem = parseGB(f.memoryGB, 'memory', LIMITS.memory_mb.min, LIMITS.memory_mb.max);
  const disk = parseGB(f.diskGB, 'disk', LIMITS.disk_mb.min, LIMITS.disk_mb.max);
  const gpus = info.takesGpus ? parseWhole(f.gpus, 'GPUs', LIMITS.gpus.min, LIMITS.gpus.max) : 0;
  const image = info.takesImage ? f.image.trim() : '';
  if (typeof cpus === 'string') errors.cpus = cpus;
  if (typeof mem === 'string') errors.memoryGB = mem;
  if (typeof disk === 'string') errors.diskGB = disk;
  if (typeof gpus === 'string') errors.gpus = gpus;
  if (/\s/.test(image)) errors.image = 'One image name, with no spaces.';
  if (Object.keys(errors).length) return { errors };
  return {
    spec: {
      kind,
      image: image || undefined,
      cpus: cpus as number,
      memory_mb: mem as number,
      disk_mb: disk as number,
      gpus: (gpus as number) || undefined,
      submit_lines: f.submitLines.trim() || undefined,
    },
  };
}
