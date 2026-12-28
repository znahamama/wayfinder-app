// The confirmation contract (D12, CP1 finding 01) against real Postgres, as the app role.
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { ConfirmProposalResponse, PlanTurnResponse } from '@wayfinder/shared';
import { FakeModelAdapter } from '../src/ai/model/fake.js';
import { digestOf } from '../src/canonicalJson.js';
import { FAKE_PLACES, FakeMapsAdapter } from '../src/maps/fake.js';
import { RefStore } from '../src/refs/refStore.js';
import { ProposalService, buildProposal, type ProposalInput } from '../src/services/proposals.js';
import { SEARCH, SOLVE, expectKind, fuelTrip, intent } from './aiHelpers.js';
import {
  GPS,
  appDb,
  buildApp,
  fakeClock,
  findRef,
  newSession,
  ownerDb,
  previewTo,
  resetDb,
  testConfig,
} from './helpers.js';
import { waiting, whileLocked } from './storeHelpers.js';
import { confirm, outcome, proposeTo, saveTrip, userIdOf } from './tripHelpers.js';

const MINUTE = 60_000;
const statuses = async () =>
  (await ownerDb.proposal.findMany({ orderBy: { createdAt: 'asc' } })).map((p) => p.status);

beforeEach(resetDb);

describe('creating a proposal', () => {
  it('stores the trip of a route with labels from the user or the category', async () => {
    const session = await newSession(buildApp({ clock: fakeClock() }));
    const mall = await findRef(session, 'mall');
    const direct = await session.post('/routes/preview', { origin: GPS, stops: [mall] });
    const { routeRef } = direct.body as { routeRef: string };
    const fuel = await session.post('/places/search', {
      category: 'fuel',
      alongRouteRef: routeRef,
    });
    const stop = (fuel.body as { candidates: { ref: string }[] }).candidates[0]?.ref ?? '';
    const start = await findRef(session, 'codfish');
    const route = await session.post('/routes/preview', {
      origin: { kind: 'place', ref: start },
      stops: [stop, mall],
    });
    const res = await session.post('/proposals', {
      routeRef: (route.body as { routeRef: string }).routeRef,
    });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      proposalId: expect.any(String) as string,
      planDigest: expect.stringMatching(/^[0-9a-f]{64}$/) as string,
      expiresAt: '2026-12-19T12:15:00.000Z',
    });
    const proposal = await ownerDb.proposal.findFirstOrThrow();
    expect(proposal).toMatchObject({ kind: 'new_trip', status: 'pending', baseRevision: null });
    expect(proposal.payload).toEqual({
      stops: [
        {
          kind: 'stop',
          category: 'fuel',
          providerPlaceId: 'ChIJfake_fuel1',
          userLabel: 'Gas station',
          dwellMin: null,
        },
        {
          kind: 'destination',
          category: null,
          providerPlaceId: 'ChIJfake_mall',
          userLabel: 'mall',
          dwellMin: null,
        },
      ],
      originLabel: 'codfish',
      deadlineLocal: null,
      timezone: 'America/St_Johns',
      source: 'manual',
    });
  });

  it('refuses a foreign, unknown or expired route', async () => {
    const clock = fakeClock();
    const app = buildApp({ clock });
    const [a, b] = [await newSession(app), await newSession(app)];
    const { routeRef } = await previewTo(a, 'mall');
    const place = await findRef(a, 'mall');
    expect(outcome(await b.post('/proposals', { routeRef }))).toBe('404 ref_not_found');
    for (const ref of ['rt_unknown', place]) {
      expect(outcome(await a.post('/proposals', { routeRef: ref }))).toBe('404 ref_not_found');
    }
    clock.advance(31 * MINUTE);
    expect(outcome(await a.post('/proposals', { routeRef }))).toBe('404 ref_not_found');
    expect(await ownerDb.proposal.count()).toBe(0);
  });

  it('leaves one pending proposal when several are created at once', async () => {
    const session = await newSession(buildApp());
    const { routeRef } = await previewTo(session, 'mall');
    const all = await Promise.all(
      Array.from({ length: 6 }, () => session.post('/proposals', { routeRef }).then((r) => r)),
    );
    expect(all.map((r) => r.status)).toEqual(Array(6).fill(201));
    expect((await statuses()).filter((s) => s === 'pending')).toHaveLength(1);
  });

  it('does not touch the proposals of other users', async () => {
    const app = buildApp();
    const [a, b] = [await newSession(app), await newSession(app)];
    const first = await proposeTo(a, 'mall');
    await proposeTo(b, 'mall');
    expect(outcome(await confirm(a, first))).toBe('201');
  });

  it('stores nothing and supersedes nothing when the turn ran out of time', async () => {
    const session = await newSession(buildApp());
    await proposeTo(session, 'mall');
    const refs = new RefStore();
    const service = new ProposalService({
      db: appDb,
      refs,
      clock: Date.now,
      timeZone: 'America/St_Johns',
    });
    const routeRef = refs.issueRoute(ROUTE, 's', TRIP);
    const userId = await userIdOf(session);
    const guard = {
      signal: new AbortController().signal,
      assertActive: () => {
        throw new Error('too late');
      },
    };
    await expect(
      service.createFromRoute({ userId, sessionId: 's', routeRef }, guard),
    ).rejects.toThrow('too late');
    expect(await statuses()).toEqual(['pending']);
  });

  it.each(['47.5605, -52.7535', 'https://evil.example/x', 'me@example.com'])(
    'never uses %s as a label',
    async (typed) => {
      const anything = { matches: () => true };
      const session = await newSession(buildApp({ maps: new FakeMapsAdapter(anything) }));
      const search = await session.post('/places/search', { query: typed });
      const ref = (search.body as { candidates: { ref: string }[] }).candidates[0]?.ref;
      const origin = { kind: 'place', ref };
      const route = await session.post('/routes/preview', { origin, stops: [ref] });
      const { routeRef } = route.body as { routeRef: string };
      expect((await session.post('/proposals', { routeRef })).status).toBe(201);
      const { payload } = await ownerDb.proposal.findFirstOrThrow();
      expect(payload).toMatchObject({
        originLabel: 'Start',
        stops: [{ userLabel: 'Destination' }],
      });
    },
  );
});

const ROUTE = {
  distanceMeters: 1000,
  durationSeconds: 300,
  legs: [{ distanceMeters: 1000, durationSeconds: 300 }],
  encodedPolyline: 'x',
  source: 'google_routes_traffic_aware' as const,
};
const TRIP = {
  originLabel: 'Current location',
  stops: [{ placeId: 'p1', category: null, label: 'mall' }],
  etaIso: '2026-12-19T12:05:00.000Z',
};

describe('the plan digest', () => {
  const digest = (
    route = {},
    trip = {},
    status: 'on_time' | 'late' | null = null,
    day = 'today',
    more: Partial<NonNullable<ProposalInput['aiPlan']>> = {},
  ) => {
    const refs = new RefStore();
    const routeRef = refs.issueRoute({ ...ROUTE, ...route }, 's', { ...TRIP, ...trip });
    const aiPlan = status && {
      arrivalIso: TRIP.etaIso,
      deadline: {
        localTime: '16:30',
        display: `4:30 PM ${day}`,
        status,
        instantMs: Date.parse('2026-12-19T20:00:00.000Z'),
      },
      visits: [{ minutes: 7, source: 'estimate' as const }],
      constraintSummary: [],
      warnings: [],
      ...more,
    };
    const input = { userId: 'u', sessionId: 's', routeRef, ...(aiPlan && { aiPlan }) };
    return buildProposal(refs, 'America/St_Johns', input).planDigest;
  };

  it('is the same for the same plan and changes with everything the user decides on', () => {
    expect(digest()).toBe(digest());
    const stop = (placeId: string) => ({ placeId, category: null, label: 'x' });
    const hours = (status: 'satisfied' | 'unknown') =>
      ({ kind: 'opening_hours', strength: 'always', label: 'Open', status }) as const;
    const all = [
      digest(),
      digest({ distanceMeters: 1001 }),
      digest({ durationSeconds: 301 }),
      digest({}, { etaIso: '2026-12-19T12:06:00.000Z' }),
      digest({}, { stops: [stop('p2')] }),
      digest({}, { stops: [stop('p1'), stop('p2')] }),
      digest({}, { stops: [stop('p2'), stop('p1')] }),
      digest({}, {}, 'on_time'),
      digest({}, {}, 'late'),
      digest({}, {}, 'on_time', 'tomorrow'),
      digest({}, { stops: [{ ...stop('p1'), category: 'fuel' }, stop('p2')] }),
      digest({}, { stops: [{ ...stop('p1'), category: 'coffee' }, stop('p2')] }),
      ...[
        { minutes: 30, source: 'estimate' as const },
        { minutes: 30, source: 'user' as const },
      ].map((visit) =>
        digest(
          {},
          { stops: [{ ...stop('p1'), category: 'fuel' }, stop('p2')] },
          'on_time',
          'today',
          {
            visits: [visit],
          },
        ),
      ),
      digest({}, {}, 'on_time', 'today', { warnings: ['Closed.'] }),
      // Differs from the fuel stop above in the mark alone.
      digest({}, { stops: [{ ...stop('p1'), category: 'fuel' }, stop('p2')] }, 'on_time', 'today', {
        notInRequest: [true, false],
      }),
      digest({}, {}, 'on_time', 'today', { constraintSummary: [hours('satisfied')] }),
      digest({}, {}, 'on_time', 'today', { constraintSummary: [hours('unknown')] }),
      digest({}, {}, 'on_time', 'today', {
        deadline: { localTime: '16:30', display: '4:30 PM today', status: 'on_time', instantMs: 1 },
      }),
    ];
    expect(new Set(all).size).toBe(all.length);
  });

  it('is computed from canonical JSON', () => {
    expect(digestOf({ a: 1, b: { c: 2, d: 3 } })).toBe(digestOf({ b: { d: 3, c: 2 }, a: 1 }));
    expect(digestOf([1, 2])).not.toBe(digestOf([2, 1]));
  });
});

describe('confirming', () => {
  it('saves the trip and consumes the proposal', async () => {
    const session = await newSession(buildApp({ clock: fakeClock() }));
    const res = await confirm(session, await proposeTo(session, 'iceberg', 'mall'));
    expect(res.status).toBe(201);
    const { tripId, ...rest } = ConfirmProposalResponse.parse(res.body);
    expect(rest).toEqual({ revision: 1, status: 'confirmed' });
    const trip = await ownerDb.trip.findUniqueOrThrow({
      where: { id: tripId },
      include: { stops: { orderBy: { seq: 'asc' } }, proposals: true },
    });
    expect(trip).toMatchObject({ originLabel: 'Current location', revision: 1 });
    expect(trip.stops.map((s) => [s.seq, s.kind, s.providerPlaceId])).toEqual([
      [0, 'stop', 'ChIJfake_fuel1'],
      [1, 'destination', 'ChIJfake_mall'],
    ]);
    expect(trip.proposals.map((p) => p.status)).toEqual(['consumed']);
  });

  it('refuses the older of two proposals and accepts the newer', async () => {
    const session = await newSession(buildApp());
    const older = await proposeTo(session, 'mall');
    const newer = await proposeTo(session, 'codfish');
    expect(outcome(await confirm(session, older))).toBe('409 proposal_superseded');
    expect(outcome(await confirm(session, newer))).toBe('201');
    expect(await ownerDb.trip.count()).toBe(1);
  });

  it('refuses another digest, saves nothing, and still accepts the right one', async () => {
    const session = await newSession(buildApp());
    const proposal = await proposeTo(session, 'mall');
    const wrong = { ...proposal, planDigest: 'a'.repeat(64) };
    const key = randomUUID();
    expect(outcome(await confirm(session, wrong, key))).toBe('409 plan_mismatch');
    expect(outcome(await confirm(session, wrong, key))).toBe('409 plan_mismatch'); // replayed
    expect(await ownerDb.trip.count()).toBe(0);
    expect(outcome(await confirm(session, proposal, key))).toBe('422 idempotency_key_reused');
    expect(await ownerDb.trip.count()).toBe(0);
    expect(outcome(await confirm(session, proposal))).toBe('201');
  });

  it('replays the same answer for the same key', async () => {
    const session = await newSession(buildApp());
    const proposal = await proposeTo(session, 'mall');
    const key = randomUUID();
    const first = await confirm(session, proposal, key);
    const second = await confirm(session, proposal, key.toUpperCase());
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(second.body).toEqual(first.body);
    expect(await ownerDb.trip.count()).toBe(1);
    expect(outcome(await confirm(session, proposal))).toBe('409 proposal_consumed'); // a new key
  });

  it('refuses a key that was used for another proposal or another digest', async () => {
    const session = await newSession(buildApp());
    const key = randomUUID();
    const first = await proposeTo(session, 'mall');
    expect(outcome(await confirm(session, first, key))).toBe('201');
    const second = await proposeTo(session, 'codfish');
    expect(outcome(await confirm(session, second, key))).toBe('422 idempotency_key_reused');
    const altered = { ...first, planDigest: 'b'.repeat(64) };
    expect(outcome(await confirm(session, altered, key))).toBe('422 idempotency_key_reused');
    expect(await ownerDb.trip.count()).toBe(1);
  });

  it('gives another session a 404, also for a key the owner used', async () => {
    const app = buildApp();
    const [owner, other] = [await newSession(app), await newSession(app)];
    const proposal = await proposeTo(owner, 'mall');
    const key = randomUUID();
    const foreign = await confirm(other, proposal, key);
    expect(outcome(foreign)).toBe('404 proposal_not_found');
    const unknown = await confirm(other, { ...proposal, proposalId: randomUUID() });
    expect(foreign.body).toEqual(unknown.body);
    expect(outcome(await confirm(owner, proposal, key))).toBe('201');
    expect(outcome(await confirm(other, proposal, key))).toBe('404 proposal_not_found');
  });

  it('refuses an expired proposal and marks it', async () => {
    const clock = fakeClock();
    const session = await newSession(buildApp({ clock }));
    const proposal = await proposeTo(session, 'mall');
    clock.advance(15 * MINUTE); // exactly at the limit counts as expired
    expect(outcome(await confirm(session, proposal))).toBe('409 proposal_expired');
    expect(await statuses()).toEqual(['expired']);
    expect(outcome(await confirm(session, proposal))).toBe('409 proposal_expired');
  });

  it('forgets a key after 24 hours', async () => {
    const clock = fakeClock();
    const session = await newSession(buildApp({ clock }));
    const proposal = await proposeTo(session, 'mall');
    const key = randomUUID();
    expect(outcome(await confirm(session, proposal, key))).toBe('201');
    clock.advance(24 * 60 * MINUTE);
    expect(outcome(await confirm(session, proposal, key))).toBe('409 proposal_consumed');
  });

  it('needs a UUID as Idempotency-Key and exactly a digest as body', async () => {
    const session = await newSession(buildApp());
    const { proposalId, planDigest } = await proposeTo(session, 'mall');
    const path = `/proposals/${proposalId}/confirm`;
    expect(outcome(await session.post(path, { planDigest }))).toBe('400 validation_error');
    const post = (body: object, key: string = randomUUID()) =>
      session.post(path, body).set('Idempotency-Key', key);
    expect(outcome(await post({ planDigest }, 'not-a-uuid'))).toBe('400 validation_error');
    for (const body of [{}, { planDigest: 'abc' }, { planDigest, extra: 1 }]) {
      expect(outcome(await post(body))).toBe('400 validation_error');
    }
    const malformed = await session
      .post('/proposals/nope/confirm', { planDigest })
      .set('Idempotency-Key', randomUUID());
    expect(outcome(malformed)).toBe('404 proposal_not_found');
    expect(await ownerDb.idempotencyKey.count()).toBe(0);
  });
});

describe('concurrent confirmations', () => {
  it('with different keys commit once', async () => {
    const session = await newSession(buildApp());
    const proposal = await proposeTo(session, 'mall');
    let both: Promise<{ status: number; body: unknown }[]> = Promise.resolve([]);
    await whileLocked(proposal.proposalId, async () => {
      both = Promise.all([confirm(session, proposal), confirm(session, proposal)]);
      await waiting(2); // both have passed every earlier step
    });
    expect((await both).map(outcome).sort()).toEqual(['201', '409 proposal_consumed']);
    expect(await ownerDb.trip.count()).toBe(1);
  });

  // The request came in time. The lock is what took too long.
  it.each(['confirm', 'reject'])(
    '[review 12] a plan that expires while it waits for the lock is over: %s',
    async (how) => {
      const clock = fakeClock();
      const session = await newSession(buildApp({ clock }));
      const proposal = await proposeTo(session, 'mall');
      let late: Promise<{ status: number; body: unknown }> | undefined;
      clock.advance(15 * MINUTE - 300);
      await whileLocked(proposal.proposalId, async () => {
        late =
          how === 'confirm'
            ? confirm(session, proposal).then((res) => res)
            : session.post(`/proposals/${proposal.proposalId}/reject`, {}).then((res) => res);
        await waiting(1);
        clock.advance(1_100);
      });
      expect(outcome((await late) ?? { status: 0, body: null })).toBe('409 proposal_expired');
      expect(await statuses()).toEqual(['expired']);
      expect(await ownerDb.trip.count()).toBe(0);
    },
  );

  it('[review 12] the stored answer stays valid after the plan has expired', async () => {
    const clock = fakeClock();
    const session = await newSession(buildApp({ clock }));
    const proposal = await proposeTo(session, 'mall');
    const key = randomUUID();
    const first = await confirm(session, proposal, key);
    expect(first.status).toBe(201);
    clock.advance(20 * MINUTE);
    const again = await confirm(session, proposal, key);
    expect([again.status, again.body]).toEqual([201, first.body]);
    expect(await ownerDb.trip.count()).toBe(1);
  });

  it('with the same key execute once, and the loser can retry', async () => {
    const session = await newSession(buildApp());
    const proposal = await proposeTo(session, 'mall');
    const key = randomUUID();
    let first: ReturnType<typeof confirm> | undefined;
    await whileLocked(proposal.proposalId, async () => {
      first = confirm(session, proposal, key);
      await waiting(1);
      const second = await confirm(session, proposal, key);
      expect(second.status).toBe(409);
      expect(second.body).toMatchObject({
        error: { code: 'idempotency_in_progress', retryable: true },
      });
    });
    const winner = await first;
    expect(winner?.status).toBe(201);
    const retry = await confirm(session, proposal, key);
    expect([retry.status, retry.body]).toEqual([201, winner?.body]);
    expect(await ownerDb.trip.count()).toBe(1);
  });

  it('a repeated answer has the same content, but not the same text', async () => {
    const session = await newSession(buildApp());
    const proposal = await proposeTo(session, 'mall');
    const key = randomUUID();
    const first = await confirm(session, proposal, key);
    const again = await confirm(session, proposal, key);
    expect([first.status, again.status]).toEqual([201, 201]);
    expect(await ownerDb.trip.count()).toBe(1);
    expect(again.body).toEqual(first.body);
    // PostgreSQL orders the keys of a JSONB value itself, so tests must not compare the text.
    expect(again.text).not.toBe(first.text);
    expect(Object.keys(again.body as object).sort()).toEqual(
      Object.keys(first.body as object).sort(),
    );
  });

  it('in an uncontrolled burst also commit once', async () => {
    const session = await newSession(buildApp());
    const proposal = await proposeTo(session, 'mall');
    const shared = randomUUID();
    const keys = [shared, shared, shared, randomUUID(), randomUUID()];
    const all = await Promise.all(keys.map((key) => confirm(session, proposal, key)));
    expect(await ownerDb.trip.count()).toBe(1);
    const created = all.filter((r) => r.status === 201).map((r): unknown => r.body);
    expect(created.length).toBeGreaterThan(0);
    // The content: an answer from the database has its keys in another order (see above).
    for (const body of created) expect(body).toEqual(created[0]);
    expect(all.filter((r) => ![201, 409].includes(r.status))).toEqual([]);
  });
});

describe('rejecting', () => {
  it('is idempotent and final', async () => {
    const session = await newSession(buildApp());
    const proposal = await proposeTo(session, 'mall');
    const path = `/proposals/${proposal.proposalId}/reject`;
    for (let i = 0; i < 2; i++) {
      const res = await session.post(path, {});
      expect([res.status, res.body]).toEqual([
        200,
        { proposalId: proposal.proposalId, status: 'rejected' },
      ]);
    }
    expect(outcome(await confirm(session, proposal))).toBe('409 proposal_rejected');
  });

  it('refuses a foreign, unknown, consumed or expired proposal', async () => {
    const clock = fakeClock();
    const app = buildApp({ clock });
    const [a, b] = [await newSession(app), await newSession(app)];
    const reject = (session: typeof a, id: string) => session.post(`/proposals/${id}/reject`, {});
    const proposal = await proposeTo(a, 'mall');
    for (const id of [proposal.proposalId, randomUUID(), 'nope']) {
      expect(outcome(await reject(b, id))).toBe('404 proposal_not_found');
    }
    await confirm(a, proposal);
    expect(outcome(await reject(a, proposal.proposalId))).toBe('409 proposal_consumed');
    const late = await proposeTo(a, 'mall');
    clock.advance(16 * MINUTE);
    expect(outcome(await reject(a, late.proposalId))).toBe('409 proposal_expired');
  });
});

describe('the AI path over HTTP', () => {
  it('plans, confirms the plan it showed, and saves the trip', async () => {
    const clock = fakeClock();
    const session = await newSession(
      buildApp({ clock, model: new FakeModelAdapter(fuelTrip('23:59')) }),
    );
    const turn = await session.post('/ai/plan-turn', {
      text: 'Take me to Puffin Plaza and get gas by 11:59 pm',
      origin: GPS,
    });
    const plan = expectKind(PlanTurnResponse.parse(turn.body), 'plan');
    expect(plan.expiresAt).toBe('2026-12-19T12:15:00.000Z');
    const { planDigest } = await ownerDb.proposal.findUniqueOrThrow({
      where: { id: plan.proposalId },
    });
    expect(plan.planDigest).toBe(planDigest);

    const res = await confirm(session, plan);
    expect(res.status).toBe(201);
    const { tripId } = ConfirmProposalResponse.parse(res.body);
    const trip = await ownerDb.trip.findUniqueOrThrow({
      where: { id: tripId },
      include: { stops: { orderBy: { seq: 'asc' } } },
    });
    expect(trip).toMatchObject({ deadlineLocal: '23:59', timezone: 'America/St_Johns' });
    expect(trip.stops).toMatchObject([
      { category: 'fuel', userLabel: 'Gas station', dwellMin: 7 },
      { category: null, userLabel: 'Puffin Plaza', dwellMin: null },
    ]);
  });

  /** A plan with one alternative: two gas stations are known to the fake provider. */
  async function planWithAlternative(clock = fakeClock()) {
    const model = new FakeModelAdapter(fuelTrip());
    const session = await newSession(buildApp({ clock, model }));
    const body = { text: 'Take me to Puffin Plaza and get gas', origin: GPS };
    const turn = await session.post('/ai/plan-turn', body);
    const plan = expectKind(PlanTurnResponse.parse(turn.body), 'plan');
    const [other] = plan.alternatives;
    if (!other) throw new Error('no alternative');
    return { session, plan, other, model, clock };
  }
  const rerank = (session: Awaited<ReturnType<typeof newSession>>, id: string, body: object) =>
    session.post(`/ai/solves/${id}/rerank`, body);

  it('can confirm an alternative, which supersedes the plan', async () => {
    const { session, plan, other } = await planWithAlternative();
    expect(await statuses()).toEqual(['pending', 'pending']);
    expect(outcome(await confirm(session, other))).toBe('201');
    expect(outcome(await confirm(session, plan))).toBe('409 proposal_superseded');
    expect((await statuses()).sort()).toEqual(['consumed', 'superseded']);
  });

  it('[F09] refuses the digest of a sibling on the same route with swapped roles', async () => {
    const [mall] = FAKE_PLACES.filter(({ placeId }) => placeId === 'ChIJfake_mall');
    if (!mall) throw new Error('no mall');
    const both = (id: string, share: number) => ({
      ...mall,
      placeId: `ChIJfake_${id}`,
      name: id,
      primaryType: 'gas_station',
      types: ['gas_station', 'coffee_shop'],
      location: {
        lat: GPS.lat + (mall.location.lat - GPS.lat) * share,
        lng: GPS.lng + (mall.location.lng - GPS.lng) * share,
      },
    });
    const maps = new FakeMapsAdapter({ places: [mall, both('a', 0.3), both('b', 0.7)] });
    const model = new FakeModelAdapter([
      { tools: [intent(['fuel', 'coffee']), SEARCH] },
      { tools: [SOLVE] },
    ]);
    const session = await newSession(buildApp({ clock: fakeClock(), maps, model }));
    const turn = await session.post('/ai/plan-turn', {
      text: 'Take me to Puffin Plaza, with gas and coffee on the way',
      origin: GPS,
    });
    const plan = expectKind(PlanTurnResponse.parse(turn.body), 'plan');
    const [twin] = plan.alternatives;
    if (!twin) throw new Error('no alternative');
    expect(twin.stops.map(({ name }) => name)).toEqual(plan.stops.map(({ name }) => name));
    expect(twin.stops[0]?.category).not.toBe(plan.stops[0]?.category);
    expect(twin.timing).toEqual(plan.timing);

    const crossed = { ...plan, planDigest: twin.planDigest };
    expect(outcome(await confirm(session, crossed))).toBe('409 plan_mismatch');
    expect(await ownerDb.trip.count()).toBe(0);
    expect(outcome(await confirm(session, plan))).toBe('201');
  });

  it('saves one trip when two plans of an answer are confirmed at once', async () => {
    for (let round = 0; round < 5; round++) {
      await resetDb();
      const { session, plan, other } = await planWithAlternative();
      const both = await Promise.all([confirm(session, plan), confirm(session, other)]);
      expect(both.map(outcome).sort()).toEqual(['201', '409 proposal_superseded']);
      expect(await ownerDb.trip.count()).toBe(1);
    }
  });

  it('replaces the proposals when the plans are ranked again, without a model call', async () => {
    const { session, plan, model } = await planWithAlternative();
    const asked = model.requests.length;
    const res = await rerank(session, plan.solveId, { objective: 'shortest_distance' });
    expect(res.status).toBe(200);
    const ranked = expectKind(PlanTurnResponse.parse(res.body), 'plan');
    expect(ranked.objective).toBe('shortest_distance');
    expect(ranked.trace).toMatchObject({ modelCalls: 0, estimatedCostUsd: 0 });
    expect(model.requests).toHaveLength(asked);
    expect(outcome(await confirm(session, plan))).toBe('409 proposal_superseded');
    expect(outcome(await confirm(session, ranked))).toBe('201');
  });

  it('keeps a stop that was not in the request marked, from the plan to the stored proposal', async () => {
    const note = 'You did not mention a gas station. Check this stop before you confirm.';
    const session = await newSession(
      buildApp({ clock: fakeClock(), model: new FakeModelAdapter(fuelTrip()) }),
    );
    const body = { text: 'Take me to Puffin Plaza', origin: GPS };
    const plan = expectKind(
      PlanTurnResponse.parse((await session.post('/ai/plan-turn', body)).body),
      'plan',
    );
    const again = await rerank(session, plan.solveId, { objective: 'shortest_distance' });
    const ranked = expectKind(PlanTurnResponse.parse(again.body), 'plan');
    for (const shown of [plan, ...plan.alternatives, ranked, ...ranked.alternatives]) {
      expect(shown.stops.map((stop) => stop.notInRequest)).toEqual([true, undefined]);
      expect(shown.warnings).toContain(note);
      const stored = await ownerDb.proposal.findUniqueOrThrow({ where: { id: shown.proposalId } });
      const payload = stored.payload as { checkBeforeConfirm: string[]; stops: object[] };
      expect(payload.stops[0]).toMatchObject({ notInRequest: true });
      expect(payload.checkBeforeConfirm).toEqual([note]);
      expect(shown.checkBeforeConfirm).toEqual(payload.checkBeforeConfirm);
    }
    expect(outcome(await confirm(session, ranked))).toBe('201');
  });

  it('refuses to rank the plans of another session, or with anything but an objective', async () => {
    const { session, plan } = await planWithAlternative();
    const stranger = await newSession(buildApp());
    const body = { objective: 'fastest' };
    expect(outcome(await rerank(stranger, plan.solveId, body))).toBe('404 solve_not_found');
    for (const bad of [{}, { objective: 'cheapest' }, { ...body, text: 'x' }]) {
      expect((await rerank(session, plan.solveId, bad)).status).toBe(400);
    }
    expect(await statuses()).toEqual(['pending', 'pending']);
  });

  it('ranks at most 10 times a minute', async () => {
    const { session, plan } = await planWithAlternative();
    for (let i = 0; i < 10; i++) {
      expect((await rerank(session, plan.solveId, { objective: 'fastest' })).status).toBe(200);
    }
    expect((await rerank(session, plan.solveId, { objective: 'fastest' })).status).toBe(429);
  });

  it('confirms an option of a trip that does not fit', async () => {
    const script = [
      {
        tools: [
          intent(['fuel'], null, undefined, { arrival_within: { amount: 5, unit: 'minutes' } }),
          SEARCH,
        ],
      },
      { tools: [SOLVE] },
    ];
    const session = await newSession(buildApp({ model: new FakeModelAdapter(script) }));
    const body = { text: 'Get gas and be at Puffin Plaza in 5 minutes', origin: GPS };
    const turn = await session.post('/ai/plan-turn', body);
    const none = expectKind(PlanTurnResponse.parse(turn.body), 'no_feasible_plan');
    const [option] = none.options;
    if (!option) throw new Error('no option');
    const res = await confirm(session, option);
    expect(outcome(res)).toBe('201');
    const { tripId } = ConfirmProposalResponse.parse(res.body);
    const trip = await ownerDb.trip.findUniqueOrThrow({ where: { id: tripId } });
    expect(trip.deadlineLocal).toBe(option.deadline?.localTime);
  });

  it('replaces an AI-free proposal, and the other way round', async () => {
    const session = await newSession(buildApp({ model: new FakeModelAdapter(fuelTrip()) }));
    const manual = await proposeTo(session, 'mall');
    const body = { text: 'Take me to Puffin Plaza and get gas by 11:59 pm', origin: GPS };
    const turn = await session.post('/ai/plan-turn', body);
    const plan = expectKind(PlanTurnResponse.parse(turn.body), 'plan');
    expect(outcome(await confirm(session, manual))).toBe('409 proposal_superseded');
    await proposeTo(session, 'mall');
    expect(outcome(await confirm(session, plan))).toBe('409 proposal_superseded');
  });

  it('is not needed: a trip can be saved with AI disabled', async () => {
    const session = await newSession(buildApp({ config: testConfig({ AI_ENABLED: 'false' }) }));
    expect(await saveTrip(session, 'mall')).toBeTruthy();
  });
});
