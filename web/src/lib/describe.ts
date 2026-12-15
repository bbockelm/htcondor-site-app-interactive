// Sessions in words.

import { formatDuration } from './format';
import { labelFor, nameFor } from './labels';
import { KIND_INFO, sessionKey, type Session } from './sessions';

/** The name the user gave it: the server's, else the one this browser kept. */
export function sessionName(s: Session): string | undefined {
  return s.displayName ?? nameFor(sessionKey(s));
}

/** "QGIS desktop" if this browser started it from that profile, else "Desktop". */
export function sessionKindLabel(s: Session): string {
  return labelFor(sessionKey(s)) ?? KIND_INFO[s.kind].title;
}

/**
 * What a session is called: its name, where it has one; else the
 * profile it came from, or its kind.
 */
export function sessionTitle(s: Session): string {
  const name = sessionName(s);
  if (name) return name;
  const label = sessionKindLabel(s);
  return s.name ? `${label} “${s.name}”` : label;
}

/**
 * What state a session is in, in words a person can act on.
 *
 * A queued session is normal, not broken, and says how long it has
 * waited. A hold says why, in the server's words -- those are written
 * to be read -- rather than as a code.
 */
export function phaseText(s: Session, now: number): string {
  switch (s.phase) {
    case 'submitted':
      // Held while its files arrive, which is part of submitting.
      return s.spooling ? 'Sending the session’s files…' : 'Submitted';
    case 'waiting':
      return s.submittedAt
        ? `Waiting for a slot · ${formatDuration(now - s.submittedAt)}`
        : 'Waiting for a slot';
    case 'starting':
      return 'Starting';
    case 'running':
      return 'Running';
    case 'ready':
      return 'Ready';
    case 'held':
      return s.detail ? `Held: ${s.detail}` : 'Held';
    case 'ended':
      return 'Ended';
  }
}

/** The class that colours a state. */
export function phaseClass(s: Session): string {
  switch (s.phase) {
    case 'running':
    case 'ready':
      return 'status-ok';
    case 'held':
    case 'ended':
      return 'status-err';
    default:
      return 'status-warn';
  }
}
