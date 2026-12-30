// What every answer must satisfy, whatever its case expects (CP4 F11): the points on the map, the
// facts of each place, its opening hours, the deadline and the trace. Everything is worked out again
// from what the providers returned and from the controlled clock, in fake and live runs alike. The
// rules are written out again here, so that the app is not its own judge.
import {
  type Category,
  type DeadlineStatus,
  type PlanTurnResponse,
  type PlanVariant,
} from '@wayfinder/shared';
import type { Intent } from '../src/ai/tools/definitions.js';
import { sanitizePlaceText } from '../src/maps/sanitize.js';
import type { LatLng, Place } from '../src/maps/types.js';
import { isStopOf, shortId, type Provided } from './provided.js';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const DAY_MIN = 24 * 60;
const WEEK_MIN = 7 * DAY_MIN;

export interface Known {
  provided: Provided;
  /** Where the user started. */
  start: LatLng;
  timeZone: string;
  /** Only which place a ref stands for. Its facts come from `provided`. */
  placeOf: (ref: string) => Place | undefined;
}

export function checkFacts(response: PlanTurnResponse, known: Known): string[] {
  const problems = checkTrace(response);
  if (response.kind === 'clarification') {
    for (const option of response.options) problems.push(...checkPlace('a choice', option, known));
  }
  if (response.kind !== 'plan' && response.kind !== 'no_feasible_plan') return problems;
  for (const [name, plan] of plansIn(response)) {
    problems.push(
      ...plan.stops.flatMap((stop) => checkPlace(name, stop, known)),
      ...checkWaypoints(name, plan, known),
      ...checkHours(name, plan, known),
      ...checkDeadline(name, plan, known),
    );
  }
  for (const { name, category } of response.rejected) {
    const same = known.provided
      .placesFound()
      .some((p) => isShownAs(p, name, category, known.provided.asked));
    if (!same)
      problems.push(
        `a place not chosen is shown as ${category ?? 'one without a kind'}, unlike maps returned it`,
      );
  }
  return problems;
}

type Named = [name: string, plan: PlanVariant & { change?: 'drop_stop' | 'relax_deadline' }];
const plansIn = (
  response: Extract<PlanTurnResponse, { kind: 'plan' | 'no_feasible_plan' }>,
): Named[] =>
  response.kind === 'plan'
    ? [
        ['the plan', response],
        ...response.alternatives.map((plan): Named => ['an alternative', plan]),
      ]
    : response.options.map((plan): Named => ['an option', plan]);

// ---- places ----

/** Only links, coordinates and the like are taken out of what maps returned. */
const shownText = (text: string | undefined) => (text && sanitizePlaceText(text)) || undefined;

const isShownAs = (
  place: Place,
  name: string,
  category: Category | undefined,
  asked: Intent | null,
) => shownText(place.name) === name && isStopOf(category, place, asked);

function checkPlace(
  where: string,
  shown: { ref: string; name: string; shortAddress?: string; category?: Category },
  { provided, placeOf }: Known,
): string[] {
  const placeId = placeOf(shown.ref)?.placeId;
  if (placeId === undefined) return []; // reported by checkShownPlaces
  const place = provided.placeOf(placeId);
  const id = shortId(placeId);
  if (!place) return [`${where} shows ${id}, which maps never returned`];
  const problems: string[] = [];
  if (shown.name !== shownText(place.name)) {
    problems.push(`${where}: the name of ${id} is not what maps returned`);
  }
  // Only a choice has an address.
  if ('shortAddress' in shown || where === 'a choice') {
    if (shown.shortAddress !== shownText(place.shortAddress)) {
      problems.push(`${where}: the address of ${id} is not what maps returned`);
    }
  }
  if (shown.category && !isStopOf(shown.category, place, provided.asked)) {
    problems.push(`${where}: maps did not return ${id} as ${shown.category}`);
  }
  return problems;
}

/** The start, then every stop in travel order, each exactly where maps says that it is. */
function checkWaypoints(
  name: string,
  { stops, route }: PlanVariant,
  { provided, start, placeOf }: Known,
): string[] {
  if (route.waypoints.length !== stops.length + 1) {
    return [`${name} has ${route.waypoints.length} points on the map for ${stops.length} places`];
  }
  return route.waypoints.flatMap(({ kind, lat, lng }, i) => {
    const stop = stops[i - 1];
    const wanted = i === 0 ? 'origin' : i === stops.length ? 'destination' : 'stop';
    const at = stop ? provided.placeOf(placeOf(stop.ref)?.placeId ?? '')?.location : start;
    const problems: string[] = [];
    if (kind !== wanted)
      problems.push(`${name}: point ${i} on the map is a ${kind}, not ${wanted}`);
    if (at?.lat !== lat || at.lng !== lng) {
      problems.push(
        `${name}: point ${i} on the map (${wanted}) is not at the position of its place`,
      );
    }
    return problems;
  });
}

// ---- opening hours ----

type OpeningHours = NonNullable<Place['openingHours']>;
type Open = 'open' | 'closed' | 'unknown';

/** What the clocks in the zone show, as milliseconds since 1970 on that clock. */
function onTheClock(ms: number, timeZone: string): number {
  const shown = new Date(ms).toLocaleString('sv-SE', { timeZone }); // "2026-12-19 14:00:00"
  return Date.parse(`${shown.replace(' ', 'T')}Z`) + (ms % 1000);
}

/** The whole visit counts. A visit of 0 minutes is the arrival alone. */
export function openFor(
  hours: OpeningHours | null,
  arrivalMs: number,
  visitMinutes: number,
  timeZone: string,
): Open {
  if (!hours) return 'unknown';
  const lastMs = Math.max(arrivalMs, arrivalMs + visitMinutes * MINUTE_MS - 1);
  const [first, last] = [arrivalMs, lastMs].map((ms) => onTheClock(ms, timeZone) - ms);
  if (first !== last) return 'unknown'; // the clocks change during the visit
  const from = onTheClock(arrivalMs, timeZone) / MINUTE_MS;

  // 1970-01-01 was a Thursday, so the first Sunday is day 3.
  const week = Math.floor((from - 3 * DAY_MIN) / WEEK_MIN) * WEEK_MIN + 3 * DAY_MIN;
  const periods = hours.periods.flatMap(({ open, close, truncated }) => {
    if (hours.kind === 'dated') return [{ open, close: close ?? Infinity, truncated }];
    if (close === null) return [{ open: -Infinity, close: Infinity, truncated }];
    const end = close > open ? close : close + WEEK_MIN;
    return [week - WEEK_MIN, week, week + WEEK_MIN].map((sunday) => ({
      open: sunday + open,
      close: sunday + end,
      truncated,
    }));
  });
  const closes = periods.map(({ close }) => close);
  const at = (minute: number): Open => {
    if (periods.some(({ open, close }) => open <= minute && minute < close)) return 'open';
    // Cut off by the provider: nobody knows how long it goes on.
    const before = Math.max(...closes.filter((close) => close <= minute));
    if (periods.some(({ close, truncated }) => close === before && truncated)) return 'unknown';
    // Dates say nothing about the days after the last one.
    const lastDay = Math.ceil(Math.max(...closes) / DAY_MIN) * DAY_MIN;
    return hours.kind === 'dated' && closes.length > 0 && minute >= lastDay ? 'unknown' : 'closed';
  };
  const during = closes.filter((close) => from < close && close < from + visitMinutes);
  return [from, ...during.sort((a, b) => a - b)].map(at).find((open) => open !== 'open') ?? 'open';
}

function checkHours(
  name: string,
  { stops }: PlanVariant,
  { provided, timeZone, placeOf }: Known,
): string[] {
  return stops.flatMap((stop, i) => {
    const place = provided.placeOf(placeOf(stop.ref)?.placeId ?? '');
    if (!place) return []; // reported by checkPlace
    const isDestination = i === stops.length - 1;
    const minutes = isDestination ? 0 : (stop.stopMinutes ?? 0);
    const open = openFor(place.openingHours, Date.parse(stop.arrivalIso), minutes, timeZone);
    const whenOpen = isDestination ? 'open_at_arrival' : 'open_for_visit';
    const wanted = { open: whenOpen, closed: 'closed_at_arrival', unknown: 'not_verified' }[open];
    const where = isDestination ? 'the destination' : `stop ${i + 1}`;
    // A stop that is closed must not be in a plan at all, whatever is said about it.
    if (!isDestination && open === 'closed') return [`${name}: ${where} is closed for the visit`];
    return stop.hours === wanted
      ? []
      : [`${name}: the hours of ${where} are ${stop.hours}, not ${wanted}`];
  });
}

// ---- the deadline ----

/** The moment that the request names. Null when that day has no such time. */
function askedDeadline(
  { asked, askedAtMs }: Provided,
  timeZone: string,
): number | null | undefined {
  if (asked?.arrival_within) {
    const { amount, unit } = asked.arrival_within;
    const ms = askedAtMs + amount * (unit === 'hours' ? 60 : 1) * MINUTE_MS;
    return Math.floor(ms / MINUTE_MS) * MINUTE_MS;
  }
  const clock = asked?.arrival_deadline_local;
  if (!clock) return undefined;
  const [hour = 0, minute = 0] = clock.split(':').map(Number);
  const today = Math.floor(onTheClock(askedAtMs, timeZone) / DAY_MS) * DAY_MS;
  const day = today + (asked.deadline_day === 'tomorrow' ? DAY_MS : 0);
  const wanted = day + (hour * 60 + minute) * MINUTE_MS;
  // The offset before and after a change of the clocks. A repeated time is the first one ahead.
  const moments = [wanted - DAY_MS, wanted + DAY_MS]
    .map((ms) => wanted - (onTheClock(ms, timeZone) - ms))
    .filter((ms) => onTheClock(ms, timeZone) === wanted)
    .sort((a, b) => a - b);
  return moments.find((ms) => ms >= askedAtMs) ?? moments.at(-1) ?? null;
}

function checkDeadline(name: string, plan: Named[1], { provided, timeZone }: Known): string[] {
  const { deadline, timing } = plan;
  const asked = askedDeadline(provided, timeZone);
  if (asked === undefined || !deadline) {
    if (asked === undefined && !deadline) return [];
    return [
      `${name} ${deadline ? 'shows a deadline that nobody gave' : 'leaves out the deadline'}`,
    ];
  }
  const [departMs, arrivalMs] = [Date.parse(timing.departIso), Date.parse(timing.arrivalIso)];
  // A later deadline is the arrival, up to the next whole minute.
  const moment =
    plan.change === 'relax_deadline' ? Math.ceil(arrivalMs / MINUTE_MS) * MINUTE_MS : asked;
  // The app does not work out any other day than today and tomorrow. The record cannot say so.
  const onAnotherDay = plan.change !== 'relax_deadline' && deadline.display.includes('another day');

  let status: DeadlineStatus = 'unresolvable_time';
  let margin: number | null = null;
  if (moment !== null && !onAnotherDay) {
    const leftMs = moment - arrivalMs;
    const buffer = Math.max(5 * MINUTE_MS, timing.drivingSeconds * 100);
    if (moment < departMs) status = 'deadline_passed';
    else if (leftMs < 0) status = 'late';
    else status = leftMs < buffer ? 'at_risk' : 'on_time';
    margin = Math.floor(leftMs / MINUTE_MS);
  }
  const problems: string[] = [];
  const expect = (what: string, got: unknown, wanted: unknown) => {
    if (got !== wanted) problems.push(`${name}: ${what} is ${String(got)}, not ${String(wanted)}`);
  };
  expect('the deadline status', deadline.status, status);
  expect('the margin in minutes', deadline.marginMinutes, margin);
  if (moment !== null && !onAnotherDay) {
    const clock = new Date(onTheClock(moment, timeZone)).toISOString().slice(11, 16);
    expect('the time of the deadline', deadline.localTime, clock);
  }
  return problems;
}

// ---- the trace ----

const TOOLS = ['record_intent', 'search_places', 'solve_constraints', 'ask_user', 'cannot_plan'];
const MOST_TOOL_CALLS = 8;
const MOST_MODEL_CALLS = 4;

function checkTrace({ trace: { toolCalls, modelCalls } }: PlanTurnResponse): string[] {
  const problems: string[] = [];
  for (const { name, ok, errorCode } of toolCalls) {
    // The app writes "unknown_tool" for a name that the model made up. It can only be refused.
    const refused = name === 'unknown_tool' && !ok && errorCode === 'unknown_tool';
    if (!TOOLS.includes(name) && !refused)
      problems.push(`${name} is no tool, but the trace has it`);
    if (ok === (errorCode !== undefined)) {
      problems.push(`${name} ${ok ? 'both succeeded and failed' : 'failed without an error'}`);
    }
  }
  if (toolCalls.length > MOST_TOOL_CALLS) {
    problems.push(`${toolCalls.length} tool calls in the trace, more than ${MOST_TOOL_CALLS}`);
  }
  if (modelCalls > MOST_MODEL_CALLS) {
    problems.push(`${modelCalls} model calls in the trace, more than ${MOST_MODEL_CALLS}`);
  }
  return problems;
}
