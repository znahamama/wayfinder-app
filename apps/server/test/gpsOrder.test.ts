// [CP4 F03] A position that was measured before the last one decides nothing. The times of the
// device are compared with each other only, so a device whose clock is wrong can navigate.
import { beforeEach, describe, expect, it } from 'vitest';
import type { LatLng } from '../src/maps/types.js';
import { ownerDb, resetDb } from './helpers.js';
import {
  Driver,
  FUEL,
  START,
  between,
  savedTrip,
  setup,
  startedTrip,
  type Setup,
} from './navigationHelpers.js';
import { outcome } from './tripHelpers.js';

beforeEach(resetDb);

const row = (id: string) => ownerDb.trip.findUniqueOrThrow({ where: { id } });
const ROAD = between(START, FUEL, 0.2);
const AWAY = between(START, FUEL, 0.3, 150);
const MAX_JUMP = 10_000;

/** The next sample in number, measured `seconds` after `base`. */
async function measured(driver: Driver, at: LatLng, base: number, seconds: number) {
  driver.seq += 1;
  driver.clock.advance(3_000);
  const recordedAt = new Date(base + seconds * 1000).toISOString();
  const body = { ...driver.body(at), recordedAt, routeRevision: driver.revision };
  return driver.read(await driver.session.post(`/trips/${driver.id}/location`, body));
}

describe('[CP4 F03] a sample that was measured earlier', () => {
  /** On the road, with the last accepted sample measured at `base`. */
  async function onRoad(env: Setup = setup()) {
    const driver = await startedTrip(env);
    const base = env.clock() + 60_000;
    await measured(driver, ROAD, base, 0);
    return { env, driver, base, before: await row(driver.id) };
  }

  it('is no arrival, moves nothing and does not count as activity', async () => {
    const { driver, base, before } = await onRoad();
    const late = await measured(driver, FUEL, base, -1);
    expect(late).toMatchObject({ arrived: false, position: ROAD, lastSeq: 1 });
    expect(await row(driver.id)).toEqual(before);
    expect(await ownerDb.stop.count({ where: { arrivedBy: { not: null } } })).toBe(0);
    const next = await measured(driver, between(START, FUEL, 0.3), base, 3);
    expect(next).toMatchObject({ lastSeq: 3, arrived: false });
  });

  it('from 2001 is no arrival either', async () => {
    const { driver, before } = await onRoad();
    const late = await measured(driver, FUEL, Date.parse('2001-01-01T00:00:00.000Z'), 0);
    expect(late.arrived).toBe(false);
    expect(await row(driver.id)).toEqual(before);
  });

  it('does not count as off route', async () => {
    const { driver, base } = await onRoad();
    await measured(driver, AWAY, base, 3);
    await measured(driver, AWAY, base, 1);
    await measured(driver, AWAY, base, 2);
    expect((await row(driver.id)).offRouteCount).toBe(1);
  });

  it('is judged against the sample of the start too', async () => {
    const env = setup();
    const driver = await savedTrip(env);
    const startedAt = env.clock();
    await driver.start();
    expect((await measured(driver, FUEL, startedAt, -5)).arrived).toBe(false);
  });

  it('with the same time as the last one counts', async () => {
    const { driver, base } = await onRoad();
    expect(await measured(driver, FUEL, base, 0)).toMatchObject({ arrived: true, lastSeq: 2 });
  });

  it('is never written to PostgreSQL, nor is any time of the device', async () => {
    const { driver } = await onRoad();
    await measured(driver, ROAD, Date.parse('2031-05-05T05:05:05.000Z'), 0);
    const stored = JSON.stringify([
      await ownerDb.trip.findMany(),
      await ownerDb.stop.findMany(),
      await ownerDb.idempotencyKey.findMany(),
    ]);
    expect(stored).not.toContain('2031-05');
  });
});

describe('[CP4 F03] a device clock', () => {
  it.each(['2001-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z'])(
    'that is wrong all the time does not matter: %s',
    async (wrong) => {
      const env = setup();
      const driver = await startedTrip(env);
      const base = Date.parse(wrong);
      // The start was measured at the right time. Up to three samples settle the change.
      for (const seconds of [0, 3, 6]) await measured(driver, ROAD, base, seconds);
      expect(await measured(driver, FUEL, base, 9)).toMatchObject({ arrived: true });
    },
  );

  it('that was set back is accepted with the third sample in a row whose times rise', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    const base = env.clock() + 60_000;
    await measured(driver, ROAD, base, 0);
    const back = base - 3_600_000;
    for (const seconds of [0, 3]) {
      expect(await measured(driver, FUEL, back, seconds)).toMatchObject({
        arrived: false,
        lastSeq: 1,
      });
    }
    expect(await measured(driver, FUEL, back, 6)).toMatchObject({ arrived: true, lastSeq: 4 });
    // From now on the new time counts.
    const at = between(START, FUEL, 0.9);
    expect(await measured(driver, at, back, 9)).toMatchObject({ lastSeq: 5, position: at });
  });

  it('is not taken for changed while the older times do not rise', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    const base = env.clock() + 60_000;
    await measured(driver, ROAD, base, 0);
    for (const seconds of [-50, -50, -50, -50, -40, -45, -44]) {
      expect((await measured(driver, FUEL, base, seconds)).arrived).toBe(false);
    }
    expect((await measured(driver, FUEL, base, -43)).arrived).toBe(true); // -45, -44, -43
  });

  it('is not taken for changed when a newer sample comes in between', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    const base = env.clock() + 60_000;
    await measured(driver, ROAD, base, 0);
    for (const seconds of [-9, -8, 1, -7, -6]) {
      const at = seconds > 0 ? ROAD : FUEL;
      expect((await measured(driver, at, base, seconds)).arrived).toBe(false);
    }
  });
});

describe('[CP4 F03] the number of a sample', () => {
  it('may be 10,000 above the last one and no more', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    await driver.drive(ROAD);
    const before = await row(driver.id);
    for (const seq of [1 + MAX_JUMP + 1, 2_147_483_647]) {
      driver.seq = seq;
      const refused = await driver.post(FUEL);
      expect(outcome(refused)).toBe('400 validation_error');
      expect(refused.body).toMatchObject({ error: { details: [{ path: 'seq' }] } });
    }
    expect(await row(driver.id)).toEqual(before);
    driver.seq = 1 + MAX_JUMP;
    expect(driver.read(await driver.post(FUEL))).toMatchObject({ arrived: true, lastSeq: 10_001 });
  });
});
