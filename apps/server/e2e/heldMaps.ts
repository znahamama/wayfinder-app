// The invented maps of the browser tests, slow for one destination only: every call about it takes a
// moment. So the steps of a planning turn come one after the other, and a test can look at each.
import { setTimeout as sleep } from 'node:timers/promises';
import { FakeMapsAdapter } from '../src/maps/fake.js';
import type {
  ComputeMatrixArgs,
  ComputeRouteArgs,
  Place,
  RoutePoint,
  SearchTextArgs,
} from '../src/maps/types.js';
import { LOOKOUT, VILLAGE } from './places.js';

const HOLD_MS = 500;

const isLookout = (point: RoutePoint) =>
  'placeId' in point
    ? point.placeId === LOOKOUT.placeId
    : point.location.lat === LOOKOUT.location.lat && point.location.lng === LOOKOUT.location.lng;

export class HeldMaps extends FakeMapsAdapter {
  /** The road to it. A search for stops along that road is about it too. */
  private road: string | undefined;

  override async searchText(args: SearchTextArgs, signal?: AbortSignal): Promise<Place[]> {
    const along = args.alongRoutePolyline !== undefined && args.alongRoutePolyline === this.road;
    await this.hold(along || args.query === LOOKOUT.name, signal);
    const found = await super.searchText(args, signal);
    // Maps knows "Village Mall" under its other name. "The mall" stays the question of two malls that
    // the other journeys answer.
    return /village/i.test(args.query) ? [VILLAGE] : found.filter((one) => one !== VILLAGE);
  }

  override async computeRoute(args: ComputeRouteArgs, signal?: AbortSignal) {
    const held = isLookout(args.destination);
    await this.hold(held, signal);
    const route = await super.computeRoute(args, signal);
    if (held && args.intermediates.length === 0) this.road = route?.encodedPolyline;
    return route;
  }

  override async computeMatrix(args: ComputeMatrixArgs, signal?: AbortSignal) {
    await this.hold(args.destinations.some(isLookout), signal);
    return super.computeMatrix(args, signal);
  }

  private async hold(held: boolean, signal: AbortSignal | undefined): Promise<void> {
    // Ended early by the end of the turn: the call itself then fails as an aborted one does.
    if (held) await sleep(HOLD_MS, undefined, { signal }).catch(() => undefined);
  }
}
