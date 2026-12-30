// Every sentence the AI path shows. Inputs are server data only: no model text, and no place names,
// because a hostile name inside a sentence would read as the app's own words.
import {
  CATEGORIES,
  formatArrival,
  formatDuration,
  type CannotPlanReason,
  type FallbackReason,
} from '@wayfinder/shared';
import type { DeadlineResult } from './deadlineCheck.js';
import type { MissingPlace } from './askedPlaces.js';
import { isKindOfPlace, redactUserText } from './grounding.js';
import type { VisitLimit } from './requestGrounding.js';
import { isCategory, type StopKind } from './stopKind.js';
import type { Visit } from './stopDuration.js';

export function clarificationQuestion(): string {
  return 'More than one verified place matches. Which one are you going to?';
}

const quoted = (typed: string | undefined) => (typed ? `"${typed}"` : 'the place you named');

/** Places were found, but none has all the words. Quotes the user's own words, as typed. */
export function otherPlacesQuestion(typed: string | undefined, places: 'one' | 'several'): string {
  const these = places === 'one' ? 'this place' : 'one of these';
  return `I could not find ${quoted(typed)}. Did you mean ${these}?`;
}

/** The same with a single place that is too far away to be a slip of the pen. */
export function destinationNotFoundMessage(typed: string | undefined): string {
  return `I could not find ${quoted(typed)}. Check the name, or use Pick stops yourself.`;
}

/** What the turn's searches prove about the request. */
export type SearchEvidence = 'maps_failed' | 'routes_failed' | 'nothing_found' | 'unproven';

/** Planning by hand needs the same service, so it is no advice here. */
const mapsDown = (so: string) =>
  `The maps service did not respond, so ${so}. Your request is still here. Try again in a moment.`;

export function cannotPlanMessage(reason: CannotPlanReason, evidence: SearchEvidence): string {
  if (evidence === 'maps_failed') return mapsDown('the places could not be checked');
  if (evidence === 'routes_failed') return mapsDown('no route could be computed');
  switch (reason) {
    case 'no_verified_place':
      return evidence === 'nothing_found'
        ? 'No verified place matches your request. Try another name or an address, or use Pick stops yourself.'
        : 'I could not confirm a place. Check the name, or use Pick stops yourself.';
    case 'unsupported_request':
      return 'Wayfinder can only plan a drive to a destination, with optional stops on the way.';
    case 'needs_more_info':
      return 'Say where you want to go. Leave the start out of the sentence: it is already set under From.';
  }
}

/** Quotes the user's own word for it. */
export const usualDestinationGone = (name: string): string =>
  `The place that you saved as "${name}" could not be found any more. Choose it again under Preferences.`;

/** For "home", when the user has saved no place under that word. */
export const NO_HOME_SAVED =
  'You have not saved a home yet. Save it under Preferences, or write its address in your request.';

/** Why a named stop gives no plan. */
export type NamedStopProblem = 'not_found' | 'several';

/** Quotes the user's own words, as they were typed. */
export function namedStopMessage(
  category: StopKind,
  typed: string | undefined,
  problem: NamedStopProblem,
): string {
  const place = quoted(typed);
  if (!isCategory(category)) {
    return `I could not verify ${place} as a stop. Check the name, or use Pick stops yourself.`;
  }
  const kind = CATEGORIES[category].label;
  switch (problem) {
    case 'not_found':
      return `I could not verify ${place} on the way (${kind}). Check its name or road, or ask for this kind of stop without a name.`;
    case 'several':
      return `I can plan only one stop of a kind when you name the place (${kind}). Ask for ${place} alone, or leave the names out.`;
  }
}

/** For an optional one, which gives a plan without it. */
export function namedStopLeftOutNote(category: StopKind, typed: string | undefined): string {
  if (!isCategory(category)) {
    return `I could not verify ${quoted(typed)} as a stop, so no plan has this stop.`;
  }
  return `I could not verify ${quoted(typed)} on the way (${CATEGORIES[category].label}), so no plan has this stop.`;
}

/** "Stop at a mall": a kind of place that is no kind of stop, or "my office". Nothing is guessed. */
export function namelessStopMessage(typed: string | undefined): string {
  const which =
    typed && isKindOfPlace(typed)
      ? `Which ${typed.toLowerCase()}?`
      : `I cannot tell which place ${typed ? `"${typed}"` : 'you mean'} is.`;
  return `${which} Write its name, and I can plan the stop.`;
}

/** For an optional one, which gives a plan without it. */
export const namelessStopNote = (typed: string | undefined): string =>
  `You mentioned ${typed ? `"${cut(typed)}"` : 'a place'} without its name, so no plan has this stop.`;

/** Longer than any name. What was read is no name then, and is cut. */
const MAX_QUOTED = 60;
const cut = (text: string) =>
  text.length > MAX_QUOTED ? `${text.slice(0, MAX_QUOTED).trimEnd()}...` : text;

/**
 * Places that the user's words ask for and that were not recorded. Always true as it stands: it says
 * what was read, and that no stop was planned for it.
 */
export function missingPlaceNotes(
  places: readonly MissingPlace[],
  recordedStops: number,
  maxStops: number,
): string[] {
  const isFull = recordedStops >= maxStops;
  return places.map(({ text, isNameless }, i) => {
    const what = `You mentioned "${cut(redactUserText(text))}", but it was not planned as a stop.`;
    if (isNameless) return `${what} Write its name to add it.`;
    return isFull && i === places.length - 1
      ? `${what} Trips can have up to ${maxStops} stops.`
      : what;
  });
}

/** For "take me to" more than once, when the words do not settle the order. */
export function orderReadNote(names: readonly string[]): string {
  const places = names.map((name) => `"${cut(name)}"`).join(', then ');
  return `The order in your request was not clear. It was read as ${places}.`;
}

/** The plan needs one number. This says which one, where the user gave a limit. */
export function visitLimitNote({ category, name, minutes: count, kind, text }: VisitLimit) {
  const where = isCategory(category) ? CATEGORIES[category].label : quoted(name);
  const plan = `You asked for '${text}' (${where}). The plan counts ${minutes(count)} there`;
  return kind === 'at_least'
    ? `${plan}, so a longer visit makes you arrive later.`
    : `${plan}, the longest you gave.`;
}

const FALLBACK_MESSAGES: Record<FallbackReason, string> = {
  ai_timeout: 'The assistant took too long.',
  ai_unavailable: 'The assistant is unavailable right now.',
  ai_invalid_output: 'The assistant could not finish this plan.',
  ai_disabled: 'The assistant is turned off.',
};

export function fallbackMessage(reason: FallbackReason): string {
  return `${FALLBACK_MESSAGES[reason]} You can still search for your destination below.`;
}

export function planExplanation(plan: {
  /** A kind of ours, or the user's own name for the stop. */
  stops: readonly string[];
  drivingSeconds: number;
  visits: readonly Visit[];
  departMs: number;
  arrivalMs: number;
  timeZone: string;
  deadline?: DeadlineResult;
  /** The user named a day the app does not work out. */
  deadlineOnAnotherDay?: boolean;
}): string {
  const arrival = formatArrival(plan.arrivalMs, plan.departMs, plan.timeZone);
  const driving = `Driving time is about ${longTime(Math.max(1, Math.round(plan.drivingSeconds / 60)))}.`;
  const count = plan.stops.length;
  const list = plan.stops.map((stop, i) => `Stop ${i + 1} (${stop.replaceAll('_', ' ')})`);
  const sentences =
    count > 0
      ? [
          `Route to your destination with ${count} ${count === 1 ? 'stop' : 'stops'}: ${list.join(', ')}.`,
          driving,
          `Estimated arrival is ${arrival}, allowing ${minutes(plan.visits.reduce((sum, visit) => sum + visit.minutes, 0))} at stops.`,
          `Driving estimate from Google; ${stopTimeOrigin(plan.visits)}.`,
        ]
      : [
          'Route to your destination.',
          driving,
          `Estimated arrival is ${arrival}.`,
          'Driving estimate from Google.',
        ];
  if (plan.deadline) sentences.push(deadlineSentence(plan.deadline, plan.deadlineOnAnotherDay));
  return sentences.join(' ');
}

function stopTimeOrigin(visits: readonly Visit[]): string {
  if (visits.every(({ source }) => source === 'estimate')) return 'stop time is an app estimate';
  if (visits.every(({ source }) => source === 'user')) return 'stop time is what you asked for';
  return 'stop times are what you asked for, or app estimates where you gave none';
}

/** Quotes the user's own words, as they were typed. */
export function unusedTimeNote(text: string): string {
  return `A time in your request wasn't used: '${text}'`;
}

/** Every plan is one for leaving now. The time is the user's own, as they typed it. */
export function departureNote(time: string): string {
  return `${time.charAt(0).toUpperCase()}${time.slice(1)} wasn't used: the app can only plan for leaving now.`;
}

/** For a deadline tomorrow: the app has no departure time, so the figures are those of leaving now. */
export const LEAVE_NOW_NOTE =
  "Departure-time planning isn't supported. Times assume you leave now.";

const LONG_DRIVE_SECONDS = 3 * 3600;

/** From 3 hours of driving. Without the name of the place, which is the provider's. */
export function longDriveNote(plan: { drivingSeconds: number; distanceMeters: number }): string[] {
  if (plan.drivingSeconds < LONG_DRIVE_SECONDS) return [];
  const km = Math.round(plan.distanceMeters / 1000).toLocaleString('en-US');
  return [
    `This is a long drive: ${km} km, ${formatDuration(plan.drivingSeconds)}. Check that it is the right place.`,
  ];
}

function deadlineSentence(
  { display, status, marginMinutes }: DeadlineResult,
  onAnotherDay = false,
): string {
  const unresolved = `Your deadline of ${display} could not be checked.`;
  if (marginMinutes === null) {
    if (onAnotherDay) return unresolved;
    return `The clocks skip ${display}, so your deadline could not be checked.`;
  }
  switch (status) {
    case 'on_time':
      return `That is ${longTime(marginMinutes)} before your deadline of ${display}.`;
    case 'at_risk':
      return `That is only ${minutes(marginMinutes)} before your deadline of ${display}, so a small delay would make you late.`;
    case 'late':
      return `That is ${minutes(-marginMinutes)} after your deadline of ${display}.`;
    case 'deadline_passed':
      return `Your deadline of ${display} has already passed.`;
    case 'unresolvable_time':
      return unresolved;
  }
}

/** Two hours and more in hours, as for a deadline tomorrow. */
function longTime(total: number): string {
  if (total < 120) return minutes(total);
  const hours = `${Math.floor(total / 60)} hours`;
  return total % 60 === 0 ? hours : `${hours} ${minutes(total % 60)}`;
}

function minutes(count: number): string {
  return count === 1 ? '1 minute' : `${count} minutes`;
}
