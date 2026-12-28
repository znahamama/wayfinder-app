// Is a trip with one more stop still what the user saw on the card? Asked when they confirm it.
import type { DeadlineStatus } from '@wayfinder/shared';

/**
 * An arrival this much later than on the card is shown again before anything is saved. It is the
 * smallest margin that counts as "on time" (`compareDeadline`): what the app calls a safe reserve
 * may not be used up in silence, and less than that is the normal change of traffic between two
 * routes, about which asking again would only be a nuisance to somebody in a car.
 */
export const LATER_LIMIT_MIN = 5;

interface Figures {
  arrivalAfterIso: string;
  deadline: { status: DeadlineStatus } | null;
}

export type Worse = { why: 'deadline' } | { why: 'later'; minutes: number };

const isMissed = ({ deadline }: Figures) =>
  deadline?.status === 'late' || deadline?.status === 'deadline_passed';

/** Null when the new figures are as good as those on the card, or nearly. */
export function clearlyWorse(card: Figures, now: Figures): Worse | null {
  if (isMissed(now) && !isMissed(card)) return { why: 'deadline' };
  const later = Date.parse(now.arrivalAfterIso) - Date.parse(card.arrivalAfterIso);
  const minutes = Math.round(later / 60_000);
  return minutes >= LATER_LIMIT_MIN ? { why: 'later', minutes } : null;
}
