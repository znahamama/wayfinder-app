// What the planning panel says about each part of the work, worked out from the facts alone. No row
// is done, or being done, because some time has passed.
import {
  CHECKING_TIMES,
  PLANNING_ROWS,
  checkingAgainst,
  placesFoundFor,
  placesMatch,
} from '../lib/copy';
import { formatArrivalTime } from '../lib/format';
import { categoryIcon, type IconName } from '../ui/Icon';
import { settledPlace, type PlanningFacts } from './planningFacts';

export type RowState = 'waiting' | 'doing' | 'done';

export interface PlanningRow {
  key: 'request' | 'destination' | 'stops' | 'times';
  icon: IconName;
  state: RowState;
  text: string;
  /** Google's name of the destination, after `text`. */
  place?: string;
}

/** "5:00 PM NT", with its day when that is not today. Null without a deadline. */
export function deadlineOf({ understood }: PlanningFacts, now: Date): string | null {
  if (!understood?.arriveByIso) return null;
  return formatArrivalTime(understood.arriveByIso, now.toISOString(), understood.timeZone);
}

export function planningRows(facts: PlanningFacts, now: Date): PlanningRow[] {
  const { understood, places, stops, comparing } = facts;
  const settled = settledPlace(facts);
  // A place is looked for only once the request was read, also when no step has said so.
  const isRead = understood !== null || places !== null;
  const deadline = deadlineOf(facts, now);
  const wanted = understood?.stops ?? [];

  const rows: PlanningRow[] = [
    {
      key: 'request',
      icon: 'message',
      ...(isRead
        ? { state: 'done', text: PLANNING_ROWS.requestRead }
        : { state: 'doing', text: PLANNING_ROWS.request }),
    },
    {
      key: 'destination',
      icon: 'map-pin',
      ...(settled
        ? { state: 'done', text: PLANNING_ROWS.found, place: settled.name }
        : {
            state: isRead ? 'doing' : 'waiting',
            text: places ? placesMatch(places.length) : PLANNING_ROWS.destination,
          }),
    },
  ];
  if (wanted.length > 0) {
    // A stop without a kind is found by its number: its place can be of any kind, or of none.
    const names = wanted.filter(({ category }, i) =>
      stops?.some((found) =>
        category ? found.category === category && found.stop === undefined : found.stop === i + 1,
      ),
    );
    rows.push({
      key: 'stops',
      icon: categoryIcon(wanted[0]?.category),
      ...(names.length > 0
        ? { state: 'done', text: placesFoundFor(names) }
        : {
            // Compared without any: the search is over, and it found nothing to tell.
            state: settled && !comparing ? 'doing' : 'waiting',
            text: PLANNING_ROWS.stops,
          }),
    });
  }
  rows.push({
    key: 'times',
    icon: 'clock',
    state: comparing ? 'doing' : 'waiting',
    text: deadline ? checkingAgainst(deadline) : CHECKING_TIMES,
  });
  return rows;
}
