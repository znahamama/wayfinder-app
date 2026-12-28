// The one precision in which people see distances, so that ranking, comparing and showing agree.

/** The distance that is shown: whole metres below 1 km, steps of 0.1 km from there on. */
export function shownMeters(meters: number): number {
  return meters < 1000 ? Math.round(meters) : Math.round(meters / 100) * 100;
}

export function formatDistance(meters: number): string {
  const shown = shownMeters(meters);
  return shown < 1000 ? `${shown} m` : `${(shown / 1000).toFixed(1)} km`;
}
