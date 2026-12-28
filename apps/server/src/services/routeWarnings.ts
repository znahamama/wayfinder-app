// What the user should know about a route before saving it. Warnings only: they never block a route.
// No names of Google, and nothing here is stored.
import { CATEGORIES, decodePolyline, formatDistance, type Category } from '@wayfinder/shared';
import { visitOf } from '../ai/stopDuration.js';
import { exactHaversineMeters } from '../maps/geo.js';
import { openDuring } from '../maps/hours.js';
import type { LatLng, Place, Route } from '../maps/types.js';

/** A road beside a large place is no reason for a warning. */
const FAR_M = 300;

/** To 50 m, and from 1 km on to 0.1 km. */
const about = (metres: number) => formatDistance(Math.round(metres / 50) * 50);

/**
 * Google begins and ends a route on a road that it chooses for the place, which can be far from it.
 * The way between them is in none of its figures.
 */
export function farFromPlaces(encodedPolyline: string, start: LatLng, end: LatLng): string[] {
  const line = decodePolyline(encodedPolyline);
  const [first, last] = [line[0], line.at(-1)];
  if (!first || !last) return [];
  const warn = (metres: number, what: string) =>
    metres > FAR_M
      ? [
          `The route ${what.replace('…', `about ${about(metres)}`)}, on the road Google chose. That part is not in the time or the distance.`,
        ]
      : [];
  return [
    ...warn(exactHaversineMeters(first, start), 'starts … from your start'),
    ...warn(exactHaversineMeters(last, end), 'ends … from your destination'),
  ];
}

/**
 * For places picked by hand: those that are closed on arrival, or close during the visit, when the
 * user leaves now and stays as long as the app counts for that kind of stop. Nothing is said about
 * hours that are not known. `places` are in travel order, the last one is the destination.
 */
export function closedOnTheWay(
  places: readonly { place: Place; category: Category | undefined }[],
  { legs }: Pick<Route, 'legs'>,
  departMs: number,
  timeZone: string,
): string[] {
  const severalStops = places.length > 2;
  let timeMs = departMs;
  let visited = 0;
  return places.flatMap(({ place, category }, i) => {
    timeMs += (legs[i]?.durationSeconds ?? 0) * 1000;
    const isDestination = i === places.length - 1;
    const minutes = isDestination || !category ? 0 : visitOf(category, null).minutes;
    const hours = openDuring(place.openingHours, timeMs, minutes, timeZone);
    timeMs += minutes * 60_000;
    visited += minutes;
    if (hours !== 'closed_at_arrival' && hours !== 'closes_during_visit') return [];
    if (isDestination) {
      const visits = `${visited} minutes at your ${severalStops ? 'stops' : 'stop'}`;
      return [
        `The destination appears to be closed when you would arrive${visited > 0 ? `, with ${visits}` : ''}.`,
      ];
    }
    const kind = category ? ` (${CATEGORIES[category].label})` : '';
    return [
      `${severalStops ? `Stop ${i + 1}` : 'Your stop'}${kind} appears to ${
        hours === 'closed_at_arrival'
          ? 'be closed when you would arrive'
          : `close before a visit of ${minutes} minutes would end`
      }.`,
    ];
  });
}
