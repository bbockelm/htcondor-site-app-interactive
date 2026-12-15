// A match analysis in words for someone who has never written a
// requirement: how many slots could run the session, and, when none
// can, what to ask for instead -- where the server can tell.

import type { MatchAnalysis, MatchPredicate } from './api';
import { formatMB } from './profiles';

export interface MatchExplanation {
  /** What the pool looks like for this session. */
  summary: string;
  /** What would help, when there is something to say. */
  advice?: string;
}

const slots = (n: number) => `${n.toLocaleString()} slot${n === 1 ? '' : 's'}`;
const moreSlots = (n: number) => `${n.toLocaleString()} more slot${n === 1 ? '' : 's'}`;

/** A request's value in words, by the job attribute it is. Undefined for one this does not know. */
function amount(attr: string, value: string): string | undefined {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  switch (attr.toLowerCase()) {
    case 'requestmemory':
      return `${formatMB(Math.round(n))} of memory`;
    case 'requestdisk': // KiB
      return `${formatMB(Math.round(n / 1024))} of disk`;
    case 'requestcpus':
      return `${n} CPU${n === 1 ? '' : 's'}`;
    case 'requestgpus':
      return `${n} GPU${n === 1 ? '' : 's'}`;
    default:
      return undefined;
  }
}

/** The requirement keeping out the most slots, as the console picks it. */
function narrowest(predicates: MatchPredicate[]): MatchPredicate | undefined {
  return [...predicates]
    .filter((p) => p.narrowing_score > 0)
    .sort((a, b) => b.narrowing_score - a.narrowing_score || a.index - b.index)[0];
}

export function explainMatch(a: MatchAnalysis): MatchExplanation {
  const { total_slots: total, full_matches: full, predicates } = a.result;
  if (total <= 0) {
    return { summary: 'No slots are available in the pool right now. It will start when some are.' };
  }
  if (full > 0) {
    return {
      summary: `${full.toLocaleString()} of the ${slots(total)} in the pool can run this session. It starts when one of them is free for it.`,
    };
  }
  const summary = `None of the ${slots(total)} in the pool can run this session as it was requested.`;
  const p = narrowest(predicates ?? []);
  const sug = p?.resource_suggestion;
  const lower = sug && ['>=', '>', '<=', '<'].includes(sug.operator) ? sug : undefined;
  const option = lower?.options[0];
  const asked = lower?.current_value ? amount(lower.job_attribute, lower.current_value) : undefined;
  const instead = option ? amount(lower!.job_attribute, option.new_value) : undefined;
  if (option && asked && instead) {
    return {
      summary,
      advice: `It asks for ${asked}, more than those slots have. With ${instead}, ${moreSlots(option.additional_matches)} would have room for it: stop this one and start another asking for less.`,
    };
  }
  return {
    summary,
    advice: p
      ? 'Something it asks for, other than its size, rules out the rest. The job page has the details.'
      : 'Each slot is ruled out by something different. The job page has the details.',
  };
}
