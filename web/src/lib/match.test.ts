import { describe, expect, it } from 'vitest';
import type { MatchAnalysis, MatchPredicate } from './api';
import { explainMatch } from './match';

function analysis(total: number, full: number, predicates: MatchPredicate[] = []): MatchAnalysis {
  return {
    job_id: '41.0',
    result: { total_slots: total, full_matches: full, predicates, narrowing_predicate_index: -1 },
  };
}

function pred(over: Partial<MatchPredicate>): MatchPredicate {
  return { index: 0, source: 'TARGET.X', matched: 0, not_matched: 0, narrowing_score: 0, ...over };
}

describe('a match analysis in words', () => {
  it('says how many slots could run it, when some can', () => {
    expect(explainMatch(analysis(12, 3))).toEqual({
      summary: '3 of the 12 slots in the pool can run this session. It starts when one of them is free for it.',
    });
  });

  it('says so when the pool has no slots at all', () => {
    expect(explainMatch(analysis(0, 0)).summary).toMatch(/^No slots are available/);
  });

  it('turns a memory request that is too big into what to ask for instead', () => {
    const memory = pred({
      index: 2,
      source: 'TARGET.Memory >= RequestMemory',
      narrowing_score: 12,
      resource_suggestion: {
        job_attribute: 'RequestMemory',
        slot_attribute: 'Memory',
        current_value: '16384',
        operator: '>=',
        options: [
          { new_value: '8192', additional_matches: 12 },
          { new_value: '2048', additional_matches: 40 },
        ],
      },
    });
    const other = pred({ index: 1, narrowing_score: 3 });
    const e = explainMatch(analysis(40, 0, [other, memory]));
    expect(e.summary).toBe('None of the 40 slots in the pool can run this session as it was requested.');
    expect(e.advice).toBe(
      'It asks for 16 GB of memory, more than those slots have. With 8 GB of memory, 12 more slots would have room for it: stop this one and start another asking for less.',
    );
  });

  it('reads disk in KiB, as the job does', () => {
    const disk = pred({
      narrowing_score: 1,
      resource_suggestion: {
        job_attribute: 'RequestDisk',
        slot_attribute: 'Disk',
        current_value: String(20 * 1024 * 1024),
        operator: '>=',
        options: [{ new_value: String(4 * 1024 * 1024), additional_matches: 1 }],
      },
    });
    expect(explainMatch(analysis(2, 0, [disk])).advice).toMatch(
      /^It asks for 20 GB of disk, .* With 4 GB of disk, 1 more slot would have room/,
    );
  });

  it('shows no requirement to someone who does not write them', () => {
    const container = pred({ source: 'TARGET.HasDocker == true', narrowing_score: 5 });
    const e = explainMatch(analysis(5, 0, [container]));
    expect(e.advice).toBe('Something it asks for, other than its size, rules out the rest. The job page has the details.');
    expect(JSON.stringify(e)).not.toContain('HasDocker');
    // No one requirement to blame.
    expect(explainMatch(analysis(5, 0, [pred({ narrowing_score: 0 })])).advice).toMatch(/^Each slot is ruled out/);
  });

  it('does not offer a resource it cannot put in words', () => {
    const odd = pred({
      narrowing_score: 4,
      resource_suggestion: {
        job_attribute: 'RequestWidgets',
        slot_attribute: 'Widgets',
        current_value: '9',
        operator: '>=',
        options: [{ new_value: '1', additional_matches: 4 }],
      },
    });
    expect(explainMatch(analysis(4, 0, [odd])).advice).toMatch(/^Something it asks for/);
  });
});
