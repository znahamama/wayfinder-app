// The real road of a simulated wrong turn (dev/wrongTurn.ts): which road is chosen, and the guards of
// the endpoint. Development only, like the simulated outages.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createDevApp } from '../dev/app.js';
import { MAX_AHEAD_POINTS, aims, chooseRoads, type Refusal } from '../dev/wrongTurn.js';
import { createLogger } from '../src/logger.js';
import { ProviderUnavailable } from '../src/maps/errors.js';
import { encodePolyline } from '@wayfinder/shared';
import { FakeMapsAdapter } from '../src/maps/fake.js';
import { distanceToPathMeters, exactHaversineMeters } from '../src/maps/geo.js';
import type { ComputeRouteArgs, LatLng, Route } from '../src/maps/types.js';
import { WEB_ORIGIN, buildApp, memoryStream, testConfig, untimed } from './helpers.js';
import { outcome } from './tripHelpers.js';

const CAR = { lat: 47.571234, lng: -52.731234 };
const shrink = Math.cos((CAR.lat * Math.PI) / 180);
/** Metres to the north and to the east of the car. */
const at = (north: number, east: number): LatLng => ({
  lat: CAR.lat + north / 111_195,
  lng: CAR.lng + east / 111_195 / shrink,
});
/** The route goes 900 m to the north. */
const AHEAD = [at(0, 0), at(900, 0)];
const LEFT = [at(0, 0), at(200, 0), at(200, -300)];
const RIGHT = [at(0, 0), at(120, 0), at(120, 300)];

/** The same turns, but 700 m long. */
const LONG_LEFT = [at(0, 0), at(200, 0), at(200, -700)];
const LONG_RIGHT = [at(0, 0), at(120, 0), at(120, 700)];
/** The next stop is further away than the route that is sent. */
const FAR = 900;

const BAD: Record<string, [Refusal, LatLng[]]> = {
  'turns back at once': ['turned back', [at(0, 0), at(-200, 0), at(-200, 300)]],
  'follows the route and then turns back on it': [
    'turned back',
    [at(0, 0), at(150, 0), at(20, 0), at(20, 300)],
  ],
  'comes close to the route again too soon': [
    'too close to the route',
    [at(0, 0), at(150, 0), at(150, 80), at(190, 80), at(190, 5), at(400, 5)],
  ],
  'comes within 50 m again, after two samples': [
    'too close to the route',
    [at(0, 0), at(150, 0), at(150, 70), at(200, 70), at(200, 40), at(600, 40)],
  ],
  'runs beside the route': [
    'too close to the route',
    [at(0, 0), at(100, 0), at(100, 35), at(800, 35)],
  ],
  'ends too soon': ['too short', [at(0, 0), at(100, 0), at(100, 120)]],
  'leaves only after 700 m': ['too close to the route', [at(0, 0), at(700, 0), at(700, 300)]],
  'leaves before the answer can be there': ['turned back', [at(0, 0), at(20, 0), at(20, 300)]],
  'never leaves': ['too close to the route', AHEAD],
  'has one point': ['too close to the route', [at(0, 0)]],
};

describe('the choice of roads', () => {
  it('gives every road that fits, and none that does not', () => {
    const [, bad] = BAD['never leaves'] ?? [];
    if (!bad) throw new Error('unreachable');
    expect(chooseRoads([LEFT, bad], AHEAD, FAR)).toEqual([LEFT]);
    expect(chooseRoads([bad, RIGHT], AHEAD, FAR)).toEqual([RIGHT]);
    expect(chooseRoads([], AHEAD, FAR)).toEqual([]);
  });

  it('puts the first junction first', () => {
    expect(chooseRoads([LEFT, RIGHT], AHEAD, FAR)).toEqual([RIGHT, LEFT]);
    expect(chooseRoads([RIGHT, LEFT], AHEAD, FAR)).toEqual([RIGHT, LEFT]);
  });

  it('puts a road that outlasts the time between two reroutes before a shorter one', () => {
    expect(chooseRoads([RIGHT, LONG_LEFT], AHEAD, FAR)).toEqual([LONG_LEFT, RIGHT]);
    expect(chooseRoads([LONG_LEFT, LONG_RIGHT], AHEAD, FAR)).toEqual([LONG_RIGHT, LONG_LEFT]);
    // It is long, but the drive off the route is not.
    const back = [at(0, 0), at(120, 0), at(120, 200), at(250, 200), at(250, 0), at(900, 0)];
    expect(chooseRoads([back, LONG_LEFT], AHEAD, FAR)[0]).toEqual(LONG_LEFT);
  });

  it.each(Object.entries(BAD))('refuses a road that %s, and says why', (_, [why, road]) => {
    const refused: Refusal[] = [];
    expect(chooseRoads([road, LEFT], AHEAD, FAR, (reason) => refused.push(reason))).toEqual([LEFT]);
    expect(refused).toEqual([why]);
  });

  it('refuses a road that passes the next stop before the server can notice', () => {
    const refused: Refusal[] = [];
    const refuse = (reason: Refusal) => refused.push(reason);
    expect(chooseRoads([LEFT, RIGHT], AHEAD, 180, refuse)).toEqual([RIGHT]);
    expect(refused).toEqual(['passes the stop']);
  });

  it('may come close again later, and is cut where the drive ends', () => {
    const later = [...LEFT, at(500, -300), at(500, 0), at(900, 0), at(3000, 0)];
    const [road = []] = chooseRoads([later], AHEAD, FAR);
    const length = road
      .slice(1)
      .reduce((sum, b, i) => sum + exactHaversineMeters(road[i] ?? b, b), 0);
    expect(length).toBeGreaterThan(850);
    expect(length).toBeLessThan(950);
  });

  it('aims to both sides at two distances, clear of a route that bends', () => {
    const bend = [at(0, 0), at(150, 0), at(150, 280), at(-300, 280)];
    for (const [route, places] of [
      [AHEAD, [at(150, 0), at(400, 0)]],
      [bend, [at(150, 0), at(150, 250)]],
    ] as const) {
      const points = aims(route, 700);
      expect(points).toHaveLength(4);
      for (const [i, point] of points.entries()) {
        const aside = exactHaversineMeters(point, places[i < 2 ? 0 : 1]);
        expect(aside).toBeGreaterThanOrEqual(249);
        expect(aside).toBeLessThanOrEqual(401);
      }
    }
    const [left, right, further] = aims(AHEAD, FAR);
    expect(left?.lng).toBeLessThan(CAR.lng);
    expect(right?.lng).toBeGreaterThan(CAR.lng);
    expect(further?.lat).toBeGreaterThan(at(390, 0).lat);
    for (const point of aims(AHEAD, FAR))
      expect(distanceToPathMeters(point, AHEAD)).toBeGreaterThan(249);
  });

  it('aims before the next stop only', () => {
    for (const [stopM, count] of [
      [900, 4],
      [440, 2],
      [150, 2],
    ] as const) {
      const points = aims(AHEAD, stopM);
      expect(points).toHaveLength(count);
      for (const point of points) expect(point.lat).toBeLessThan(at(stopM, 0).lat);
    }
  });
});

/** Maps that answer with these roads, in the order of the calls. */
class Roads extends FakeMapsAdapter {
  constructor(private readonly roads: (LatLng[] | null | Error)[]) {
    super();
  }
  override async computeRoute(args: ComputeRouteArgs, signal?: AbortSignal): Promise<Route | null> {
    const road = this.roads[this.calls.length];
    const route = await super.computeRoute(args, signal);
    if (road instanceof Error) throw road;
    return route && road ? { ...route, encodedPolyline: encodePolyline(road) } : null;
  }
}
const BODY = { position: CAR, heading: 0, ahead: AHEAD, stopM: 900 };
const dev = (maps = new Roads([LEFT, RIGHT]), logger = createLogger('silent')) => ({
  maps,
  app: buildApp({ build: createDevApp, maps, logger }),
});
const ask = (
  app: ReturnType<typeof buildApp>,
  body: object,
  origin: string | null = WEB_ORIGIN,
) => {
  const req = request(app).post('/dev/wrong-turn');
  if (origin) void req.set('Origin', origin);
  return req.send(body);
};
const roadsOf = (res: { body: unknown }) => (res.body as { roads: LatLng[][] }).roads;

describe('POST /dev/wrong-turn', () => {
  it('gives every road that fits, with four route calls in the direction of the route', async () => {
    const { app, maps } = dev();
    const res = await ask(app, { ...BODY, heading: 137 });
    expect(res.status).toBe(200);
    expect(roadsOf(res).map((road) => road.length)).toEqual([RIGHT.length, LEFT.length]);
    expect(roadsOf(res)[0]?.at(-1)?.lng).toBeGreaterThan(CAR.lng);
    expect(maps.calls.map(({ method }) => method)).toEqual(Array(4).fill('computeRoute'));
    for (const call of maps.calls) {
      expect(call.args).toMatchObject({
        origin: { location: CAR, heading: 137 },
        intermediates: [],
      });
    }
  });

  it('uses the one that is left when the other calls fail', async () => {
    const { app } = dev(new Roads([new ProviderUnavailable('timeout'), LEFT]));
    expect(roadsOf(await ask(app, BODY)).map((road) => road.length)).toEqual([LEFT.length]);
  });

  it('answers with no road when none fits, none exists or all calls fail', async () => {
    const down = new ProviderUnavailable('http_5xx');
    for (const road of [AHEAD, null, down]) {
      const { app, maps } = dev(new Roads([road, road, road, road]));
      const res = await ask(app, BODY);
      expect([res.status, roadsOf(res)]).toEqual([200, []]);
      expect(maps.calls).toHaveLength(4);
    }
  });

  it('works while routes_down is on', async () => {
    const { app } = dev();
    await request(app).post('/dev/fault').set('Origin', WEB_ORIGIN).send({ fault: 'routes_down' });
    expect(roadsOf(await ask(app, BODY))).not.toHaveLength(0);
  });

  it.each(['https://evil.example', 'http://localhost:5174', 'null', null])(
    'refuses the Origin %s without a call',
    async (origin) => {
      const { app, maps } = dev();
      expect(outcome(await ask(app, BODY, origin))).toBe('403 forbidden_origin');
      expect(maps.calls).toHaveLength(0);
    },
  );

  const many = (count: number) => Array.from({ length: count }, (_, i) => at(i, 0));
  it.each<[string, object]>([
    ['no position', { ...BODY, position: undefined }],
    ['no heading', { ...BODY, heading: undefined }],
    ['a heading that does not exist', { ...BODY, heading: 360 }],
    ['a heading with a fraction', { ...BODY, heading: 12.5 }],
    ['no stop', { ...BODY, stopM: undefined }],
    ['a stop behind the car', { ...BODY, stopM: -1 }],
    ['a field too many', { ...BODY, tripId: 'x' }],
    ['a field too many in a point', { ...BODY, position: { ...CAR, accuracyM: 8 } }],
    ['a latitude that does not exist', { ...BODY, position: { lat: 91, lng: 0 } }],
    ['one point only', { ...BODY, ahead: [CAR] }],
    ['more than 1 km', { ...BODY, ahead: [at(0, 0), at(1010, 0)] }],
    ['too many points', { ...BODY, ahead: many(MAX_AHEAD_POINTS + 1) }],
  ])('refuses %s without a call', async (_, body) => {
    const { app, maps } = dev();
    expect(outcome(await ask(app, body))).toBe('400 validation_error');
    expect(maps.calls).toHaveLength(0);
  });

  it('takes the most that the schema allows, and refuses a larger body or a form', async () => {
    const { app } = dev();
    expect((await ask(app, { ...BODY, ahead: many(MAX_AHEAD_POINTS) })).status).toBe(200);
    expect((await ask(app, { ...BODY, more: 'x'.repeat(21_000) })).status).toBe(413);
    const form = request(app).post('/dev/wrong-turn').set('Origin', WEB_ORIGIN).type('form');
    expect((await form.send({ position: '1' })).status).toBe(415);
  });

  it('has the general rate limit', async () => {
    const config = testConfig({ RATE_LIMIT_PER_MIN: '2' });
    const app = buildApp({ build: createDevApp, config, maps: new Roads([]) });
    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push((await ask(app, BODY)).status);
    expect(statuses).toEqual([200, 200, 429]);
  });

  it('logs counts and why roads were refused, and no position', async () => {
    const { stream, output } = memoryStream();
    const { app } = dev(
      new Roads([LEFT, AHEAD, new ProviderUnavailable('rate_limited'), null]),
      createLogger('trace', stream),
    );
    await ask(app, BODY);
    await ask(app, { ...BODY, position: { ...CAR, lat: 95.123 } });
    const refused = '{"rate limited":1,"no answer":1,"too close to the route":1}';
    expect(output()).toContain(`"routeCalls":4,"roads":1,"refused":${refused}`);
    for (const trace of ['47.57', '52.73', '95.123', '"lat"', 'ahead', 'heading', 'stopM']) {
      expect(untimed(output()).includes(trace), trace).toBe(false);
    }
    const leaked = untimed(output() + JSON.stringify([CAR, { lat: 95.123 }]));
    for (const trace of ['47.57', '52.73', '95.123']) expect(leaked).toContain(trace);
  });

  it('is not part of the normal server or its build, and is refused in production', async () => {
    const maps = new Roads([LEFT, RIGHT]);
    expect((await ask(buildApp({ maps }), BODY)).status).toBe(404);
    expect(maps.calls).toHaveLength(0);
    const config = testConfig({ NODE_ENV: 'production' });
    expect(() => buildApp({ config, build: createDevApp })).toThrow('production');

    const root = path.resolve(import.meta.dirname, '..');
    const build = readFileSync(path.join(root, 'tsconfig.build.json'), 'utf8');
    expect(JSON.parse(build)).toMatchObject({ include: ['src'] });
    for (const file of readdirSync(path.join(root, 'src'), { recursive: true, encoding: 'utf8' })) {
      if (!file.endsWith('.ts')) continue;
      const code = readFileSync(path.join(root, 'src', file), 'utf8');
      expect(/wrong-?turn|\/dev\//i.test(code), file).toBe(false);
    }
  });
});
