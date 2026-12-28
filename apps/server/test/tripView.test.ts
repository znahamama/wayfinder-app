// B1 for increment 4: the trip view counts every stop and says how the arrival was noticed.
import { beforeEach, describe, expect, it } from 'vitest';
import { resetDb } from './helpers.js';
import { FUEL, MALL, savedTrip, setup, startedTrip } from './navigationHelpers.js';

beforeEach(resetDb);

describe('the trip view', () => {
  it('counts the destination among the stops, before the start and after it', async () => {
    const env = setup();
    const saved = await savedTrip(env);
    expect(await saved.view()).toMatchObject({
      status: 'confirmed',
      stopCount: 2,
      arrivedBy: null,
    });
    const driver = await startedTrip(env);
    expect(await driver.view()).toMatchObject({ stopCount: 2, stopsLeft: 2, arrivedBy: null });
  });

  it('says location when the GPS noticed the arrival, until the user goes on', async () => {
    const driver = await startedTrip(setup());
    expect(await driver.drive(FUEL)).toMatchObject({ arrived: true, arrivedBy: 'location' });
    expect(driver.read(await driver.next(0))).toMatchObject({ arrived: false, arrivedBy: null });
  });

  it('says manual when the user said so, and keeps the one of the destination when done', async () => {
    const driver = await startedTrip(setup());
    expect(driver.read(await driver.arrive(0))).toMatchObject({ arrivedBy: 'manual' });
    driver.read(await driver.next(0));
    await driver.drive(MALL);
    expect(await driver.view()).toMatchObject({ arrived: true, arrivedBy: 'location' });
    expect((await driver.complete()).status).toBe(200);
    expect(await driver.view()).toMatchObject({
      status: 'completed',
      stopCount: 2,
      arrivedBy: 'location',
    });
  });

  it('is null when the trip ended without an arrival', async () => {
    const driver = await startedTrip(setup());
    expect((await driver.complete()).status).toBe(200);
    expect(await driver.view()).toMatchObject({ status: 'completed', arrivedBy: null });
  });
});
