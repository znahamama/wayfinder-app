// Which requirements of a plan stand with the warnings, and which are summed up in a quiet line at
// the end. Contract fields only: a label is never read.
import type { ConstraintSummary } from '@wayfinder/shared';
import {
  DESTINATION_CLOSED,
  DESTINATION_UNREPORTED,
  TOLLS_NOT_CHECKED,
  preferenceNotMet,
  type StatusTone,
} from './copy';

export interface Requirements {
  /** Not met, not known, not applied, or with something to know: never behind a press. */
  open: ConstraintSummary[];
  /** What the user asked for in the request, and is met. */
  met: ConstraintSummary[];
  /** How many they asked for. */
  asked: number;
  /** What the app always checks, and is in order. */
  checks: ConstraintSummary[];
  /** From the saved preferences, when all of them are met. Together otherwise, in `open`. */
  saved: ConstraintSummary[];
}

/** What the user asked for in the request: not what the app always checks, nor a saved preference. */
export const fromRequest = (items: readonly ConstraintSummary[]): ConstraintSummary[] =>
  items.filter(({ strength, preference }) => strength !== 'always' && !preference);

/** An unsupported requirement was not checked, so it is never met. */
export const isMet = ({ strength, status, note }: ConstraintSummary) =>
  strength !== 'unsupported' && status === 'satisfied' && !note;

export function sortRequirements(items: readonly ConstraintSummary[]): Requirements {
  const saved = items.filter(({ preference }) => preference);
  // One group, with one way to plan without it: it is not torn apart.
  const savedMet = saved.every(isMet);
  const open = items.filter((item) => (item.preference ? !savedMet : !isMet(item)));
  const asked = fromRequest(items);
  return {
    open,
    met: asked.filter(isMet),
    asked: asked.length,
    checks: items.filter((i) => i.strength === 'always' && !i.preference && isMet(i)),
    saved: savedMet ? saved : [],
  };
}

export interface OpenLine {
  text: string;
  tone: StatusTone | 'note';
}

/** These notes name what they are about, so the label in front of them would say it twice. */
const NOTE_ALONE: ReadonlySet<ConstraintSummary['kind']> = new Set(['opening_hours', 'fuel_type']);

/**
 * What is not met or not known about a plan, one short line each, and only what its warnings do not
 * say already. Each requirement with its status is in "How we chose". The saved preferences are not
 * here: they have a group of their own, with a way to leave them out.
 */
export function openLines(
  items: readonly ConstraintSummary[],
  warnings: readonly string[],
): OpenLine[] {
  return items.flatMap((item): OpenLine[] => {
    const { kind, strength, status, label, note } = item;
    if (item.preference || status === 'satisfied') return [];
    if (strength === 'unsupported')
      return [{ text: note ?? `${label}: not applied`, tone: 'note' }];
    if (status === 'not_applied') return [];
    const tone = status === 'unknown' ? 'unknown' : 'problem';
    if (note !== undefined && warnings.includes(note)) return [];
    if (warnings.some((warning) => warning.startsWith(preferenceNotMet(label)))) return [];
    if (kind === 'destination_hours') {
      return warnings.includes(DESTINATION_CLOSED) ? [] : [{ text: DESTINATION_CLOSED, tone }];
    }
    // Every stop has to report a required need, so only the destination can be the unknown one. The
    // server warns about that in a sentence of its own.
    if (
      kind === 'accessibility' &&
      strength === 'must' &&
      status === 'unknown' &&
      warnings.some((warning) => warning.startsWith(DESTINATION_UNREPORTED))
    )
      return [];
    if (kind === 'avoid_tolls') return [{ text: TOLLS_NOT_CHECKED, tone: 'note' }];
    if (note === undefined) {
      return [{ text: `${label}: ${status === 'unknown' ? 'not known' : 'not met'}`, tone }];
    }
    return [{ text: NOTE_ALONE.has(kind) ? note : `${label}. ${note}`, tone }];
  });
}
