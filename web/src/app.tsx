// The app shell: who is looking, what this access point offers, and
// which of the two views to show -- the list with the Start form, or
// one session on its way up.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './lib/api';
import { app, siteProvidesNavigation, type Identity } from './lib/htcondor';
import { rememberLabel, rememberName } from './lib/labels';
import { usePolling } from './lib/poll';
import { loadProfileState, type ProfileState } from './lib/profileSource';
import { STILL_FAILING_MS, isTransient, jitter, keepTrying } from './lib/reconnect';
import { parseRoute, routeUrl, type Route } from './lib/route';
import { parseSettings, resolveEntries } from './lib/settings';
import {
  launch,
  listSessions,
  offeredKinds,
  sessionKey,
  stopSession,
  type LaunchSpec,
  type Session,
  type SessionList as Listed,
} from './lib/sessions';
import { Progress } from './components/Progress';
import { SessionList } from './components/SessionList';
import { StartForm } from './components/StartForm';

// "Gently": the list is a schedd query per family, for a page that may
// sit open all day. The progress view, which somebody is watching,
// asks more often.
const LIST_INTERVAL_MS = 10_000;
const STOP_HIDE_MS = 60_000;

// The site's settings, read once. What cannot be used is said in the
// console, for the administrator; the page carries on with the defaults.
const { settings: SETTINGS, warnings: SETTING_WARNINGS } = parseSettings(app.settings);
for (const w of SETTING_WARNINGS) console.warn(`[${app.name}] ${w}`);

export function App() {
  const [me, setMe] = useState<Identity | null>(null);
  const [profiles, setProfiles] = useState<ProfileState | null>(null);
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.search));
  // The session a launch just returned, handed to the progress view so
  // its first paint says something; and whether its name was refused.
  const [launched, setLaunched] = useState<Session | undefined>();
  const [nameNotSaved, setNameNotSaved] = useState(false);

  useEffect(() => {
    // Both are read when the page loads -- which may be while the server
    // is restarting. A failure of that kind is asked again: for who is
    // looking, quietly, with "Loading" meanwhile; for the profiles, with
    // the failure shown until an answer replaces it.
    const started = Date.now();
    const stopMe = keepTrying(async () => {
      try {
        setMe(await api.me());
      } catch (e) {
        if (isTransient(e) && Date.now() - started < STILL_FAILING_MS) return 'again';
        setMe({ authenticated: false });
      }
      return 'done';
    }, 2_000);
    const stopProfiles = keepTrying(async () => {
      const p = await loadProfileState();
      setProfiles(p);
      return p.retry ? 'again' : 'done';
    }, 2_000);
    const onPop = () => setRoute(parseRoute(window.location.search));
    window.addEventListener('popstate', onPop);
    return () => {
      stopMe();
      stopProfiles();
      window.removeEventListener('popstate', onPop);
    };
  }, []);

  const go = useCallback((r: Route, initial?: Session, notSaved = false) => {
    setLaunched(initial);
    setNameNotSaved(notSaved);
    window.history.pushState(null, '', routeUrl(r));
    setRoute(r);
    window.scrollTo(0, 0);
  }, []);

  const onLaunch = useCallback(
    async (spec: LaunchSpec, label: string) => {
      const { session: s, nameNotSaved: notSaved } = await launch(spec);
      rememberLabel(sessionKey(s), label);
      // Kept here as well, so this browser shows it whatever the server did with it.
      const name = spec.display_name?.trim();
      if (name) rememberName(sessionKey(s), name);
      go({ view: 'progress', kind: s.kind, id: s.id }, s, notSaved);
    },
    [go],
  );

  return (
    <main>
      <h1>{app.name}</h1>
      <p className="lede">
        {me?.authenticated ? `Signed in as ${me.username}.` : 'Loading…'}
        {/* A way out, when the access point did not provide one. A
            current server draws a bar across the top of every site app
            with this link in it; an older one draws nothing. */}
        {!siteProvidesNavigation() && (
          <>
            {' '}
            <a href="/" data-testid="back-to-console">
              Back to the HTCondor console
            </a>
          </>
        )}
      </p>

      {route.view === 'progress' ? (
        <Progress
          key={`${route.kind}:${route.id}`}
          kind={route.kind}
          id={route.id}
          initial={launched}
          nameNotSaved={nameNotSaved}
          onDone={() => go({ view: 'home' })}
        />
      ) : (
        <Home
          me={me}
          profiles={profiles}
          onLaunch={onLaunch}
          onProgress={(s) => go({ view: 'progress', kind: s.kind, id: s.id }, s)}
        />
      )}
    </main>
  );
}

function Home({
  me,
  profiles,
  onLaunch,
  onProgress,
}: {
  me: Identity | null;
  profiles: ProfileState | null;
  onLaunch: (spec: LaunchSpec, label: string) => Promise<void>;
  onProgress: (s: Session) => void;
}) {
  const [sessions, setSessions] = useState<Session[] | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [reconnecting, setReconnecting] = useState(false);
  // The last answer, so a family that fails to answer once keeps what
  // it last showed instead of its sessions vanishing (listSessions).
  const last = useRef<Listed | undefined>(undefined);
  // Sessions this page has just stopped, and when. The schedd takes a
  // moment to let go of a removed job, so without this the row stays
  // put and reads as a Stop that did nothing. Hidden for a minute only:
  // a removal that did not take shows up again rather than vanishing.
  const [stopped, setStopped] = useState<Record<string, number>>({});
  const [now, setNow] = useState(() => Date.now());

  const refresh = useCallback(async () => {
    try {
      const r = await listSessions(last.current);
      last.current = r;
      // Until something has answered, "Loading" and "Reconnecting"
      // rather than a list that reads as "you have none".
      if (r.known) setSessions(r.sessions);
      setErrors(r.errors);
      setReconnecting(r.reconnecting);
    } catch (e) {
      setErrors([e instanceof Error ? e.message : String(e)]);
    }
    setNow(Date.now());
  }, []);

  // Jittered while the server is not answering, so that every tab left
  // open does not ask again at the same moment it comes back.
  usePolling(refresh, () => (last.current?.reconnecting ? jitter(LIST_INTERVAL_MS) : LIST_INTERVAL_MS));

  // APPS entries this access point cannot serve are left out of the
  // menu without a word on the page; the console says which and why.
  const offered = useMemo(() => offeredKinds(me), [me]);
  useEffect(() => {
    if (!me || !profiles) return;
    for (const s of resolveEntries(offered, profiles.config, SETTINGS.apps).skipped) {
      console.info(`[${app.name}] ${s}`);
    }
  }, [me, profiles, offered]);

  const shown = (sessions ?? []).filter((s) => {
    const at = stopped[sessionKey(s)];
    return at === undefined || now - at > STOP_HIDE_MS;
  });

  return (
    <>
      <section aria-labelledby="sessions-h">
        <h2 id="sessions-h">Your sessions</h2>
        {reconnecting && (
          <p className="notice" role="status" data-testid="reconnecting">
            Reconnecting to the server…
          </p>
        )}
        {errors.map((e) => (
          <p key={e} className="notice error" role="alert">
            {e}
          </p>
        ))}
        {sessions === null ? (
          <p className="meta">Loading…</p>
        ) : shown.length === 0 ? (
          <p className="meta" data-testid="no-sessions">
            Nothing running. Start one below.
          </p>
        ) : (
          <SessionList
            sessions={shown}
            now={now}
            onProgress={onProgress}
            onStop={async (s) => {
              await stopSession(s);
              setStopped((prev) => ({ ...prev, [sessionKey(s)]: Date.now() }));
            }}
          />
        )}
      </section>

      <section aria-labelledby="start-h">
        <h2 id="start-h">Start a session</h2>
        {profiles?.serverError && (
          <p className="notice error" role="alert" data-testid="profiles-error">
            {profiles.serverError}. {profiles.retry ? 'Trying again.' : 'Reload the page to try again.'}
          </p>
        )}
        {me && profiles ? (
          <StartForm
            offered={offered}
            config={profiles.config}
            settings={SETTINGS}
            onLaunch={onLaunch}
          />
        ) : (
          <p className="meta">Loading…</p>
        )}
        {profiles && profiles.errors.length > 0 && (
          <div className="notice" data-testid="profile-errors">
            <p>Some of this app’s profiles could not be used:</p>
            <ul>
              {profiles.errors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          </div>
        )}
      </section>
    </>
  );
}
