// What people read for each objective, in one wording for the server's sentences and the web app.
import type { Objective } from './schemas.js';

export const OBJECTIVE_LABELS: Readonly<Record<Objective, string>> = {
  fastest: 'Fastest',
  shortest_distance: 'Shortest distance (fuel-use proxy)',
  accessible_first: 'Accessible first',
  fewest_stops: 'Fewest stops',
};

/**
 * How much longer than the fastest plan one may take, in all, because it meets what the user prefers.
 * Less than the 5 minutes before a deadline that the app already keeps free for ordinary delays: a
 * difference that traffic can make by itself. In a town it is about the way to the next station.
 */
export const PREFERENCE_EXTRA_MINUTES = 3;
