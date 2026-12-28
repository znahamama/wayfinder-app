import { ConfirmTrip } from './ConfirmTrip';
import { ErrorNotice } from './ErrorNotice';
import { DRIVING_ONLY, ROUTE_SOURCE, STOP_NOT_INCLUDED } from './lib/copy';
import { formatArrivalTime, formatDistance, formatDuration, formatTime } from './lib/format';
import { DriveLine } from './planning/DriveLine';
import { StatusLine } from './planning/StatusLine';
import type { Journey } from './useJourney';
import { Button } from './ui/Button';

/** The route made by hand: its minutes, which count driving only, its drives and what to know. */
export function RouteSummary(props: {
  journey: Journey;
  /** The user asked for something in words, and this route is not the answer to it. */
  unmet?: boolean;
  onUseAnyway?: () => void;
  /** The trip saved from this route has ended or was deleted. */
  onTripOver?: () => void;
  onOpenHistory: () => void;
}) {
  const { journey } = props;
  const { picks, preview } = journey;
  const { route, proposal, stale, loading, error } = preview;
  const canCalculate = picks.origin !== null && picks.destination !== null;
  if (!route && !loading && !error) return null;

  return (
    <section className="wf-route-summary">
      <h2 className="wf-card-title">Your route</h2>
      {loading && (
        <p role="status" className="wf-quiet-note">
          Calculating route…
        </p>
      )}
      {error && <ErrorNotice error={error} onRetry={journey.recalculate} />}
      {route && stale && !loading && (
        <StatusLine tone="problem">
          This route is out of date. It may not match your choices.
        </StatusLine>
      )}
      {route && (
        <>
          <div className={stale ? 'wf-route-figures wf-route-figures--old' : 'wf-route-figures'}>
            <div className="wf-route-arrival">
              <strong className="wf-route-time">{formatDuration(route.durationSeconds)}</strong>
              <p>
                Arrive {formatArrivalTime(route.etaIso, route.computedAtIso, route.timeZone)},{' '}
                {DRIVING_ONLY}
              </p>
            </div>
            {route.legs.length > 1 && <p>{STOP_NOT_INCLUDED}</p>}
            <p>{formatDistance(route.distanceMeters)}</p>
            {route.legs.length > 1 && (
              // For the ear. The eye has them on the dotted line between the places (DriveBetween).
              <ol className="wf-sr-only">
                {route.legs.map((leg, i) => (
                  <li key={i}>
                    {i === route.legs.length - 1 ? 'To destination' : 'To stop'}:{' '}
                    {formatDuration(leg.durationSeconds)}, {formatDistance(leg.distanceMeters)}
                  </li>
                ))}
              </ol>
            )}
          </div>
          {route.warnings?.map((warning) => (
            <StatusLine key={warning} tone="problem">
              {warning}
            </StatusLine>
          ))}
          {props.unmet && (
            <div role="status" className="wf-route-unmet">
              <StatusLine tone="problem">
                This route does not follow your request. It has only the places you picked by hand.
              </StatusLine>
              <Button onClick={props.onUseAnyway}>Use this route anyway</Button>
            </div>
          )}
          {proposal && !stale && !props.unmet && (
            <ConfirmTrip
              key={proposal.proposalId}
              proposal={proposal}
              timeZone={route.timeZone}
              onOpenHistory={props.onOpenHistory}
              onTripOver={props.onTripOver}
              names={[picks.stop, picks.destination]
                .filter((pick) => pick !== null)
                .map((pick) => ({ name: pick.name, category: pick.category ?? null }))}
            />
          )}
          <p className="wf-route-source">
            {ROUTE_SOURCE[route.source]}. Not a guarantee. Calculated at{' '}
            {formatTime(route.computedAtIso, route.timeZone)}.{' '}
            <button
              type="button"
              className="wf-text-button"
              onClick={journey.recalculate}
              disabled={!canCalculate || loading}
            >
              Recalculate
            </button>
          </p>
        </>
      )}
    </section>
  );
}

/** The drive to the stop or on from it, on the dotted line of the rows. Not while it may be wrong. */
export function DriveBetween({ journey, to }: { journey: Journey; to: 'stop' | 'destination' }) {
  const { picks, preview } = journey;
  const legs = preview.route?.legs ?? [];
  if (!picks.stop || legs.length !== 2 || preview.stale || preview.loading) return null;
  return <DriveLine leg={legs[to === 'stop' ? 0 : 1]} />;
}
