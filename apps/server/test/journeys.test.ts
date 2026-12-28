// Three whole journeys [CP4 F11], through the real HTTP API and the real PostgreSQL, with a scripted
// model and fake maps. Each step uses only what the answers before it returned, as the web app does.
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Candidate,
  ConfirmProposalResponse,
  NavigationView,
  PlaceSuggestResponse,
  PlacesSearchResponse,
  PlanTurnResponse,
  ProposalRef,
  RoutePreviewResponse,
  TripDetail,
  TripTransition,
  TripsResponse,
  decodePolyline,
  type NavigationRoute,
} from '@wayfinder/shared';
import type { z } from 'zod';
import { FakeModelAdapter, type FakeStep } from '../src/ai/model/fake.js';
import { FAKE_PLACES, FakeMapsAdapter } from '../src/maps/fake.js';
import type { LatLng, Place } from '../src/maps/types.js';
import { SEARCH, SOLVE, expectKind, intent } from './aiHelpers.js';
import { GPS, fakeClock, newSession, ownerDb, resetDb, rowCounts } from './helpers.js';
import { START, between } from './navigationHelpers.js';
import { NOTHING, appWithStores } from './storeHelpers.js';

/** Shorter in the journey where the model does not answer in time. */
const limit = vi.hoisted(() => ({ turnMs: 10_000 }));
vi.mock('../src/ai/limits.js', async (original) => ({
  ...(await original<typeof import('../src/ai/limits.js')>()),
  get TURN_DEADLINE_MS() {
    return limit.turnMs;
  },
}));

beforeEach(async () => {
  limit.turnMs = 10_000;
  await resetDb();
});

/** With a second mall, so that "the mall" is a question. */
const PLACES: readonly Place[] = [
  ...FAKE_PLACES,
  {
    ...(FAKE_PLACES[0] as Place),
    placeId: 'ChIJfake_mall2',
    name: 'Dory Mall',
    location: { lat: 47.5518, lng: -52.7402 },
  },
];
const askWhich: FakeStep = {
  tools: (seen) => [{ name: 'ask_user', input: { option_refs: seen.map(({ ref }) => ref) } }],
};

function world(script: FakeStep[]) {
  const [clock, maps] = [fakeClock(), new FakeMapsAdapter({ places: PLACES })];
  return { clock, maps, ...appWithStores({ clock, maps, model: new FakeModelAdapter(script) }) };
}
type World = ReturnType<typeof world>;

interface Answer {
  status: number;
  body: unknown;
}

/** The browser of one user. It reads every answer with the schema the web app uses. */
async function browser(env: World) {
  const session = await newSession(env.app);
  const read = <T>(schema: z.ZodType<T>, { status, body }: Answer, expected = 200): T => {
    if (status !== expected) throw new Error(`${status} ${JSON.stringify(body)}`);
    return schema.parse(body);
  };
  const post = async <T>(schema: z.ZodType<T>, path: string, body: object, expected = 200) =>
    read(schema, await session.post(path, body), expected);
  const keyed = async <T>(schema: z.ZodType<T>, path: string, body: object, expected = 200) =>
    read(schema, await session.post(path, body).set('Idempotency-Key', randomUUID()), expected);
  return {
    session,
    plan: (body: object) => post(PlanTurnResponse, '/ai/plan-turn', body),
    search: (body: object) => post(PlacesSearchResponse, '/places/search', body),
    suggest: (body: object) => post(PlaceSuggestResponse, '/places/suggest', body),
    pick: (body: object) => post(Candidate, '/places/suggest/pick', body),
    preview: (body: object) => post(RoutePreviewResponse, '/routes/preview', body),
    propose: ({ routeRef }: RoutePreviewResponse) =>
      post(ProposalRef, '/proposals', { routeRef }, 201),
    confirm: ({ proposalId, planDigest }: ProposalRef) =>
      keyed(ConfirmProposalResponse, `/proposals/${proposalId}/confirm`, { planDigest }, 201),
    trips: async () => read(TripsResponse, await session.get('/trips')).trips,
    trip: async (id: string) => read(TripDetail, await session.get(`/trips/${id}`)),
    /** Opens a saved trip and starts it at `at`, then drives as the navigation view does. */
    async open(tripId: string, at: LatLng) {
      let [seq, route] = [0, undefined as NavigationRoute | undefined];
      const sample = (position: LatLng) => {
        seq += 1;
        env.clock.advance(3_000);
        const recordedAt = new Date(env.clock()).toISOString();
        return { seq, ...position, accuracyM: 10, recordedAt };
      };
      const keep = (view: NavigationView) => {
        route = view.route ?? route;
        return view;
      };
      const path = `/trips/${tripId}`;
      const view = async () => keep(read(NavigationView, await session.get(`${path}/navigation`)));
      const started = await keyed(TripTransition, `${path}/start`, sample(at));
      expect(started).toMatchObject({ tripId, status: 'active' });
      return {
        first: await view(),
        view,
        /** The route on the screen: the last one that the server sent. */
        route: () => {
          if (!route) throw new Error('no route was sent');
          return route;
        },
        /** Where the route on the screen gets to a stop. */
        placeOf: (stopSeq: number): LatLng => {
          const stop = route?.stops.find((s) => s.seq === stopSeq);
          if (!stop) throw new Error(`no stop ${stopSeq} on the route`);
          return { lat: stop.lat, lng: stop.lng };
        },
        drive: async (to: LatLng) => {
          const body = { ...sample(to), routeRevision: route?.revision ?? 0 };
          return keep(await post(NavigationView, `${path}/location`, body));
        },
        next: async (stopSeq: number) =>
          keep(await post(NavigationView, `${path}/stops/${stopSeq}/complete`, {})),
        finish: () => keyed(TripTransition, `${path}/complete`, {}),
      };
    },
  };
}
type Drive = Awaited<ReturnType<Awaited<ReturnType<typeof browser>>['open']>>;

/** Two samples 150 m beside the road to a stop. The next one starts a reroute. */
async function strayFrom(drive: Drive, from: LatLng, to: LatLng): Promise<LatLng> {
  for (const part of [0.3, 0.35]) {
    expect(await drive.drive(between(from, to, part, 150))).toMatchObject({ offRoute: false });
  }
  return between(from, to, 0.4, 150);
}

/** Every row of every table. */
async function everyRow(): Promise<Record<string, unknown[]>> {
  const tables = Object.keys(await rowCounts());
  const rows = await Promise.all(
    tables.map((name) => ownerDb.$queryRawUnsafe<unknown[]>(`SELECT * FROM "${name}" ORDER BY 1`)),
  );
  return Object.fromEntries(tables.map((name, i) => [name, rows[i] ?? []]));
}

describe('[CP4 F11] a whole journey', () => {
  it('asks in words, chooses, drives, is rerouted, finishes and deletes the trip', async () => {
    const env = world([
      { tools: [intent(['fuel'], null, 'mall'), SEARCH] },
      askWhich,
      { tools: [intent(['fuel'], null, 'mall'), SOLVE] },
    ]);
    const user = await browser(env);
    const request = { text: 'Take me to the mall and get gas', origin: GPS };

    const asked = expectKind(await user.plan(request), 'clarification');
    expect(asked.options.map(({ name }) => name).sort()).toEqual([
      'Dory Mall',
      'Puffin Plaza Mall',
    ]);
    const choice = asked.options.find(({ name }) => name === 'Dory Mall');
    if (!choice) throw new Error('unreachable');
    expect((await user.trips()).length).toBe(0);

    const { offerId, slot } = asked;
    const selections = [{ offerId, slot, ref: choice.ref }];
    const plan = expectKind(await user.plan({ ...request, selections }), 'plan');
    expect(plan.stops.map(({ category }) => category)).toEqual(['fuel', undefined]);
    expect(plan.stops.at(-1)).toMatchObject({ ref: choice.ref, name: choice.name });
    expect(await ownerDb.trip.count()).toBe(0); // nothing is saved before the user confirms

    const { tripId, status } = await user.confirm(plan);
    expect(status).toBe('confirmed');
    const drive = await user.open(tripId, START);
    expect(drive.first).toMatchObject({
      status: 'active',
      routeRevision: 1,
      stopsLeft: 2,
      nextStop: { seq: 0, category: 'fuel', name: plan.stops[0]?.name },
    });

    const station = drive.placeOf(0);
    const astray = await strayFrom(drive, START, station);
    const off = await drive.drive(astray);
    expect(off).toMatchObject({ offRoute: true, rerouting: true, routeRevision: 1 });
    const rerouted = await drive.view();
    expect(rerouted).toMatchObject({
      routeRevision: 2,
      notice: 'rerouted',
      offRoute: false,
      rerouting: false,
      stopsLeft: 2,
      nextStop: { seq: 0 },
    });
    const [begin] = decodePolyline(drive.route().encodedPolyline);
    expect(begin?.lat).toBeCloseTo(astray.lat, 4);
    expect(begin?.lng).toBeCloseTo(astray.lng, 4);
    expect(drive.placeOf(0)).toEqual(station);

    expect(await drive.drive(drive.placeOf(0))).toMatchObject({
      arrived: true,
      arrivedBy: 'location',
      nextStop: { seq: 0 },
    });
    expect(await drive.next(0)).toMatchObject({
      arrived: false,
      routeRevision: 3,
      stopsLeft: 1,
      nextStop: { seq: 1, kind: 'destination', name: choice.name },
    });
    expect(await drive.drive(drive.placeOf(1))).toMatchObject({ arrived: true });
    expect(await drive.finish()).toMatchObject({ tripId, status: 'completed' });
    expect(await drive.view()).toMatchObject({
      status: 'completed',
      arrivedBy: 'location',
      position: null,
    });

    const [saved, ...others] = await user.trips();
    expect(others).toEqual([]);
    expect(saved).toMatchObject({
      id: tripId,
      status: 'completed',
      destinationName: choice.name,
      stopCount: 1,
    });
    const detail = await user.trip(saved?.id ?? '');
    expect(detail.stops.map(({ name }) => name)).toEqual(plan.stops.map(({ name }) => name));

    expect((await user.session.delete(`/trips/${detail.id}`)).status).toBe(204);
    expect(await user.trips()).toEqual([]);
    expect((await user.session.get(`/trips/${detail.id}`)).status).toBe(404);
    expect([await ownerDb.trip.count(), await ownerDb.stop.count()]).toEqual([0, 0]);
    expect(await ownerDb.proposal.count({ where: { id: plan.proposalId } })).toBe(0);
    expect(env.owned().live).toBe(0);
  });

  it('goes on by hand when the model times out, and keeps the route when maps fail', async () => {
    limit.turnMs = 1_000;
    const env = world([
      { tools: [intent(['fuel']), SEARCH] },
      { tools: [SOLVE], delayMs: 5_000 }, // longer than the turn may take
    ]);
    const user = await browser(env);
    const text = 'Take me to Puffin Plaza and get gas';

    const failed = expectKind(await user.plan({ text, origin: GPS }), 'fallback');
    expect(failed).toMatchObject({ reason: 'ai_timeout', preservedText: text });
    expect(await ownerDb.proposal.count()).toBe(0);

    // By hand: the web app fills in the search with the words that the server gives back.
    const query = failed.suggestedQuery;
    if (!query) throw new Error('no words to search for');
    expect(text).toContain(query);
    const [mall] = (await user.search({ query, near: GPS })).candidates;
    if (!mall) throw new Error('the place was not found');
    const direct = await user.preview({ origin: GPS, stops: [mall.ref] });
    const first = await user.propose(direct);
    const along = { category: 'fuel', near: GPS, alongRouteRef: direct.routeRef };
    const [station] = (await user.search(along)).candidates;
    if (!station) throw new Error('no gas station was found');
    const route = await user.preview({ origin: GPS, stops: [station.ref, mall.ref] });
    expect(route.legs).toHaveLength(2);
    const proposal = await user.propose(route);
    expect(proposal.proposalId).not.toBe(first.proposalId);
    const { tripId } = await user.confirm(proposal);

    const drive = await user.open(tripId, START);
    expect(drive.first).toMatchObject({ routeRevision: 1, nextStop: { name: station.name } });
    const old = structuredClone(drive.route());
    const astray = await strayFrom(drive, START, drive.placeOf(0));
    env.maps.failNext(1);
    expect(await drive.drive(astray)).toMatchObject({ rerouting: true, routeRevision: 1 });
    const after = await drive.view();
    expect(after).toMatchObject({
      status: 'active',
      notice: 'reroute_failed',
      rerouting: false,
      routeRevision: 1,
      stopsLeft: 2,
      nextStop: { seq: 0, name: station.name },
    });
    expect(after.route).toEqual(old);
    // The old route still leads there.
    expect(await drive.drive(drive.placeOf(0))).toMatchObject({ arrived: true, routeRevision: 1 });
  });

  it('explains a conflict, takes an option, and deletes everything of this user only', async () => {
    const env = world([
      { tools: [intent(['fuel'], '08:31', 'mall'), SEARCH] },
      askWhich,
      { tools: [intent(['fuel'], '08:31', 'mall'), SOLVE] },
    ]);
    // Somebody else, with a trip under way, who must not lose anything.
    const other = await browser(env);
    const [theirs] = (await other.search({ query: 'plaza', near: GPS })).candidates;
    const theirRoute = await other.preview({ origin: GPS, stops: [theirs?.ref ?? ''] });
    const theirTrip = await other.confirm(await other.propose(theirRoute));
    await other.open(theirTrip.tripId, START);
    const stores = ['refs', 'offers', 'solves', 'names', 'suggestions', 'live'] as const;
    const memory = () => structuredClone(stores.map((name) => env.held(name)));
    const [rowsBefore, memoryBefore, heldBefore] = [await everyRow(), memory(), env.owned()];
    expect(heldBefore).not.toEqual(NOTHING);

    const user = await browser(env);
    const sessionToken = randomUUID();
    const { suggestions } = await user.suggest({ input: 'codfish', sessionToken });
    const suggestionRef = suggestions[0]?.suggestionRef;
    const start = await user.pick({ suggestionRef, sessionToken });
    if (!start.location) throw new Error('the start has no position');

    // It is 8:30, and the drive alone takes longer than a minute.
    const request = {
      text: 'Take me to the mall and get gas by 8:31 am',
      origin: { kind: 'place', ref: start.ref },
    };
    const asked = expectKind(await user.plan(request), 'clarification');
    const [choice] = asked.options;
    const selections = [{ offerId: asked.offerId, slot: asked.slot, ref: choice?.ref }];
    const answer = expectKind(await user.plan({ ...request, selections }), 'no_feasible_plan');
    expect(answer.binding).toEqual(['Arrive by 8:31 AM NT today']);
    expect(answer.message).toMatch(/meets every requirement|does not meet every requirement/);
    expect(answer.constraintSummary).toContainEqual(
      expect.objectContaining({ kind: 'deadline', strength: 'must', status: 'not_satisfied' }),
    );
    const [option] = answer.options;
    if (!option) throw new Error('no option was offered');
    expect(option.change).toBe('relax_deadline');
    expect(option.summary).toContain('instead of 8:31 AM NT today');
    expect(option.stops.map(({ category }) => category)).toEqual(['fuel', undefined]);

    const { tripId } = await user.confirm(option);
    const detail = await user.trip(tripId);
    expect(detail.deadlineLocal).toBe(option.deadline?.localTime);
    expect(detail.stops.map(({ name }) => name)).toEqual(option.stops.map(({ name }) => name));
    await user.open(tripId, start.location);
    expect(await user.trips()).toMatchObject([{ id: tripId, status: 'active' }]);

    // This journey saves no preference, so the row comes from here: "any table" includes it.
    const { userId } = await ownerDb.trip.findUniqueOrThrow({ where: { id: tripId } });
    await ownerDb.preference.create({ data: { userId, key: 'fuel_type', value: 'diesel' } });
    const rowsWithUser = await everyRow();
    const grown = Object.keys(rowsWithUser).filter(
      (name) => (rowsWithUser[name]?.length ?? 0) > (rowsBefore[name]?.length ?? 0),
    );
    expect(grown).toEqual(
      Object.keys(rowsWithUser).filter((name) => !['eval_runs', 'eval_results'].includes(name)),
    );
    const held = env.owned();
    for (const name of stores) expect(held[name], name).toBeGreaterThan(heldBefore[name]);

    expect((await user.session.delete('/me')).status).toBe(204);
    expect(await everyRow()).toEqual(rowsBefore);
    expect(JSON.stringify(await everyRow())).not.toContain(userId);
    expect(memory()).toEqual(memoryBefore);
    expect((await user.session.get(`/trips/${tripId}`)).status).toBe(404);
    expect(await other.trips()).toMatchObject([{ id: theirTrip.tripId, status: 'active' }]);
  });
});
