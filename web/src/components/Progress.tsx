import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { formatElapsed, formatSpan } from '../lib/format';
import { sessionKindLabel, sessionName, sessionTitle } from '../lib/describe';
import { usePolling } from '../lib/poll';
import { routeUrl } from '../lib/route';
import {
  openPath,
  sessionKey,
  stopSession,
  type Kind,
  type Phase,
  type Session,
} from '../lib/sessions';
import {
  jobTimes,
  observe,
  phaseRank,
  rememberSeen,
  seenFor,
  stageClocks,
  stageTimes,
  type JobTimes,
  type Seen,
} from '../lib/stages';
import { nextPollMs, pollSession, startWatch, type Watch } from '../lib/watch';
import { JobLink } from './JobLink';
import { StopButton } from './StopButton';
import { WhyWaiting } from './WhyWaiting';

const STEPS: { label: string; phases: Phase[] }[] = [
  { label: 'Submitted', phases: ['submitted'] },
  { label: 'Waiting for a slot', phases: ['waiting'] },
  { label: 'Starting', phases: ['starting', 'running'] },
  { label: 'Ready', phases: ['ready'] },
];

// The usual wait between reads; longer while the server is not answering.
const POLL_MS = 3_000;

/**
 * One session on its way up: submitted, waiting for a slot, starting,
 * ready -- and then a button to open it, in a new tab, at the console's
 * page for its kind.
 *
 * Nothing opens on its own. A new tab opened without a click is a
 * popup, which browsers block; so when the session is ready the Open
 * button takes the focus and the tab's title says so.
 */
export function Progress({
  kind,
  id,
  initial,
  nameNotSaved,
  onDone,
}: {
  kind: Kind;
  id: string;
  /** What the launch returned, so the first paint is not a blank. */
  initial?: Session;
  /** The user named it, and this server could not store the name. */
  nameNotSaved?: boolean;
  /** Back to the list. */
  onDone: () => void;
}) {
  // A session is over only when the server says so, or when it goes on
  // not knowing it (lib/watch.ts): a restarting server answers 404s
  // and 502s for a while, and none of that ends anything.
  const watch = useRef<Watch>(startWatch(initial));
  const [w, setW] = useState<Watch>(watch.current);
  const session = w.session;
  const gone = w.ended;
  const [now, setNow] = useState(() => Date.now());
  const firstAsked = useRef(Date.now());
  // When this browser saw it reach each step, kept across reloads; and
  // the phase it was last seen in, to tell a step happening from a
  // step that had already happened when the page opened.
  const key = sessionKey({ kind, id });
  const seenAt = useRef<Seen>(seenFor(key));
  const lastPhase = useRef<Phase | undefined>(initial?.phase);
  const [job, setJob] = useState<JobTimes>({});

  usePolling(
    async () => {
      const next = await pollSession(watch.current, kind, id);
      watch.current = next;
      const s = next.failures === 0 ? next.session : undefined;
      if (s) {
        const observed = observe(lastPhase.current, s.phase, Date.now(), seenAt.current);
        if (observed !== seenAt.current) {
          seenAt.current = observed;
          rememberSeen(key, observed);
        }
        lastPhase.current = s.phase;
      }
      setW(next);
    },
    () => nextPollMs(watch.current, POLL_MS),
    !gone && session?.phase !== 'ready',
  );

  // The clock for the elapsed time. Only while there is a wait to time.
  const waiting = !gone && session?.phase !== 'ready' && session?.phase !== 'held';
  useEffect(() => {
    if (!waiting) return undefined;
    const t = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(t);
  }, [waiting]);

  const ready = session?.phase === 'ready';
  const href = openPath({ kind, id });
  const title = session ? sessionTitle(session) : 'Session';

  // Ready: say so in the tab's title, for someone waiting in another
  // tab, and put the focus on Open so Enter opens it.
  const openRef = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (!ready) return undefined;
    openRef.current?.focus();
    const before = document.title;
    document.title = `Ready: ${title}`;
    return () => {
      document.title = before;
    };
  }, [ready, title]);

  const phase: Phase = gone ? 'ended' : (session?.phase ?? 'submitted');
  const stepIndex = STEPS.findIndex((s) => s.phases.includes(phase));

  // The job's own times, read again at each step: they are what make
  // the clocks right after a reload.
  const rank = phaseRank(phase);
  const jobId = session?.jobId;
  useEffect(() => {
    if (!jobId || rank < 0) return undefined;
    let live = true;
    api.jobs.get(jobId).then(
      (ad) => live && setJob(jobTimes(ad)),
      () => {
        /* the job's times are a nicety; the session's own are used */
      },
    );
    return () => {
      live = false;
    };
  }, [jobId, rank]);

  const clocks = stageClocks(
    phase,
    stageTimes(
      kind,
      phase,
      { submittedAt: session?.submittedAt ?? firstAsked.current, executingAt: session?.executingAt },
      job,
      seenAt.current,
    ),
    now,
  );
  const finished = [
    clocks.waiting?.done && `Waited for a slot: ${formatSpan(clocks.waiting.ms)}`,
    clocks.starting?.done && `Started in: ${formatSpan(clocks.starting.ms)}`,
  ].filter(Boolean);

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
      {session && (
        <p className="meta" data-testid="progress-meta">
          {sessionName(session) && <>{sessionKindLabel(session)} · </>}
          {session.jobId ? <JobLink jobId={session.jobId} /> : 'Not in the queue yet'}
        </p>
      )}
      {nameNotSaved && (
        <p className="notice" data-testid="name-not-saved">
          This access point could not save the name, so only this browser will show it.
        </p>
      )}

      {phase === 'held' ? (
        <div className="notice error" role="alert" data-testid="held">
          <strong>It is held, so it will not start.</strong>
          {session?.detail && <p>{session.detail}</p>}
          <p>Stop it and start another; if the reason is not one you can fix, ask for help.</p>
        </div>
      ) : phase === 'ended' ? (
        <div className="notice" role="status" data-testid="ended">
          {w.known
            ? 'This session has ended. It may have been stopped, or reached its time limit.'
            : 'There is no such session here. It may have ended, or the link may be old.'}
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
              {i === stepIndex && s.label === 'Waiting for a slot' && clocks.waiting && (
                <span className="meta"> · {formatElapsed(clocks.waiting.ms)}</span>
              )}
              {i === stepIndex && s.label === 'Starting' && clocks.starting && (
                <span className="meta"> · {formatElapsed(clocks.starting.ms)}</span>
              )}
            </li>
          ))}
        </ol>
      )}
      {finished.length > 0 && phase !== 'held' && phase !== 'ended' && (
        <p className="meta" data-testid="stage-times">
          {finished.join(' · ')}
        </p>
      )}

      <p className="phase-note" role="status" aria-live="polite" data-testid="progress-phase">
        {phaseNote(phase, kind, session?.spooling)}
      </p>
      {phase === 'waiting' && session?.jobId && <WhyWaiting jobId={session.jobId} />}
      {!gone && w.reconnecting && (
        <p className="notice" role="status" data-testid="reconnecting">
          Reconnecting to the server…
        </p>
      )}
      {!gone && w.error && (
        <p className="notice error" data-testid="error">
          Could not check on it: {w.error}. Trying again.
        </p>
      )}

      <div className="actions">
        {ready && (
          <a
            className="button"
            href={href}
            target="_blank"
            rel="noopener"
            ref={openRef}
            data-testid="open"
          >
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
    </section>
  );
}

function phaseNote(phase: Phase, kind: Kind, spooling?: boolean): string {
  switch (phase) {
    case 'submitted':
      return spooling ? 'Submitted. Sending the session’s files…' : 'Submitted. Sending it to the queue.';
    case 'waiting':
      return 'Waiting for a slot to match the requested session. This is normal, and can take a while when the pool is busy.';
    case 'starting':
    case 'running':
      return 'It has a machine and is starting up.';
    case 'ready':
      // A terminal nobody attaches to ends itself after about two minutes.
      return kind === 'terminal'
        ? 'Ready. It opens in a new tab. Open it within two minutes, or it ends on its own.'
        : 'Ready. It opens in a new tab.';
    case 'held':
      return 'Held.';
    case 'ended':
      return 'Ended.';
  }
}
