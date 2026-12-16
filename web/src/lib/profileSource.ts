// Where the Start form's profiles come from.
//
// A server with interactive profiles answers GET /interactive/profiles,
// and when it lists any, its answer is the whole list: the operator's
// configuration, already filtered to what this caller may use. When it
// lists none, which is every server nobody has configured profiles on,
// the bundle's profiles.json is used, as it is for a server without the
// route: a 404, or the web console's HTML page, which is what servers
// from before the feature answer with (api.profiles). A failure is shown:
// falling back on it would offer profiles the operator may have replaced,
// and the user would never know.
//
// Custom is the bundle's allow_custom either way.
//
// Apart from profiles.ts because it calls the API, and profiles.ts is
// also loaded by the build, in Node.

import { api } from './api';
import { isTransient } from './reconnect';
import { loadProfiles, parseServerProfiles, type ProfileConfig } from './profiles';

export interface ProfileState {
  config: ProfileConfig;
  /** Problems in the bundle's profiles.json, when its profiles are the ones in use. */
  errors: string[];
  /** The server's profiles could not be read, for a reason other than not having them. */
  serverError?: string;
  /** That failure is the kind a restarting server gives, and worth asking again. */
  retry?: boolean;
}

/**
 * Whether the server listed any profile, counting ones this app cannot
 * read: those are still the operator's, and the bundle's do not replace
 * them.
 */
function listsProfiles(doc: unknown): boolean {
  const list = (doc as { profiles?: unknown } | null)?.profiles;
  return Array.isArray(list) && list.length > 0;
}

export async function loadProfileState(bundleUrl?: string): Promise<ProfileState> {
  const [server, bundle] = await Promise.all([
    api.profiles().then(
      (doc) => ({ ok: true as const, doc }),
      (e: unknown) => ({ ok: false as const, e }),
    ),
    loadProfiles(bundleUrl),
  ]);
  const allowCustom = bundle.config.allowCustom;
  if (server.ok && listsProfiles(server.doc)) {
    return {
      config: { source: 'server', profiles: parseServerProfiles(server.doc), allowCustom },
      errors: [],
    };
  }
  if (server.ok) {
    return { config: bundle.config, errors: bundle.errors };
  }
  const msg = server.e instanceof Error ? server.e.message : String(server.e);
  return {
    config: { source: 'server', profiles: [], allowCustom },
    errors: [],
    serverError: `Could not read this access point's profiles: ${msg}`,
    retry: isTransient(server.e),
  };
}
