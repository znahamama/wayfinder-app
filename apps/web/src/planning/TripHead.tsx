// The head of a plan, small, so that only the minutes below it are big: "To Signal Hill", and at its
// right a quiet word on what this page is. A screen reader hears "Your trip to Signal Hill".
import type { Ref } from 'react';
import type { PlanVariant } from '@wayfinder/shared';
import { YOUR_TRIP } from '../lib/copy';
import { PlaceName } from './PlaceName';

export function TripTitle(props: { variant: PlanVariant; ref?: Ref<HTMLHeadingElement> }) {
  const destination = props.variant.stops.at(-1);
  return (
    <h2 ref={props.ref} tabIndex={-1} className="wf-trip-title">
      {destination ? (
        <>
          <span className="wf-sr-only">Your trip </span>
          <span className="wf-trip-to">to</span> <PlaceName name={destination.name} />
        </>
      ) : (
        YOUR_TRIP
      )}
    </h2>
  );
}

export function TripHead(props: {
  variant: PlanVariant;
  aside: string;
  ref?: Ref<HTMLHeadingElement>;
}) {
  return (
    <header className="wf-trip-head">
      <TripTitle ref={props.ref} variant={props.variant} />
      <p className="wf-trip-aside">{props.aside}</p>
    </header>
  );
}
