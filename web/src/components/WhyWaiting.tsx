import { useState } from 'react';
import { api } from '../lib/api';
import { explainMatch, type MatchExplanation } from '../lib/match';
import { jobPagePath } from '../lib/sessions';

type State =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'done'; explanation: MatchExplanation }
  | { status: 'unavailable' }
  | { status: 'error'; message: string };

/**
 * "Why is this taking a while?" for a session waiting for a slot.
 *
 * Closed until asked, and asked only then: the server answers by
 * reading every slot in the pool.
 */
export function WhyWaiting({ jobId }: { jobId: string }) {
  const [state, setState] = useState<State>({ status: 'idle' });

  async function check() {
    setState({ status: 'loading' });
    try {
      const a = await api.jobs.matchAnalysis(jobId);
      setState(a ? { status: 'done', explanation: explainMatch(a) } : { status: 'unavailable' });
    } catch (e) {
      setState({ status: 'error', message: e instanceof Error ? e.message : String(e) });
    }
  }

  return (
    <details
      className="why"
      data-testid="why-waiting"
      onToggle={(e) => {
        if ((e.currentTarget as HTMLDetailsElement).open && state.status === 'idle') void check();
      }}
    >
      <summary>Why is this taking a while?</summary>
      <div className="why-body" aria-live="polite">
        {state.status === 'loading' && <p className="meta">Checking the pool…</p>}
        {state.status === 'done' && (
          <div data-testid="why-answer">
            <p>{state.explanation.summary}</p>
            {state.explanation.advice && <p>{state.explanation.advice}</p>}
          </div>
        )}
        {state.status === 'unavailable' && (
          <p data-testid="why-answer">This access point cannot answer that.</p>
        )}
        {state.status === 'error' && (
          <p className="field-error" data-testid="why-error">
            Could not check: {state.message}
          </p>
        )}
        <p className="meta">
          {(state.status === 'done' || state.status === 'error') && (
            <>
              <button type="button" className="link" onClick={() => void check()} data-testid="why-again">
                Check again
              </button>
              {' · '}
            </>
          )}
          <a href={jobPagePath(jobId)} data-testid="why-job-link">
            Full details on the job page
          </a>
        </p>
      </div>
    </details>
  );
}
