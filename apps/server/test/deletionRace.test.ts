// [CP4 F04] "Delete all my data" while a request is still waiting for Google or for the model. What
// comes back afterwards is stored nowhere.
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { FakeModelAdapter, type FakeStep } from '../src/ai/model/fake.js';
import type { Db } from '../src/db.js';
import { FAKE_PLACES, FakeMapsAdapter } from '../src/maps/fake.js';
import type { Place } from '../src/maps/types.js';
import { SessionStore } from '../src/refs/sessionStore.js';
import { SEARCH, fuelTrip, intent } from './aiHelpers.js';
import {
  GPS,
  appDb,
  fakeClock,
  findRef,
  newSession,
  resetDb,
  type TestSession,
} from './helpers.js';
import { Driver, START, leaveRoute } from './navigationHelpers.js';
import { NOTHING, appWithStores, hold, type StoreName } from './storeHelpers.js';
import { saveTrip } from './tripHelpers.js';

beforeEach(resetDb);

interface Scenario {
  store: StoreName;
  what: string;
  script?: FakeStep[];
  method: Parameters<typeof hold>[1];
  /** Hold the last call of the request instead of the first, and let it fail. */
  failLast?: true;
  prepare?: (env: Env) => Promise<void>;
  request: (env: Env) => PromiseLike<unknown>;
}
/** With two malls, so that the assistant has something to ask. */
const PLACES = [
  ...FAKE_PLACES,
  { ...(FAKE_PLACES[0] as Place), placeId: 'ChIJfake_mall2', name: 'Dory Mall' },
];
function world(script: FakeStep[] = []) {
  const [clock, maps] = [fakeClock(), new FakeMapsAdapter({ places: PLACES })];
  return { clock, maps, ...appWithStores({ clock, maps, model: new FakeModelAdapter(script) }) };
}
type Env = ReturnType<typeof world> & { session: TestSession; ref: string; tripId: string };

const plan = (text: string) => (env: Env) =>
  env.session.post('/ai/plan-turn', { text, origin: GPS }).then((res) => res);
const start = ({ session, tripId, clock }: Env) =>
  session
    .post(`/trips/${tripId}/start`, new Driver(session, tripId, clock).body(START))
    .set('Idempotency-Key', randomUUID())
    .then((res) => res);

const SCENARIOS: Scenario[] = [
  {
    store: 'suggestions',
    what: 'suggestions while typing',
    method: 'autocomplete',
    request: ({ session }) =>
      session
        .post('/places/suggest', { input: 'puffin', sessionToken: randomUUID() })
        .then((res) => res),
  },
  {
    store: 'names',
    what: 'the names in History',
    method: 'getPlace',
    prepare: async (env) => void (env.tripId = await saveTrip(env.session, 'mall')),
    request: ({ session }) => session.get('/trips').then((res) => res),
  },
  {
    store: 'refs',
    what: 'a search',
    method: 'searchText',
    request: ({ session }) =>
      session.post('/places/search', { query: 'mall', near: GPS }).then((res) => res),
  },
  {
    store: 'refs',
    what: 'a route preview',
    method: 'computeRoute',
    prepare: async (env) => void (env.ref = await findRef(env.session, 'mall')),
    request: ({ session, ref }) =>
      session.post('/routes/preview', { origin: GPS, stops: [ref] }).then((res) => res),
  },
  {
    store: 'offers',
    what: 'a question of the assistant',
    script: [
      { tools: [intent([], null, 'mall'), SEARCH] },
      { tools: (seen) => [{ name: 'ask_user', input: { option_refs: seen.map((c) => c.ref) } }] },
    ],
    method: 'searchText',
    request: plan('Take me to the mall'),
  },
  {
    store: 'solves',
    what: 'the plans of a turn without a feasible one',
    script: fuelTrip('08:31'),
    method: 'computeRoute',
    // The last route is that of the only option. Without it there is no proposal to save, which
    // would fail for a user who is gone, and the plans are kept for another ranking.
    failLast: true,
    request: plan('Take me to Puffin Plaza and get gas by 8:31 am'),
  },
  {
    store: 'live',
    what: 'the first route of a trip',
    method: 'computeRoute',
    prepare: async (env) => void (env.tripId = await saveTrip(env.session, 'iceberg', 'mall')),
    request: start,
  },
  {
    store: 'live',
    what: 'a reroute',
    method: 'computeRoute',
    prepare: async (env) => {
      env.tripId = await saveTrip(env.session, 'iceberg', 'mall');
      await start(env);
    },
    request: async ({ session, tripId, clock }) => {
      const driver = new Driver(session, tripId, clock);
      await leaveRoute(driver);
      return driver.view();
    },
  },
];

async function ready({ script, prepare }: Scenario): Promise<Env> {
  const base = world(script);
  const env: Env = { ...base, session: await newSession(base.app), ref: '', tripId: '' };
  await prepare?.(env);
  return env;
}

describe('[CP4 F04] a request that ends after "Delete all my data"', () => {
  it.each(SCENARIOS)('stores nothing: $what ($store)', async (scenario) => {
    // First without the deletion: the request does write to this store.
    const usual = await ready(scenario);
    const before = usual.owned();
    const count = () => usual.maps.calls.filter(({ method }) => method === scenario.method).length;
    const callsBefore = count();
    await scenario.request(usual);
    if (scenario.what === 'a reroute') expect(usual.owned().live).toBe(1);
    else expect(usual.owned()[scenario.store]).toBeGreaterThan(before[scenario.store]);
    const nth = scenario.failLast ? count() - callsBefore : 1;

    const env = await ready(scenario);
    const held = hold(env.maps, scenario.method, nth);
    const request = Promise.resolve(scenario.request(env)).catch(() => undefined);
    await held.reached;
    expect((await env.session.delete('/me')).status).toBe(204);
    expect(env.owned()).toEqual(NOTHING);
    if (scenario.failLast) env.maps.failNext(1);
    held.release();
    await request;
    await new Promise((done) => setTimeout(done, 50)); // a job of the server ends after the answer
    expect(env.owned()).toEqual(NOTHING);
  });

  it('leaves the memory as it is when the database does not delete', async () => {
    const [clock, maps] = [fakeClock(), new FakeMapsAdapter()];
    const db = appDb.$extends({
      query: { user: { deleteMany: () => Promise.reject(new Error('no database')) } },
    }) as unknown as Db;
    const { app, owned } = appWithStores({ clock, maps, db });
    const session = await newSession(app);
    await findRef(session, 'mall');
    const before = owned();
    expect((await session.delete('/me')).status).toBe(500);
    expect(owned()).toEqual(before);
    await findRef(session, 'mall');
    expect(owned().refs).toBeGreaterThan(before.refs);
  });
});

describe('[CP4 F04] a closed session', () => {
  const MINUTE = 60_000;
  const open = () => {
    const clock = fakeClock();
    const options = { clock, ttlMs: 60 * MINUTE, maxPerSession: 5, maxTotal: 100 };
    return { clock, store: new SessionStore<string>(options) };
  };
  const closedIn = (store: SessionStore<string>) =>
    (store as unknown as { closed: Map<string, number> }).closed;

  it('loses its entries and takes no new ones, and others are not affected', () => {
    const { store } = open();
    const [mine, theirs] = [store.add('x_', 'mine', 'a'), store.add('x_', 'theirs', 'b')];
    store.close('a');
    expect(store.find(mine, 'a')).toBeUndefined();
    expect(store.find(store.add('x_', 'late', 'a'), 'a')).toBeUndefined();
    store.put('own', 'late', 'a');
    expect(store.size).toBe(1);
    expect(store.find(theirs, 'b')).toBe('theirs');
  });

  it('is remembered longer than any request takes, and not for ever', () => {
    const { clock, store } = open();
    store.close('a');
    clock.advance(10 * MINUTE - 1);
    store.sweep();
    store.put('own', 'late', 'a');
    expect(store.size).toBe(0);
    clock.advance(1);
    store.sweep();
    expect(closedIn(store).size).toBe(0);
  });

  it('is one of 10,000 at most', () => {
    const { store } = open();
    for (let i = 0; i <= 10_000; i++) store.close(`s${i}`);
    expect(closedIn(store).size).toBe(10_000);
    store.put('own', 'late', 's10000');
    expect(store.size).toBe(0);
  });
});
