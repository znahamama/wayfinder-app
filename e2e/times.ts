// The words for a time, worked out here and not with the code of the app: a wrong day or a wrong time
// on the page is then seen, at any time of the day.

/** Of every place of these tests. */
const ZONE = 'America/St_Johns';

function wall(at: Date | string) {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone: ZONE,
    ...{ weekday: 'short', year: 'numeric', month: 'numeric', day: 'numeric' },
    ...{ hour: 'numeric', minute: '2-digit', hour12: true },
  });
  const parts = format.formatToParts(new Date(at)).map(({ type, value }) => [type, value]);
  const { weekday, year, month, day, hour, minute, dayPeriod } = Object.fromEntries(
    parts,
  ) as Record<string, string>;
  return {
    weekday,
    date: `${year}-${month}-${day}`,
    clock: `${hour}:${minute} ${dayPeriod}`,
  };
}

const sameDay = (a: Date | string, b: Date | string) => wall(a).date === wall(b).date;

/** An arrival, seen from `now`: "4:12 PM NT", or "Sun 12:12 AM NT" after midnight. */
export function arrivalWords(at: Date | string, now: Date | string): string {
  const { weekday, clock } = wall(at);
  return `${sameDay(at, now) ? '' : `${weekday} `}${clock} NT`;
}

/** One night a year a time between 1 and 2 comes twice. A deadline then says which one it is. */
function ofTwo(at: Date): string {
  const [before, after] = [-1, 1].map((hours) => new Date(at.getTime() + hours * 3_600_000));
  const same = (other?: Date) => other && wall(other).clock === wall(at).clock;
  const which = same(after) ? 'first' : same(before) ? 'second' : null;
  return which ? ` (${which} of two, because the clocks go back)` : '';
}

/** The deadline on a card that waits for a decision: "4:12 PM NT today" or "Sun 12:12 AM NT". */
export const deadlineOnCard = (at: Date, now: Date | string) =>
  (sameDay(at, now) ? `${wall(at).clock} NT today` : arrivalWords(at, now)) + ofTwo(at);

/** The same on the trip: "4:12 PM NT today" or "12:12 AM tomorrow NT". For today and tomorrow only. */
export const deadlineOnTrip = (at: Date, now: Date | string) =>
  `${wall(at).clock} ${sameDay(at, now) ? 'NT today' : 'tomorrow NT'}${ofTwo(at)}`;

/** The whole line. Less than an hour to spare: a deadline on another day would have more. */
export function onTimeLine(...deadlines: string[]): RegExp {
  const either = deadlines.map((words) => words.replace(/[()]/g, '\\$&')).join('|');
  return new RegExp(`^On time: arrive by (?:${either}), \\d+ min(?:utes?)? to spare\\.?$`);
}
