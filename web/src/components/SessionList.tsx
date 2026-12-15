import { formatWhen } from '../lib/format';
import { phaseClass, phaseText, sessionKindLabel, sessionName, sessionTitle } from '../lib/describe';
import { routeUrl } from '../lib/route';
import { openPath, sessionKey, type Session } from '../lib/sessions';
import { JobLink } from './JobLink';
import { StopButton } from './StopButton';

/**
 * The caller's live sessions, newest first.
 *
 * A running session opens in a new tab, at the console's page for it,
 * which hosts the viewer. One still on its way shows its progress here instead; the
 * console's pages would show the same wait, with less said about it.
 */
export function SessionList({
  sessions,
  now,
  onProgress,
  onStop,
}: {
  sessions: Session[];
  now: number;
  onProgress: (s: Session) => void;
  onStop: (s: Session) => Promise<void>;
}) {
  return (
    <ul className="sessions" data-testid="sessions">
      {sessions.map((s) => {
        const title = sessionTitle(s);
        const when = s.submittedAt ? formatWhen(s.submittedAt, now) : undefined;
        const what = when ? `${title}, started ${when}` : title;
        const openable = s.phase === 'running' || s.phase === 'ready';
        const underway = s.phase === 'submitted' || s.phase === 'waiting' || s.phase === 'starting';
        return (
          <li key={sessionKey(s)} data-testid="session-row" data-kind={s.kind}>
            <div className="session-main">
              <span className="name">{title}</span>
              <span className={`state ${phaseClass(s)}`} data-testid="session-state">
                {phaseText(s, now)}
              </span>
              <span className="meta">
                {[
                  sessionName(s) && sessionKindLabel(s),
                  when && <>Started {when}</>,
                  s.jobId && <JobLink jobId={s.jobId} />,
                  s.image && <span className="image">{s.image}</span>,
                ]
                  .filter(Boolean)
                  .map((part, i) => (
                    <span key={i}>
                      {i > 0 && ' · '}
                      {part}
                    </span>
                  ))}
              </span>
            </div>
            <div className="actions">
              {openable && (
                <a
                  className="button"
                  href={openPath(s)}
                  target="_blank"
                  rel="noopener"
                  data-testid="open"
                  aria-label={`Open ${what}`}
                >
                  Open
                </a>
              )}
              {underway && (
                <a
                  className="button secondary"
                  href={routeUrl({ view: 'progress', kind: s.kind, id: s.id })}
                  data-testid="progress-link"
                  aria-label={`Show progress of ${what}`}
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                    e.preventDefault();
                    onProgress(s);
                  }}
                >
                  Progress
                </a>
              )}
              <StopButton what={what} onStop={() => onStop(s)} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
