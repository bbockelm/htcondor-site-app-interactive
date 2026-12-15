import { describe, expect, it } from 'vitest';
import { labelFor, rememberLabel } from './labels';

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, v),
  };
}

describe('remembering which profile started a session', () => {
  it('remembers, and forgets the oldest past a hundred', () => {
    const s = memoryStorage();
    rememberLabel('desktop:d1', 'QGIS desktop', s);
    expect(labelFor('desktop:d1', s)).toBe('QGIS desktop');
    for (let i = 0; i < 100; i++) rememberLabel(`jupyter:${i}`, 'JupyterLab', s);
    expect(labelFor('desktop:d1', s)).toBeUndefined();
    expect(labelFor('jupyter:99', s)).toBe('JupyterLab');
  });

  it('shrugs off storage that is broken or refused', () => {
    const s = memoryStorage();
    s.setItem('htcondor-interactive-labels', 'not json');
    expect(labelFor('x', s)).toBeUndefined();
    const refusing = { ...memoryStorage(), setItem: () => { throw new Error('quota'); } } as Storage;
    expect(() => rememberLabel('x', 'y', refusing)).not.toThrow();
    expect(labelFor('x', undefined)).toBeUndefined();
  });
});
