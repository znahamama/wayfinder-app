// The one label about the hours of a place, and its times. The status that the server gave for the
// visit decides what it says. The times of the day, which are the server's too, only add to it: where
// they do not fit that status, the label stands without them.
import { localTime, twelveHour, type OpenTime, type PlanStop } from '@wayfinder/shared';

/** A stop closes soon when it closes so many minutes or less after the user leaves it. */
export const STOP_CLOSES_SOON_MINUTES = 15;
/** The destination does when it closes so many minutes or less after the arrival. */
export const DESTINATION_CLOSES_SOON_MINUTES = 60;

export const HOURS_SOURCE = 'Hours from Google';

export type HoursTone = 'open' | 'soon' | 'closed' | 'unknown';
export interface HoursLabel {
  tone: HoursTone;
  /** In the colour, with the icon: "Open". */
  words: string;
  /** After it: "until 8:00 PM". Null when there is nothing to add. */
  detail: string | null;
  /** What a screen reader hears: "Open for your whole visit, until 8:00 PM". */
  spoken: string;
  /** For the open card. Null when the times are not known or do not fit the status. */
  day: {
    /** "Today 8:30 AM to 8:00 PM". Null when the label says all of it. */
    times: string | null;
  } | null;
}

const DAY_MINUTES = 24 * 60;
const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
/** "9:00 AM", which never breaks before "AM". */
const clock = (hhmm: string) => twelveHour(hhmm).replace(' ', '\u00a0');
const list = (parts: readonly string[]) =>
  parts.length < 2 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;

/** "9:00 AM to 10:00 PM", "from 9:00 AM" or "until 2:00 AM". */
function range({ opens, closes }: OpenTime): string {
  if (opens && closes) return `${clock(opens)} to ${clock(closes)}`;
  return opens ? `from ${clock(opens)}` : `until ${clock(closes ?? '')}`;
}

/** In minutes since the day began. A closing time that is not after the opening is on the next day. */
function span({ opens, closes }: OpenTime): { from: number; to: number } {
  const from = opens ? minutesOf(opens) : 0;
  if (!closes) return { from, to: Infinity };
  const to = minutesOf(closes);
  return { from, to: opens && to <= from ? to + DAY_MINUTES : to };
}

/** How many minutes really pass from `ms`, `clockMinutes` earlier on the clock, until `closes`. */
function minutesUntil(ms: number, clockMinutes: number, closes: string, timeZone: string): number {
  const shown = minutesOf(localTime(ms + clockMinutes * 60_000, timeZone));
  // Not 0 only when the clocks change in between.
  const off = (shown - minutesOf(closes) + 1.5 * DAY_MINUTES) % DAY_MINUTES;
  return clockMinutes - (off - DAY_MINUTES / 2);
}

export function hoursLabel(stop: PlanStop, departIso: string, timeZone: string): HoursLabel {
  const { hours, openTimes } = stop;
  if (hours === 'not_verified') {
    const words = 'Hours not known';
    return { tone: 'unknown', words, detail: null, spoken: words, day: null };
  }
  const arrival = Date.parse(stop.arrivalIso);
  const at = minutesOf(localTime(arrival, timeZone));
  const now = openTimes?.find((time) => {
    const { from, to } = span(time);
    return from <= at && at < to;
  });
  const date = new Intl.DateTimeFormat('en-CA', { timeZone, dateStyle: 'short' });
  const today = date.format(arrival) === date.format(new Date(departIso));
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'long' }).format(arrival);
  const day = today ? 'Today' : weekday;
  const label = (
    tone: HoursTone,
    words: string,
    detail: string | null,
    heard: string,
    times: HoursLabel['day'],
  ): HoursLabel => ({
    tone,
    words,
    detail,
    spoken: [heard, detail?.replaceAll('\u00a0', ' ')].filter(Boolean).join(', '),
    day: times,
  });

  if (hours === 'closed_at_arrival') {
    const heard = 'Closed when you arrive';
    if (!openTimes || now) return label('closed', 'Closed', null, heard, null);
    const next = openTimes.find(({ opens }) => opens && minutesOf(opens) > at)?.opens;
    const detail = next
      ? `opens ${today ? '' : `${weekday} `}${clock(next)}`
      : today
        ? 'today'
        : `on ${weekday}`;
    const times = openTimes.length > 0 ? `${day} ${list(openTimes.map(range))}` : null;
    return label('closed', 'Closed', detail, heard, { times });
  }

  const isStop = hours === 'open_for_visit';
  const heard = isStop ? 'Open for your whole visit' : 'Open when you arrive';
  const end = Date.parse((isStop && stop.leaveIso) || stop.arrivalIso);
  // Whole minutes, as the times on the page are.
  const endAt = at + Math.floor(end / 60_000) - Math.floor(arrival / 60_000);
  const without = (times: HoursLabel['day']) =>
    label('open', 'Open when you are there', null, heard, times);
  if (!openTimes || !now || endAt > span(now).to) return without(null);
  if (!now.opens && !now.closes) return label('open', 'Open', '24 hours', heard, { times: null });
  // Open since the day before, and nothing after it: the label says all of it.
  const all = openTimes.length === 1 && !now.opens;
  const times = { times: all ? null : `${day} ${list(openTimes.map(range))}` };
  if (!now.closes) return without(times);

  const left = minutesUntil(end, span(now).to - endAt, now.closes, timeZone);
  if (left > (isStop ? STOP_CLOSES_SOON_MINUTES : DESTINATION_CLOSES_SOON_MINUTES)) {
    return label('open', 'Open', `until ${clock(now.closes)}`, heard, times);
  }
  const then = isStop ? 'you leave' : 'you arrive';
  const detail = `${clock(now.closes)}, ${left > 0 ? `${left} min after ${then}` : `when ${then}`}`;
  return label('soon', 'Closes soon', detail, `${heard}, closes soon`, times);
}
