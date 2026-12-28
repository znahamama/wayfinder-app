// The figures and the sentences about a way round. Every number comes from two real routes: the one
// the user is on and the one that is offered.
import { formatArrival, type Detour } from '@wayfinder/shared';
import type { Route } from '../maps/types.js';
import type { LiveRoute } from '../refs/liveTripStore.js';
import type { Worse } from './changeCheck.js';
import type { DetourAnswer } from './closureDetour.js';
import { cardDeadline, etaOf } from './navigationEta.js';
import { timingOf, type TripWithStops } from './tripNavigation.js';

export const GOOGLE_NOTE =
  'Google does not know about this closure. The app checked that the new route stays off the closed part.';
export const OUTAGE =
  'Google did not answer, so the app could not look for a way round. Your route has not changed.';
export const STOP_CLOSED =
  'A stop of your trip is on the closed part, so the app did not look for a way round.';
export const STOPPED_LOOKING =
  'The last way round no longer fits, and the app has looked as often as it can. There may be one that it did not find.';
export const NO_LONGER =
  'Not taken: from where you are now, this way round no longer works. Your route has not changed.';

export function detourOf(
  trip: TripWithStops,
  current: LiveRoute,
  route: Route,
  now: number,
): Detour {
  const stops = trip.stops.filter(({ seq, kind }) => seq >= trip.nextStopSeq && kind === 'stop');
  const ifOpen = timingOf(trip, current, null, now).eta;
  const eta = etaOf(now, route.durationSeconds, stops);
  const { deadlineAt, timezone } = trip;
  const deadline =
    deadlineAt && cardDeadline(deadlineAt.getTime(), eta, route.durationSeconds, timezone);
  const { length } = current.track;
  const left = length > 0 ? 1 - Math.min(1, current.drivenM / length) : 1;
  return {
    asOfIso: new Date(now).toISOString(),
    arrivalIfOpenIso: ifOpen.arrivalIso,
    arrivalIso: eta.arrivalIso,
    extraMinutes: Math.round((Date.parse(eta.arrivalIso) - Date.parse(ifOpen.arrivalIso)) / 60_000),
    extraMeters: Math.round(route.distanceMeters - current.route.distanceMeters * left),
    deadline: deadline && {
      display: deadline.display,
      status: deadline.status,
      marginMinutes: deadline.marginMinutes,
    },
    encodedPolyline: route.encodedPolyline,
    notes: [
      stops.length > 0
        ? 'Your stops and their order stay the same.'
        : 'Your destination stays the same.',
      GOOGLE_NOTE,
      `The opening hours of ${stops.length > 0 ? 'your stops and the destination' : 'the destination'} were not checked again.`,
    ],
  };
}

/** Never "there is none": the app looks at a few routes only. */
export function noneFound({ checked, tooLate }: Extract<DetourAnswer, { kind: 'none' }>): string {
  const routes =
    checked === 0
      ? 'Google gave no route to check.'
      : checked === 1
        ? 'The one route checked goes through the closed part or turns back on the way.'
        : `Each of the ${checked} routes checked goes through the closed part or turns back on the way.`;
  const late = tooLate ? ' It may be too late to turn off before it.' : '';
  return `No way round was found. ${routes} There may be one that the app did not find.${late}`;
}

export function changedText(worse: Worse, before: Detour, now: Detour, timeZone: string): string {
  const what =
    worse.why === 'deadline' ? 'miss your deadline' : `arrive ${worse.minutes} minutes later`;
  const [then, later] = [before, now].map(({ arrivalIso, asOfIso }) =>
    formatArrival(arrivalIso, asOfIso, timeZone),
  );
  return `Not taken yet: with this way round you would now ${what}. When it was found, the arrival was ${then ?? ''}. Now it is ${later ?? ''}.`;
}
