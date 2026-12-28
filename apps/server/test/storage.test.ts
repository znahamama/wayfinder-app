import { beforeEach, describe, expect, it } from 'vitest';
import { PlanTurnResponse } from '@wayfinder/shared';
import { FakeModelAdapter } from '../src/ai/model/fake.js';
import { FAKE_PLACES } from '../src/maps/fake.js';
import { expectKind, fuelTrip } from './aiHelpers.js';
import {
  GPS,
  buildApp,
  fakeClock,
  findRef,
  newSession,
  ownerDb,
  resetDb,
  rowCounts,
} from './helpers.js';
import { confirm, outcome, saveTrip } from './tripHelpers.js';

describe('storage rule D15', () => {
  beforeEach(resetDb);

  it('a full search and preview stores nothing beyond the user and session', async () => {
    const session = await newSession(buildApp());
    const stops = [await findRef(session, 'iceberg'), await findRef(session, 'mall')];
    expect((await session.post('/routes/preview', { origin: GPS, stops })).status).toBe(200);
    expect(await rowCounts()).toEqual({
      eval_results: 0,
      eval_runs: 0,
      idempotency_keys: 0,
      preferences: 0,
      proposals: 0,
      sessions: 1,
      stops: 0,
      trips: 0,
      users: 1,
    });
  });

  it('saved trips of both journeys hold place IDs and no other provider content', async () => {
    // In the morning: with the real clock, no plan fits the deadline shortly before midnight.
    const app = buildApp({ clock: fakeClock(), model: new FakeModelAdapter(fuelTrip('23:59')) });
    const session = await newSession(app);
    const turn = await session.post('/ai/plan-turn', {
      text: 'Take me to Puffin Plaza and get gas by 11:59 pm',
      origin: GPS,
    });
    const plan = expectKind(PlanTurnResponse.parse(turn.body), 'plan');
    expect(outcome(await confirm(session, plan))).toBe('201');
    await session.get(`/trips/${await saveTrip(session, 'iceberg', 'mall')}`);

    const rows = {
      proposals: await ownerDb.proposal.findMany(),
      trips: await ownerDb.trip.findMany(),
      stops: await ownerDb.stop.findMany(),
      keys: await ownerDb.idempotencyKey.findMany(),
    };
    expect(rows.trips).toHaveLength(2);
    expect(rows.stops.map((s) => s.providerPlaceId).sort()).toEqual([
      'ChIJfake_fuel1',
      'ChIJfake_fuel1',
      'ChIJfake_mall',
      'ChIJfake_mall',
    ]);
    const stored = JSON.stringify(rows);
    for (const { name, shortAddress, location } of FAKE_PLACES) {
      for (const content of [name, shortAddress ?? name, location.lat, location.lng]) {
        expect(stored).not.toContain(String(content));
      }
    }
    for (const content of [GPS.lat, GPS.lng, plan.route.encodedPolyline]) {
      expect(stored).not.toContain(String(content));
    }
    expect(stored).not.toMatch(/polyline|duration|distance|address|"lat|"lng|"name"|eta|arrival/i);
  });
});
