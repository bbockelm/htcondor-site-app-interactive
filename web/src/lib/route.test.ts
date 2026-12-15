import { describe, expect, it } from 'vitest';
import { parseRoute, routeUrl } from './route';

describe('in-app routes', () => {
  it('round-trips a session, including an id with an @ and a colon', () => {
    const r = { view: 'progress', kind: 'vscode', id: 'ab:c@ap1.example.org' } as const;
    const url = routeUrl(r);
    expect(url.startsWith('/?')).toBe(true); // app.base is "/" outside an access point
    expect(parseRoute(url.slice(1))).toEqual(r);
  });

  it('reads anything else as the list', () => {
    expect(parseRoute('')).toEqual({ view: 'home' });
    expect(parseRoute('?session=rstudio:1')).toEqual({ view: 'home' });
    expect(parseRoute('?session=jupyter:')).toEqual({ view: 'home' });
    expect(parseRoute('?session=jupyter')).toEqual({ view: 'home' });
  });
});
