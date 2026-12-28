// How times, durations, distances and waits are written. Times are always shown in the plan's own
// zone with its label ("4:11 PM NT"), whatever the zone of the browser.
import {
  formatArrival,
  formatClock,
  formatDistance as sharedDistance,
  formatDuration,
  zoneLabel,
} from '@wayfinder/shared';

export { formatDuration };

/** An instant as "4:11 PM NT", in `timeZone`. */
export function formatTime(iso: string, timeZone: string): string {
  return formatClock(iso, timeZone);
}

/** An arrival or leave time. On another date than the departure it says the day: "Wed 6:37 AM NT". */
export function formatArrivalTime(iso: string, departIso: string, timeZone: string): string {
  return formatArrival(iso, departIso, timeZone);
}

/** The same without the zone, where the zone stands above it: "6:37 AM", "Wed 6:37 AM". */
export function formatShortArrival(iso: string, departIso: string, timeZone: string): string {
  return formatArrivalTime(iso, departIso, timeZone).slice(0, -(zoneLabel(timeZone).length + 1));
}

/**
 * A visit as short as it can be read: "4:23 to 4:30". Over noon or midnight, or on another day than
 * the departure, it says so: "11:55 AM to 12:05 PM", "Wed 12:10 to 12:17 AM".
 */
export function formatVisit(
  arrivalIso: string,
  leaveIso: string | undefined,
  departIso: string,
  timeZone: string,
): string {
  const arrive = formatShortArrival(arrivalIso, departIso, timeZone);
  if (leaveIso === undefined) return arrive;
  const leave = formatShortArrival(leaveIso, departIso, timeZone);
  const split = (text: string) => /^(\w+ )?([\d:]+) ([AP]M)$/.exec(text)?.slice(1) ?? [];
  const [day, from, half] = split(arrive);
  const [dayAfter, to, halfAfter] = split(leave);
  if (!from || day !== dayAfter || half !== halfAfter) return `${arrive} to ${leave}`;
  return day ? `${day}${from} to ${to} ${half}` : `${from} to ${to}`;
}

/** "850 m" or "2.4 km", in the one precision used for ranking and comparing. */
export function formatDistance(meters: number): string {
  return sharedDistance(meters);
}

/** How long to wait before trying again: "45 seconds", "12 minutes" or "about an hour". */
export function formatWait(seconds: number): string {
  const s = Math.max(1, Math.round(seconds));
  if (s < 60) return `${s} ${s === 1 ? 'second' : 'seconds'}`;
  const minutes = Math.round(s / 60);
  if (minutes < 45) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  return 'about an hour';
}

/** "14 min later". With better traffic since the last route it can be earlier. */
export function difference(minutes: number): string {
  if (minutes === 0) return 'No extra minutes';
  const length =
    Math.abs(minutes) < 60 ? `${Math.abs(minutes)} min` : formatDuration(Math.abs(minutes) * 60);
  return minutes > 0 ? `${length} later` : `${length} earlier`;
}
