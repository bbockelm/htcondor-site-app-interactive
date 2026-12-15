import { useEffect, useRef, useState } from 'react';
import { formatElapsed } from '../lib/format';
import { sessionTitle } from '../lib/describe';
import { usePolling } from '../lib/poll';
import { routeUrl } from '../lib/route';
import {
  consolePath,
  fetchSession,
  stopSession,
  type Kind,
  type Phase,
  type Session,
} from '../lib/sessions';
import { StopButton } from './StopButton';

const STEPS: { label: string; phases: Phase[] }[] = [
  { label: 'Submitted', phases: ['submitted'] },
  { label: 'Waiting for a slot', phases: ['waiting'] },
  { label: 'Starting', phases: ['starting', 'running'] },
  { label: 'Ready', phases: ['ready'] },
];

// How long a just-created session may be missing from the server's
// answer before it counts as gone. The terminal list is a schedd query,
// and the first one after a submit can miss the new job.
const GRACE_MS = 20_000;

/**
 * One session on its way up: submitted, waiting for a slot, starting,
 * ready -- and then open it, in the console's page for its kind.
 */
export function Progress({
  kind,
  id,
  initial,
  onDone,
}: {
  kind: Kind;
  id: string;
  /** What the launch returned, so the first paint is not a blank. */
  initial?: Session;
  /** Back to the list. */
  onDone: () => void;
}) {
  const [session, setSession] = useState<Session | undefined>(initial);
  const [gone, setGone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [autoOpen, setAutoOpen] = useState(true);
  const [now, setNow] = useState(() => Date.now());
  const firstAsked = useRef(Date.now());
  const seen = useRef(Boolean(initial));
  const opened = useRef(false);

  usePolling(
    async () => {
      try {
        const s = await fetchSession(kind, id);
        setError(null);
        if (s) {
          seen.current = true;
          // A launch knows when it was sent; a list read may not carry it yet.
          setSession((prev) => ({ ...s, submittedAt: s.submittedAt ?? prev?.submittedAt }));
          setGone(s.phase === 'ended');
        } else if (seen.current || Date.now() - firstAsked.current > GRACE_MS) {
          setGone(true);
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    3_000,
    !gone && session?.phase !== 'ready',
  );

  // The clock for the elapsed time. Only while there is a wait to time.
  const waiting = !gone && session?.phase !== 'ready' && session?.phase !== 'held';
  useEffect(() => {
    if (!waiting) return undefined;
    const t = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(t);
  }, [waiting]);

  // Counts the tab coming back into view, so a session that became
  // ready while it was hidden opens when the user returns to it.
  const [shown, setShown] = useState(0);
  useEffect(() => {
    const fn = () => document.visibilityState === 'visible' && setShown((n) => n + 1);
    document.addEventListener('visibilitychange', fn);
    return () => document.removeEventListener('visibilitychange', fn);
  }, []);

  const ready = session?.phase === 'ready';
  const href = consolePath({ kind, id });
  useEffect(() => {
    // Straight in once it is ready: a terminal nobody attaches to ends
    // itself in about two minutes, and every kind is ready to use.
    if (ready && autoOpen && !opened.current && document.visibilityState === 'visible') {
      opened.current = true;
      window.location.assign(href);
    }
  }, [ready, autoOpen, href, shown]);

  const title = session ? sessionTitle(session) : 'Session';
  const phase: Phase = gone ? 'ended' : (session?.phase ?? 'submitted');
  const stepIndex = STEPS.findIndex((s) => s.phases.includes(phase));
  const started = session?.submittedAt ?? firstAsked.current;

  return (
    <section aria-labelledby="progress-h" data-testid="progress">
      <p>
        <a
          href={routeUrl({ view: 'home' })}
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
            e.preventDefault();
            onDone();
          }}
        >
          ← All sessions
        </a>
      </p>
      <h2 id="progress-h">{ready ? `${title} is ready` : `Starting ${title}`}</h2>

      {phase === 'held' ? (
        <div className="notice error" role="alert" data-testid="held">
          <strong>It is held, so it will not start.</strong>
          {session?.detail && <p>{session.detail}</p>}
          <p>Stop it and start another; if the reason is not one you can fix, ask for help.</p>
        </div>
      ) : phase === 'ended' ? (
        <div className="notice" role="status" data-testid="ended">
          This session has ended. It may have been stopped, or reached its time limit.
        </div>
      ) : (
        <ol className="steps" data-testid="steps">
          {STEPS.map((s, i) => (
            <li
              key={s.label}
              className={i < stepIndex ? 'done' : i === stepIndex ? 'current' : 'todo'}
              aria-current={i === stepIndex ? 'step' : undefined}
            >
              <span className="step-label">{s.label}</span>
              {i === stepIndex && s.label === 'Waiting for a slot' && (
                <span className="meta"> · {formatElapsed(now - started)}</span>
              )}
            </li>
          ))}
        </ol>
      )}

      <p className="phase-note" role="status" aria-live="polite" data-testid="progress-phase">
        {phaseNote(phase, ready && autoOpen)}
      </p>
      {error && (
        <p className="notice error" data-testid="error">
          Could not check on it: {error}. Trying again.
        </p>
      )}

      <div className="actions">
        {ready && (
          <a className="button" href={href} data-testid="open">
            Open {title}
          </a>
        )}
        {!gone && session && (
          <StopButton
            what={title}
            onStop={async () => {
              await stopSession(session);
              onDone();
            }}
          />
        )}
      </div>
      {!gone && !ready && (
        <label className="checkbox">
          <input
            type="checkbox"
            checked={autoOpen}
            onChange={(e) => setAutoOpen(e.target.checked)}
            data-testid="auto-open"
          />
          <span>Open it as soon as it is ready</span>
        </label>
      )}
    </section>
  );
}

function phaseNote(phase: Phase, opening: boolean): string {
  switch (phase) {
    case 'submitted':
      return 'Submitted. Sending it to the queue.';
    case 'waiting':
      return 'Waiting for a slot to match the requested session. This is normal, and can take a while when the pool is busy.';
    case 'starting':
    case 'running':
      return 'It has a machine and is starting up.';
    case 'ready':
      return opening ? 'Ready. Opening it…' : 'Ready.';
    case 'held':
      return 'Held.';
    case 'ended':
      return 'Ended.';
  }
}
