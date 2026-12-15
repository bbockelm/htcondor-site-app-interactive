import { describe, expect, it } from 'vitest';
import { fromTerminal } from './sessions';
import { jobTimes, observe, rememberSeen, seenFor, stageClocks, stageTimes } from './stages';

const T0 = Date.parse('2026-12-14T10:00:00Z');
const s = (n: number) => T0 + n * 1000;

describe('the clock for each step', () => {
  it('runs the wait for a slot from submission while waiting', () => {
    expect(stageClocks('waiting', { submittedAt: s(0) }, s(130))).toEqual({
      waiting: { ms: 130_000, done: false },
    });
  });

  it('once started, stops the wait at the slot and runs the start from it', () => {
    expect(stageClocks('starting', { submittedAt: s(0), slotAt: s(130) }, s(150))).toEqual({
      waiting: { ms: 130_000, done: true },
      starting: { ms: 20_000, done: false },
    });
  });

  it('once ready, has both steps finished', () => {
    const c = stageClocks('ready', { submittedAt: s(0), slotAt: s(130), readyAt: s(175) }, s(999));
    expect(c).toEqual({ waiting: { ms: 130_000, done: true }, starting: { ms: 45_000, done: true } });
  });

  it('leaves out a step whose ends it does not know, rather than guessing', () => {
    expect(stageClocks('ready', { submittedAt: s(0), slotAt: s(130) }, s(999))).toEqual({
      waiting: { ms: 130_000, done: true },
    });
    expect(stageClocks('starting', { submittedAt: s(0) }, s(999))).toEqual({});
    expect(stageClocks('waiting', {}, s(999))).toEqual({});
  });

  it('counts the time a session spends sending its files as part of the wait, not as a hold', () => {
    const spooling = fromTerminal({
      instance_id: 't1',
      job_id: '43.0',
      cluster_id: 43,
      proc_id: 0,
      batch_name: 'b',
      kind: 'terminal',
      job_status: 5,
      hold_reason_code: 16,
    });
    expect(spooling.phase).toBe('submitted');
    expect(stageClocks(spooling.phase, { submittedAt: s(0) }, s(40))).toEqual({
      waiting: { ms: 40_000, done: false },
    });
    // And once it has a slot, the wait is counted from submission, files and all.
    expect(stageClocks('starting', { submittedAt: s(0), slotAt: s(90) }, s(95)).waiting).toEqual({
      ms: 90_000,
      done: true,
    });
  });

  it('shows nothing for a session that is held or over', () => {
    const t = { submittedAt: s(0), slotAt: s(1), readyAt: s(2) };
    expect(stageClocks('held', t, s(9))).toEqual({});
    expect(stageClocks('ended', t, s(9))).toEqual({});
  });

  it('never runs backwards when the clocks disagree', () => {
    expect(stageClocks('waiting', { submittedAt: s(10) }, s(5)).waiting?.ms).toBe(0);
  });
});

describe("a job's times", () => {
  it('reads QDate and the start dates, in seconds, by any case', () => {
    expect(
      jobTimes({ QDate: 1765706400, jobcurrentstartdate: 1765706530, JobCurrentStartExecutingDate: '1765706540' }),
    ).toEqual({ submittedAt: 1765706400_000, slotAt: 1765706530_000, executingAt: 1765706540_000 });
  });

  it('reads nothing from what is not a number, or not there', () => {
    expect(jobTimes({ QDate: '/Expr(time())/', JobCurrentStartDate: 0 })).toEqual({
      submittedAt: undefined,
      slotAt: undefined,
      executingAt: undefined,
    });
    expect(jobTimes(null)).toEqual({});
    expect(jobTimes([1])).toEqual({});
  });
});

describe('what this browser saw', () => {
  it('records a step it saw happen', () => {
    let seen = observe('submitted', 'waiting', s(1), {});
    expect(seen).toEqual({});
    seen = observe('waiting', 'starting', s(130), seen);
    expect(seen).toEqual({ starting: s(130) });
    seen = observe('starting', 'ready', s(175), seen);
    expect(seen).toEqual({ starting: s(130), ready: s(175) });
  });

  it('records nothing for the phase a page opened on: it did not see it begin', () => {
    expect(observe(undefined, 'starting', s(500), {})).toEqual({});
    expect(observe(undefined, 'ready', s(500), {})).toEqual({});
  });

  it('keeps what it saw first', () => {
    expect(observe('waiting', 'starting', s(200), { starting: s(130) })).toEqual({ starting: s(130) });
  });

  it('records ready, but not starting, when it skips straight there', () => {
    expect(observe('waiting', 'ready', s(9), {})).toEqual({ ready: s(9) });
  });

  it('survives a reload, through storage', () => {
    const m = new Map<string, string>();
    const storage = {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
    } as Storage;
    rememberSeen('jupyter:j1', { starting: s(1), ready: s(2) }, storage);
    expect(seenFor('jupyter:j1', storage)).toEqual({ starting: s(1), ready: s(2) });
    expect(seenFor('jupyter:j2', storage)).toEqual({});
  });
});

describe('putting the sources together', () => {
  it("prefers the job's times to the session's and to this browser's", () => {
    const t = stageTimes(
      'jupyter',
      'ready',
      { submittedAt: s(5) },
      { submittedAt: s(0), slotAt: s(130) },
      { starting: s(140), ready: s(175) },
    );
    expect(t).toEqual({ submittedAt: s(0), slotAt: s(130), readyAt: s(175) });
  });

  it('falls back to the session and then to what was seen', () => {
    expect(stageTimes('vscode', 'starting', { submittedAt: s(5) }, {}, { starting: s(140) })).toEqual({
      submittedAt: s(5),
      slotAt: s(140),
      readyAt: undefined,
    });
  });

  it('dates a ready terminal by when its program started', () => {
    expect(
      stageTimes('terminal', 'ready', { submittedAt: s(0), executingAt: s(40) }, { slotAt: s(30) }, { ready: s(99) })
        .readyAt,
    ).toBe(s(40));
  });

  it("ignores the last run's slot for a job back in the queue", () => {
    expect(stageTimes('jupyter', 'waiting', {}, { submittedAt: s(0), slotAt: s(50) }, {}).slotAt).toBeUndefined();
  });
});
