// The device's GPS during navigation. Every way it can fail has its own words.

export interface Fix {
  lat: number;
  lng: number;
  accuracyM: number;
}

export interface MeasuredFix extends Fix {
  /** When the device measured it, by its own clock, in milliseconds. */
  measuredAt: number;
}

export type LocationProblem = 'prompt' | 'denied' | 'unavailable' | 'timeout' | 'unsupported';

const FIX_TIMEOUT_MS = 15_000;

const TYPED_START = 'You can still plan a trip with a typed start.';

/** What is wrong and what to do. `more` is for "Details". */
export const LOCATION_MESSAGES: Readonly<Record<LocationProblem, { text: string; more?: string }>> =
  {
    prompt: { text: 'Your browser is asking to share your location. Allow it to navigate.' },
    denied: {
      text: 'Location access is denied. Allow it for this site in your browser settings, then try again.',
      more: `Navigation needs your location. ${TYPED_START}`,
    },
    unavailable: {
      text: 'Your location is unavailable at the moment. Navigation goes on when it is back.',
      more: TYPED_START,
    },
    timeout: { text: 'Finding your location is taking long. Still trying.' },
    unsupported: {
      text: 'This browser cannot share a location, so it cannot navigate.',
      more: TYPED_START,
    },
  };

function problemOf(error: GeolocationPositionError): LocationProblem {
  if (error.code === error.PERMISSION_DENIED) return 'denied';
  return error.code === error.TIMEOUT ? 'timeout' : 'unavailable';
}

/** Calls `onProblem(null)` with every fix. Returns the function that stops it. */
export function watchLocation(
  onFix: (fix: MeasuredFix) => void,
  onProblem: (problem: LocationProblem | null) => void,
): () => void {
  if (!('geolocation' in navigator)) {
    onProblem('unsupported');
    return () => undefined;
  }
  let settled = false;
  const settle = (problem: LocationProblem | null) => {
    settled = true;
    onProblem(problem);
  };
  // Not every browser can say that it is asking.
  const permissions = navigator.permissions as Permissions | undefined;
  permissions
    ?.query({ name: 'geolocation' })
    .then(({ state }) => {
      if (!settled && state === 'prompt') onProblem('prompt');
    })
    .catch(() => undefined);
  const id = navigator.geolocation.watchPosition(
    ({ coords, timestamp }) => {
      settle(null);
      onFix({
        lat: coords.latitude,
        lng: coords.longitude,
        accuracyM: coords.accuracy,
        measuredAt: timestamp,
      });
    },
    (error) => settle(problemOf(error)),
    { enableHighAccuracy: true, timeout: FIX_TIMEOUT_MS, maximumAge: 0 },
  );
  return () => {
    settled = true;
    navigator.geolocation.clearWatch(id);
  };
}
