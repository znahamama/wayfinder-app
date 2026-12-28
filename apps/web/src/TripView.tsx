import {
  CATEGORIES,
  formatDayAndClock,
  twelveHour,
  zoneLabel,
  type TripDetail,
  type TripStatus,
} from '@wayfinder/shared';

const STATUS_LABELS: Readonly<Record<TripStatus, string>> = {
  confirmed: 'Not started',
  active: 'Active',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

/** The status, or the server's sentence about why the app ended the trip. */
export const statusText = ({ status, endMessage }: Pick<TripDetail, 'status' | 'endMessage'>) =>
  endMessage ?? STATUS_LABELS[status];

/** A saved trip. Names come from Google at this moment; the labels are the user's own. */
export function TripView({ trip }: { trip: TripDetail }) {
  return (
    <div className="wf-card wf-trip-detail">
      <p className="wf-quiet-note">Saved {formatDayAndClock(trip.confirmedAt, trip.timeZone)}</p>
      <p>Status: {statusText(trip)}</p>
      <p>From: {trip.originLabel}</p>
      {trip.deadlineLocal && (
        <p>
          Deadline time: {twelveHour(trip.deadlineLocal)} {zoneLabel(trip.timeZone)}
        </p>
      )}
      {!trip.namesAvailable && (
        <p className="notice notice-warning">
          Some place names could not be loaded. Your own labels are shown instead.
        </p>
      )}
      <ol className="wf-trip-detail-stops">
        {trip.stops.map((stop, i) => (
          <li key={i}>
            {stop.kind === 'destination' ? 'Destination' : 'Stop'}
            {stop.category && ` (${CATEGORIES[stop.category].label})`}
            {stop.dwellMin !== null && `, about ${stop.dwellMin} min`}
            <br />
            {stop.name === null ? (
              stop.label
            ) : (
              <>
                <small>Place name from Google:</small> <q className="place-name">{stop.name}</q>
                {stop.shortAddress && <small> {stop.shortAddress}</small>}
              </>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
