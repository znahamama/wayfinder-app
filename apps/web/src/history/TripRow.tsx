import { formatDayAndClock, type TripStatus, type TripSummary } from '@wayfinder/shared';
import { statusText } from '../TripView';
import { PlaceName } from '../planning/PlaceName';
import { Card } from '../ui/Card';
import { Chip, type ChipStatus } from '../ui/Chip';
import { MediaSlot } from '../ui/MediaSlot';

/** Stops on the way, without the destination (TripSummary.stopCount). */
export function stopsOnTheWay(stopCount: number): string {
  if (stopCount === 0) return 'Direct';
  return stopCount === 1 ? '1 stop on the way' : `${stopCount} stops on the way`;
}

/** Colour means feasibility, so a status chip is neutral except for a trip under way. */
const STATUS_CHIP: Partial<Record<TripStatus, ChipStatus>> = { active: 'onTime' };

/** One saved trip: a single card that opens its detail. Nothing interactive inside it. */
export function TripRow(props: { trip: TripSummary; timeZone: string; onOpen: () => void }) {
  const { destinationName, destinationLabel, stopCount, createdAt, status, endMessage } =
    props.trip;
  const name = destinationName ?? destinationLabel;
  const saved = `Saved ${formatDayAndClock(createdAt, props.timeZone)}`;
  const state = statusText({ status, endMessage });
  const stops = stopsOnTheWay(stopCount);
  const chip = STATUS_CHIP[status];
  return (
    <Card className="wf-trip-row" onClick={props.onOpen}>
      <span className="wf-sr-only">{`${name}, ${stops}, ${saved}, ${state}`}</span>
      <span className="wf-trip-row-body" aria-hidden="true">
        <MediaSlot size={40} />
        <span className="wf-trip-row-text">
          <span className="wf-trip-row-name">
            {destinationName === null ? destinationLabel : <PlaceName name={destinationName} />}
          </span>
          <span className="wf-trip-row-meta">
            <span>{saved}</span>
            <span>{stops}</span>
          </span>
          {chip ? <Chip status={chip}>{state}</Chip> : <Chip>{state}</Chip>}
        </span>
      </span>
    </Card>
  );
}
