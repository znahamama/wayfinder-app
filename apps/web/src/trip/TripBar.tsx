// The slim bar of a trip: what always matters. How long it still takes to the next stop, when the trip
// ends, how far it has come, and what the user can do. The card at the top does not change it.
import type { ReactNode } from 'react';
import type { NavigationView } from '@wayfinder/shared';
import { Chip } from '../ui/Chip';
import type { ConfirmedStop } from './confirmedNames';
import { TripProgress } from './TripProgress';
import {
  NOT_KNOWN,
  STOP_TIME_UNKNOWN,
  TIMES_IF_OPEN,
  WITHOUT_STOP_TIME,
  deadlineLine,
  doing,
  finalArrival,
  isClosed,
  isThere,
  isInDoubt,
  isUnsure,
  wayLeft,
} from './tripTimes';
import { TRIP_CHIP, shortDeadlineText } from './tripWords';

export function TripBar(props: {
  view: NavigationView;
  names: readonly ConfirmedStop[] | null;
  /** The buttons. */
  children: ReactNode;
}) {
  return (
    <div className="wf-trip-bar">
      {props.view.nextStop && (
        <>
          <TripTiming view={props.view} names={props.names} />
          <TripProgress view={props.view} names={props.names} />
        </>
      )}
      {props.children}
    </div>
  );
}

/** Short on the screen, and complete for a screen reader. */
const Both = ({ full, children }: { full: string | null; children: ReactNode }) => (
  <>
    <span className="wf-sr-only">{full}</span>
    <span className="wf-trip-short" aria-hidden="true">
      {children}
    </span>
  </>
);

/**
 * On the way: the minutes to the next stop as the largest text, in the colour of how the trip is
 * doing, with the distance and the arrival beside them. Below them the end of the trip, unless the
 * next stop is the destination, and the deadline. At a stop the end of the trip is the large text,
 * and at the destination nothing is left to say. No live region: a screen reader is not told about
 * every new minute.
 */
export function TripTiming(props: {
  view: NavigationView;
  names: readonly ConfirmedStop[] | null;
}) {
  const { view } = props;
  if (isThere(view)) return null;
  const { eta, deadline, timeZone, nextStop } = view;
  const left = wayLeft(view);
  const end =
    left === null || nextStop?.kind !== 'destination'
      ? finalArrival(view, props.names?.at(-1)?.name ?? null)
      : null;
  const final = end && (
    <p className={left ? 'wf-trip-final' : 'wf-trip-arrive'}>
      <Both full={end.full}>
        <span className="wf-trip-end">{end.label}</span> <span>{end.time}</span>
      </Both>
    </p>
  );
  return (
    <>
      {left ? (
        <div className="wf-trip-left">
          <p className="wf-sr-only">{left.full}</p>
          <p className={`wf-trip-minutes wf-trip-minutes--${doing(view)}`} aria-hidden="true">
            {left.minutes}
          </p>
          <p className="wf-trip-beside" aria-hidden="true">
            <span className="wf-trip-distance">{left.distance}</span>
            <span className="wf-trip-when">{left.arrival}</span>
          </p>
        </div>
      ) : (
        final
      )}
      <div className="wf-trip-due">
        {isClosed(view) && (eta || deadline) && (
          // Said once for all of them. A screen reader hears it with each time.
          <p className="wf-trip-if-open" aria-hidden="true">
            {TIMES_IF_OPEN}
          </p>
        )}
        {left && final}
        {deadline && (
          <Chip status={isInDoubt(view) ? 'unknown' : TRIP_CHIP[deadline.status]}>
            <Both full={deadlineLine(view)}>
              {isUnsure(view) ? (
                // As wide as the words it stands for, so that nothing in the bar moves.
                <span className="wf-trip-room" data-room={shortDeadlineText(deadline, timeZone)}>
                  <span>{NOT_KNOWN}</span>
                </span>
              ) : (
                shortDeadlineText(deadline, timeZone)
              )}
            </Both>
          </Chip>
        )}
        {eta?.stopTimeUnknown && (
          <p className="wf-trip-unknown">
            <Both full={STOP_TIME_UNKNOWN}>{WITHOUT_STOP_TIME}</Both>
          </p>
        )}
      </div>
    </>
  );
}
