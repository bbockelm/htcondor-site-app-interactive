import { describe, expect, it } from 'vitest';
import { startPolling, type PollerDeps } from './poll';

/** A hand-cranked clock and visibility, so nothing here waits on real time. */
function fakeDeps() {
  let hidden = false;
  let listener: (() => void) | null = null;
  const timers = new Map<number, () => void>();
  const waits: number[] = [];
  let next = 1;
  const deps: PollerDeps = {
    hidden: () => hidden,
    onVisibilityChange: (fn) => {
      listener = fn;
      return () => {
        listener = null;
      };
    },
    setTimeout: (fn, ms) => {
      const id = next++;
      timers.set(id, fn);
      waits.push(ms);
      return id;
    },
    clearTimeout: (h) => {
      timers.delete(h as number);
    },
  };
  return {
    deps,
    pending: () => timers.size,
    /** The wait asked for each timer set, in order. */
    waits,
    /** Fire every pending timer, then let the ticks' promises settle. */
    async fire() {
      const fns = [...timers.values()];
      timers.clear();
      fns.forEach((f) => f());
      await flush();
    },
    async setHidden(v: boolean) {
      hidden = v;
      listener?.();
      await flush();
    },
    listening: () => listener !== null,
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('polling', () => {
  it('runs at once, then once per interval', async () => {
    const f = fakeDeps();
    let n = 0;
    const stop = startPolling(() => n++, 1000, f.deps);
    await flush();
    expect(n).toBe(1);
    await f.fire();
    await f.fire();
    expect(n).toBe(3);
    stop();
  });

  it('asks a function for the wait after each tick, to back off by', async () => {
    const f = fakeDeps();
    let failures = 0;
    const stop = startPolling(
      () => {
        failures += 1;
      },
      () => Math.min(10_000, 3_000 * 2 ** failures),
      f.deps,
    );
    await flush();
    await f.fire();
    await f.fire();
    expect(f.waits).toEqual([6_000, 10_000, 10_000]);
    stop();
  });

  it('stops asking while the tab is hidden', async () => {
    const f = fakeDeps();
    let n = 0;
    const stop = startPolling(() => n++, 1000, f.deps);
    await flush();
    await f.setHidden(true);
    expect(f.pending()).toBe(0);
    await f.fire();
    expect(n).toBe(1);
    stop();
  });

  it('asks straight away when the tab comes back', async () => {
    const f = fakeDeps();
    let n = 0;
    const stop = startPolling(() => n++, 1000, f.deps);
    await flush();
    await f.setHidden(true);
    await f.setHidden(false);
    expect(n).toBe(2);
    expect(f.pending()).toBe(1);
    stop();
  });

  it('never has two ticks in flight', async () => {
    const f = fakeDeps();
    let n = 0;
    let release: () => void = () => {};
    const stop = startPolling(
      () => {
        n++;
        return new Promise<void>((r) => (release = r));
      },
      1000,
      f.deps,
    );
    await flush();
    // Hidden and shown again while the first tick is still waiting.
    await f.setHidden(true);
    await f.setHidden(false);
    expect(n).toBe(1);
    release();
    await flush();
    expect(f.pending()).toBe(1);
    stop();
  });

  it('keeps going after a tick throws', async () => {
    const f = fakeDeps();
    let n = 0;
    const stop = startPolling(
      () => {
        n++;
        throw new Error('schedd unreachable');
      },
      1000,
      f.deps,
    );
    await flush();
    await f.fire();
    expect(n).toBe(2);
    stop();
  });

  it('stops for good, and lets go of the listener', async () => {
    const f = fakeDeps();
    let n = 0;
    const stop = startPolling(() => n++, 1000, f.deps);
    await flush();
    stop();
    expect(f.pending()).toBe(0);
    expect(f.listening()).toBe(false);
    await f.fire();
    expect(n).toBe(1);
  });
});
