// Every time the app shows goes through here, in the zone the server names. The browser's own zone
// is never used: it could contradict the deadline the server checked.

export interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

/** Labels we choose ourselves, because what Intl prints differs by locale and runtime. */
const ZONE_LABELS: Readonly<Record<string, string>> = { 'America/St_Johns': 'NT' };

/** What a clock on the wall in `timeZone` shows at this instant. */
export function wallClock(epochMs: number, timeZone: string): WallClock {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
  }).formatToParts(epochMs);
  const read = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value);
  return {
    year: read('year'),
    month: read('month'),
    day: read('day'),
    hour: read('hour'),
    minute: read('minute'),
  };
}

/** The clock reading in `timeZone`, as 24-hour HH:MM. */
export function localTime(epochMs: number, timeZone: string): string {
  const { hour, minute } = wallClock(epochMs, timeZone);
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

/** "16:30" to "4:30 PM". */
export function twelveHour(hhmm: string): string {
  const [hour = 0, minute = 0] = hhmm.split(':').map(Number);
  return `${hour % 12 || 12}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;
}

/** A short zone name, for example "NT". */
export function zoneLabel(timeZone: string): string {
  const own = ZONE_LABELS[timeZone];
  if (own) return own;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    timeZoneName: 'shortGeneric',
  }).formatToParts(0);
  return parts.find((part) => part.type === 'timeZoneName')?.value ?? timeZone;
}

/** An instant as "4:11 PM NT". */
export function formatClock(instant: string | number, timeZone: string): string {
  const epochMs = typeof instant === 'string' ? Date.parse(instant) : instant;
  return `${twelveHour(localTime(epochMs, timeZone))} ${zoneLabel(timeZone)}`;
}

/**
 * An arrival or leave time of a trip that departs at `departure`: "4:11 PM NT" on the same local
 * date, "Wed 6:37 AM NT" on another one.
 */
export function formatArrival(
  instant: string | number,
  departure: string | number,
  timeZone: string,
): string {
  const [at, from] = [instant, departure].map((value) => new Date(value));
  const date = new Intl.DateTimeFormat('en-CA', { timeZone, dateStyle: 'short' });
  const clock = formatClock(instant, timeZone);
  if (date.format(at) === date.format(from)) return clock;
  return `${new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(at)} ${clock}`;
}

/** An instant as "Dec 19, 2026, 4:11 PM NT". */
export function formatDayAndClock(instant: string, timeZone: string): string {
  const day = new Intl.DateTimeFormat('en-US', { timeZone, dateStyle: 'medium' });
  return `${day.format(new Date(instant))}, ${formatClock(instant, timeZone)}`;
}
