import { describe, expect, it } from 'vitest';
import { phaseClass, phaseText } from './describe';
import { SPOOL_STUCK, fromApp, fromTerminal, type Session } from './sessions';

const NOW = Date.parse('2026-12-14T12:00:00Z');

describe('a session sending its files', () => {
  it('says so, plainly, and not as a hold', () => {
    const s = fromTerminal({
      instance_id: 't1',
      job_id: '43.0',
      cluster_id: 43,
      proc_id: 0,
      batch_name: 'b',
      kind: 'terminal',
      job_status: 5,
      hold_reason_code: 16,
      hold_reason: 'Spooling input data files',
    });
    expect(phaseText(s, NOW)).toBe('Sending the session’s files…');
    expect(phaseClass(s)).toBe('status-warn');
  });

  it('a real hold still says why, in the server’s words', () => {
    const s = fromApp({ id: 'a1', type: 'desktop', job_id: '1.0', state: 'held', detail: 'Over memory' })!;
    expect(phaseText(s, NOW)).toBe('Held: Over memory');
    expect(phaseClass(s)).toBe('status-err');
  });

  it('files that never arrived read as a hold, in plain words', () => {
    const s: Session = { kind: 'vscode', id: 'a1', phase: 'held', holdCode: 16, detail: SPOOL_STUCK };
    expect(phaseText(s, NOW)).toBe('Held: The session’s files never finished uploading.');
  });

  it('an ordinary submit is just submitted', () => {
    const s: Session = { kind: 'jupyter', id: 'j1', phase: 'submitted' };
    expect(phaseText(s, NOW)).toBe('Submitted');
  });
});
