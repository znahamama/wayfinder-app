// A trip under way, driven as the web app drives it.
import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import type { Logger } from 'pino';
import { NavigationView } from '@wayfinder/shared';
import type { Config } from '../src/config.js';
import { FakeMapsAdapter, FAKE_PLACES } from '../src/maps/fake.js';
import type { LatLng } from '../src/maps/types.js';
import type { AppDeps } from '../src/app.js';
import { LiveTripStore } from '../src/refs/liveTripStore.js';
import {
  GPS,
  buildApp,
  fakeClock,
  newSession,
  ownerDb,
  testConfig,
  type TestSession,
} from './helpers.js';
import { saveTrip } from './tripHelpers.js';

export const START: LatLng = { lat: GPS.lat, lng: GPS.lng };
export const placeAt = (id: string): LatLng => {
  const found = FAKE_PLACES.find(({ placeId }) => placeId === `ChIJfake_${id}`);
  if (!found) throw new Error(`no fake place ${id}`);
  return found.location;
};
export const FUEL = placeAt('fuel1');
export const MALL = placeAt('mall');

/** The point a part of the way from `a` to `b`, moved sideways by `offsetM`. */
export function between(a: LatLng, b: LatLng, part: number, offsetM = 0): LatLng {
  const shrink = Math.cos((a.lat * Math.PI) / 180);
  const [dx, dy] = [(b.lng - a.lng) * shrink, b.lat - a.lat];
  const length = Math.hypot(dx, dy);
  const degrees = offsetM / 111_195;
  return {
    lat: a.lat + dy * part + (dx / length) * degrees,
    lng: a.lng + (b.lng - a.lng) * part - ((dy / length) * degrees) / shrink,
  };
}

const roomy = () =>
  testConfig({
    LOCATION_RATE_LIMIT_PER_MIN: '1000',
    SEARCH_RATE_LIMIT_PER_MIN: '1000',
    ACTION_RATE_LIMIT_PER_MIN: '1000',
  });

export function setup(
  opts: {
    config?: Config;
    logger?: Logger;
    maps?: FakeMapsAdapter;
    build?: (deps: AppDeps) => Express;
  } = {},
) {
  const clock = fakeClock();
  const maps = opts.maps ?? new FakeMapsAdapter();
  const live = new LiveTripStore({ clock });
  const { logger, build } = opts;
  const app = buildApp({ clock, maps, live, config: opts.config ?? roomy(), logger, build });
  /** The server after a restart: the same database, nothing in memory. */
  const restarted = () => {
    const fresh = new LiveTripStore({ clock });
    return { app: buildApp({ clock, maps, live: fresh, config: roomy() }), live: fresh };
  };
  return { clock, maps, live, app, restarted };
}
export type Setup = ReturnType<typeof setup>;

export const routeCalls = (maps: FakeMapsAdapter) =>
  maps.calls.flatMap((call) => (call.method === 'computeRoute' ? [call.args] : []));

export class Driver {
  seq = 0;
  revision = 0;
  constructor(
    public session: TestSession,
    readonly id: string,
    readonly clock: Setup['clock'],
  ) {}

  body(at: LatLng, accuracyM = 10) {
    const recordedAt = new Date(this.clock()).toISOString();
    return { seq: this.seq, ...at, accuracyM, recordedAt };
  }

  start(at: LatLng = START, key: string = randomUUID()) {
    return this.keyed('start', this.body(at), key);
  }
  complete(key: string = randomUUID()) {
    return this.keyed('complete', {}, key);
  }
  cancel(key: string = randomUUID()) {
    return this.keyed('cancel', {}, key);
  }
  private keyed(action: string, body: object, key: string) {
    return this.session
      .post(`/trips/${this.id}/${action}`, body)
      .set('Idempotency-Key', key)
      .then((res) => res);
  }

  /** The next sample, 3 s after the last one. */
  send(at: LatLng, accuracyM = 10) {
    this.seq += 1;
    this.clock.advance(3_000);
    return this.post(at, accuracyM);
  }
  post(at: LatLng, accuracyM = 10) {
    const body = { ...this.body(at, accuracyM), routeRevision: this.revision };
    return this.session.post(`/trips/${this.id}/location`, body).then((res) => res);
  }
  async drive(at: LatLng, accuracyM = 10): Promise<NavigationView> {
    return this.read(await this.send(at, accuracyM));
  }
  async view(): Promise<NavigationView> {
    return this.read(await this.session.get(`/trips/${this.id}/navigation`));
  }
  /** `stopId`: the stop that was on the screen. The one with this number now, unless given. */
  async arrive(seq: number, stopId?: string) {
    const stop = stopId ? null : await ownerDb.stop.findFirst({ where: { tripId: this.id, seq } });
    const body = { stopId: stopId ?? stop?.id ?? randomUUID() };
    return this.session.post(`/trips/${this.id}/stops/${seq}/arrive`, body).then((res) => res);
  }
  next(seq: number) {
    return this.session.post(`/trips/${this.id}/stops/${seq}/complete`, {}).then((res) => res);
  }
  read(res: { status: number; body: unknown }): NavigationView {
    if (res.status !== 200) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
    const view = NavigationView.parse(res.body);
    if (view.route) this.revision = view.route.revision;
    return view;
  }
}

/** A saved trip over the gas station to the mall, not started. */
export async function savedTrip(env: Setup, app: Express = env.app): Promise<Driver> {
  const session = await newSession(app);
  return new Driver(session, await saveTrip(session, 'iceberg', 'mall'), env.clock);
}

export async function startedTrip(env: Setup): Promise<Driver> {
  const driver = await savedTrip(env);
  const res = await driver.start();
  if (res.status !== 200) throw new Error(`not started: ${JSON.stringify(res.body)}`);
  await driver.view();
  env.maps.calls.length = 0;
  return driver;
}

/** Three samples away from the road to the gas station: the third one starts a reroute. */
export async function leaveRoute(driver: Driver, offsetM = 150): Promise<NavigationView> {
  let view: NavigationView | undefined;
  for (const part of [0.3, 0.35, 0.4])
    view = await driver.drive(between(START, FUEL, part, offsetM));
  if (!view) throw new Error('unreachable');
  return view;
}
