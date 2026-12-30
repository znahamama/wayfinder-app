// Why nothing fits, read from an answer without a plan. The server says it in templates of its own
// (solveAnswer.ts) and they are kept word for word in "How we chose". This only finds out which cause
// it is; the words for each one are in lib/copy.ts. What is not recognised is never guessed at: it
// is shown as the server wrote it.
import {
  CATEGORIES,
  Category,
  type ConstraintSummary,
  type PlanOption,
  type RejectedCandidate,
} from '@wayfinder/shared';
import type { NoPlanAnswer } from '../planning/types';
import { isTyped, type AskedStop, type Typed } from './askedStop';
import { NO_PLAN_SEVERAL, noPlanWords, optionTitleWords } from './copy';
import { formatShortArrival } from './format';

export type NoPlanCause =
  | {
      kind: 'deadline';
      /** "4:59 PM", "8:00 AM tomorrow". Null when the server's words have another form. */
      by: string | null;
      /** Nothing was left out. If something was, it could still be in time. */
      allChecked: boolean;
      /** The stops that were asked for. */
      stops: readonly AskedStop[];
      /** The earliest arrival among the options, and the stops that it leaves out. */
      earliest: { time: string; without: readonly AskedStop[] } | null;
      /** An option is in time without a stop that was only a wish. */
      fitsWithout: boolean;
    }
  /** Google gives hours, and they rule the visit out. Hours that are not known never do. */
  | {
      kind: 'closed';
      /** Null: no single kind of stop is always closed. */
      place: Place | null;
      /** Open on arrival, but not until the end of the visit. */
      closesTooSoon: boolean;
      /** The server's sentence on when it opens again. */
      opens: string | null;
    }
  | { kind: 'nothing_found'; place: Place }
  /** `unmet`: Google reports that it is missing. `unreported`: Google does not say. */
  | NeedCause<'unmet'>
  | NeedCause<'unreported'>
  | NeedCause<'unmet_or_unreported'>
  | { kind: 'too_few'; needed: number; found: number }
  | { kind: 'detour'; limit: string | null; stops: number }
  | { kind: 'destination_need'; need: string }
  | { kind: 'no_route' }
  | { kind: 'other'; text: string };

interface NeedCause<K> {
  kind: K;
  place: Place;
  /** "diesel", "wheelchair-accessible parking". */
  needs: readonly string[];
}

/** What a cause is about: a kind of stop, or the name that the user typed for it, in quotes. */
export type Place =
  | { category: Category; typed: string | null }
  /** A stop that is none of the kinds: its name is all there is. */
  | { category: null; typed: Typed };

/** "4:59 PM NT today" as a headline has it: "4:59 PM". Another day than today stays. */
export function shortDeadline(display: string): string | null {
  const time = /^\d{1,2}:\d{2} [AP]M/.exec(display)?.[0];
  if (time === undefined) return null;
  const day = /\b(?:tomorrow|yesterday|on another day)\b/.exec(display)?.[0];
  return day ? `${time} ${day}` : time;
}

/** "Gas station", or a name in quotation marks. */
const askedStop = (label: string): AskedStop | undefined =>
  isTyped(label) ? label : Category.options.find((one) => CATEGORIES[one].label === label);
const stopLines = (constraints: readonly ConstraintSummary[]) =>
  constraints.flatMap(({ kind, label, status }) => {
    // "Gas station stop", or `Stop at "Village Mall"`.
    const asked = kind === 'stop' && askedStop(label.replace(/ stop$|^Stop at /, ''));
    return asked ? [{ asked, status }] : [];
  });

/** The stops of an option, without the destination, and those of the request that it leaves out. */
export function stopsOf({ stops, constraintSummary }: PlanOption): {
  kept: AskedStop[];
  left: AskedStop[];
} {
  const lines = stopLines(constraintSummary);
  const left = lines.flatMap(({ asked, status }) => (status === 'not_satisfied' ? [asked] : []));
  const kinds = stops.slice(0, -1).flatMap(({ category }) => category ?? []);
  // The name of a stop is only in the request. Its place can have a kind all the same.
  const kept = lines.flatMap(({ asked, status }) => (status === 'not_satisfied' ? [] : [asked]));
  return { kept: kept.some(isTyped) ? kept : kinds, left };
}

const arrivalOf = ({ timing }: PlanOption, timeZone: string) =>
  formatShortArrival(timing.arrivalIso, timing.departIso, timeZone);

/** What the user gets: "Arrive at 5:11 PM", "Skip the coffee stop, arrive at 4:52 PM". */
export const optionTitle = (option: PlanOption, timeZone: string): string =>
  optionTitleWords(arrivalOf(option, timeZone), stopsOf(option).left, option.change);

/** A name is on the places that were found for it, and their kind on those for a kind. */
const isFor = (asked: AskedStop) => (one: RejectedCandidate) =>
  isTyped(asked) ? one.label === asked : one.category === asked;
const placeOf = (asked: AskedStop, rejected: readonly RejectedCandidate[]): Place => {
  if (isTyped(asked)) return { category: null, typed: asked };
  const label = rejected.find(isFor(asked))?.label;
  return { category: asked, typed: label?.startsWith('"') ? label : null };
};

const CLOSED: ReadonlySet<string> = new Set(['closed_at_arrival', 'closes_during_visit']);
const NOT_COMPARED = 'beyond_candidate_limit';
/** Every plan was computed on a real route, and every place that was found was compared. */
export const everythingCompared = ({
  counts,
  rejected,
  notCompared = [],
}: Pick<NoPlanAnswer, 'counts' | 'rejected' | 'notCompared'>): boolean =>
  counts.verified >= counts.evaluated &&
  notCompared.length === 0 &&
  !rejected.some(({ reasons }) => reasons.includes(NOT_COMPARED));
const isAboutNeeds = (reason: string) => /^(?:accessibility|fuel_type)_/.test(reason);

/** "The nearest one opens on Mon, Dec 28 at 8:00 AM NT.", once for each kind that is all closed. */
const OPENS =
  /(?:By its usual hours, )?(?:it|the nearest one) opens on [^.]+\.|Google does not say when (?:it|the nearest one) opens next\./gi;
function openingOf(message: string): string | null {
  const [only, ...more] = message.match(OPENS) ?? [];
  if (only === undefined || more.length > 0) return null;
  // On its own the sentence has no place that "it" could be.
  const words = only.replace(/\bit (?=opens)/i, 'the only one we found ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function closedCauses(answer: NoPlanAnswer): NoPlanCause[] {
  const { rejected, message } = answer;
  const names = stopLines(answer.constraintSummary).flatMap(({ asked }) =>
    isTyped(asked) ? [asked] : [],
  );
  const closed = [...Category.options, ...new Set(names)].flatMap((asked) => {
    const compared = rejected.filter(
      (one) =>
        isFor(asked)(one) &&
        // What was found for a name is counted there, whatever its kind is.
        (isTyped(asked) || !names.some((name) => name === one.label)) &&
        !one.reasons.includes(NOT_COMPARED) &&
        !one.reasons.some(isAboutNeeds),
    );
    const reasons = compared.flatMap((one) => one.reasons);
    if (reasons.length === 0 || !reasons.every((reason) => CLOSED.has(reason))) return [];
    return [{ asked, closesTooSoon: reasons.includes('closes_during_visit') }];
  });
  if (closed.length === 0) {
    return [{ kind: 'closed', place: null, closesTooSoon: false, opens: null }];
  }
  return closed.map(({ asked, closesTooSoon }) => ({
    kind: 'closed',
    place: placeOf(asked, rejected),
    closesTooSoon,
    opens: closed.length === 1 ? openingOf(message) : null,
  }));
}

/** "diesel", "wheelchair-accessible parking": what the places of this kind were turned down for. */
function needsOf(asked: AskedStop, answer: NoPlanAnswer): string[] {
  const reasons = answer.rejected.filter(isFor(asked)).flatMap((one) => one.reasons);
  return (['fuel_type', 'accessibility'] as const).flatMap((kind) => {
    if (!reasons.some((reason) => reason.startsWith(kind))) return [];
    const label = answer.constraintSummary.find((one) => one.kind === kind)?.label;
    if (label === undefined) return [];
    const words = label.replace(/^Fuel: /, '').replace(/^(?:regular|midgrade|premium)$/i, '$& gas');
    return [words.charAt(0).toLowerCase() + words.slice(1)];
  });
}

/** `text` is "Gas station: none of the 3 places found on the way meets your requirements". */
function withoutPlace(text: string, answer: NoPlanAnswer): NoPlanCause | null {
  const [, kinds = '', what = ''] = /^("[^"]*"|[^:]+): (.+)$/.exec(text) ?? [];
  const few = /^(\d+) stops need different places, and only (\d+) /.exec(what);
  if (few) return { kind: 'too_few', needed: Number(few[1]), found: Number(few[2]) };
  const asked = askedStop(kinds);
  if (!asked) return null;
  const place = placeOf(asked, answer.rejected);
  if (what.startsWith('no verified place was found')) return { kind: 'nothing_found', place };
  const unmet = /not meet your requirements|\bmeets your requirements/.test(what);
  const unreported = /not report everything|\breports everything/.test(what);
  if (!unmet && !unreported) return null;
  const kind = unmet && unreported ? 'unmet_or_unreported' : unmet ? 'unmet' : 'unreported';
  return { kind, place, needs: needsOf(asked, answer) };
}

function causesFor(text: string, answer: NoPlanAnswer): NoPlanCause[] {
  const { constraintSummary, options, timeZone } = answer;
  const stops = stopLines(constraintSummary).map(({ asked }) => asked);
  const display = /^Arrive by (.+)$/.exec(text)?.[1];
  if (display !== undefined) {
    const [first] = options
      .filter(({ change }) => change === 'relax_deadline')
      .sort((a, b) => Date.parse(a.timing.arrivalIso) - Date.parse(b.timing.arrivalIso));
    const fitsWithout = options.some(({ change }) => change === 'drop_stop');
    // Only "Fewest stops" also compares plans without an optional stop. When one of those is in time,
    // the headline names the stops.
    const withEveryStop =
      fitsWithout ||
      answer.objective === 'fewest_stops' ||
      !constraintSummary.some(({ kind, strength }) => kind === 'stop' && strength === 'prefer');
    return [
      {
        kind: 'deadline',
        by: shortDeadline(display),
        allChecked: everythingCompared(answer) && withEveryStop,
        stops,
        earliest: first ? { time: arrivalOf(first, timeZone), without: stopsOf(first).left } : null,
        fitsWithout,
      },
    ];
  }
  if (text === 'A driving route through every place') return [{ kind: 'no_route' }];
  const constraint = constraintSummary.find(
    ({ label }) => text === label || text.startsWith(`${label} (`),
  );
  switch (constraint?.kind) {
    case 'opening_hours':
      return closedCauses(answer);
    case 'max_detour': {
      const limit = /^At most (.+) of extra driving$/.exec(text)?.[1] ?? null;
      return [{ kind: 'detour', limit, stops: stops.length }];
    }
    case 'accessibility': {
      const { label } = constraint;
      return [{ kind: 'destination_need', need: label.charAt(0).toLowerCase() + label.slice(1) }];
    }
    default:
      return [withoutPlace(text, answer) ?? { kind: 'other', text }];
  }
}

export interface NoPlanReason {
  headline: string;
  /** The one fact that matters. Null where the headline or the lines say it all. */
  sentence: string | null;
  /** With more than one cause: each of them. */
  lines: string[];
  /** What can be changed, for an answer without any option. */
  change: string | null;
}

/** Each can be met alone. They only do not fit together. */
const isConflict = ({ binding, constraintSummary }: NoPlanAnswer) =>
  binding.every((text) =>
    constraintSummary.some(
      ({ label, note }) => label === text && note === 'Not met by some of the plans.',
    ),
  );

export function noPlanReason(answer: NoPlanAnswer): NoPlanReason {
  const causes = answer.binding.flatMap((text) => causesFor(text, answer));
  const words = causes.map(noPlanWords);
  const [first, ...more] = words;
  if (!first) {
    // Nothing is said to stand in the way, so the server's own sentence is the reason.
    const { headline, change } = noPlanWords({ kind: 'other', text: answer.message });
    return { headline, sentence: answer.message, lines: [], change };
  }
  if (more.length === 0) return { ...first, lines: [] };
  const together = isConflict(answer);
  return {
    headline: NO_PLAN_SEVERAL.headline,
    sentence: together ? NO_PLAN_SEVERAL.together : null,
    lines: words.map(({ wish, failed }) => (together ? wish : failed)),
    change: NO_PLAN_SEVERAL.change,
  };
}

/**
 * What the saved preferences in `blockedBy` did. `reason`: without them there is a place for every
 * stop. `narrowed`: they left places out, and whether one of those would fit is not known.
 */
export function savedDid({ blockedBy, message }: NoPlanAnswer): 'reason' | 'narrowed' | null {
  if (!blockedBy) return null;
  return /\breasons? (?:is|are) your saved preferences? /.test(message) ? 'reason' : 'narrowed';
}

/**
 * The advice of the server that no other words here give: asking again may work, because the time
 * ran out or the figures were old. Everything else it advises is in the table of the causes.
 */
export const asksAgain = (hint: string | undefined): string | null =>
  hint !== undefined && /\b(?:Ask|Plan) again\b/.test(hint) ? hint : null;
