// Where in the app we are: the list, or watching one session start.
//
// A query parameter rather than a path, so a reload on the progress
// view asks the server for the same index.html whatever it does with
// unknown paths under /site/<id>/, and so the URL is built from
// app.base, which the server tells us, rather than guessed.

import { appUrl } from './htcondor';
import { isKind, type Kind } from './kinds';

export type Route = { view: 'home' } | { view: 'progress'; kind: Kind; id: string };

export function parseRoute(search: string): Route {
  const v = new URLSearchParams(search).get('session');
  if (v) {
    const i = v.indexOf(':');
    const kind = v.slice(0, i);
    const id = v.slice(i + 1);
    if (i > 0 && isKind(kind) && id) return { view: 'progress', kind, id };
  }
  return { view: 'home' };
}

export function routeUrl(r: Route): string {
  if (r.view === 'home') return appUrl();
  return `${appUrl()}?${new URLSearchParams({ session: `${r.kind}:${r.id}` })}`;
}
