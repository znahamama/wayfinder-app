// Trip history and deletion against real Postgres.
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { TripDetail, TripsResponse } from '@wayfinder/shared';
import { createLogger } from '../src/logger.js';
import { FAKE_PLACES, FakeMapsAdapter } from '../src/maps/fake.js';
import { PlaceNameCache } from '../src/refs/placeNameCache.js';
import {
  RANDOM,
  buildApp,
  fakeClock,
  memoryStream,
  newSession,
  ownerDb,
  previewTo,
  resetDb,
  rowCounts,
  sessionCookie,
  sessionOn,
  testConfig,
  type TestSession,
} from './helpers.js';
import { confirm, outcome, proposeTo, saveTrip, userIdOf } from './tripHelpers.js';

const list = async (session: TestSession, query = '') =>
  TripsResponse.parse((await session.get(`/trips${query}`)).body);
const detail = async (session: TestSession, id: string) =>
  TripDetail.parse((await session.get(`/trips/${id}`)).body);

beforeEach(resetDb);

describe('GET /trips', () => {
  it('lists the trips of this user only, newest first', async () => {
    const clock = fakeClock();
    const app = buildApp({ clock });
    const [a, b] = [await newSession(app), await newSession(app)];
    const first = await saveTrip(a, 'iceberg', 'mall');
    clock.advance(1000);
    const second = await saveTrip(a, 'codfish');
    await saveTrip(b, 'mall');
    expect(await list(a)).toEqual({
      trips: [
        {
          id: second,
          createdAt: '2026-12-19T12:00:01.000Z',
          status: 'confirmed',
          destinationLabel: 'codfish',
          destinationName: 'Codfish College',
          stopCount: 0,
        },
        {
          id: first,
          createdAt: '2026-12-19T12:00:00.000Z',
          status: 'confirmed',
          destinationLabel: 'mall',
          destinationName: 'Puffin Plaza Mall',
          stopCount: 1,
        },
      ],
      timeZone: 'America/St_Johns',
      nextCursor: null,
    });
    expect((await list(await newSession(app))).trips).toEqual([]);
  });

  it('pages through trips saved at the same instant without gaps or repeats', async () => {
    const session = await newSession(buildApp({ clock: fakeClock() }));
    const saved: string[] = [];
    for (let i = 0; i < 5; i++) saved.push(await saveTrip(session, 'mall'));
    const seen: string[] = [];
    let cursor: string | null = '';
    while (cursor !== null) {
      const page = await list(session, `?limit=2${cursor && `&cursor=${cursor}`}`);
      seen.push(...page.trips.map((t) => t.id));
      cursor = page.nextCursor;
    }
    expect(seen).toHaveLength(5);
    expect([...seen].sort()).toEqual([...saved].sort());
  });

  const lookupsOf = (maps: FakeMapsAdapter) =>
    maps.calls.flatMap((c) => (c.method === 'getPlace' ? [c.args] : []));

  it('shows destination names fetched now and cleaned, and stores none', async () => {
    const session = await newSession(buildApp());
    await saveTrip(session, 'iceberg', 'mall');
    const places = FAKE_PLACES.map((p) => ({ ...p, name: `New ${p.name} https://evil.example/x` }));
    const maps = new FakeMapsAdapter({ places });
    const later = sessionOn(buildApp({ maps }), session.cookie);
    const res = await later.get('/trips');
    expect(TripsResponse.parse(res.body).trips).toMatchObject([
      { destinationLabel: 'mall', destinationName: 'New Puffin Plaza Mall' },
    ]);
    expect(lookupsOf(maps)).toEqual(['ChIJfake_mall']); // the stop on the way is not shown
    expect(res.text).not.toContain('ChIJ');
    for (const table of Object.keys(await rowCounts())) {
      const rows = await ownerDb.$queryRawUnsafe(
        `SELECT row_to_json(t)::text AS row FROM "${table}" t`,
      );
      expect(JSON.stringify(rows), table).not.toMatch(/Puffin/);
    }
  });

  it('looks up a place once a page, however many trips go there', async () => {
    const maps = new FakeMapsAdapter();
    const session = await newSession(buildApp({ maps }));
    for (const to of ['mall', 'codfish', 'mall', 'mall']) await saveTrip(session, to);
    const { trips } = await list(session);
    expect(trips.map((t) => t.destinationName)).toEqual([
      'Puffin Plaza Mall',
      'Puffin Plaza Mall',
      'Codfish College',
      'Puffin Plaza Mall',
    ]);
    expect(lookupsOf(maps).sort()).toEqual(['ChIJfake_campus', 'ChIJfake_mall']);
  });

  it('opens without names when the provider fails, for one place or for all', async () => {
    const maps = new FakeMapsAdapter();
    const session = await newSession(buildApp({ maps }));
    for (const to of ['mall', 'mall', 'codfish']) await saveTrip(session, to);
    const names = async () => {
      const res = await session.get('/trips');
      expect(res.status).toBe(200);
      return (res.body as { trips: { destinationName: unknown }[] }).trips.map(
        (t) => t.destinationName, // undefined, and not null, if the key were missing
      );
    };
    maps.failNext(2);
    expect(await names()).toEqual([null, null, null]);
    maps.failNext(1);
    expect((await names()).filter((name) => name === null)).toHaveLength(1);
    expect(await names()).toEqual(['Codfish College', 'Puffin Plaza Mall', 'Puffin Plaza Mall']);
  });

  it('does not wait long for a slow provider', async () => {
    const maps = new FakeMapsAdapter();
    const session = await newSession(buildApp({ maps }));
    await saveTrip(session, 'mall');
    maps.delay(7_000);
    const started = performance.now();
    expect((await list(session)).trips).toMatchObject([{ destinationName: null }]);
    expect(performance.now() - started).toBeLessThan(4_000);
  });

  it('shares its limit with the other views that look up names', async () => {
    const config = testConfig({ SEARCH_RATE_LIMIT_PER_MIN: '1' });
    const session = await newSession(buildApp({ config }));
    expect((await session.get('/trips')).status).toBe(200);
    expect((await session.get(`/trips/${randomUUID()}`)).status).toBe(429);
    expect((await session.get('/trips')).status).toBe(429);
    expect((await session.delete('/trips')).status).toBe(204);
  });

  it('refuses a bad limit or cursor', async () => {
    const session = await newSession(buildApp());
    for (const query of ['limit=0', 'limit=51', 'limit=x', 'cursor=x', 'other=1']) {
      expect(outcome(await session.get(`/trips?${query}`))).toBe('400 validation_error');
    }
  });
});

describe('GET /trips/:id', () => {
  it('shows names fetched now, sanitized, and no provider place ID', async () => {
    const session = await newSession(buildApp());
    const id = await saveTrip(session, 'iceberg', 'mall');
    // The provider's data changed since: whatever is shown cannot have been stored.
    const places = FAKE_PLACES.map((p) => ({
      ...p,
      name: `New ${p.name} https://evil.example/x`,
      shortAddress: '1 New Road',
    }));
    const later = sessionOn(buildApp({ maps: new FakeMapsAdapter({ places }) }), session.cookie);
    const trip = await detail(later, id);
    expect(trip).toMatchObject({ namesAvailable: true, originLabel: 'Current location' });
    expect(trip.stops).toMatchObject([
      { kind: 'stop', label: 'iceberg', name: 'New Iceberg Fuels', shortAddress: '1 New Road' },
      { kind: 'destination', label: 'mall', name: 'New Puffin Plaza Mall' },
    ]);
    expect(JSON.stringify((await later.get(`/trips/${id}`)).body)).not.toContain('ChIJ');
  });

  it('gives labels when the provider fails, and names again once it recovers', async () => {
    const maps = new FakeMapsAdapter();
    const session = await newSession(buildApp({ maps }));
    const id = await saveTrip(session, 'iceberg', 'mall');
    maps.failNext(2);
    const trip = await detail(session, id);
    expect(trip.namesAvailable).toBe(false);
    expect(trip.stops.map((s) => [s.label, s.name])).toEqual([
      ['iceberg', null],
      ['mall', null],
    ]);
    expect((await detail(session, id)).namesAvailable).toBe(true);
  });

  it('does not wait long for a slow provider', async () => {
    const maps = new FakeMapsAdapter();
    const session = await newSession(buildApp({ maps }));
    const id = await saveTrip(session, 'mall');
    maps.delay(7_000);
    const started = performance.now();
    expect((await detail(session, id)).namesAvailable).toBe(false);
    expect(performance.now() - started).toBeLessThan(4_000);
  });

  it('caches names for one session only, for 30 minutes', async () => {
    const clock = fakeClock();
    const maps = new FakeMapsAdapter();
    const app = buildApp({ maps, clock });
    const [a, b] = [await newSession(app), await newSession(app)];
    const [tripA, tripB] = [await saveTrip(a, 'mall'), await saveTrip(b, 'mall')];
    const lookups = () => maps.calls.filter((c) => c.method === 'getPlace').length;
    await detail(a, tripA);
    await detail(a, tripA);
    expect(lookups()).toBe(1);
    await detail(b, tripB); // the same place, but not from the other session's cache
    expect(lookups()).toBe(2);
    clock.advance(30 * 60_000);
    await detail(a, tripA);
    expect(lookups()).toBe(3);
  });

  it('gives one 404 for foreign, unknown and malformed ids', async () => {
    const app = buildApp();
    const [a, b] = [await newSession(app), await newSession(app)];
    const id = await saveTrip(a, 'mall');
    const answers = await Promise.all(
      [id, randomUUID(), 'nope'].map(async (other) => await b.get(`/trips/${other}`)),
    );
    expect(answers.map(outcome)).toEqual(Array(3).fill('404 trip_not_found'));
    expect(new Set(answers.map((res) => JSON.stringify(res.body))).size).toBe(1);
  });
});

describe('PlaceNameCache', () => {
  it('keeps sessions apart and forgets one of them', () => {
    const names = new PlaceNameCache();
    const name = { placeId: 'p', name: 'N' };
    names.set('p', name, 'a');
    expect(names.get('p', 'a')).toEqual(name);
    expect(names.get('p', 'b')).toBeUndefined();
    names.set('p', name, 'b');
    names.forget('a');
    expect(names.get('p', 'a')).toBeUndefined();
    expect(names.get('p', 'b')).toEqual(name);
  });
});

describe('deleting', () => {
  it('one trip removes its stops and the proposal it came from', async () => {
    const session = await newSession(buildApp());
    const id = await saveTrip(session, 'iceberg', 'mall');
    const kept = await saveTrip(session, 'codfish');
    expect((await session.delete(`/trips/${id}`)).status).toBe(204);
    expect((await list(session)).trips.map((t) => t.id)).toEqual([kept]);
    expect(await rowCounts()).toMatchObject({ trips: 1, stops: 1, proposals: 1 });
    expect(outcome(await session.delete(`/trips/${id}`))).toBe('404 trip_not_found');
  });

  it('a foreign, unknown or malformed trip gives 404 and deletes nothing', async () => {
    const app = buildApp();
    const [a, b] = [await newSession(app), await newSession(app)];
    const id = await saveTrip(a, 'mall');
    for (const other of [id, randomUUID(), 'nope']) {
      expect(outcome(await b.delete(`/trips/${other}`))).toBe('404 trip_not_found');
    }
    expect(await ownerDb.trip.count()).toBe(1);
  });

  it('all history removes every proposal and key too, so nothing pending can be confirmed', async () => {
    const app = buildApp();
    const [a, b] = [await newSession(app), await newSession(app)];
    await saveTrip(a, 'mall');
    await saveTrip(b, 'mall');
    await proposeTo(a, 'codfish'); // superseded by the next one
    const pending = await proposeTo(a, 'mall');
    expect((await a.delete('/trips')).status).toBe(204);
    expect(await rowCounts()).toMatchObject({
      trips: 1,
      stops: 1,
      proposals: 1,
      idempotency_keys: 1,
      users: 2,
    });
    expect(outcome(await confirm(a, pending))).toBe('404 proposal_not_found');
    expect((await list(b)).trips).toHaveLength(1);
    expect((await a.delete('/trips')).status).toBe(204); // nothing left is fine
  });

  it('all data leaves no row of the user, clears the cookie and what is in memory', async () => {
    const maps = new FakeMapsAdapter();
    const app = buildApp({ maps });
    const [a, b] = [await newSession(app), await newSession(app)];
    const [userA, userB] = [await userIdOf(a), await userIdOf(b)];
    await ownerDb.preference.create({ data: { userId: userA, key: 'fuel_type', value: 'diesel' } });
    await detail(a, await saveTrip(a, 'iceberg', 'mall'));
    await proposeTo(a, 'mall');
    const { routeRef } = await previewTo(a, 'mall');
    await saveTrip(b, 'mall');

    const res = await a.delete('/me');
    expect(res.status).toBe(204);
    expect((res.headers['set-cookie'] as unknown as string[]).join()).toMatch(
      /wf_sid=;.*Expires=Thu, 01 Jan 1970/,
    );
    expect(await rowCounts()).toEqual({
      eval_results: 0,
      eval_runs: 0,
      idempotency_keys: 1,
      preferences: 0,
      proposals: 1,
      sessions: 1,
      stops: 1,
      trips: 1,
      users: 1,
    });
    expect((await ownerDb.user.findFirstOrThrow()).id).toBe(userB);

    // The old cookie is worthless: it gets a new user, who cannot use the old refs.
    const next = await a.get('/me');
    expect((next.body as { userId: string }).userId).not.toBe(userA);
    const fresh = sessionOn(app, sessionCookie(next.headers['set-cookie']));
    expect(outcome(await fresh.post('/proposals', { routeRef }))).toBe('404 ref_not_found');
    expect((await list(fresh)).trips).toEqual([]);
  });
});

describe('the request log', () => {
  it('names the route and never a trip, proposal or user', async () => {
    const { stream, output } = memoryStream();
    const session = await newSession(buildApp({ logger: createLogger('info', stream) }));
    const userId = await userIdOf(session);
    const proposal = await proposeTo(session, 'mall');
    const key = randomUUID();
    const saved = await confirm(session, proposal, key);
    const { tripId } = saved.body as { tripId: string };
    await session.get(`/trips/${tripId}`);
    await session.delete(`/trips/${tripId}`);
    await session.delete(`/trips/${tripId}`); // a 404
    await session.get(`/no-such-route/${tripId}`);
    const logs = output();
    for (const secret of [tripId, proposal.proposalId, proposal.planDigest, key, userId]) {
      expect(logs).not.toContain(secret);
    }
    const TRACES = /(?<![\w-])(ChIJ|rt_|pl_)|puffin/i;
    expect(logs).not.toMatch(TRACES);
    for (const leaked of ['pl_', 'rt_']) expect(`${logs}"${leaked}${RANDOM}"`).toMatch(TRACES);
    expect(`${logs}"of_${RANDOM}"`).not.toMatch(TRACES);
    const paths = logs
      .trim()
      .split('\n')
      .flatMap((line) => {
        const { req, res } = JSON.parse(line) as {
          req?: { method: string; path: string };
          res?: { statusCode: number };
        };
        return req && res ? [`${req.method} ${req.path} ${res.statusCode}`] : [];
      });
    expect(paths.slice(-5)).toEqual([
      'POST /api/v1/proposals/:id/confirm 201',
      'GET /api/v1/trips/:id 200',
      'DELETE /api/v1/trips/:id 204',
      'DELETE /api/v1/trips/:id 404',
      'GET unmatched 404',
    ]);
  });
});
