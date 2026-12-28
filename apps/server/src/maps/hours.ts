// Is a place open for a whole visit? Deterministic, on the periods the provider reported, read in
// the configured time zone. Anything the periods do not cover is `unknown`, never a guess.
import { z } from 'zod';
import { wallClock, type OpenTime } from '@wayfinder/shared';

const DAY_MIN = 24 * 60;
const WEEK_MIN = 7 * DAY_MIN;

const Minutes = z.number().int().nonnegative();

/**
 * `dated` periods are for the coming days, special hours included, in minutes on the local clock
 * since 1970. `weekly` ones are the usual hours, in minutes since Sunday 00:00. A period without a
 * close never ends. No periods at all means that the place never opens.
 */
export const OpeningHours = z.object({
  kind: z.enum(['dated', 'weekly']),
  periods: z.array(
    z.object({
      open: Minutes,
      close: Minutes.nullable(),
      /** The provider cut the period off here: it may go on. */
      truncated: z.boolean(),
    }),
  ),
});
export type OpeningHours = z.infer<typeof OpeningHours>;

export type VisitHours = 'open' | 'closed_at_arrival' | 'closes_during_visit' | 'unknown';

/** A clock reading as minutes since 1970, as if the clock showed UTC. */
export function clockMinutes(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
): number {
  return Date.UTC(year, month - 1, day, hour, minute) / 60_000;
}

/**
 * Leaving exactly at closing time is fine; arriving then is not. Unknown when the clocks change
 * during the visit: the minutes on the clock are then not the minutes that pass.
 */
export function openDuring(
  hours: OpeningHours | null,
  arrivalMs: number,
  visitMinutes: number,
  timeZone: string,
): VisitHours {
  if (!hours || clocksChange(arrivalMs, arrivalMs, visitMinutes, timeZone)) return 'unknown';
  return openFrom(hours, localMinutes(arrivalMs, timeZone), visitMinutes);
}

/**
 * True only when the hours rule out the whole visit at every arrival from `firstMs` to `lastMs`.
 * One arrival at which the place is open, or about which the hours say nothing, makes it false.
 * So does a change of the clocks.
 */
export function neverOpenDuring(
  hours: OpeningHours | null,
  firstMs: number,
  lastMs: number,
  visitMinutes: number,
  timeZone: string,
): boolean {
  if (!hours || clocksChange(firstMs, lastMs, visitMinutes, timeZone)) return false;
  const [first, last] = [localMinutes(firstMs, timeZone), localMinutes(lastMs, timeZone)];
  // A place becomes open only at the start of a period, and unknown only at the end of one or
  // shortly before it. So these arrivals stand for all of them.
  const edges = intervals(hours, first)
    .flatMap(({ start, end }) => [start, end])
    .filter((edge) => first < edge && edge < last);
  return [first, ...edges, last].every((from) => {
    const open = openFrom(hours, from, visitMinutes);
    return open === 'closed_at_arrival' || open === 'closes_during_visit';
  });
}

/**
 * The next time the place opens after `afterMs`, in minutes on the local clock since 1970. `usual`:
 * from the usual week, which knows no holidays. Null when the hours do not say it for certain: none
 * are given, no period follows, or what comes before the next one was cut off.
 */
export function nextOpening(
  hours: OpeningHours | null,
  afterMs: number,
  timeZone: string,
): { minutes: number; usual: boolean } | null {
  if (!hours) return null;
  const after = localMinutes(afterMs, timeZone);
  const all = intervals(hours, after);
  const at = all.findIndex(({ start }) => start > after);
  const next = all[at];
  if (!next || all[at - 1]?.truncated) return null;
  return { minutes: next.start, usual: hours.kind === 'weekly' };
}

/**
 * When the place is open on the day of the arrival, in order. Empty: closed all day. Null whenever
 * openDuring does not know about the visit, and when a part of the day was cut off, so that this
 * never says more than the status of the visit.
 */
export function openTimesOfDay(
  hours: OpeningHours | null,
  arrivalMs: number,
  visitMinutes: number,
  timeZone: string,
): OpenTime[] | null {
  if (!hours || openDuring(hours, arrivalMs, visitMinutes, timeZone) === 'unknown') return null;
  const at = localMinutes(arrivalMs, timeZone);
  const dayStart = Math.floor(at / DAY_MIN) * DAY_MIN;
  const dayEnd = dayStart + DAY_MIN;
  const all = intervals(hours, at).filter(({ start, end }) => start < dayEnd && end > dayStart);
  if (all.some(({ end, truncated }) => truncated && end < dayEnd)) return null;
  // Open when the day began, maybe since the evening before: Google cuts today's first period there.
  const before = all.filter(({ start }) => start <= dayStart);
  const own = all.filter(({ start }) => start > dayStart);
  return [
    // A night that is over at the arrival belongs to the day before, unless the day has nothing else.
    ...before
      .filter(({ end }) => end > at || own.length === 0)
      .map(({ end }) => (end >= dayEnd ? {} : { closes: clockTime(end) })),
    ...own.map(({ start, end, truncated }) => ({
      opens: clockTime(start),
      // After 24 hours or more, a time without its day would be read wrong.
      ...(!truncated && end - start < DAY_MIN && { closes: clockTime(end) }),
    })),
  ];
}

/** Minutes on the local clock as HH:MM. */
function clockTime(minutes: number): string {
  return new Date(minutes * 60_000).toISOString().slice(11, 16);
}

/** Between the first arrival and the end of the visit at the last one. The end is not included. */
function clocksChange(
  firstMs: number,
  lastMs: number,
  visitMinutes: number,
  timeZone: string,
): boolean {
  const offset = (ms: number) => Math.round(localMinutes(ms, timeZone) - ms / 60_000);
  return offset(firstMs) !== offset(Math.max(lastMs, lastMs + visitMinutes * 60_000 - 1));
}

function localMinutes(ms: number, timeZone: string): number {
  const { year, month, day, hour, minute } = wallClock(ms, timeZone);
  return clockMinutes(year, month, day, hour, minute) + (ms % 60_000) / 60_000;
}

function openFrom(hours: OpeningHours, from: number, visitMinutes: number): VisitHours {
  const all = intervals(hours, from);
  const period = all.find(({ start, end }) => start <= from && from < end);
  if (!period) return isCovered(hours, all, from) ? 'closed_at_arrival' : 'unknown';
  if (from + visitMinutes <= period.end) return 'open';
  return period.truncated ? 'unknown' : 'closes_during_visit';
}

/**
 * Do the hours say anything about this moment, at which no period is open? Not after a period that
 * was cut off, until the next one starts. Dated hours begin today, so the time before their first
 * period counts as closed, but after the last date they name they say nothing. Weekly hours hold
 * for every week.
 */
function isCovered({ kind }: OpeningHours, all: readonly Interval[], from: number): boolean {
  if (all.findLast(({ end }) => end <= from)?.truncated) return false;
  const last = all.at(-1);
  if (kind === 'weekly' || !last) return true;
  return from < Math.ceil(last.end / DAY_MIN) * DAY_MIN; // a close at midnight ends the day before
}

interface Interval {
  start: number;
  end: number;
  truncated: boolean;
}

/** On the clock that `from` is on, in order, with periods that touch joined into one. */
function intervals({ kind, periods }: OpeningHours, from: number): Interval[] {
  // 1970-01-01 was a Thursday, four days after a Sunday.
  const sunday = from - ((from + 4 * DAY_MIN) % WEEK_MIN);
  const all = periods.flatMap(({ open, close, truncated }): Interval[] => {
    if (kind === 'dated') return [{ start: open, end: close ?? Infinity, truncated }];
    if (close === null) return [{ start: -Infinity, end: Infinity, truncated }];
    const length = (close - open + WEEK_MIN) % WEEK_MIN || WEEK_MIN; // may end next week
    return [-1, 0, 1].map((week) => {
      const start = sunday + week * WEEK_MIN + open;
      return { start, end: start + length, truncated };
    });
  });
  const joined: Interval[] = [];
  for (const next of all.sort((a, b) => a.start - b.start)) {
    const last = joined.at(-1);
    if (!last || next.start > last.end) joined.push({ ...next });
    else if (next.end > last.end) Object.assign(last, { end: next.end, truncated: next.truncated });
  }
  return joined;
}
