// When a closed place opens again, in one sentence. The time is only ever read from the periods that
// Google gave for this place. Where they do not say it, the sentence says that.
import { twelveHour, zoneLabel } from '@wayfinder/shared';
import { nextOpening, type OpeningHours } from '../maps/hours.js';

const DAY = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  weekday: 'short',
  month: 'short',
  day: 'numeric',
});

/** `who` is "it" or "the nearest one": never a name from Google. */
export function opensAgain(
  who: string,
  hours: OpeningHours | null,
  afterMs: number,
  timeZone: string,
): string {
  const next = nextOpening(hours, afterMs, timeZone);
  if (!next) return `Google does not say when ${who} opens next.`;
  // Minutes on the local clock, as if that clock showed UTC.
  const at = new Date(next.minutes * 60_000);
  const time = twelveHour(at.toISOString().slice(11, 16));
  const opens = `opens on ${DAY.format(at)} at ${time} ${zoneLabel(timeZone)}.`;
  return next.usual
    ? `By its usual hours, ${who} ${opens}`
    : `${who.charAt(0).toUpperCase()}${who.slice(1)} ${opens}`;
}
