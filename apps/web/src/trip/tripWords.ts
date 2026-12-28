// The short words of a trip under way. Every number comes from the server, and the full sentences are
// in navigationBanners.ts: the menu, "Details" and a screen reader have those, word for word.
import { zoneLabel, type DeadlineStatus, type NavigationView } from '@wayfinder/shared';
import { DEADLINE_CHIP, deadlineMargin } from '../lib/copy';
import { formatShortArrival } from '../lib/format';
import { minutesText } from '../lib/tripTime';
import type { ChipStatus } from '../ui/Chip';

export type Deadline = Omit<NonNullable<NavigationView['deadline']>, 'worseAfterReroute'>;

/** While driving, a deadline that is missed is red. In planning it is one honest outcome of several. */
export const TRIP_CHIP: Readonly<Record<DeadlineStatus, ChipStatus>> = {
  ...DEADLINE_CHIP,
  late: 'late',
  deadline_passed: 'late',
};

/** "at 6:01 PM". On another day than `asOfIso` the day says enough: "Wed 6:37 AM". */
export function atTime(iso: string, asOfIso: string, timeZone: string): string {
  return withAt(formatShortArrival(iso, asOfIso, timeZone));
}
const withAt = (time: string) => (/^\d/.test(time) ? `at ${time}` : time);

/**
 * The deadline as the server read it, "5:45 PM NT today", without the zone and without "today". Every
 * other day stays, and so does which one of two equal times it is.
 */
export function shortDeadline(display: string, timeZone: string): string {
  return display
    .replace(` ${zoneLabel(timeZone)}`, '')
    .replace(/ today(?=$| \()/, '')
    .replace(', because the clocks go back)', ')');
}
/** " for 12:30 AM tomorrow". Nothing for a plain time of today. */
const forDay = (by: string) => (/^\d+:\d\d [AP]M$/.test(by) ? '' : ` for ${by}`);

/** "On time, 19 min to spare", "Tight: 2 min to spare", "7 min late for 5:45 PM". */
export function shortDeadlineText(deadline: Deadline, timeZone: string): string {
  const by = shortDeadline(deadline.display, timeZone);
  const margin = deadlineMargin(deadline);
  switch (deadline.status) {
    case 'on_time':
      return `On time${forDay(by)}${margin ? `, ${margin}` : ''}`;
    case 'at_risk':
      return `Tight${forDay(by)}${margin ? `: ${margin}` : ''}`;
    case 'late':
      return margin ? `${margin.replace(/ over$/, '')} late for ${by}` : `Late for ${by}`;
    case 'deadline_passed':
      return `Deadline passed ${withAt(by)}`;
    case 'unresolvable_time':
      return `Deadline not checked: ${by}`;
  }
}

/** The one sentence of a card on which something is decided. `late` is the part in red. */
export interface Outcome {
  lead: string;
  late: string | null;
  end: string;
}

/** `lead` says what it costs. After it comes the arrival, and whether that keeps the deadline. */
export function outcomeOf(
  lead: string,
  figures: { arrivalIso: string; asOfIso: string; deadline: Deadline | null },
  timeZone: string,
): Outcome {
  const { arrivalIso, asOfIso, deadline } = figures;
  const arrival = `${lead} You arrive ${atTime(arrivalIso, asOfIso, timeZone)}`;
  if (!deadline) return { lead: arrival, late: null, end: '.' };
  const by = shortDeadline(deadline.display, timeZone);
  switch (deadline.status) {
    case 'on_time':
      return { lead: arrival, late: null, end: `, still on time${forDay(by)}.` };
    case 'at_risk': {
      const margin = deadlineMargin(deadline);
      const tight = `, but it is tight${forDay(by)}${margin ? `: ${margin}` : ''}.`;
      return { lead: arrival, late: null, end: tight };
    }
    case 'late':
      return { lead: `${arrival}, `, late: shortDeadlineText(deadline, timeZone), end: '.' };
    case 'deadline_passed':
      return { lead: `${arrival}, `, late: `after your deadline of ${by}`, end: '.' };
    case 'unresolvable_time':
      return { lead: arrival, late: null, end: `. Your deadline was not checked: ${by}.` };
  }
}

export function wayRoundCosts(minutes: number): string {
  if (minutes === 0) return 'The way round takes the same time.';
  const length = minutesText(Math.abs(minutes));
  return minutes > 0
    ? `The way round takes ${length} longer.`
    : `The way round is ${length} quicker.`;
}

export function newStopCosts(minutes: number): string {
  if (minutes === 0) return 'This stop adds no extra minutes.';
  const length = minutesText(Math.abs(minutes));
  return minutes > 0 ? `This stop adds ${length}.` : `Even with this stop it is ${length} quicker.`;
}

const FIRST_PLAN = /^(Requirements|Other requirements) of your first plan/;
const HOURS = /^The opening hours of (.+) were not checked again\.$/;
const CHECKED = /^Checked from your preferences: (.+)\. This place (.+)\.$/;

/** "the hours of the destination", from the server's note that they were not checked. */
function hoursIn(note: string): string | null {
  const whose = HOURS.exec(note)?.[1];
  return whose === undefined ? null : `the hours of ${whose}`;
}
/** For the card of a closed road: a way round can make every arrival later. */
export const uncheckedHours = (notes: readonly string[]): string[] =>
  notes.flatMap((note) => {
    const hours = hoursIn(note);
    return hours ? [`Not checked: ${hours}.`] : [];
  });

/**
 * What of the notes below a new stop has to be seen before it is added: what was not checked, and a
 * need that this place does not meet or does not report, or that was left out. A note that is not
 * known here is shown as it is. All of them are under "Details", word for word.
 */
export function openNotes(notes: readonly string[]): string[] {
  const unchecked: string[] = [];
  const open: string[] = [];
  for (const note of notes) {
    const [, need, found] = CHECKED.exec(note) ?? [];
    const hours = hoursIn(note);
    if (FIRST_PLAN.test(note)) unchecked.push('the requirements of your first plan');
    else if (hours) unchecked.push(hours);
    else if (need && found) {
      if (found !== 'reports it' && found !== 'lists it')
        open.push(`${need}: this place ${found}.`);
    } else if (note.startsWith('Times in your sentence were not used.')) {
      open.push('The times you named were not used.');
    } else open.push(note);
  }
  return [...open, ...(unchecked.length > 0 ? [`Not checked: ${unchecked.join(', and ')}.`] : [])];
}
