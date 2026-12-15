// The kinds of interactive session, and what each one's create route takes.
//
// Kept apart from sessions.ts, with no imports, because the build reads
// it too: vite.config.ts checks profiles.json against these rules in
// Node, where nothing that touches `window` may be loaded.

/** The kinds, named as /auth/me names them. */
export type Kind = 'jupyter' | 'vscode' | 'desktop' | 'terminal';

export const KINDS: readonly Kind[] = ['jupyter', 'vscode', 'desktop', 'terminal'];

export function isKind(v: unknown): v is Kind {
  return typeof v === 'string' && (KINDS as readonly string[]).includes(v);
}

export interface KindInfo {
  title: string;
  /** Whether POST for this kind takes an image. A terminal runs on the node as it is. */
  takesImage: boolean;
  /** Whether POST for this kind takes a GPU request. */
  takesGpus: boolean;
  /** Shown as the image field's placeholder when the site names none. */
  imageHint?: string;
  /** What the server submits when it is told nothing, from each handler's applyDefaults. */
  defaults: { cpus: number; memory_mb: number; disk_mb: number; image?: string };
}

export const KIND_INFO: Record<Kind, KindInfo> = {
  jupyter: {
    title: 'JupyterLab',
    takesImage: true,
    takesGpus: true,
    imageHint: 'a Jupyter Docker Stacks image',
    defaults: {
      cpus: 2,
      memory_mb: 4096,
      disk_mb: 4096,
      image: 'quay.io/jupyter/scipy-notebook:latest',
    },
  },
  vscode: {
    title: 'VS Code',
    takesImage: true,
    takesGpus: false,
    imageHint: "leave blank for this access point's default",
    defaults: { cpus: 1, memory_mb: 4096, disk_mb: 10240 },
  },
  desktop: {
    title: 'Desktop',
    takesImage: true,
    takesGpus: false,
    imageHint: 'an Apptainer image with a desktop in it',
    defaults: { cpus: 2, memory_mb: 8192, disk_mb: 20480 },
  },
  terminal: {
    title: 'Terminal',
    takesImage: false,
    takesGpus: true,
    defaults: { cpus: 1, memory_mb: 1024, disk_mb: 8192 },
  },
};

/** What to start, with the image and resources given here: a bundled profile, or Custom. */
export interface ResourceLaunch {
  kind: Kind;
  profile?: undefined;
  /** What the user calls the session. Optional. */
  display_name?: string;
  image?: string;
  cpus: number;
  memory_mb: number;
  disk_mb: number;
  gpus?: number;
  submit_lines?: string;
}

/**
 * What to start, by naming one of the server's profiles. The server
 * takes the image and resources from it, and refuses a request that
 * also sends them.
 */
export interface ProfileLaunch {
  kind: Kind;
  profile: string;
  display_name?: string;
}

/** The longest name the server stores for a session. */
export const MAX_DISPLAY_NAME = 100;

/**
 * What is wrong with a session name, in words, or undefined when it is
 * fine. Blank is fine: the name is optional. The server's rules: at most
 * 100 characters and no control characters.
 */
export function displayNameError(name: string): string | undefined {
  const t = name.trim();
  if ([...t].length > MAX_DISPLAY_NAME) return `At most ${MAX_DISPLAY_NAME} characters.`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f]/.test(t)) return 'No tabs or line breaks.';
  return undefined;
}

export type LaunchSpec = ResourceLaunch | ProfileLaunch;
