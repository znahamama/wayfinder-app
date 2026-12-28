// On top of Start: the way back to a trip that is still running, for example after a reload in
// another tab. It is a help and not a need, so a list that does not come shows nothing.
import { useEffect, useState } from 'react';
import type { TripSummary } from '@wayfinder/shared';
import { listTrips } from '../api';
import { useMapShown } from '../map/PlanningMapContext';
import { useOpenTrip } from '../openTrip';
import { GoogleMapsLogo } from '../photos/GoogleMapsLogo';
import { useTripsOver } from '../tripsOver';
import { Banner } from '../ui/Banner';
import { Button } from '../ui/Button';
import { PlaceName } from './PlaceName';

/** `active`: Start is on screen. Each time it is, the trips are asked for again. */
export function RunningTrip({ active }: { active: boolean }) {
  const [trip, setTrip] = useState<TripSummary | null>(null);
  const over = useTripsOver().ids;
  const openTrip = useOpenTrip();
  const mapShown = useMapShown();
  useEffect(() => {
    if (!active) return;
    let late = false;
    const show = (found: TripSummary | null) => {
      if (!late) setTrip(found);
    };
    listTrips().then(
      // Only one can be active. This is the first page of the list: the 20 newest trips.
      ({ trips }) => show(trips.find(({ status }) => status === 'active') ?? null),
      () => show(null),
    );
    return () => {
      late = true;
      setTrip(null); // old news by the time Start is seen again
    };
  }, [active]);

  if (!trip || over.has(trip.id)) return null;
  const { id, destinationName, destinationLabel } = trip;
  return (
    <div>
      <Banner tone="info" action={<Button onClick={() => openTrip(id)}>Continue trip</Button>}>
        Your trip to {destinationName ? <PlaceName name={destinationName} /> : destinationLabel} is
        still running.
      </Banner>
      {destinationName && !mapShown && <GoogleMapsLogo />}
    </div>
  );
}
