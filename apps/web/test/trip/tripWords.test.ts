// The one sentence of a card on which something is decided, from the figures that are there, and what
// of the notes below a new stop is seen before it is added.
import { expect, it } from 'vitest';
import type { DeadlineStatus } from '@wayfinder/shared';
import {
  newStopCosts,
  openNotes,
  outcomeOf,
  shortDeadline,
  wayRoundCosts,
} from '../../src/trip/tripWords';

const ZONE = 'America/St_Johns';
const deadline = (
  status: DeadlineStatus,
  marginMinutes: number | null,
  display = '3:50 PM NT today',
) => ({ status, marginMinutes, display });
const figures = {
  arrivalIso: '2026-12-19T19:15:00.000Z',
  asOfIso: '2026-12-19T18:30:00.000Z',
  deadline: null as ReturnType<typeof deadline> | null,
};
const written = (lead: string, patch: Partial<typeof figures> = {}) => {
  const outcome = outcomeOf(lead, { ...figures, ...patch }, ZONE);
  return { words: `${outcome.lead}${outcome.late ?? ''}${outcome.end}`, red: outcome.late };
};

it.each([
  [1, 'The way round takes 1 min longer. You arrive at 3:45 PM.'],
  [72, 'The way round takes 1 h 12 min longer. You arrive at 3:45 PM.'],
  [0, 'The way round takes the same time. You arrive at 3:45 PM.'],
  [-3, 'The way round is 3 min quicker. You arrive at 3:45 PM.'],
])('a way round of %s min, without a deadline', (minutes, words) => {
  expect(written(wayRoundCosts(minutes))).toEqual({ words, red: null });
});

it.each([
  [14, 'This stop adds 14 min. You arrive at 3:45 PM.'],
  [0, 'This stop adds no extra minutes. You arrive at 3:45 PM.'],
  [-2, 'Even with this stop it is 2 min quicker. You arrive at 3:45 PM.'],
])('a new stop of %s min', (minutes, words) => {
  expect(written(newStopCosts(minutes)).words).toBe(words);
});

it.each<[ReturnType<typeof deadline>, string, string | null]>([
  [deadline('on_time', 9), 'at 3:45 PM, still on time.', null],
  [deadline('at_risk', 2), 'at 3:45 PM, but it is tight: 2 min to spare.', null],
  [deadline('late', -7), 'at 3:45 PM, 7 min late for 3:50 PM.', '7 min late for 3:50 PM'],
  [
    deadline('deadline_passed', -7),
    'at 3:45 PM, after your deadline of 3:50 PM.',
    'after your deadline of 3:50 PM',
  ],
  [
    deadline('unresolvable_time', null, 'a time on another day'),
    'at 3:45 PM. Your deadline was not checked: a time on another day.',
    null,
  ],
  // The card of a decision names the weekday.
  [deadline('on_time', 9, 'Sun 12:30 AM NT'), 'at 3:45 PM, still on time for Sun 12:30 AM.', null],
])('the deadline %o', (due, end, red) => {
  expect(written('X.', { deadline: due })).toEqual({ words: `X. You arrive ${end}`, red });
});

it('names the day of an arrival on another one', () => {
  const { words } = written('X.', { arrivalIso: '2026-12-20T10:07:00.000Z' });
  expect(words).toBe('X. You arrive Sun 6:37 AM.');
});

it.each([
  ['4:30 PM NT today', '4:30 PM'],
  ['4:30 PM tomorrow NT', '4:30 PM tomorrow'],
  ['4:30 PM NT yesterday', '4:30 PM yesterday'],
  ['4:30 PM NT on another day', '4:30 PM on another day'],
  ['a time on another day', 'a time on another day'],
  ['1:30 AM NT today (first of two, because the clocks go back)', '1:30 AM (first of two)'],
])('"%s" is short as "%s"', (display, short) => {
  expect(shortDeadline(display, ZONE)).toBe(short);
});

it('says in one line what was not checked, and what a place does not meet or report', () => {
  // The sentences of the server (tripChanges.ts, usedPreferences.ts).
  const need = 'Checked from your preferences: Wheelchair-accessible parking (always required).';
  const fuel = 'Checked from your preferences: Fuel: diesel (preferred).';
  expect(
    openNotes([
      `${need} This place does not report it.`,
      `${fuel} This place lists it.`,
      'Not used for this stop, as you asked: your saved fuel type.',
      'Other requirements of your first plan are not stored with the trip. They were not checked for this stop.',
      'The opening hours of your other stops and the destination were not checked again.',
      'Times in your sentence were not used. Visits take the usual time, and only the deadline of the trip counts.',
      'A note that this page does not know.',
    ]),
  ).toEqual([
    'Wheelchair-accessible parking (always required): this place does not report it.',
    'Not used for this stop, as you asked: your saved fuel type.',
    'The times you named were not used.',
    'A note that this page does not know.',
    'Not checked: the requirements of your first plan, and the hours of your other stops and the destination.',
  ]);
  expect(openNotes([])).toEqual([]);
});

it('names only the destination when no other stop is ahead', () => {
  expect(openNotes(['The opening hours of the destination were not checked again.'])).toEqual([
    'Not checked: the hours of the destination.',
  ]);
});
