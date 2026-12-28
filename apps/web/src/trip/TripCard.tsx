import type { NavigationView } from '@wayfinder/shared';
import { Card } from '../ui/Card';
import { MediaSlot } from '../ui/MediaSlot';
import { stopPosition } from './stopPosition';
import { StopTitle, categoryLabel } from './StopTitle';

/** What the stop is, and where it sits in the trip: "Gas station · Stop 1 of 2". */
export function StopFacts({ view }: { view: NavigationView }) {
  const n = stopPosition(view);
  const category = categoryLabel(view.nextStop?.category);
  return (
    <p className="wf-trip-meta">
      {category && <span>{category}</span>}
      {n !== null && (
        <span>
          Stop {n} of {view.stopCount}
        </span>
      )}
    </p>
  );
}

/** The stop ahead. The times of the trip are in the bar. */
export function TripCard({ view }: { view: NavigationView }) {
  const { nextStop } = view;
  if (!nextStop) return null;
  return (
    <Card className="wf-trip-now wf-trip-card">
      <MediaSlot size={56} category={nextStop.category} />
      <div className="wf-trip-now-text">
        <p className="wf-eyebrow">
          {nextStop.kind === 'destination' ? 'Destination' : 'Next stop'}
        </p>
        <h2 className="wf-trip-name">
          <StopTitle name={nextStop.name} label={nextStop.label} />
        </h2>
        <StopFacts view={view} />
      </div>
    </Card>
  );
}
