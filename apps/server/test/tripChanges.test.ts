// One more stop for a trip under way: what the model says, what the server makes of it, and what
// happens to the trip when the user confirms.
import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import { beforeEach, describe, expect, it } from 'vitest';
import { TripChangeResponse, formatClock, type Category } from '@wayfinder/shared';
import { FakeModelAdapter, type FakeStep } from '../src/ai/model/fake.js';
import type { ModelAdapter } from '../src/ai/model/types.js';
import { createApp, type AppDeps } from '../src/app.js';
import { createLogger } from '../src/logger.js';
import { ProviderUnavailable } from '../src/maps/errors.js';
import { FAKE_PLACES, FakeMapsAdapter } from '../src/maps/fake.js';
import { clockMinutes } from '../src/maps/hours.js';
import type { Place } from '../src/maps/types.js';
import { LiveTripStore } from '../src/refs/liveTripStore.js';
import { PlaceNameCache } from '../src/refs/placeNameCache.js';
import { CHANGE_LIMIT_MS } from '../src/services/tripChanges.js';
import {
  GPS,
  buildApp,
  coordinatesIn,
  fakeClock,
  memoryStream,
  newSession,
  ownerDb,
  resetDb,
  testConfig,
} from './helpers.js';
import {
  Driver,
  FUEL,
  START,
  between,
  leaveRoute,
  placeAt,
  routeCalls,
} from './navigationHelpers.js';
import { hold, waiting, whileLocked } from './storeHelpers.js';
import { confirm as confirmPlan, outcome, saveTrip } from './tripHelpers.js';

const MINUTE = 60_000;
const SENTENCE =
  'After the gas station, also stop at a pharmacy, but I still have to make my deadline.';
const PHARMACY = 'ChIJfake_pharmacy1';
/** Every place there is to leak. */
const PLACES = [FAKE_PLACES, GPS];

beforeEach(resetDb);

const record = (input: unknown): FakeStep => ({ tools: [{ name: 'record_change', input }] });
const says = (category: string, placement = 'next', anchor: string | null = null) =>
  record({ category, placement, anchor_category: anchor });
const AFTER_FUEL = says('pharmacy', 'after', 'fuel');

const base = FAKE_PLACES.find(({ placeId }) => placeId === PHARMACY) as Place;
const pharmacy = (id: string, lat: number, lng: number, extra: Partial<Place> = {}): Place => ({
  ...base,
  placeId: `ChIJfake_${id}`,
  name: `Pharmacy ${id}`,
  location: { lat, lng },
  ...extra,
});

/** Over the gas station (and more stops) to the mall, with a deadline so many minutes from now. */
async function underWay(
  opts: {
    script?: FakeStep[];
    model?: ModelAdapter;
    deadlineMin?: number | null;
    places?: readonly Place[];
    stops?: [query: string, category: Category][];
    config?: Record<string, string>;
    logger?: Logger;
    limitMs?: number;
    startIso?: string;
  } = {},
) {
  const [clock, maps] = [fakeClock(opts.startIso), new FakeMapsAdapter({ places: opts.places })];
  const model = opts.model ?? new FakeModelAdapter(opts.script ?? []);
  const config = testConfig({
    SEARCH_RATE_LIMIT_PER_MIN: '1000',
    ACTION_RATE_LIMIT_PER_MIN: '1000',
    LOCATION_RATE_LIMIT_PER_MIN: '1000',
    ...opts.config,
  });
  const live = new LiveTripStore({ clock });
  const names = new PlaceNameCache({ clock });
  const build = (deps: AppDeps) => createApp({ ...deps, names, changeLimitMs: opts.limitMs });
  const app = buildApp({ clock, maps, model, config, live, logger: opts.logger, build });
  const session = await newSession(app);
  const stops = opts.stops ?? [['iceberg', 'fuel']];
  const id = await saveTrip(session, ...stops.map(([query]) => query), 'mall');
  const { deadlineMin = 60 } = opts;
  if (deadlineMin !== null) {
    const deadlineAt = new Date(clock() + deadlineMin * MINUTE);
    await ownerDb.trip.update({ where: { id }, data: { deadlineAt, deadlineLocal: '09:30' } });
  }
  for (const [seq, [, category]] of stops.entries()) {
    await ownerDb.stop.updateMany({ where: { tripId: id, seq }, data: { category } });
  }
  const driver = new Driver(session, id, clock);
  expect((await driver.start()).status).toBe(200);
  await driver.view();
  maps.calls.length = 0;
  const ask = (body: object, by = session) =>
    by.post(`/trips/${id}/changes`, body).then((res) => res);
  const propose = async (body: object) => {
    const res = await ask(body);
    const read = TripChangeResponse.safeParse(res.body);
    if (res.status !== 200 || !read.success) {
      throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
    }
    return read.data;
  };
  const proposed = async (body: object) => {
    const answer = await propose(body);
    if (answer.kind !== 'proposal') throw new Error(JSON.stringify(answer));
    return answer;
  };
  type Ref = { proposalId: string; planDigest: string };
  const confirm = ({ proposalId, planDigest }: Ref, key: string = randomUUID(), by = session) =>
    by
      .post(`/trips/${id}/changes/${proposalId}/confirm`, { planDigest })
      .set('Idempotency-Key', key)
      .then((res) => res);
  const saved = async () =>
    ownerDb.trip.findUniqueOrThrow({
      where: { id },
      include: { stops: { orderBy: { seq: 'asc' } } },
    });
  const order = async () => (await saved()).stops.map(({ providerPlaceId: p }) => p.slice(9));
  return {
    app,
    live,
    names,
    clock,
    maps,
    model,
    session,
    sessionId: async () => (await ownerDb.session.findFirstOrThrow()).id,
    driver,
    id,
    ask,
    propose,
    proposed,
    confirm,
    saved,
    order,
  };
}

const TAP = { category: 'pharmacy', position: 'last' };
const clockOf = (iso: string) => formatClock(iso, 'America/St_Johns');

describe('the sentence of the feature', () => {
  it('proposes the stop with its figures, and changes nothing yet', async () => {
    const trip = await underWay({ script: [AFTER_FUEL] });
    const before = await trip.saved();
    const view = await trip.driver.view();
    trip.maps.calls.length = 0;
    const { proposal, change } = await trip.proposed({ text: SENTENCE });

    expect(change).toMatchObject({
      category: 'pharmacy',
      name: 'Barnacle Pharmacy',
      seq: 1,
      after: 'iceberg',
      before: 'mall',
      stopMinutes: 10,
      hours: 'not_verified',
      conflict: null,
      arrivalBeforeIso: view.eta?.arrivalIso,
      deadline: { status: 'on_time' },
    });
    const [now, later] = [change.arrivalBeforeIso, change.arrivalAfterIso].map(Date.parse);
    expect(((later ?? 0) - (now ?? 0)) / MINUTE).toBe(change.extraMinutes);
    expect(change.extraMinutes).toBeGreaterThanOrEqual(10);
    expect(change.notes.join(' ')).toContain('accessibility');

    // One search along the route and one route, over every stop that is still ahead.
    expect(trip.maps.calls.map(({ method }) => method)).toEqual(['searchText', 'computeRoute']);
    expect(routeCalls(trip.maps)[0]).toMatchObject({
      intermediates: [{ placeId: 'ChIJfake_fuel1' }, { placeId: PHARMACY }],
      destination: { placeId: 'ChIJfake_mall' },
    });

    expect(await trip.saved()).toEqual(before);
    const row = await ownerDb.proposal.findUniqueOrThrow({ where: { id: proposal.proposalId } });
    expect(row).toMatchObject({
      kind: 'change',
      status: 'pending',
      tripId: trip.id,
      baseRevision: before.revision,
    });
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBe(15 * MINUTE);
    expect(Object.keys(row.payload as object).sort()).toEqual([
      'category',
      'change',
      'dwellMin',
      'nextStopSeq',
      'providerPlaceId',
      'seq',
    ]);
  });

  it('adds it when confirmed: the order, both revisions, the route and the arrival', async () => {
    const trip = await underWay({ script: [AFTER_FUEL] });
    const before = await trip.saved();
    const { proposal, change } = await trip.proposed({ text: SENTENCE });
    const res = await trip.confirm(proposal);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ tripId: trip.id, status: 'active', revision: before.revision + 1 });

    expect(await trip.order()).toEqual(['fuel1', 'pharmacy1', 'mall']);
    const after = await trip.saved();
    expect(after).toMatchObject({
      revision: before.revision + 1,
      routeRevision: before.routeRevision + 1,
      nextStopSeq: 0,
      deadlineAt: before.deadlineAt,
    });
    expect(after.stops.map(({ seq }) => seq)).toEqual([0, 1, 2]);
    expect(after.stops[1]).toMatchObject({
      category: 'pharmacy',
      userLabel: 'Pharmacy',
      dwellMin: 10,
    });

    const view = await trip.driver.view();
    expect(view).toMatchObject({ stopCount: 3, stopsLeft: 3, nextStop: { label: 'iceberg' } });
    expect(view.route?.stops.map(({ seq }) => seq)).toEqual([0, 1, 2]);
    expect(view.eta?.arrivalIso).toBe(change.arrivalAfterIso);

    // The trip goes on over the new stop.
    expect((await trip.driver.drive(FUEL)).arrived).toBe(true);
    const next = trip.driver.read(await trip.driver.next(0));
    expect(next.nextStop).toMatchObject({
      seq: 1,
      category: 'pharmacy',
      name: 'Barnacle Pharmacy',
    });
    expect((await trip.driver.drive(placeAt('pharmacy1'))).arrived).toBe(true);
  });
});

describe('the hours that were not checked again', () => {
  const hoursIn = (notes: readonly string[]) =>
    notes.filter((note) => note.startsWith('The opening hours of'));

  it('are those of the other stops and the destination, or of the destination alone', async () => {
    const trip = await underWay();
    expect(hoursIn((await trip.proposed(TAP)).change.notes)).toEqual([
      'The opening hours of your other stops and the destination were not checked again.',
    ]);
    // The only other stop is done.
    await trip.driver.drive(FUEL);
    await trip.driver.next(0);
    expect(hoursIn((await trip.proposed(TAP)).change.notes)).toEqual([
      'The opening hours of the destination were not checked again.',
    ]);
  });
});

describe('where the stop goes', () => {
  const COFFEE_AND_FUEL: [string, Category][] = [
    ['kittiwake', 'coffee'],
    ['iceberg', 'fuel'],
  ];
  it.each([
    ['before', 'Add a pharmacy before the gas station', says('pharmacy', 'before', 'fuel'), 1],
    ['next', 'Stop at a pharmacy', says('pharmacy', 'next'), 0],
    ['last', 'Add a pharmacy as the last stop', says('pharmacy', 'last'), 2],
  ])('%s', async (_, text, step, at) => {
    const trip = await underWay({ script: [step], stops: COFFEE_AND_FUEL });
    const { proposal, change } = await trip.proposed({ text });
    expect(change.after).toBe(['kittiwake', 'iceberg'][at - 1] ?? null);
    expect(change.before).toBe(['kittiwake', 'iceberg', 'mall'][at]);
    expect((await trip.confirm(proposal)).status).toBe(200);
    const expected = ['coffee1', 'fuel1', 'mall'];
    expected.splice(at, 0, 'pharmacy1');
    expect(await trip.order()).toEqual(expected);
  });

  it('works by tap without the assistant, also when it is turned off', async () => {
    const trip = await underWay({ config: { AI_ENABLED: 'false' } });
    const { proposal } = await trip.proposed({ category: 'pharmacy', position: 'next' });
    expect((await trip.confirm(proposal)).status).toBe(200);
    expect(await trip.order()).toEqual(['pharmacy1', 'fuel1', 'mall']);
    expect((trip.model as FakeModelAdapter).requests).toHaveLength(0);
    expect(await trip.propose({ text: SENTENCE })).toMatchObject({
      kind: 'fallback',
      reason: 'ai_disabled',
    });
  });

  it('counts only the stops ahead, and starts from where the user is', async () => {
    const trip = await underWay({ script: [], stops: COFFEE_AND_FUEL });
    await trip.driver.drive(placeAt('coffee1'));
    await trip.driver.next(0);
    const here = between(placeAt('coffee1'), FUEL, 0.5);
    await trip.driver.drive(here);
    trip.maps.calls.length = 0;
    const { proposal } = await trip.proposed({ category: 'pharmacy', position: 'next' });
    const [call] = routeCalls(trip.maps);
    expect(call?.origin).toMatchObject({ location: here, heading: expect.any(Number) as number });
    expect(call?.intermediates).toEqual([{ placeId: PHARMACY }, { placeId: 'ChIJfake_fuel1' }]);
    await trip.confirm(proposal);
    expect(await trip.order()).toEqual(['coffee1', 'pharmacy1', 'fuel1', 'mall']);
    // Two are ahead now: one more fits, and then no other.
    const second = await trip.proposed({ category: 'fuel', position: 'last' });
    await trip.confirm(second.proposal);
    expect(await trip.order()).toEqual(['coffee1', 'pharmacy1', 'fuel1', 'fuel2', 'mall']);
    expect(await trip.propose(TAP)).toMatchObject({ kind: 'cannot_change' });
  });

  it('takes no fourth stop ahead, and asks nobody about it', async () => {
    const trip = await underWay({
      stops: [
        ['kittiwake', 'coffee'],
        ['iceberg', 'fuel'],
        ['foghorn', 'fuel'],
      ],
    });
    const answer = await trip.propose(TAP);
    expect(answer).toMatchObject({ kind: 'cannot_change' });
    expect(JSON.stringify(answer)).toContain('3 stops are still ahead');
    expect(trip.maps.calls).toHaveLength(0);
  });
});

describe('the deadline and the places', () => {
  const FAR = pharmacy('far', 47.55, -52.79);
  const FARTHER = pharmacy('farther', 47.54, -52.81);

  it('offers the least late place when none keeps the deadline, with the numbers', async () => {
    const places = [FARTHER, FAR, ...FAKE_PLACES];
    const trip = await underWay({ script: [AFTER_FUEL], deadlineMin: 15, places });
    const { proposal, change } = await trip.proposed({ text: SENTENCE });
    expect(routeCalls(trip.maps)).toHaveLength(3);
    expect(change.name).toBe('Barnacle Pharmacy');
    expect(change.deadline?.status).toBe('late');
    const late = -(change.deadline?.marginMinutes ?? 0);
    expect(late).toBeGreaterThan(0);
    expect(change.conflict).toContain(
      'None of the 3 places that were compared keeps your deadline',
    );
    expect(change.conflict).toContain(`${late} min after the deadline`);
    expect((await trip.confirm(proposal)).status).toBe(200); // the user may still want it
  });

  it('takes the earliest arrival among at most three places', async () => {
    const more = [FAR, FARTHER, pharmacy('a', 47.5, -52.9), pharmacy('b', 47.5, -52.95)];
    const trip = await underWay({ places: [...more, ...FAKE_PLACES] });
    expect((await trip.proposed(TAP)).change.name).toBe('Barnacle Pharmacy');
    expect(routeCalls(trip.maps)).toHaveLength(3);
  });

  it('leaves out a place that is closed then, and one that is on the trip already', async () => {
    const today = clockMinutes(2026, 12, 19, 0, 0);
    const hours = (from: number, to: number) => ({
      openingHours: {
        kind: 'dated' as const,
        periods: [{ open: today + from * 60, close: today + to * 60, truncated: false }],
      },
    });
    // It is 8:30 in the morning.
    const closed = pharmacy('closed', 47.562, -52.7505, hours(12, 20));
    const open = pharmacy('open', 47.555, -52.77, hours(8, 20));
    const others = FAKE_PLACES.filter(({ placeId }) => placeId !== PHARMACY);
    const trip = await underWay({ places: [closed, open, ...others] });
    const { proposal, change } = await trip.proposed(TAP);
    expect(change).toMatchObject({ name: 'Pharmacy open', hours: 'open_for_visit' });
    await trip.confirm(proposal);
    expect(await trip.propose(TAP)).toMatchObject({ kind: 'cannot_change' });
  });

  it('names the day of an arrival after midnight, also in the sentences', async () => {
    // Saturday, 11:50 PM in St. John's.
    const trip = await underWay({ startIso: '2026-12-20T03:20:00.000Z', deadlineMin: 11 });
    const { proposal, change } = await trip.proposed(TAP);
    expect(change.asOfIso).toBe('2026-12-20T03:20:00.000Z');
    expect(change.conflict).toMatch(/You would arrive at Sun 12:\d\d AM NT, \d+ min after/);
    // [review 13] The card can stay open past midnight, and then "tomorrow" is another day.
    expect(change.deadline?.display).toBe('Sun 12:01 AM NT');
    expect(change.conflict).toContain('your deadline of Sun 12:01 AM NT.');
    expect(JSON.stringify(change)).not.toContain('tomorrow');

    trip.maps.routeSlowdown = () => 4;
    const answer = (await trip.confirm(proposal)).body as { changed: string };
    expect(answer.changed).toMatch(
      /the arrival was Sun 12:\d\d AM NT\. Now it is Sun 12:\d\d AM NT\.$/,
    );
  });

  it('has no deadline to show for a trip without one', async () => {
    const trip = await underWay({ deadlineMin: null });
    const { change } = await trip.proposed(TAP);
    expect(change).toMatchObject({ deadline: null, conflict: null });
  });
});

describe('what the model says', () => {
  const cannot = async (text: string, ...script: FakeStep[]) => {
    const trip = await underWay({ script });
    const answer = await trip.propose({ text });
    expect(await ownerDb.proposal.count({ where: { kind: 'change' } })).toBe(0);
    return { trip, answer, model: trip.model as FakeModelAdapter };
  };

  it('says so when no such stop is ahead', async () => {
    const { answer, trip } = await cannot(
      'Add a pharmacy after the coffee',
      says('pharmacy', 'after', 'coffee'),
    );
    expect(answer).toMatchObject({ kind: 'cannot_change' });
    expect(JSON.stringify(answer)).toContain('still ahead');
    expect(trip.maps.calls).toHaveLength(0);
  });

  it('refuses an invented place, and takes the corrected call', async () => {
    const trip = await underWay({
      script: [
        record({ category: 'pharmacy', placement: 'after', anchor_category: 'fuel', place: 'Zed' }),
        AFTER_FUEL,
      ],
    });
    const { change } = await trip.proposed({ text: SENTENCE });
    expect(change.name).toBe('Barnacle Pharmacy');
    const { requests } = trip.model as FakeModelAdapter;
    expect(requests).toHaveLength(2);
    expect(JSON.stringify(requests[1]?.messages)).toContain('\\"ok\\":false');
  });

  it('corrects once and no more', async () => {
    const invented = record({ category: 'pharmacy', placement: 'next', place_id: 'ChIJ123' });
    const { answer, model, trip } = await cannot(SENTENCE, invented, invented, AFTER_FUEL);
    expect(answer).toMatchObject({ kind: 'fallback', reason: 'ai_invalid_output' });
    expect(model.requests).toHaveLength(2);
    expect(trip.maps.calls).toHaveLength(0);
  });

  it.each([
    ['a kind the user did not write', 'Add a nice stop', says('coffee')],
    ['an anchor the user did not write', 'Add a pharmacy', says('pharmacy', 'after', 'fuel')],
    ['the wrong way round', SENTENCE, says('fuel', 'before', 'pharmacy')],
    ['the other side of the anchor', SENTENCE, says('pharmacy', 'before', 'fuel')],
    ['an anchor for next', SENTENCE, says('pharmacy', 'next', 'fuel')],
  ])('does not accept %s', async (_, text, step) => {
    const { answer } = await cannot(text, step, step);
    expect(answer).toMatchObject({ kind: 'fallback', reason: 'ai_invalid_output' });
  });

  it.each([
    ['Change the destination to the airport', { text: 'unsupported' }],
    ['Add a pharmacy and a coffee', { tools: [says('pharmacy'), says('coffee')].flatMap(toolsOf) }],
    // The model leaves something out: the server notices.
    ['Add a pharmacy and a coffee', says('pharmacy')],
    ['Add a pharmacy and remove the gas station', says('pharmacy')],
    ['Add two pharmacy stops', says('pharmacy')],
  ] as [string, FakeStep][])('"%s": only one stop can be added', async (text, step) => {
    const { answer } = await cannot(text, step, step);
    expect(answer).toMatchObject({ kind: 'cannot_change' });
    expect(JSON.stringify(answer)).toContain('Only one stop can be added');
  });

  it('[second review, L4] says that a stop cannot be removed', async () => {
    const { answer, trip } = await cannot('Remove the gas station', { text: 'unsupported' });
    expect(answer).toEqual({
      kind: 'cannot_change',
      message:
        'A stop cannot be removed from a trip under way. To leave it out, cancel this trip and plan a new one.',
    });
    expect(await trip.order()).toEqual(['fuel1', 'mall']);
  });

  describe('a name for the new stop', () => {
    const TIMS = 'Add Tim Hortons after the gas station';
    const cafe = (id: string, name: string, lat: number, lng: number): Place => ({
      ...pharmacy(id, lat, lng, { primaryType: 'coffee_shop', types: ['coffee_shop'] }),
      name,
      openNow: true,
    });
    const HORTONS = cafe('tims', 'Tim Hortons', 47.563, -52.7495);
    // On the way, and so always the quicker one.
    const NEAREST = cafe('nearest', 'Kittiwake Coffee', 47.5645, -52.7465);
    const named = (place_query: string | null, category = 'coffee') =>
      record({ category, place_query, placement: 'after', anchor_category: 'fuel' });
    const start = (script: FakeStep[], more: Place[] = [NEAREST, HORTONS]) =>
      underWay({ script, places: [...FAKE_PLACES, ...more] });

    it('goes to that place and to no quicker one', async () => {
      const trip = await start([named('Tim Hortons')]);
      const { change, proposal } = await trip.proposed({ text: TIMS });
      expect(change).toMatchObject({ category: 'coffee', name: 'Tim Hortons', seq: 1 });
      expect(trip.maps.calls).toContainEqual(
        expect.objectContaining({
          args: expect.objectContaining({ query: 'Tim Hortons' }) as unknown,
        }),
      );
      expect((await trip.confirm(proposal)).status).toBe(200);
      expect(await trip.order()).toEqual(['fuel1', 'tims', 'mall']);
      const kept = await ownerDb.proposal.findFirstOrThrow({ where: { kind: 'change' } });
      expect(JSON.stringify(kept)).not.toContain('Hortons');
    });

    it('is never replaced, and the answer names it', async () => {
      const trip = await start([named('Tim Hortons')], [NEAREST]);
      expect(await trip.propose({ text: TIMS })).toEqual({
        kind: 'cannot_change',
        message:
          'I could not verify "Tim Hortons" along your route (Coffee). Check its name or road, or ask for this kind of stop without a name.',
      });
    });

    it('must be the words of the user, and must not be left out', async () => {
      for (const wrong of [named(null), named('Tims'), named('the gas station'), named('after')]) {
        const trip = await start([wrong, named('Tim Hortons')]);
        expect((await trip.proposed({ text: TIMS })).change.name).toBe('Tim Hortons');
        const failed = await start([wrong, wrong]);
        expect(await failed.propose({ text: TIMS })).toMatchObject({ kind: 'fallback' });
        expect(failed.maps.calls).toHaveLength(0);
      }
    });

    it('may stand beside its kind, and hold the word for another one', async () => {
      const lunch = cafe('lunch', 'Lunch Box', 47.563, -52.7495);
      const trip = await start([named('Lunch Box')], [NEAREST, lunch]);
      const text = 'Add coffee at Lunch Box after the gas station';
      expect((await trip.proposed({ text })).change.name).toBe('Lunch Box');
    });

    it('is no link, which the answer would repeat', async () => {
      const link = named('evil.example/Tims');
      const trip = await start([link, link], [NEAREST]);
      const text = 'Add coffee at evil.example/Tims after the gas station';
      const answer = await trip.propose({ text });
      expect(answer).toMatchObject({ kind: 'fallback' });
      expect(trip.maps.calls).toHaveLength(0);
    });

    it('is on the side of the other stop where the user put it', async () => {
      const before = record({
        ...{ category: 'coffee', place_query: 'Tim Hortons' },
        ...{ placement: 'before', anchor_category: 'fuel' },
      });
      const trip = await start([before, before]);
      expect(await trip.propose({ text: TIMS })).toMatchObject({ kind: 'fallback' });
    });
  });

  it('gets the text without links, emails and coordinates, and nobody keeps it', async () => {
    const { stream, output } = memoryStream();
    const trip = await underWay({
      script: [AFTER_FUEL],
      logger: createLogger('trace', stream),
    });
    const text = `${SENTENCE} zanzibar me@mail.com https://x.com/a 47.561234, -52.712345`;
    await trip.proposed({ text });
    const sent = JSON.stringify((trip.model as FakeModelAdapter).requests);
    expect(sent).toContain('zanzibar');
    expect(sent).not.toMatch(/mail\.com|x\.com/);
    const typed = [...PLACES, { lat: 47.561234, lng: -52.712345 }];
    expect(coordinatesIn(sent, typed)).toEqual([]);
    const rows = JSON.stringify([
      await ownerDb.proposal.findMany(),
      await ownerDb.idempotencyKey.findMany(),
      await trip.saved(),
    ]);
    expect(rows).not.toMatch(/zanzibar|Barnacle/);
    expect(coordinatesIn(rows, typed)).toEqual([]);
    expect(output()).toContain('trip change read');
    expect(output()).not.toMatch(/zanzibar|Barnacle|make my deadline/);
    expect(coordinatesIn(output(), typed)).toEqual([]);
  });

  it('says that a time in the sentence is not used', async () => {
    const trip = await underWay({ script: [says('pharmacy')] });
    const { change } = await trip.proposed({ text: 'Stop at a pharmacy for 45 minutes' });
    expect(change.notes.join(' ')).toContain('Times in your sentence were not used');
    expect(change.stopMinutes).toBe(10);
  });

  it('falls back when the model fails', async () => {
    const { answer } = await cannot(SENTENCE, { errorStatus: 503 });
    expect(answer).toMatchObject({ kind: 'fallback', reason: 'ai_unavailable' });
  });

  it('falls back when the time is up, also when the model ignores the cancellation', async () => {
    expect(CHANGE_LIMIT_MS).toBe(10_000);
    const step = { ...AFTER_FUEL, delayMs: 1_500, ignoreAbort: true };
    const trip = await underWay({ script: [step], limitMs: 300 });
    const started = performance.now();
    const answer = await trip.propose({ text: SENTENCE });
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(answer).toMatchObject({ kind: 'fallback', reason: 'ai_timeout' });
    expect(trip.maps.calls).toHaveLength(0);
  });
});
const toolsOf = ({ tools }: FakeStep) => (Array.isArray(tools) ? tools : []);

describe('confirming', () => {
  it('adds the stop once, however often it is confirmed', async () => {
    const trip = await underWay();
    const { proposal } = await trip.proposed(TAP);
    const key = randomUUID();
    const first = await trip.confirm(proposal, key);
    trip.maps.calls.length = 0;
    const again = await trip.confirm(proposal, key);
    expect([again.status, again.body]).toEqual([200, first.body]);
    expect(outcome(await trip.confirm(proposal))).toBe('409 proposal_consumed');
    expect(trip.maps.calls).toHaveLength(0);
    expect(await trip.order()).toEqual(['fuel1', 'pharmacy1', 'mall']);
  });

  it.each(['the same key', 'two keys'])('adds it once for two at once, with %s', async (how) => {
    const trip = await underWay();
    const { proposal } = await trip.proposed(TAP);
    const key = randomUUID();
    const both = await Promise.all([
      trip.confirm(proposal, key),
      trip.confirm(proposal, how === 'the same key' ? key : randomUUID()),
    ]);
    expect(both.map(outcome).sort()).toEqual(
      how === 'the same key' ? ['200', '200'] : ['200', '409 proposal_consumed'],
    );
    expect(await trip.order()).toEqual(['fuel1', 'pharmacy1', 'mall']);
    expect((await trip.saved()).routeRevision).toBe(2);
  });

  it('refuses when the user has arrived or driven on, and asks Google for nothing', async () => {
    const trip = await underWay();
    const { proposal } = await trip.proposed(TAP);
    await trip.driver.drive(FUEL);
    trip.maps.calls.length = 0;
    const res = await trip.confirm(proposal);
    expect(outcome(res)).toBe('409 trip_changed');
    expect(JSON.stringify(res.body)).toContain('The trip has changed. Ask again');
    expect(trip.maps.calls).toHaveLength(0);
    await trip.driver.next(0);
    expect(outcome(await trip.confirm(proposal))).toBe('409 trip_changed');
    expect(await trip.order()).toEqual(['fuel1', 'mall']);
  });

  it('refuses when the user arrives while the route is computed', async () => {
    const trip = await underWay();
    const { proposal } = await trip.proposed(TAP);
    const google = hold(trip.maps, 'computeRoute');
    const confirming = trip.confirm(proposal);
    await google.reached;
    await trip.driver.drive(FUEL);
    google.release();
    expect(outcome(await confirming)).toBe('409 trip_changed');
    expect(await trip.order()).toEqual(['fuel1', 'mall']);
    expect(await trip.driver.view()).toMatchObject({ arrived: true, routeRevision: 1 });
  });

  it('refuses after the trip has ended', async () => {
    const trip = await underWay();
    const { proposal } = await trip.proposed(TAP);
    await trip.driver.cancel();
    expect(outcome(await trip.confirm(proposal))).toBe('409 trip_changed');
  });

  it('still fits after a reroute, which changes only the way', async () => {
    const trip = await underWay();
    const { proposal } = await trip.proposed(TAP);
    await leaveRoute(trip.driver);
    expect((await trip.driver.view()).routeRevision).toBe(2);
    expect((await trip.confirm(proposal)).status).toBe(200);
    expect((await trip.driver.view()).routeRevision).toBe(3);
  });

  it('drops a reroute that was under way: its route misses the new stop', async () => {
    const trip = await underWay();
    const { proposal } = await trip.proposed(TAP);
    const google = hold(trip.maps, 'computeRoute');
    await leaveRoute(trip.driver);
    await google.reached;
    expect((await trip.confirm(proposal)).status).toBe(200);
    google.release();
    const view = await trip.driver.view();
    expect(view.routeRevision).toBe(2);
    expect(view.route?.stops ?? []).toHaveLength(3);
  });

  it('expires after 15 minutes, and takes only the digest that was shown', async () => {
    const trip = await underWay();
    const { proposal } = await trip.proposed(TAP);
    const other = { ...proposal, planDigest: 'a'.repeat(64) };
    expect(outcome(await trip.confirm(other))).toBe('409 plan_mismatch');
    trip.clock.advance(15 * MINUTE);
    expect(outcome(await trip.confirm(proposal))).toBe('409 proposal_expired');
  });

  it('[review 12] expires also while it waits for the lock', async () => {
    const trip = await underWay({ deadlineMin: null });
    trip.maps.routeSlowdown = () => 4;
    const { proposal } = await trip.proposed(TAP);
    const before = await trip.saved();
    trip.clock.advance(15 * MINUTE - 300);
    // The traffic is gone, so the arrival is no later than on the card, and nothing asks again.
    trip.maps.routeSlowdown = () => 1;
    let late: ReturnType<typeof trip.confirm> | undefined;
    await whileLocked(proposal.proposalId, async () => {
      late = trip.confirm(proposal);
      await waiting(1);
      trip.clock.advance(1_100);
    });
    expect(outcome((await late) ?? { status: 0, body: null })).toBe('409 proposal_expired');
    expect(await trip.saved()).toEqual(before);
    const row = await ownerDb.proposal.findUniqueOrThrow({ where: { id: proposal.proposalId } });
    expect(row.status).toBe('expired');
  });

  it('[review 12] gives the stored answer also after the proposal has expired', async () => {
    const trip = await underWay();
    const { proposal } = await trip.proposed(TAP);
    const key = randomUUID();
    const first = await trip.confirm(proposal, key);
    expect(first.status).toBe(200);
    trip.clock.advance(20 * MINUTE);
    const again = await trip.confirm(proposal, key);
    expect([again.status, again.body]).toEqual([200, first.body]);
    expect(await trip.order()).toEqual(['fuel1', 'pharmacy1', 'mall']);
  });

  it('keeps the trip on "Keep my trip", and only the newest proposal counts', async () => {
    const trip = await underWay();
    const old = (await trip.proposed(TAP)).proposal;
    const { proposal } = await trip.proposed({ ...TAP, position: 'next' });
    expect(outcome(await trip.confirm(old))).toBe('409 proposal_superseded');
    const rejected = await trip.session.post(`/proposals/${proposal.proposalId}/reject`, {});
    expect(rejected.status).toBe(200);
    expect(outcome(await trip.confirm(proposal))).toBe('409 proposal_rejected');
    expect(await trip.order()).toEqual(['fuel1', 'mall']);
  });

  it('is not a way to make a new trip', async () => {
    const trip = await underWay();
    const { proposal } = await trip.proposed(TAP);
    expect(outcome(await confirmPlan(trip.session, proposal))).toBe('404 proposal_not_found');
    expect(await ownerDb.trip.count()).toBe(1);
  });
});

describe('the figures are checked again when it is confirmed', () => {
  /** The fake drive is short, so the traffic has to be heavy to cost minutes. */
  const traffic = (trip: Awaited<ReturnType<typeof underWay>>, factor: number) => {
    trip.maps.routeSlowdown = () => factor;
  };
  const renewed = (res: { status: number; body: unknown }) => {
    expect(res.status).toBe(200);
    const answer = TripChangeResponse.parse(res.body);
    if (answer.kind !== 'proposal') throw new Error(JSON.stringify(answer));
    return answer;
  };
  /** A trip whose deadline is `spare` minutes after the arrival that the card shows. */
  const withSpare = async (spare: number) => {
    const trip = await underWay({ deadlineMin: null });
    const first = await trip.proposed(TAP);
    const deadlineAt = new Date(Date.parse(first.change.arrivalAfterIso) + spare * MINUTE);
    await ownerDb.trip.update({ where: { id: trip.id }, data: { deadlineAt } });
    return { trip, card: await trip.proposed(TAP) };
  };

  it('does not save when the deadline was met and is now missed, and shows the new figures', async () => {
    const { trip, card } = await withSpare(2);
    expect(card.change).toMatchObject({ deadline: { status: 'at_risk' }, conflict: null });
    trip.clock.advance(3 * MINUTE); // less than the limit for a trip without a deadline
    const before = await trip.saved();
    const answer = renewed(await trip.confirm(card.proposal));
    expect(answer.changed).toBe(
      `Not added yet: with this stop you would now miss your deadline. When you asked, the arrival was ${clockOf(card.change.arrivalAfterIso)}. Now it is ${clockOf(answer.change.arrivalAfterIso)}.`,
    );
    expect(answer.change).toMatchObject({
      name: card.change.name,
      seq: card.change.seq,
      deadline: { status: 'late' },
    });
    expect(answer.change.conflict).toContain('This place does not keep your deadline of');
    expect(await trip.saved()).toEqual(before);
    expect((await trip.driver.view()).routeRevision).toBe(1);

    // What was shown first is gone. The new figures can be confirmed, once.
    expect(answer.proposal.proposalId).not.toBe(card.proposal.proposalId);
    expect(answer.proposal.planDigest).not.toBe(card.proposal.planDigest);
    expect(outcome(await trip.confirm(card.proposal))).toBe('409 proposal_superseded');
    expect((await trip.confirm(answer.proposal)).body).toMatchObject({ status: 'active' });
    expect(outcome(await trip.confirm(answer.proposal))).toBe('409 proposal_consumed');
    expect(await trip.order()).toEqual(['fuel1', 'pharmacy1', 'mall']);
    expect((await trip.driver.view()).eta?.arrivalIso).toBe(answer.change.arrivalAfterIso);
  });

  it('does not save either when the arrival is 5 minutes later, also without a deadline', async () => {
    const trip = await underWay({ deadlineMin: null });
    const { proposal, change } = await trip.proposed(TAP);
    trip.clock.advance(5 * MINUTE);
    const answer = renewed(await trip.confirm(proposal));
    expect(answer.changed).toBe(
      `Not added yet: with this stop you would now arrive 5 minutes later. When you asked, the arrival was ${clockOf(change.arrivalAfterIso)}. Now it is ${clockOf(answer.change.arrivalAfterIso)}.`,
    );
    expect(await trip.order()).toEqual(['fuel1', 'mall']);
  });

  it('saves when it is less than that, or better', async () => {
    const trip = await underWay({ deadlineMin: null });
    const { proposal } = await trip.proposed(TAP);
    trip.clock.advance(4 * MINUTE);
    expect((await trip.confirm(proposal)).body).toMatchObject({ status: 'active' });
    expect(await trip.order()).toEqual(['fuel1', 'pharmacy1', 'mall']);

    const other = await underWay({ deadlineMin: null });
    traffic(other, 3);
    const slow = await other.proposed(TAP);
    traffic(other, 1);
    expect((await other.confirm(slow.proposal)).body).toMatchObject({ status: 'active' });
  });

  it('compares with the traffic at that moment, and asks once for each worse arrival', async () => {
    const trip = await underWay({ deadlineMin: null });
    const { proposal } = await trip.proposed(TAP);
    traffic(trip, 4);
    const second = renewed(await trip.confirm(proposal));
    expect((await trip.confirm(second.proposal)).body).toMatchObject({ status: 'active' });
  });

  it('takes a place that was late already, as the user saw it', async () => {
    const trip = await underWay({ deadlineMin: 15 });
    const { proposal, change } = await trip.proposed(TAP);
    expect(change.deadline?.status).toBe('late');
    trip.clock.advance(2 * MINUTE);
    expect((await trip.confirm(proposal)).body).toMatchObject({ status: 'active' });
  });

  it('shows one new card for two at once, and changes nothing', async () => {
    const { trip, card } = await withSpare(2);
    trip.clock.advance(3 * MINUTE);
    const both = await Promise.all([trip.confirm(card.proposal), trip.confirm(card.proposal)]);
    expect(both.map(outcome).sort()).toEqual(['200', '409 proposal_superseded']);
    expect(await ownerDb.proposal.count({ where: { status: 'pending' } })).toBe(1);
    expect(await trip.order()).toEqual(['fuel1', 'mall']);
  });

  describe('another request finishes while this one waits for its route', () => {
    /** The order is fixed: this one has read its proposal as pending, then `meanwhile` runs. */
    const overtaken = async (
      trip: Awaited<ReturnType<typeof underWay>>,
      proposal: { proposalId: string; planDigest: string },
      meanwhile: () => Promise<unknown>,
      key?: string,
    ) => {
      const google = hold(trip.maps, 'computeRoute');
      const waiting = trip.confirm(proposal, key);
      await google.reached;
      await meanwhile();
      google.release();
      return waiting;
    };

    it('a confirmation that showed a new card: this proposal was superseded', async () => {
      const { trip, card } = await withSpare(2);
      trip.clock.advance(3 * MINUTE);
      const res = await overtaken(trip, card.proposal, async () => {
        renewed(await trip.confirm(card.proposal));
      });
      expect(outcome(res)).toBe('409 proposal_superseded');
      expect(await ownerDb.proposal.count({ where: { status: 'pending' } })).toBe(1);
      expect(await trip.order()).toEqual(['fuel1', 'mall']);
    });

    it.each([
      ['the same key', '200'],
      ['another key', '409 proposal_consumed'],
    ])('a confirmation that added the stop, with %s: %s', async (how, expected) => {
      const trip = await underWay();
      const { proposal } = await trip.proposed(TAP);
      const [key, other] = [randomUUID(), randomUUID()];
      let first: unknown;
      const res = await overtaken(
        trip,
        proposal,
        async () => {
          first = (await trip.confirm(proposal, key)).body;
        },
        how === 'the same key' ? key : other,
      );
      expect(outcome(res)).toBe(expected);
      if (how === 'the same key') expect(res.body).toEqual(first);
      expect(await trip.order()).toEqual(['fuel1', 'pharmacy1', 'mall']);
      expect((await trip.saved()).routeRevision).toBe(2);
    });

    it('a new question: its card replaced this one', async () => {
      const trip = await underWay();
      const { proposal } = await trip.proposed(TAP);
      const res = await overtaken(trip, proposal, () =>
        trip.proposed({ ...TAP, position: 'next' }),
      );
      expect(outcome(res)).toBe('409 proposal_superseded');
      expect(await trip.order()).toEqual(['fuel1', 'mall']);
    });

    it('"Keep my trip": this proposal was rejected', async () => {
      const trip = await underWay();
      const { proposal } = await trip.proposed(TAP);
      const res = await overtaken(trip, proposal, () =>
        trip.session.post(`/proposals/${proposal.proposalId}/reject`, {}),
      );
      expect(outcome(res)).toBe('409 proposal_rejected');
    });

    it('the end of the trip: it has changed', async () => {
      const trip = await underWay();
      const { proposal } = await trip.proposed(TAP);
      const res = await overtaken(trip, proposal, () => trip.driver.cancel());
      expect(outcome(res)).toBe('409 trip_changed');
    });

    it('a reroute, which changes only the way: the stop is added', async () => {
      const trip = await underWay();
      const { proposal } = await trip.proposed(TAP);
      const res = await overtaken(trip, proposal, async () => {
        await leaveRoute(trip.driver);
        expect((await trip.driver.view()).routeRevision).toBe(2);
      });
      expect(outcome(res)).toBe('200');
      expect(await trip.order()).toEqual(['fuel1', 'pharmacy1', 'mall']);
      expect((await trip.driver.view()).routeRevision).toBe(3);
    });

    it('[second review, R3] a reroute: the way is computed again from the latest position', async () => {
      const trip = await underWay();
      const { proposal } = await trip.proposed(TAP);
      trip.maps.calls.length = 0;
      const res = await overtaken(trip, proposal, async () => {
        await leaveRoute(trip.driver);
        expect((await trip.driver.view()).routeRevision).toBe(2);
      });
      expect(outcome(res)).toBe('200');
      // The one that was held, the reroute, and the one from where the user is by then.
      const calls = routeCalls(trip.maps);
      expect(calls).toHaveLength(3);
      expect(calls.at(-1)?.origin).toMatchObject({ location: between(START, FUEL, 0.4, 150) });
      expect(calls.at(-1)?.intermediates).toHaveLength(2);
    });

    it('[second review, R3] a second new route: nothing is saved, and the same request works later', async () => {
      const trip = await underWay();
      const { proposal } = await trip.proposed(TAP);
      const entry = trip.live.get(trip.id, await trip.sessionId());
      if (!entry?.route) throw new Error('no live route');
      const newRoute = async () => {
        await ownerDb.trip.update({
          where: { id: trip.id },
          data: { routeRevision: { increment: 1 } },
        });
        if (entry.route) entry.route = { ...entry.route, revision: entry.route.revision + 1 };
      };
      const original = trip.maps.computeRoute.bind(trip.maps);
      let calls = 0;
      trip.maps.computeRoute = async (request) => {
        calls += 1;
        const route = await original(request);
        if (calls <= 2) await newRoute();
        return route;
      };
      const key = randomUUID();
      const res = await trip.confirm(proposal, key);
      expect(res).toMatchObject({ status: 409, body: { error: { retryable: true } } });
      expect(JSON.stringify(res.body)).toContain('Your route has just changed');
      expect(calls).toBe(2);
      expect(await trip.order()).toEqual(['fuel1', 'mall']);
      expect((await trip.confirm(proposal, key)).status).toBe(200);
      expect(await trip.order()).toEqual(['fuel1', 'pharmacy1', 'mall']);
    });

    it('nothing at all, and the card is lost: it stays expired', async () => {
      const trip = await underWay();
      const { proposal } = await trip.proposed(TAP);
      const session = await trip.sessionId();
      const res = await overtaken(trip, proposal, () => {
        const entry = trip.live.get(trip.id, session);
        if (entry) entry.card = null;
        return Promise.resolve();
      });
      expect(outcome(res)).toBe('409 proposal_expired');
      expect(JSON.stringify(res.body)).toContain('These figures are out of date');
      expect(await ownerDb.proposal.count({ where: { status: 'pending' } })).toBe(1);
    });
  });

  it('refuses when the place closes meanwhile', async () => {
    // It is 8:30 in the morning. The visit takes 10 minutes.
    const today = clockMinutes(2026, 12, 19, 0, 0);
    const shuts = pharmacy('shuts', 47.562, -52.7505, {
      openingHours: {
        kind: 'dated',
        periods: [{ open: today, close: today + 9 * 60, truncated: false }],
      },
    });
    const others = FAKE_PLACES.filter(({ placeId }) => placeId !== PHARMACY);
    const trip = await underWay({ deadlineMin: null, places: [shuts, ...others] });
    const { proposal } = await trip.proposed(TAP);
    trip.clock.advance(13 * MINUTE);
    const res = await trip.confirm(proposal);
    expect(res.body).toEqual({
      kind: 'cannot_change',
      message:
        'Not added: this place now closes before your visit would end. Your trip has not changed. Ask again for another place.',
    });
    expect(await trip.order()).toEqual(['fuel1', 'mall']);
  });

  describe('"Not added" is final (review 1)', () => {
    /** The place closes at 9:00. With slow traffic the visit would end after that. */
    const refusedOnce = async (key: string) => {
      const today = clockMinutes(2026, 12, 19, 0, 0);
      const shuts = pharmacy('shuts', 47.562, -52.7505, {
        openingHours: {
          kind: 'dated',
          periods: [{ open: today, close: today + 9 * 60, truncated: false }],
        },
      });
      const others = FAKE_PLACES.filter(({ placeId }) => placeId !== PHARMACY);
      const trip = await underWay({ deadlineMin: null, places: [shuts, ...others] });
      const { proposal } = await trip.proposed(TAP);
      const slow = () => (trip.maps.routeSlowdown = () => 10);
      const fast = () => (trip.maps.routeSlowdown = () => 1);
      slow();
      const refused = await trip.confirm(proposal, key);
      expect(refused).toMatchObject({ status: 200, body: { kind: 'cannot_change' } });
      return { trip, proposal, refused, slow, fast };
    };

    it('the same request again gets the same answer, also when the way is free by then', async () => {
      const key = randomUUID();
      const { trip, proposal, refused, fast } = await refusedOnce(key);
      const before = await trip.saved();
      fast();
      const again = await trip.confirm(proposal, key);
      expect([again.status, again.body]).toEqual([200, refused.body]);
      expect(await trip.saved()).toEqual(before);
      expect(await ownerDb.proposal.count({ where: { status: 'pending' } })).toBe(0);
    });

    it('another key cannot confirm it either, and a new question works', async () => {
      const { trip, proposal, fast } = await refusedOnce(randomUUID());
      fast();
      expect(outcome(await trip.confirm(proposal))).toBe('409 proposal_rejected');
      expect(await trip.order()).toEqual(['fuel1', 'mall']);
      const next = await trip.proposed(TAP);
      expect((await trip.confirm(next.proposal)).status).toBe(200);
      expect(await trip.order()).toEqual(['fuel1', 'shuts', 'mall']);
    });

    it('but a failure of Google is not: the same key works afterwards', async () => {
      const trip = await underWay();
      const { proposal } = await trip.proposed(TAP);
      const key = randomUUID();
      trip.maps.failNext(1);
      expect((await trip.confirm(proposal, key)).status).toBeGreaterThanOrEqual(500);
      expect(await ownerDb.proposal.count({ where: { status: 'pending' } })).toBe(1);
      expect((await trip.confirm(proposal, key)).status).toBe(200);
      expect(await trip.order()).toEqual(['fuel1', 'pharmacy1', 'mall']);
    });
  });

  describe('an arrival is for the stop that was on the screen (review 2)', () => {
    it('one that comes after a new stop was put first marks nothing', async () => {
      const trip = await underWay();
      const shown = (await trip.driver.view()).nextStop;
      expect(shown).toMatchObject({ seq: 0, name: 'Iceberg Fuels' });
      const { proposal } = await trip.proposed({ ...TAP, position: 'next' });
      expect((await trip.confirm(proposal)).status).toBe(200);
      const before = await trip.saved();

      const late = await trip.driver.arrive(0, shown?.id);
      expect(outcome(late)).toBe('409 stop_not_next');
      expect(await trip.saved()).toEqual(before);
      expect(before.stops.map(({ arrivedBy }) => arrivedBy)).toEqual([null, null, null]);
      const now = await trip.driver.view();
      expect(now).toMatchObject({ arrived: false, nextStop: { seq: 0, category: 'pharmacy' } });
      expect(now.nextStop?.id).not.toBe(shown?.id);
      expect(trip.driver.read(await trip.driver.arrive(0, now.nextStop?.id)).arrived).toBe(true);
    });

    it('one that comes after a stop was added behind it still counts', async () => {
      const trip = await underWay();
      const shown = (await trip.driver.view()).nextStop;
      const { proposal } = await trip.proposed(TAP);
      expect((await trip.confirm(proposal)).status).toBe(200);
      expect(trip.driver.read(await trip.driver.arrive(0, shown?.id)).arrived).toBe(true);
    });

    // A stop is only added on the way, and never before one that is done. So the number in a late
    // Continue still means the same stop.
    it('a late Continue never skips the new stop', async () => {
      const trip = await underWay({
        stops: [
          ['iceberg', 'fuel'],
          ['kittiwake', 'coffee'],
        ],
      });
      trip.driver.read(await trip.driver.arrive(0));
      trip.driver.read(await trip.driver.next(0));
      const { proposal } = await trip.proposed({ ...TAP, position: 'next' });
      expect((await trip.confirm(proposal)).status).toBe(200);
      const before = await trip.saved();
      const late = trip.driver.read(await trip.driver.next(0));
      expect(late).toMatchObject({ arrived: false, nextStop: { seq: 1, category: 'pharmacy' } });
      expect(await trip.saved()).toEqual(before);
    });
  });

  it('does not save when nobody knows any more what the card said', async () => {
    const trip = await underWay();
    const { proposal } = await trip.proposed(TAP);
    const entry = trip.live.get(trip.id, await trip.sessionId());
    if (!entry) throw new Error('no live trip');
    entry.card = null; // as after a restart and the next position
    expect(outcome(await trip.confirm(proposal))).toBe('409 proposal_expired');
    expect(await trip.order()).toEqual(['fuel1', 'mall']);
  });

  it('keeps the arrival and the name of the card out of the database', async () => {
    const { trip, card } = await withSpare(2);
    trip.clock.advance(3 * MINUTE);
    renewed(await trip.confirm(card.proposal));
    const rows = JSON.stringify([
      await ownerDb.proposal.findMany(),
      await ownerDb.idempotencyKey.findMany(),
    ]);
    expect(rows).not.toMatch(/Barnacle|arrival/i);
    expect(coordinatesIn(rows, PLACES)).toEqual([]);
  });
});

describe('a stop of the trip by its name', () => {
  const after = (anchor_query: string, extra: object = {}) =>
    record({
      category: 'pharmacy',
      place_query: null,
      placement: 'after',
      anchor_category: null,
      anchor_query,
      ...extra,
    });
  const coffeeShop = (id: string, name: string, lat: number): Place => ({
    ...pharmacy(id, lat, -52.7495, { primaryType: 'coffee_shop', types: ['coffee_shop'] }),
    name,
  });
  const TIMS = coffeeShop('tims', 'Tim Hortons', 47.563);
  const SECOND = coffeeShop('tims2', 'Tim Hortons Stavanger', 47.5635);
  const places = [...FAKE_PLACES, TIMS, SECOND];
  const TEXT = 'Add a pharmacy after Tim Hortons';

  it('finds it by the name from Google, without asking Google for it again', async () => {
    const trip = await underWay({
      script: [after('Tim Hortons')],
      places,
      stops: [
        ['iceberg', 'fuel'],
        ['stavanger', 'coffee'],
      ],
    });
    const { proposal, change } = await trip.proposed({ text: TEXT });
    expect(change).toMatchObject({ category: 'pharmacy', seq: 2, after: 'stavanger' });
    expect(trip.maps.calls.filter(({ method }) => method === 'getPlace').length).toBeLessThan(3);
    expect((await trip.confirm(proposal)).status).toBe(200);
    expect(await trip.order()).toEqual(['fuel1', 'tims2', 'pharmacy1', 'mall']);
  });

  it('puts it before the destination by its name, but nothing after it', async () => {
    const before = { placement: 'before' };
    const trip = await underWay({ script: [after('the mall', before)] });
    const { change } = await trip.proposed({ text: 'Add a pharmacy before the mall' });
    expect(change).toMatchObject({ seq: 1, before: 'mall' });
    const last = await underWay({ script: [after('the mall')] });
    expect(await last.propose({ text: 'Add a pharmacy after the mall' })).toEqual({
      kind: 'cannot_change',
      message: '"the mall" is your destination, and a stop can only go before it.',
    });
  });

  it('says so when no stop ahead has the name', async () => {
    const trip = await underWay({ script: [after('Tim Hortons')] });
    expect(await trip.propose({ text: TEXT })).toEqual({
      kind: 'cannot_change',
      message:
        'No stop with the name "Tim Hortons" is still ahead on this trip. Still ahead: iceberg, mall.',
    });
    expect(trip.maps.calls.filter(({ method }) => method === 'searchText')).toHaveLength(0);
  });

  it('says so when several have it', async () => {
    const trip = await underWay({
      script: [after('Tim'), after('Tim Hortons')],
      places,
      stops: [
        ['hortons', 'coffee'],
        ['stavanger', 'coffee'],
      ],
    });
    expect(await trip.propose({ text: 'Add a pharmacy after Tim' })).toEqual({
      kind: 'cannot_change',
      message:
        '"Tim" fits 2 stops that are still ahead on this trip. Use the full name, or say next or last.',
    });
    // The whole name decides.
    expect((await trip.proposed({ text: TEXT })).change).toMatchObject({ after: 'hortons' });
  });

  it('does not say that there is none when the names could not be loaded', async () => {
    const trip = await underWay({
      script: [after('Tim Hortons')],
      places,
      stops: [['hortons', 'coffee']],
    });
    trip.names.close(await trip.sessionId());
    trip.maps.failNext(9);
    expect(await trip.propose({ text: TEXT })).toEqual({
      kind: 'cannot_change',
      message:
        'I could not load the names of all your stops, so I cannot tell which one is "Tim Hortons". Name its kind instead, such as "after the gas station".',
    });
  });

  describe('[review 17] when Google does not give the name of one stop', () => {
    /** Both are "Coffee" for the user. Only the name of `missing` cannot be loaded. */
    const without = async (missing: Place, second: Place) => {
      const trip = await underWay({
        script: [after('Tim Hortons'), after('Tim Hortons')],
        places: [...FAKE_PLACES, TIMS, second],
        stops: [
          ['hortons', 'coffee'],
          [second.name, 'coffee'],
        ],
      });
      await ownerDb.stop.updateMany({
        where: { tripId: trip.id, kind: 'stop' },
        data: { userLabel: 'Coffee' },
      });
      trip.names.close(await trip.sessionId());
      const real = trip.maps.getPlace.bind(trip.maps);
      trip.maps.getPlace = (placeId, signal) =>
        placeId === missing.placeId
          ? Promise.reject(new ProviderUnavailable('timeout'))
          : real(placeId, signal);
      return { trip, recover: () => (trip.maps.getPlace = real) };
    };
    const ASKS = {
      kind: 'cannot_change',
      message:
        'I could not load the names of all your stops, so I cannot tell which one is "Tim Hortons". Say next or last, or try again in a moment.',
    };
    const other = coffeeShop('kittiwake2', 'Razorbill Roasters', 47.5635);
    const branch = coffeeShop('tims3', 'Tim Hortons Torbay', 47.5635);

    it.each([
      ['the second of two branches', branch, branch],
      ['the first of two branches', TIMS, branch],
      ['another place, which nobody knows then', other, other],
    ])('asks for a clearer position and does not guess: %s', async (_, missing, second) => {
      const { trip } = await without(missing, second);
      const before = await trip.saved();
      expect(await trip.propose({ text: TEXT })).toEqual(ASKS);
      expect(trip.maps.calls.filter(({ method }) => method === 'searchText')).toHaveLength(0);
      expect(await ownerDb.proposal.count({ where: { kind: 'change' } })).toBe(0);
      expect(await trip.saved()).toEqual(before);
    });

    it('the same words work once Google answers', async () => {
      const { trip, recover } = await without(other, other);
      expect(await trip.propose({ text: TEXT })).toEqual(ASKS);
      recover();
      expect((await trip.proposed({ text: TEXT })).change).toMatchObject({ seq: 1 });
    });
  });

  it('takes the kind beside the name as part of it', async () => {
    const trip = await underWay({ script: [after('Iceberg', { anchor_category: 'fuel' })] });
    const text = 'Add a pharmacy after the Iceberg gas station';
    expect((await trip.proposed({ text })).change).toMatchObject({ seq: 1, after: 'iceberg' });
  });

  it('never leaves out a second new stop in silence', async () => {
    const hidden = after('Iceberg', { anchor_category: 'coffee' });
    const trip = await underWay({ script: [hidden, hidden] });
    const answer = await trip.propose({ text: 'Add a pharmacy and a coffee after Iceberg' });
    expect(answer).toMatchObject({ kind: 'cannot_change' });
    expect(JSON.stringify(answer)).toContain('Only one stop can be added');
  });

  it('is not the new stop itself, nor the other way round', async () => {
    const turned = after('Iceberg', { placement: 'before' });
    const trip = await underWay({ script: [turned, turned] });
    expect(await trip.propose({ text: 'Add a pharmacy after Iceberg' })).toMatchObject({
      kind: 'fallback',
      reason: 'ai_invalid_output',
    });
  });

  it('must be the words of the user', async () => {
    const wrong = after('Starbucks');
    const trip = await underWay({ script: [wrong, wrong] });
    expect(await trip.propose({ text: TEXT })).toMatchObject({
      kind: 'fallback',
      reason: 'ai_invalid_output',
    });
  });
});

describe('a stop of a kind that cannot be added', () => {
  const KINDS =
    'gas station, coffee, pharmacy, grocery store, restaurant, EV charging, parking or ATM';
  const other = (place_query: string | null) =>
    record({
      category: 'other',
      place_query,
      placement: 'next',
      anchor_category: null,
      anchor_query: null,
    });

  it('says what it is, and what can be added', async () => {
    const trip = await underWay({ script: [other('Zorblax museum')] });
    expect(await trip.propose({ text: 'Add the Zorblax museum' })).toEqual({
      kind: 'cannot_change',
      message: `I can't add "Zorblax museum": it is not a kind of stop that I can look for. You can add: ${KINDS}.`,
    });
    expect(trip.maps.calls).toHaveLength(0);
  });

  it('quotes only what the user wrote, and no link', async () => {
    for (const query of ['the Louvre', 'evil.example/x', null]) {
      const trip = await underWay({ script: [other(query), other(query)] });
      const answer = await trip.propose({ text: 'Add the museum at evil.example/x' });
      expect(answer).toEqual({
        kind: 'cannot_change',
        message: `I can't add this: it is not a kind of stop that I can look for. You can add: ${KINDS}.`,
      });
    }
  });

  it('does not say it of a stop that can be added', async () => {
    const trip = await underWay({ script: [other(null), other(null)] });
    const answer = await trip.propose({ text: 'Add a pharmacy and a museum' });
    expect(JSON.stringify(answer)).toContain('Only one stop can be added');
  });

  it('names the kinds too when the model only says that it is not supported', async () => {
    const trip = await underWay({ script: [{ text: 'unsupported' }] });
    const answer = await trip.propose({ text: 'Add the Zorblax museum' });
    expect(answer).toMatchObject({ kind: 'cannot_change' });
    expect(JSON.stringify(answer)).toContain(KINDS);
  });
});

describe('when every place is closed', () => {
  const day = (d: number) => clockMinutes(2026, 12, d, 0, 0);
  /** Closed on 19 December, which is today, and open again at 9 or 10 on the 20th. */
  const shut = (id: string, lat: number, from: number, kind: 'dated' | 'weekly' = 'dated') =>
    pharmacy(id, lat, -52.7505, {
      openingHours: {
        kind,
        periods:
          kind === 'dated'
            ? [{ open: day(20) + from * 60, close: day(20) + 17 * 60, truncated: false }]
            : [{ open: from * 60, close: 17 * 60, truncated: false }], // Sunday
      },
    });
  const others = FAKE_PLACES.filter(({ placeId }) => placeId !== PHARMACY);
  const ask = async (...closed: Place[]) =>
    (await underWay({ places: [...closed, ...others] })).propose(TAP);

  it('says that they were found, and when the nearest one opens', async () => {
    const answer = await ask(shut('far', 47.59, 9), shut('near', 47.562, 10));
    expect(answer).toEqual({
      kind: 'cannot_change',
      message:
        'I found 2 places of the kind "Pharmacy" along your route, but all of them are closed when you would get there. The nearest one opens on Sun, Dec 20 at 10:00 AM NT.',
    });
  });

  it('says that holidays may differ when only the usual hours are known', async () => {
    expect(await ask(shut('near', 47.562, 10, 'weekly'))).toEqual({
      kind: 'cannot_change',
      message:
        'I found 1 place of the kind "Pharmacy" along your route, but it is closed when you would get there. By its usual hours, it opens on Sun, Dec 20 at 10:00 AM NT.',
    });
  });

  it('invents no opening time', async () => {
    const never = pharmacy('never', 47.562, -52.7505, {
      openingHours: { kind: 'weekly', periods: [] },
    });
    expect(await ask(never)).toEqual({
      kind: 'cannot_change',
      message:
        'I found 1 place of the kind "Pharmacy" along your route, but it is closed when you would get there. Google does not say when it opens next.',
    });
  });

  it('keeps "none was found" for when there is none', async () => {
    expect(await ask()).toEqual({
      kind: 'cannot_change',
      message: 'No place of the kind "Pharmacy" was found along your route.',
    });
  });
});

describe('when it is not allowed', () => {
  it('hides the trip of another user', async () => {
    const trip = await underWay();
    const { proposal } = await trip.proposed(TAP);
    const other = await newSession(trip.app);
    expect(outcome(await trip.ask(TAP, other))).toBe('404 trip_not_found');
    const res = await trip.confirm(proposal, randomUUID(), other);
    expect(outcome(res)).toBe('404 trip_not_found');
    expect(await trip.order()).toEqual(['fuel1', 'mall']);
  });

  it('refuses at a stop, and for a trip that is not under way', async () => {
    const trip = await underWay();
    await trip.driver.drive(FUEL);
    expect(outcome(await trip.ask(TAP))).toBe('409 invalid_transition');
    await trip.driver.cancel();
    expect(outcome(await trip.ask(TAP))).toBe('409 trip_not_active');
  });

  it.each([
    [{}],
    [{ text: '' }],
    [{ category: 'pharmacy', position: 'after' }],
    [{ category: 'zoo', position: 'next' }],
    [{ ...TAP, lat: 47.5 }],
    [{ ...TAP, text: SENTENCE }],
  ])('refuses the body %j', async (body) => {
    const trip = await underWay();
    expect(outcome(await trip.ask(body))).toBe('400 validation_error');
  });

  it('has the limit of planning', async () => {
    const trip = await underWay({ config: { AI_RATE_LIMIT_PER_MIN: '1' } });
    await trip.proposed(TAP);
    expect(outcome(await trip.ask(TAP))).toBe('429 rate_limited');
  });

  it('has the hourly limit of planning for sentences, and never for a tap', async () => {
    const script = [AFTER_FUEL, AFTER_FUEL];
    const trip = await underWay({ script, config: { PLAN_TURNS_PER_HOUR: '1' } });
    await trip.proposed({ text: SENTENCE });
    const refused = await trip.ask({ text: SENTENCE });
    expect(outcome(refused)).toBe('429 rate_limited');
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(60);
    await trip.proposed(TAP);
    expect((trip.model as FakeModelAdapter).requests).toHaveLength(1);
  });
});

describe('when Google fails', () => {
  it('proposes nothing, and never says that nothing fits', async () => {
    const trip = await underWay();
    trip.maps.failNext(1);
    expect(outcome(await trip.ask(TAP))).toBe('502 provider_unavailable');
    expect(await ownerDb.proposal.count({ where: { kind: 'change' } })).toBe(0);
  });

  it('does not call a place the least late one when another could not be checked', async () => {
    const places = [pharmacy('far', 47.55, -52.79), ...FAKE_PLACES];
    const trip = await underWay({ deadlineMin: 15, places });
    const original = trip.maps.computeRoute.bind(trip.maps);
    trip.maps.computeRoute = (args, signal) => {
      const over = args.intermediates.at(-1);
      if (over && 'placeId' in over && over.placeId === 'ChIJfake_far') trip.maps.failNext(1);
      return original(args, signal);
    };
    expect(outcome(await trip.ask(TAP))).toBe('502 provider_unavailable');
  });

  it('changes nothing at the confirmation, and the same key works later', async () => {
    const trip = await underWay();
    const { proposal } = await trip.proposed(TAP);
    const [before, view] = [await trip.saved(), await trip.driver.view()];
    const key = randomUUID();
    trip.maps.failNext(1);
    expect(outcome(await trip.confirm(proposal, key))).toBe('502 provider_unavailable');
    expect(await trip.saved()).toEqual(before);
    expect(await trip.driver.view()).toEqual(view);
    expect((await trip.confirm(proposal, key)).status).toBe(200);
  });
});

describe('deleting everything', () => {
  it('takes an open change with it', async () => {
    const trip = await underWay();
    const { proposal } = await trip.proposed(TAP);
    expect((await trip.session.delete('/trips')).status).toBe(204);
    expect(await ownerDb.proposal.count()).toBe(0);
    expect(outcome(await trip.confirm(proposal))).toBe('404 trip_not_found');
  });

  it.each(['/trips', '/me'])('DELETE %s during the search leaves nothing behind', async (path) => {
    const trip = await underWay();
    const google = hold(trip.maps, 'searchText');
    const asking = trip.ask(TAP);
    await google.reached;
    expect((await trip.session.delete(path)).status).toBe(204);
    google.release();
    expect((await asking).status).toBeGreaterThanOrEqual(400);
    expect(routeCalls(trip.maps)).toHaveLength(0); // the position went nowhere
    expect(await ownerDb.proposal.count()).toBe(0);
    expect(trip.live.size).toBe(0);
  });

  it('during the confirmation saves nothing', async () => {
    const trip = await underWay();
    const { proposal } = await trip.proposed(TAP);
    const google = hold(trip.maps, 'computeRoute');
    const confirming = trip.confirm(proposal);
    await google.reached;
    await trip.session.delete('/trips');
    google.release();
    expect(outcome(await confirming)).toBe('404 trip_not_found');
    expect(await ownerDb.stop.count()).toBe(0);
    expect(trip.live.size).toBe(0);
  });
});

describe('saved preferences and the new stop', () => {
  const NEED = { key: 'accessibility_need', value: 'wheelchair_entrance', strength: 'must' };
  const DIESEL = { key: 'fuel_type', value: 'diesel', strength: 'must' };
  const access = (wheelchairEntrance: boolean | null) => ({
    accessibility: { wheelchairParking: null, wheelchairEntrance },
  });
  const others = FAKE_PLACES.filter(({ placeId }) => placeId !== PHARMACY);
  /** The nearest one has no entrance, the next one has one, for the third nobody knows. */
  const PHARMACIES = [
    pharmacy('near', 47.5665, -52.7425, access(false)),
    pharmacy('next', 47.568, -52.748, access(true)),
    pharmacy('third', 47.57, -52.752, access(null)),
  ];
  const withPharmacies = (...pharmacies: Place[]) => ({ places: [...others, ...pharmacies] });
  const save = async (trip: Awaited<ReturnType<typeof underWay>>, body: object) =>
    expect((await trip.session.post('/preferences', body)).status).toBe(201);
  const WITH = 'Checked from your preferences: ';

  it('[review 8] a "no" in a name does not turn a required need off', async () => {
    const frills = { ...pharmacy('frills', 47.5668, -52.7428, access(false)), name: 'No Frills' };
    const ask = (place_query: string | null, anchor_query: string | null, text: string) => ({
      text,
      input: {
        ...{ category: 'pharmacy', place_query, anchor_category: null, anchor_query },
        placement: anchor_query ? 'after' : 'next',
      },
    });
    for (const { text, input } of [
      ask('No Frills', null, 'Add the No Frills pharmacy with wheelchair access'),
      ask(null, 'No Frills', 'Add a pharmacy with wheelchair access after No Frills'),
    ]) {
      const trip = await underWay({
        ...withPharmacies(...PHARMACIES, frills),
        script: [record(input)],
        ...(input.anchor_query && { stops: [['frills', 'pharmacy'] as [string, Category]] }),
      });
      await save(trip, NEED);
      const answer = await trip.propose({ text });
      const said = JSON.stringify(answer);
      expect(said).not.toContain('You mentioned accessibility');
      if (input.anchor_query) {
        expect(answer).toMatchObject({ kind: 'proposal', change: { name: 'Pharmacy next' } });
      } else {
        // The one that was named has no entrance, so it is not added.
        expect(answer).toMatchObject({ kind: 'cannot_change' });
      }
    }
  });

  it('takes only a place that meets a required need, and says so on the card', async () => {
    const trip = await underWay(withPharmacies(...PHARMACIES));
    expect((await trip.proposed(TAP)).change.name).toBe('Pharmacy near');
    await save(trip, NEED);
    const { change } = await trip.proposed(TAP);
    expect(change.name).toBe('Pharmacy next');
    expect(change.notes[0]).toBe(
      `${WITH}Wheelchair-accessible entrance (always required). This place reports it.`,
    );
    expect(change.notes.join(' ')).not.toContain('such as accessibility');
  });

  it('looks beyond the three nearest for a required one', async () => {
    const without = [0, 1, 2].map((i) =>
      pharmacy(`no${i}`, 47.5665 + i / 2000, -52.7425, access(false)),
    );
    const trip = await underWay(
      withPharmacies(...without, pharmacy('yes', 47.57, -52.752, access(true))),
    );
    await save(trip, NEED);
    expect((await trip.proposed(TAP)).change.name).toBe('Pharmacy yes');
  });

  it('names a required one as the reason, and looks again without it', async () => {
    const trip = await underWay(withPharmacies(PHARMACIES[0] as Place));
    await save(trip, NEED);
    trip.maps.calls.length = 0;
    expect(await trip.propose(TAP)).toEqual({
      kind: 'cannot_change',
      message:
        'The reason is your saved preference "Wheelchair-accessible entrance" (always required). It rules out the only place of the kind "Pharmacy" that was found along your route. You can look again without it.',
      blockedBy: ['accessibility_need'],
    });
    expect(routeCalls(trip.maps)).toHaveLength(0);
    const { change } = await trip.proposed({ ...TAP, withoutPreferences: ['accessibility_need'] });
    expect(change.name).toBe('Pharmacy near');
    expect(change.notes[0]).toBe(
      'Not used for this stop, as you asked: your saved accessibility need.',
    );
  });

  it('a preferred one rules nothing out, and the card says what is known', async () => {
    const trip = await underWay(withPharmacies(...PHARMACIES));
    await save(trip, { ...NEED, strength: 'prefer' });
    const { change } = await trip.proposed(TAP);
    expect(change.name).toBe('Pharmacy near');
    expect(change.notes[0]).toBe(
      `${WITH}Wheelchair-accessible entrance (preferred). This place reports that it has none.`,
    );
  });

  it('a fuel type counts for a gas station and for nothing else', async () => {
    const gas = (id: string, lat: number, fuelTypes: Place['fuelTypes']): Place => ({
      ...(FAKE_PLACES.find(({ placeId }) => placeId === 'ChIJfake_fuel2') as Place),
      placeId: `ChIJfake_${id}`,
      name: `Gas ${id}`,
      location: { lat, lng: -52.745 },
      fuelTypes,
    });
    const places = [
      ...others.filter(({ placeId }) => placeId !== 'ChIJfake_fuel2'),
      ...PHARMACIES,
      gas('one', 47.5645, ['regular_unleaded']),
      gas('two', 47.57, ['diesel']),
    ];
    const trip = await underWay({ places });
    await save(trip, DIESEL);
    const fuel = await trip.proposed({ category: 'fuel', position: 'last' });
    expect(fuel.change.name).toBe('Gas two');
    expect(fuel.change.notes[0]).toBe(
      `${WITH}Fuel: diesel (always required). This place lists it.`,
    );
    const other = await trip.proposed(TAP);
    expect(other.change.notes.join(' ')).not.toMatch(/diesel|From your preferences/);
  });

  it('is not used when the sentence speaks of it, and never reaches the model or the log', async () => {
    const { stream, output } = memoryStream();
    const text = "Add a pharmacy, I don't need wheelchair access today";
    const trip = await underWay({
      ...withPharmacies(...PHARMACIES),
      script: [says('pharmacy'), says('pharmacy')],
      logger: createLogger('trace', stream),
    });
    await save(trip, NEED);
    const spoken = await trip.proposed({ text });
    expect(spoken.change.name).toBe('Pharmacy near');
    expect(spoken.change.notes[0]).toBe(
      'You mentioned accessibility, so your saved need was not used.',
    );
    expect((await trip.proposed({ text: 'Add a pharmacy' })).change.name).toBe('Pharmacy next');
    const { requests } = trip.model as FakeModelAdapter;
    expect(JSON.stringify(requests.at(-1)?.messages)).not.toMatch(/wheelchair|preference/);
    expect(output()).not.toMatch(/wheelchair|accessibility|"must"/);
  });

  it('stays on the card that is confirmed after the preference was deleted', async () => {
    const trip = await underWay(withPharmacies(...PHARMACIES));
    await save(trip, NEED);
    const { proposal } = await trip.proposed(TAP);
    const [saved] = await ownerDb.preference.findMany();
    await trip.session.delete(`/preferences/${saved?.id ?? ''}`);
    expect((await trip.confirm(proposal)).status).toBe(200);
    expect(await trip.order()).toEqual(['fuel1', 'next', 'mall']);
  });
});
