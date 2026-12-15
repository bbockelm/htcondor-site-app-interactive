import { useEffect, useRef, useState } from 'react';

/**
 * Stop, with a confirmation that is part of the page rather than a
 * browser dialog: it can say what stopping costs, it is reached by Tab
 * like everything else, and Escape or "Keep it" backs out.
 */
export function StopButton({
  what,
  onStop,
}: {
  /** Names the session, for the accessible label: "JupyterLab started 10:42". */
  what: string;
  onStop: () => Promise<void>;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const stopRef = useRef<HTMLButtonElement>(null);
  const wasAsking = useRef(false);

  useEffect(() => {
    if (asking) confirmRef.current?.focus();
    else if (wasAsking.current) stopRef.current?.focus();
    wasAsking.current = asking;
  }, [asking]);

  if (!asking) {
    return (
      <span className="stop">
        <button
          ref={stopRef}
          type="button"
          className="secondary"
          data-testid="stop"
          aria-label={`Stop ${what}`}
          onClick={() => {
            setError(null);
            setAsking(true);
          }}
        >
          Stop
        </button>
        {error && (
          <span className="status-err" role="alert">
            {error}
          </span>
        )}
      </span>
    );
  }

  return (
    <span
      className="stop confirming"
      role="group"
      aria-label={`Stop ${what}?`}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !busy) setAsking(false);
      }}
    >
      <span className="meta">Stop it? Anything not saved in it is lost.</span>
      <button
        ref={confirmRef}
        type="button"
        className="danger"
        data-testid="stop-confirm"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await onStop();
            setAsking(false);
          } catch (e) {
            setError(`Could not stop it: ${e instanceof Error ? e.message : String(e)}`);
            setAsking(false);
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? 'Stopping…' : 'Stop session'}
      </button>
      <button type="button" className="secondary" disabled={busy} onClick={() => setAsking(false)}>
        Keep it
      </button>
    </span>
  );
}
