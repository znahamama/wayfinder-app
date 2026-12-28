// The arrival deadline check. Plain arithmetic on server data, never the model.
import {
  localTime,
  twelveHour,
  wallClock,
  zoneLabel,
  type DeadlineStatus,
} from '@wayfinder/shared';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

export interface DeadlineResult {
  localTime: string | null;
  display: string;
  status: DeadlineStatus;
  /** Null when there is no such moment, or its day is not known. */
  marginMinutes: number | null;
}

/** A deadline as the server read it, before anything is compared with it. */
export interface Deadline {
  /** 24-hour HH:MM. Null for a length of time on a day that is not known. */
  localTime: string | null;
  /** Holds for the moment it was made. `relabel` gives it for a later one. */
  display: string;
  /** Midnight UTC of its date in the zone, to count days with. Null when the day is not known. */
  dateMs: number | null;
  /** Null when the clocks skip this time on that day, or when the day is not known. */
  instantMs: number | null;
  /** The user named a day that is neither today nor tomorrow. */
  onAnotherDay?: true;
}

/** `another` is a day the user named that the app does not work out. */
export type DeadlineDay = 'today' | 'tomorrow' | 'another';

/** The day in words, counted in whole dates from now. */
function onDay(localTime: string, timeZone: string, daysAhead: number): string {
  const [time, zone] = [twelveHour(localTime), zoneLabel(timeZone)];
  if (daysAhead === 0) return `${time} ${zone} today`;
  if (daysAhead === 1) return `${time} tomorrow ${zone}`;
  return daysAhead === -1 ? `${time} ${zone} yesterday` : `${time} ${zone} on another day`;
}

function dateOf(epochMs: number, timeZone: string): number {
  const { year, month, day } = wallClock(epochMs, timeZone);
  return Date.UTC(year, month - 1, day);
}

/** The same deadline in the words of another moment: after midnight, "tomorrow" is "today". */
export function relabel(deadline: Deadline, nowMs: number, timeZone: string): Deadline {
  const { localTime, dateMs, instantMs } = deadline;
  if (localTime === null || dateMs === null) return deadline;
  const daysAhead = Math.round((dateMs - dateOf(nowMs, timeZone)) / DAY_MS);
  const occurrences = occurrencesOn(dateMs, localTime, timeZone);
  const which = occurrences[0] === instantMs ? 'first' : 'second';
  const repeated = occurrences.length > 1 ? ` (${which} of two, because the clocks go back)` : '';
  return { ...deadline, display: onDay(localTime, timeZone, daysAhead) + repeated };
}

/** A clock time on that day in `timeZone`: "00:30" today, just before midnight, has passed. */
export function resolveClockDeadline(
  localTime: string,
  nowMs: number,
  timeZone: string,
  day: DeadlineDay = 'today',
): Deadline {
  if (day === 'another') {
    const display = `${twelveHour(localTime)} ${zoneLabel(timeZone)} on another day`;
    return { localTime, display, dateMs: null, instantMs: null, onAnotherDay: true };
  }
  const dateMs = dateOf(nowMs, timeZone) + (day === 'tomorrow' ? DAY_MS : 0);
  const occurrences = occurrencesOn(dateMs, localTime, timeZone);
  // A repeated time means its earliest occurrence still ahead: being early is safe, late is not.
  const index = occurrences.findIndex((ms) => ms >= nowMs);
  const instantMs = occurrences.at(index) ?? null; // -1 gives the last one, which has passed
  return relabel({ localTime, display: '', dateMs, instantMs }, nowMs, timeZone);
}

/** "In 20 minutes", counted from the request and cut to the whole minute that is shown. */
export function resolveRelativeDeadline(
  minutes: number,
  nowMs: number,
  timeZone: string,
  day: DeadlineDay = 'today',
): Deadline {
  if (day !== 'today') {
    // "On Monday in 20 minutes" names no clock time at all.
    const display = 'a time on another day';
    return { localTime: null, display, dateMs: null, instantMs: null, onAnotherDay: true };
  }
  const instantMs = Math.floor((nowMs + minutes * MINUTE_MS) / MINUTE_MS) * MINUTE_MS;
  return deadlineAt(instantMs, nowMs, timeZone);
}

export function deadlineAt(instantMs: number, nowMs: number, timeZone: string): Deadline {
  const [time, dateMs] = [localTime(instantMs, timeZone), dateOf(instantMs, timeZone)];
  return relabel({ localTime: time, display: '', dateMs, instantMs }, nowMs, timeZone);
}

/** Compares an arrival with a deadline. `at_risk` is in time, but with less than the buffer left. */
export function compareDeadline(
  { localTime, display, instantMs }: Deadline,
  trip: { nowMs: number; arrivalMs: number; drivingSeconds: number },
): DeadlineResult {
  if (instantMs === null) {
    return { localTime, display, status: 'unresolvable_time', marginMinutes: null };
  }
  const marginMs = instantMs - trip.arrivalMs;
  const bufferMs = Math.max(5 * MINUTE_MS, trip.drivingSeconds * 1000 * 0.1);
  let status: DeadlineStatus;
  if (instantMs < trip.nowMs) status = 'deadline_passed';
  else if (marginMs < 0) status = 'late';
  else status = marginMs < bufferMs ? 'at_risk' : 'on_time';
  // Rounded down, so the margin shown is never better than the real one.
  return { localTime, display, status, marginMinutes: Math.floor(marginMs / MINUTE_MS) };
}

/**
 * Every instant on that day at which the clocks in `timeZone` show this time, earliest first:
 * normally one, none when the clocks skip it, two when they repeat it.
 */
function occurrencesOn(dateMs: number, hhmm: string, timeZone: string): number[] {
  const [hour = 0, minute = 0] = hhmm.split(':').map(Number);
  const asUtc = dateMs + (hour * 60 + minute) * MINUTE_MS;
  // The offsets in force a day before and after cover both sides of any clock change that day.
  const offsets = new Set([asUtc - DAY_MS, asUtc + DAY_MS].map((ms) => offsetMs(ms, timeZone)));
  return [...offsets]
    .map((offset) => asUtc - offset)
    .filter((ms) => ms + offsetMs(ms, timeZone) === asUtc) // the clock really shows it
    .sort((a, b) => a - b);
}

function offsetMs(epochMs: number, timeZone: string): number {
  const w = wallClock(epochMs, timeZone);
  const wall = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute);
  return wall - Math.floor(epochMs / MINUTE_MS) * MINUTE_MS;
}
