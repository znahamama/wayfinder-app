// The endpoints of the saved preferences, on the real database: only the user of the session sees,
// changes and deletes them, and the next plan follows.
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  PlanTurnResponse,
  Preference,
  PreferencesResponse,
  type FuelType,
} from '@wayfinder/shared';
import { FakeModelAdapter } from '../src/ai/model/fake.js';
import { createLogger } from '../src/logger.js';
import { FAKE_PLACES, FakeMapsAdapter } from '../src/maps/fake.js';
import { TEXT, expectKind, fuelTrip } from './aiHelpers.js';
import {
  GPS,
  buildApp,
  memoryStream,
  newSession,
  ownerDb,
  resetDb,
  testConfig,
  type TestSession,
} from './helpers.js';
import { outcome, userIdOf } from './tripHelpers.js';

beforeEach(resetDb);

const DIESEL = { key: 'fuel_type', value: 'diesel', strength: 'must' };
const save = async (session: TestSession, body: object = DIESEL) =>
  Preference.parse((await session.post('/preferences', body)).body);
const list = async (session: TestSession) =>
  PreferencesResponse.parse((await session.get('/preferences')).body).preferences;

describe('saving, seeing, changing and deleting', () => {
  it('stores exactly the choice of the user, and nothing about a trip', async () => {
    const session = await newSession(buildApp());
    expect(await list(session)).toEqual([]);
    const res = await session.post('/preferences', DIESEL);
    expect(res.status).toBe(201);
    const saved = Preference.parse(res.body);
    expect(await list(session)).toEqual([saved]);
    expect(await ownerDb.preference.findMany()).toEqual([
      {
        id: saved.id,
        userId: await userIdOf(session),
        key: 'fuel_type',
        label: '',
        value: 'diesel',
        strength: 'must',
        source: 'explicit',
        updatedAt: new Date(saved.updatedAt),
      },
    ]);
  });

  it('is "prefer" unless the user says otherwise', async () => {
    const session = await newSession(buildApp());
    const saved = await save(session, { key: 'fuel_type', value: 'premium' });
    expect(saved).toMatchObject({ strength: 'prefer' });
  });

  it('keeps one of each kind: a second one is refused and changes nothing', async () => {
    const session = await newSession(buildApp());
    const saved = await save(session);
    const second = await session.post('/preferences', { ...DIESEL, value: 'premium' });
    expect(outcome(second)).toBe('409 preference_exists');
    expect(await list(session)).toEqual([saved]);
    await save(session, { key: 'accessibility_need', value: 'wheelchair_parking' });
    expect((await list(session)).map(({ key }) => key)).toEqual([
      'fuel_type',
      'accessibility_need',
    ]);
  });

  it('two taps at once save one', async () => {
    const session = await newSession(buildApp());
    const both = await Promise.all([1, 2].map(() => session.post('/preferences', DIESEL)));
    expect(both.map(outcome).sort()).toEqual(['201', '409 preference_exists']);
    expect(await ownerDb.preference.count()).toBe(1);
  });

  it('changes the value and the strength, but never the kind', async () => {
    const session = await newSession(buildApp());
    const { id } = await save(session);
    const body = { key: 'fuel_type', value: 'premium', strength: 'prefer' };
    const changed = await session.put(`/preferences/${id}`, body);
    expect(changed.status).toBe(200);
    expect(await list(session)).toMatchObject([{ id, ...body }]);
    const other = { key: 'accessibility_need', value: 'wheelchair_parking' };
    expect(outcome(await session.put(`/preferences/${id}`, other))).toBe(
      '404 preference_not_found',
    );
    expect(await list(session)).toMatchObject([{ id, ...body }]);
  });

  it('deletes one, and a second time there is none', async () => {
    const session = await newSession(buildApp());
    const { id } = await save(session);
    expect((await session.delete(`/preferences/${id}`)).status).toBe(204);
    expect(await list(session)).toEqual([]);
    expect(outcome(await session.delete(`/preferences/${id}`))).toBe('404 preference_not_found');
  });

  it('"Delete all my data" removes them too', async () => {
    const session = await newSession(buildApp());
    await save(session);
    expect((await session.delete('/me')).status).toBe(204);
    expect(await ownerDb.preference.count()).toBe(0);
  });

  it.each([
    {},
    { key: 'fuel_type' },
    { key: 'fuel_type', value: 'plutonium' },
    { key: 'fuel_type', value: 'wheelchair_parking' },
    { key: 'accessibility_need', value: 'diesel' },
    { key: 'home_address', value: '1 Water Street' },
    { ...DIESEL, strength: 'always' },
    { ...DIESEL, userId: randomUUID() },
    { ...DIESEL, source: 'inferred' },
  ])('refuses %j', async (body) => {
    const session = await newSession(buildApp());
    expect(outcome(await session.post('/preferences', body))).toBe('400 validation_error');
    expect(await ownerDb.preference.count()).toBe(0);
  });
});

describe('the preference of another user', () => {
  it('looks like one that does not exist, and stays as it is', async () => {
    const app = buildApp();
    const [mine, theirs] = [await newSession(app), await newSession(app)];
    const saved = await save(theirs);
    const answers = async (id: string) => [
      await mine.put(`/preferences/${id}`, { ...DIESEL, strength: 'prefer' }),
      await mine.delete(`/preferences/${id}`),
    ];
    const [foreign, unknown, malformed] = [
      await answers(saved.id),
      await answers(randomUUID()),
      await answers('nope'),
    ];
    for (const [i, res] of foreign.entries()) {
      expect(outcome(res)).toBe('404 preference_not_found');
      expect(res.body).toEqual(unknown[i]?.body);
      expect(res.body).toEqual(malformed[i]?.body);
    }
    expect(await list(mine)).toEqual([]);
    expect(await list(theirs)).toEqual([saved]);
  });
});

describe('the guards', () => {
  it('a page of another site can save nothing', async () => {
    const app = buildApp();
    const { cookie } = await newSession(app);
    const res = await request(app)
      .post('/api/v1/preferences')
      .set('Cookie', cookie)
      .set('Origin', 'https://evil.example')
      .send(DIESEL);
    expect(res.status).toBe(403);
    expect(await ownerDb.preference.count()).toBe(0);
  });

  it('has a limit for each session', async () => {
    const app = buildApp({ config: testConfig({ ACTION_RATE_LIMIT_PER_MIN: '2' }) });
    const [one, two] = [await newSession(app), await newSession(app)];
    await one.get('/preferences');
    await one.get('/preferences');
    expect(outcome(await one.post('/preferences', DIESEL))).toBe('429 rate_limited');
    expect((await two.post('/preferences', DIESEL)).status).toBe(201);
  });

  it('nothing about one is logged', async () => {
    const { stream, output } = memoryStream();
    const logger = createLogger('trace', stream);
    const session = await newSession(buildApp({ logger }));
    const { id } = await save(session);
    await session.put(`/preferences/${id}`, { ...DIESEL, value: 'premium' });
    await session.post('/preferences', DIESEL);
    await session.delete(`/preferences/${id}`);
    expect(output()).toContain('/api/v1/preferences/:id');
    expect(output()).not.toMatch(/diesel|premium|fuel_type|must/);
    expect(output()).not.toContain(id);
  });
});

describe('the next plan', () => {
  /** The quicker station, Iceberg, has no diesel. Foghorn has. */
  const world = (turns = 1) => {
    const fuelTypes = (id: string): FuelType[] =>
      id === 'ChIJfake_fuel2' ? ['regular_unleaded', 'diesel'] : ['regular_unleaded'];
    const places = FAKE_PLACES.map((place) => ({ ...place, fuelTypes: fuelTypes(place.placeId) }));
    const script = Array.from({ length: turns }, () => fuelTrip()).flat();
    return buildApp({
      maps: new FakeMapsAdapter({ places }),
      model: new FakeModelAdapter(script),
    });
  };
  const ask = async (session: TestSession) => {
    const res = await session.post('/ai/plan-turn', { text: TEXT, origin: GPS });
    return expectKind(PlanTurnResponse.parse(res.body), 'plan');
  };

  it('follows what is saved now: with it, changed, and deleted', async () => {
    const app = world(3);
    const session = await newSession(app);
    const { id } = await save(session);
    const shown = (plan: Awaited<ReturnType<typeof ask>>) =>
      plan.constraintSummary.flatMap(({ preference, label }) => (preference ? [label] : []));

    const first = await ask(session);
    expect(first.stops[0]?.name).toBe('Foghorn Gas');
    expect(shown(first)).toEqual(['Fuel: diesel']);

    await session.put(`/preferences/${id}`, { ...DIESEL, value: 'regular_unleaded' });
    expect(shown(await ask(session))).toEqual(['Fuel: regular unleaded']);

    await session.delete(`/preferences/${id}`);
    const last = await ask(session);
    expect(last.stops[0]?.name).toBe('Iceberg Fuels');
    expect(shown(last)).toEqual([]);
  });

  it('is not changed by the preference of somebody else', async () => {
    const app = world();
    await save(await newSession(app));
    expect((await ask(await newSession(app))).stops[0]?.name).toBe('Iceberg Fuels');
  });

  it('a plan on the screen is confirmed as it was shown, after its preference is gone', async () => {
    const app = world();
    const session = await newSession(app);
    const { id } = await save(session);
    const { proposalId, planDigest } = await ask(session);
    await session.delete(`/preferences/${id}`);
    const confirmed = await session
      .post(`/proposals/${proposalId}/confirm`, { planDigest })
      .set('Idempotency-Key', randomUUID());
    expect(confirmed.status).toBe(201);
    const [stop] = await ownerDb.stop.findMany({ orderBy: { seq: 'asc' } });
    expect(stop?.providerPlaceId).toBe('ChIJfake_fuel2');
  });
});
