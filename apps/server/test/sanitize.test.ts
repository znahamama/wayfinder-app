import { beforeEach, describe, expect, it } from 'vitest';
import { PlacesSearchResponse, type PlanTurnResponse } from '@wayfinder/shared';
import { FAKE_PLACES, FakeMapsAdapter } from '../src/maps/fake.js';
import { sanitizePlaceText } from '../src/maps/sanitize.js';
import type { Place } from '../src/maps/types.js';
import { expectKind, fuelTrip } from './aiHelpers.js';
import { FakeModelAdapter } from '../src/ai/model/fake.js';
import { GPS, buildApp, newSession, resetDb } from './helpers.js';

beforeEach(resetDb);

describe('place text', () => {
  it('loses URLs, control characters and direction overrides, and nothing else', () => {
    expect(sanitizePlaceText('Gas & Go - visit http://evil.example/x?y now')).toBe(
      'Gas & Go - visit now',
    );
    expect(sanitizePlaceText('Pay at www.evil.example')).toBe('Pay at');
    expect(sanitizePlaceText('A\u202eB\nC\u0000')).toBe('A B C');
    for (const name of ["Chafe's Landing", 'Café Zoë No. 5', 'Esso: On the Run', 'مقهى ليلى']) {
      expect(sanitizePlaceText(name)).toBe(name);
    }
    expect(sanitizePlaceText('x'.repeat(500))).toHaveLength(80);
  });

  it.each([
    ['//example.test/path', ''],
    ['Shop example.test/path now', 'Shop now'],
    ['Shop evil.example', 'Shop'],
    ['Write mailto:foo@example.test', 'Write'],
    ['Write foo@example.test', 'Write'],
    ['At 47.5615,-52.7126 today', 'At today'],
    ['At 47.5° N, 52.7° W', 'At'],
    ['lat 47.5 lng -52.7', ''],
    ['Place ChIJN1t_tDeuEmsRUsoyG83frY4', 'Place'],
    ['ｈｔｔｐ：//evil.example/x', ''],
    ['ev\u200bil.example', ''],
  ])('[F08] cleans %j', (text, clean) => {
    expect(sanitizePlaceText(text)).toBe(clean);
  });

  it('[F08] keeps ordinary names with dots, slashes and numbers', () => {
    for (const name of [
      "St.John's Station",
      'Dr. Smith Clinic',
      'No. 5/6 Wharf',
      '24/7 Gas @ Main',
      'Rte 2.5, Exit 3.5',
      'A&W / Esso',
      '1234 Topsail Rd, Unit 12',
    ]) {
      expect(sanitizePlaceText(name)).toBe(name);
    }
  });

  it('has one sanitized name on the AI-free path and in an AI plan', async () => {
    const places = FAKE_PLACES.map((place): Place =>
      place.name === 'Iceberg Fuels'
        ? {
            ...place,
            name: 'Iceberg Fuels http://evil.example/a',
            shortAddress: '1 Quay www.evil.example',
          }
        : place,
    );
    const app = buildApp({
      maps: new FakeMapsAdapter({ places }),
      model: new FakeModelAdapter(fuelTrip()),
    });
    const session = await newSession(app);
    const res = await session.post('/places/search', { query: 'iceberg', near: GPS });
    expect(PlacesSearchResponse.parse(res.body).candidates[0]).toMatchObject({
      name: 'Iceberg Fuels',
      shortAddress: '1 Quay',
    });
    const turn = await session.post('/ai/plan-turn', { text: 'Puffin Plaza and gas', origin: GPS });
    const plan = expectKind(turn.body as PlanTurnResponse, 'plan');
    expect(plan.stops[0]).toMatchObject({ name: 'Iceberg Fuels' });
  });
});
