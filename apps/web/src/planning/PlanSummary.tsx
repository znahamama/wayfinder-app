import type { ReactNode } from 'react';
import type { PlanVariant } from '@wayfinder/shared';
import {
  DEADLINE_CHIP,
  DEADLINE_STATUS,
  WHOLE_TRIP,
  deadlineBy,
  deadlineMargin,
  ownDeadline,
  tripParts,
} from '../lib/copy';
import { formatArrivalTime, formatDistance, formatTime } from '../lib/format';
import { minutesText, tripTime } from '../lib/tripTime';
import { Chip } from '../ui/Chip';

/**
 * How long the whole trip takes, the one big thing of a plan. Below, the arrival, what the minutes are
 * made of, then the deadline with its status and margin. The plan's notices follow.
 */
export function PlanSummary(props: {
  variant: PlanVariant;
  timeZone: string;
  children?: ReactNode;
}) {
  const { variant, timeZone } = props;
  const { timing, route, deadline, stops } = variant;
  const arrival = formatArrivalTime(timing.arrivalIso, timing.departIso, timeZone);
  const sameDay = arrival === formatTime(timing.arrivalIso, timeZone);
  const margin = deadline ? deadlineMargin(deadline) : null;
  const parts = tripParts(
    minutesText(Math.round(timing.drivingSeconds / 60)),
    minutesText(timing.stopMinutes),
    stops.length - 1,
  );
  return (
    <section className="wf-plan-summary" aria-label="Summary">
      <dl className="wf-numbers">
        <div>
          <dt className="wf-sr-only">{WHOLE_TRIP}</dt>
          <dd className="wf-trip-time">{tripTime(timing)}</dd>
        </div>
        <div className="wf-number-arrival">
          <dt>Arrive</dt> <dd>{arrival}</dd>
        </div>
      </dl>
      <p className="wf-totals">
        {parts && `${parts} · `}
        {formatDistance(route.distanceMeters)}
      </p>
      {deadline &&
        (deadline.askedFor ? (
          <p className="wf-deadline">{ownDeadline(deadline.askedFor)}</p>
        ) : (
          <p className="wf-deadline">
            <Chip status={DEADLINE_CHIP[deadline.status]}>{DEADLINE_STATUS[deadline.status]}</Chip>{' '}
            <span>
              {margin && (
                <>
                  <strong>{margin}</strong> ·{' '}
                </>
              )}
              {deadlineBy(deadline.display, sameDay)}
            </span>
          </p>
        ))}
      {props.children}
    </section>
  );
}
