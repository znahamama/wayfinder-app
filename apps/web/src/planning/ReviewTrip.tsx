// The trip under review as a short list: when to leave, each place with its times, and the drives as
// quiet lines between them. Every time is the API's own value, as in the itinerary of the plans, and
// a screen reader hears the same as there.
import type { PlanVariant } from '@wayfinder/shared';
import { LEAVE_NOW, NOT_IN_REQUEST, accessStatuses } from '../lib/copy';
import { formatShortArrival, formatVisit } from '../lib/format';
import { hoursLabel } from '../lib/hoursLabel';
import { Chip } from '../ui/Chip';
import { Icon, categoryIcon } from '../ui/Icon';
import { DriveLine } from './DriveLine';
import { HoursLabel } from './HoursLabel';
import { placeSpoken } from './Itinerary';
import { PlaceName } from './PlaceName';
import { StatusLine } from './StatusLine';
import { stopMeta } from './StopCard';

export function ReviewTrip({ variant, timeZone }: { variant: PlanVariant; timeZone: string }) {
  const { stops, route, timing } = variant;
  const { departIso } = timing;
  return (
    <div className="wf-review-trip">
      <p className="wf-review-row">
        <span className="wf-review-mark" aria-hidden="true">
          <span className="wf-origin-dot" />
        </span>
        <span>{LEAVE_NOW}</span>
        <span className="wf-review-time">{formatShortArrival(departIso, departIso, timeZone)}</span>
      </p>
      <ol className="wf-review-stops" aria-label="Stops">
        {stops.map((stop, i) => {
          const leg = route.legs[i];
          const last = i === stops.length - 1;
          return (
            <li key={stop.ref}>
              <DriveLine leg={leg} />
              <div className="wf-review-row">
                <span className="wf-review-mark" aria-hidden="true">
                  <Icon name={last ? 'flag' : categoryIcon(stop.category)} size={16} />
                </span>
                <p className="wf-review-name">
                  <span className="wf-sr-only">{last ? 'Destination' : `Stop ${i + 1}`}, </span>
                  <PlaceName name={stop.name} />
                  <span className="wf-sr-only">{placeSpoken(stop, leg, departIso, timeZone)}</span>
                </p>
                <p className="wf-review-time" aria-hidden="true">
                  {last
                    ? formatShortArrival(stop.arrivalIso, departIso, timeZone)
                    : formatVisit(stop.arrivalIso, stop.leaveIso, departIso, timeZone)}
                </p>
                <p className="wf-review-meta" aria-hidden="true">
                  {stopMeta(stop, last)}
                </p>
                {/* Everything: here is no card to open for the rest. */}
                <div className="wf-review-status">
                  <HoursLabel label={hoursLabel(stop, departIso, timeZone)} />
                  {accessStatuses(stop).map(({ text, tone }) => (
                    <StatusLine key={text} tone={tone} hidden>
                      {text}
                    </StatusLine>
                  ))}
                </div>
                {stop.notInRequest && (
                  <p className="wf-review-meta">
                    <Chip status="atRisk">{NOT_IN_REQUEST}</Chip>
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
