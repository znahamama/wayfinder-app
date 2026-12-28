import type { NavigationView } from '@wayfinder/shared';
import { stopName } from '../navigationBanners';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { Icon } from '../ui/Icon';
import type { ConfirmedStop } from './confirmedNames';
import { StopFacts } from './TripCard';

export const ARRIVED_BY = {
  location: 'Detected from your location',
  manual: 'Marked as arrived',
} as const;

/** The label of Continue: the confirmed name of the stop after this one, or a plain fallback. */
export function continueLabel(seq: number, names: readonly ConfirmedStop[] | null): string {
  const next = names?.[seq + 1]?.name;
  return `Continue to ${next ?? 'next stop'}`;
}

/** At a stop, or at the destination. The one primary goes on, or finishes without a question. */
export function ArrivalView(props: {
  view: NavigationView;
  names: readonly ConfirmedStop[] | null;
  busy: boolean;
  /** This view's button is waiting for its answer. */
  waiting?: boolean;
  onContinue: (seq: number) => void;
  onFinish: () => void;
}) {
  const { nextStop, arrivedBy } = props.view;
  if (!nextStop) return null;
  const atDestination = nextStop.kind === 'destination';
  return (
    <Card className="wf-trip-now wf-arrival-card">
      <div className="wf-arrival-head">
        <span className="wf-trip-mark wf-trip-mark--arrived" aria-hidden="true">
          <Icon name="check" size={24} />
        </span>
        <div className="wf-trip-now-text">
          {/* The words of the arrival banner, as the heading. */}
          <h2 className="wf-arrival-title">Arrived at {stopName(nextStop)}</h2>
          {arrivedBy && (
            <p className="wf-status-line wf-arrival-by">
              <Icon name={arrivedBy === 'location' ? 'locate' : 'check'} size={16} />
              <span>{ARRIVED_BY[arrivedBy]}</span>
            </p>
          )}
          <StopFacts view={props.view} />
        </div>
      </div>
      {atDestination ? (
        <Button
          variant="primary"
          className="wf-button--arrival"
          disabled={props.busy}
          aria-busy={props.waiting || undefined}
          onClick={props.onFinish}
        >
          Finish trip
        </Button>
      ) : (
        <Button
          variant="primary"
          className="wf-button--arrival"
          disabled={props.busy}
          aria-busy={props.waiting || undefined}
          onClick={() => props.onContinue(nextStop.seq)}
        >
          {continueLabel(nextStop.seq, props.names)}
        </Button>
      )}
    </Card>
  );
}
