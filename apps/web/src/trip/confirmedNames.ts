// The names of a trip's stops, from the plan the user confirmed in this session. The navigation
// view names only the stop ahead, so the trip screens take the others from here. Nothing is stored:
// after a reload they come from the details of the trip, once. The server has them in memory for 30
// minutes, and asks Google only for those it does not have.
import { useEffect, useState } from 'react';
import type { Category } from '@wayfinder/shared';
import { getTrip } from '../api';

export interface ConfirmedStop {
  /** The provider's name, or the user's own word when the provider did not give one. */
  name: string;
  category: Category | null;
}

const known = new Map<string, readonly ConfirmedStop[]>();

/** Called when a confirm succeeds. `stops` in travel order, the destination last. */
export function rememberNames(tripId: string, stops: readonly ConfirmedStop[]): void {
  known.set(tripId, stops);
}

/** One more stop for a trip whose names are known. Without them there is nothing to add to. */
export function insertName(tripId: string, seq: number, stop: ConfirmedStop): void {
  const stops = known.get(tripId);
  if (stops) known.set(tripId, [...stops.slice(0, seq), stop, ...stops.slice(seq)]);
}

/** The names, only when they match the trip stop for stop. */
export function namesFor(tripId: string, stopCount: number): readonly ConfirmedStop[] | null {
  const stops = known.get(tripId);
  return stops && stops.length === stopCount ? stops : null;
}

/**
 * The names for the trip on screen, loaded when this session does not know them. `stopCount` is null
 * while there is nothing to name. When it fails the screens use their fallbacks: the trip goes on,
 * and nobody asks again until the trip is opened again or gets another stop.
 */
export function useNames(
  tripId: string,
  stopCount: number | null,
): readonly ConfirmedStop[] | null {
  const [, setLoaded] = useState(0);
  const names = stopCount === null ? null : namesFor(tripId, stopCount);
  const missing = stopCount !== null && names === null;
  useEffect(() => {
    if (!missing) return;
    let open = true;
    getTrip(tripId).then(
      ({ stops }) => {
        if (!open || stops.length !== stopCount) return; // known names are not replaced by others
        rememberNames(
          tripId,
          stops.map(({ name, label, category }) => ({ name: name ?? label, category })),
        );
        setLoaded((n) => n + 1);
      },
      () => undefined,
    );
    return () => {
      open = false;
    };
  }, [tripId, stopCount, missing]);
  return names;
}

/** Between tests. */
export function forgetNames(): void {
  known.clear();
}
