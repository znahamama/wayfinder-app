// [CP4 F01] Coordinates that the user types reach neither the model, nor a table, nor a log, in
// whatever way they are written. All positions are invented.
import { beforeEach, describe, expect, it } from 'vitest';
import { PlanTurnResponse, ProposalRef, RoutePreviewResponse } from '@wayfinder/shared';
import { redactUserText } from '../src/ai/grounding.js';
import { FakeModelAdapter } from '../src/ai/model/fake.js';
import { createLogger } from '../src/logger.js';
import { FakeMapsAdapter } from '../src/maps/fake.js';
import { RefStore } from '../src/refs/refStore.js';
import { buildProposal } from '../src/services/proposals.js';
import { SEARCH, SESSION, SOLVE, TIME_ZONE, expectKind, fuelTrip, intent } from './aiHelpers.js';
import {
  GPS,
  buildApp,
  coordinatesIn,
  findRef,
  memoryStream,
  newSession,
  ownerDb,
  resetDb,
  rowCounts,
  untimed,
} from './helpers.js';
import { confirm } from './tripHelpers.js';

const FORMATS = [
  // Four decimals or more are enough, whatever stands between the numbers.
  '47.12345 / -52.12345',
  '47.12345 -> -52.12345',
  '47.12345 ~ 52.12345',
  '47.12345 to -52.12345',
  '47.1234_-52.1234',
  '47.12345, 52.12345',
  '47.12345',
  // Three decimals, in a pair.
  '47.123 / 52.123',
  '47.123/-52.123',
  '47.123 | 52.123',
  '47.123 : 52.123',
  '47.123 & 52.123',
  '47.123 and 52.123',
  '47.123\n52.123',
  '47.123\r\n-52.123',
  '47.123 - 52.123',
  '(47.123) (52.123)',
  '[47.123, 52.123]',
  '{47.123; 52.123}',
  'lat 47.123 lng 52.123',
  'lat: 47.123, lon: 52.123',
  'lat=47.123&lng=-52.123',
  '{"lat": 47.123, "lng": -52.123}',
  'latitude is 47.123 and longitude is -52.123',
  'lng -52.123 lat 47.123',
  'x: 52.123, y: 47.123',
  'x 47.123 y 52.123',
  '47.123 lat, 52.123 lon',
  '47.123 N and 52.123 W',
  // A sign, in a pair.
  '47.1 / -52.1',
  '47.1 | -52.1',
  '47.1 and -52.1',
  '(47.1)(-52.1)',
  'lat 47.1 and lon -52.1',
  'x=-52.1 y=47.1',
];
const FRAGMENT = /(?:47|52)\.1/;

const CONTROLS = [
  '230 Elizabeth Avenue',
  '4.30, 5.30',
  '4.30 and 5.30',
  '4.30 - 5.30',
  '4.30-5.30',
  '4.30 / 5.30',
  'Route 2',
  '$12.50',
  '3.5 km',
  '3.5 km and 12.50 dollars',
  'Exit 2.5 & Exit 3.5',
  'Unit 12, 1234 Topsail Rd',
  '709.555.0123',
];

describe('typed text', () => {
  it.each(FORMATS)('loses %j', (coordinates) => {
    const sent = redactUserText(`Go to Puffin Plaza at ${coordinates} please`);
    expect(sent).not.toMatch(/\d/);
    expect(sent).toMatch(/^Go to Puffin Plaza at .*\[removed\].* please$/s);
  });

  it.each(CONTROLS)('keeps %j', (text) => {
    const request = `Go to ${text} please`;
    expect(redactUserText(request)).toBe(request);
  });

  it('is read in time, however long the space between two numbers is', () => {
    const texts = [`47.1${' '.repeat(5_000)}x`, '47.1 '.repeat(1_000), '(('.repeat(2_500)];
    const started = performance.now();
    texts.forEach(redactUserText);
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe('[CP4 R01, R04] numbers around a pair', () => {
  it.each([
    ['Exit 21: 49.57, -55.732', 'Exit 21: [removed]'],
    ['Stop 1: 49.574 / -55.732', 'Stop 1: [removed]'],
    // Ten more, with a number before and after the pair.
    ['Stop 2: 49.574, -55.732, 5 pm', 'Stop 2: [removed], 5 pm'],
    ['Route 1, 49.574 / -55.732, 4:30', 'Route 1, [removed], 4:30'],
    ['Unit 12: 49.57 -55.73 and 2 coffee stops', 'Unit 12: [removed] and 2 coffee stops'],
    ['2 stops and 49.574, 55.732, 20 minutes', '2 stops and [removed], 20 minutes'],
    ['3) (49.574) (-55.732) 10 km', '3) ([removed]) 10 km'],
    ['Stop 1, lat 49.574 lng -55.732, 4 people', 'Stop 1, [removed], 4 people'],
    ['$1.599 / 49.574, -55.732 / 2 coffees', '$1.599 / [removed] / 2 coffees'],
    ['1.5 km, 49.574 | -55.732 | 1.5 km', '1.5 km, [removed] | 1.5 km'],
    ['Exit 5 W 47 N, 52 W, 3 cafes', 'Exit 5 W [removed], 3 cafes'],
    ['1: 49.574 / -55.732 / 49.575 / -55.733, 7', '1: [removed], 7'],
    ['Exit 5 W 47.5 N, 52.7 W', 'Exit 5 W [removed]'],
    ['Turn 21° 49.57° -55.73°', 'Turn 21° [removed]'],
    // "L" and "M" can begin a name, and a whole number can still be half of a pair.
    ["49.574, -55.732 L'Anse", "[removed] L'Anse"],
    ['-55.732, 49 please', '[removed] please'],
  ])('%j becomes %j', (typed, sent) => expect(redactUserText(typed)).toBe(sent));

  it.each([
    '$1.599 and 2 coffee stops',
    'Stop 2: +1.5 km extra',
    'Stop 2: +1.5 L more',
    'Exit 3 -1.5 % off',
    '1.599 and 2 coffee stops',
    '€1.599, 3 cafes',
  ])('%j stays as typed', (typed) => expect(redactUserText(typed)).toBe(typed));
});

describe('the search for a leak', () => {
  it.each(FORMATS)('finds %j in a log, a row and a request to the model', (typed) => {
    const { stream, output } = memoryStream();
    createLogger('trace', stream).info({ startedAt: 747.12, text: typed }, 'a leak');
    expect(untimed(output())).toMatch(FRAGMENT);
    const at = '2026-12-19T12:30:47.123Z';
    expect(untimed(JSON.stringify([{ createdAt: at, userLabel: typed }]))).toMatch(FRAGMENT);
    expect(untimed(JSON.stringify([{ startedAt: 747.12, messages: [typed] }]))).toMatch(FRAGMENT);
  });

  it('finds a coordinate that is a number, and no timer or time stamp', () => {
    expect(untimed(JSON.stringify({ lat: 47.12345 }))).toMatch(FRAGMENT);
    const times = { startedAt: 747.12, latencyMs: 52.1, createdAt: '2026-12-19T12:30:47.123Z' };
    expect(untimed(JSON.stringify(times))).not.toMatch(FRAGMENT);
  });

  it('finds the coordinates of a place in a row and a log, also shortened, and no time', () => {
    const place = { name: 'a cafe', location: { lat: 47.12345, lng: -52.302 } };
    const updatedAt = '2026-12-26T22:23:47.123Z';
    const found = (row: object) => coordinatesIn(JSON.stringify({ ...row, updatedAt }), [place]);
    expect(found({ value: { lat: 47.12345 } })).toEqual(['47.123']);
    expect(found({ label: 'near 47.1234, 52.302 W' })).toEqual(['47.123', '52.302']);
    expect(found({ startedAt: 747.123, latencyMs: 52.302 })).toEqual([]);
  });
});

/** Every row of every table, as text. */
async function everyRow(): Promise<string> {
  const tables = Object.keys(await rowCounts());
  const rows = await Promise.all(
    tables.map((name) => ownerDb.$queryRawUnsafe(`SELECT * FROM "${name}"`)),
  );
  return JSON.stringify(rows);
}

describe('through the whole app', () => {
  beforeEach(resetDb);

  it.each(FORMATS)('an AI turn keeps %j from the model, the tables and the logs', async (typed) => {
    const model = new FakeModelAdapter(fuelTrip());
    const { stream, output } = memoryStream();
    const session = await newSession(buildApp({ model, logger: createLogger('trace', stream) }));
    const body = { text: `Take me to Puffin Plaza at ${typed}, and get gas`, origin: GPS };
    const res = await session.post('/ai/plan-turn', body);
    const plan = expectKind(PlanTurnResponse.parse(res.body), 'plan');
    expect((await confirm(session, plan)).status).toBe(201);

    expect(model.requests).toHaveLength(2);
    expect(untimed(JSON.stringify(model.requests))).not.toMatch(FRAGMENT);
    const rows = await everyRow();
    expect(rows).toContain('Puffin Plaza');
    expect(untimed(rows)).not.toMatch(FRAGMENT);
    expect(output()).toContain('/ai/plan-turn');
    expect(untimed(output())).not.toMatch(FRAGMENT);
  });

  it.each(FORMATS)('a manual trip keeps %j from the tables and the logs', async (typed) => {
    const maps = new FakeMapsAdapter({ matches: () => true });
    const { stream, output } = memoryStream();
    const session = await newSession(buildApp({ maps, logger: createLogger('trace', stream) }));
    const ref = await findRef(session, typed);
    const preview = await session.post('/routes/preview', {
      origin: { kind: 'place', ref },
      stops: [ref, ref],
    });
    const { routeRef } = RoutePreviewResponse.parse(preview.body);
    const proposal = await session.post('/proposals', { routeRef });
    expect((await confirm(session, ProposalRef.parse(proposal.body))).status).toBe(201);

    const trip = await ownerDb.trip.findFirstOrThrow({ include: { stops: true } });
    expect(trip.originLabel).toBe('Start');
    expect(trip.stops.map(({ userLabel }) => userLabel).sort()).toEqual(['Destination', 'Stop']);
    expect(untimed(await everyRow())).not.toMatch(FRAGMENT);
    expect(output()).toContain('/proposals');
    expect(untimed(output())).not.toMatch(FRAGMENT);
  });

  it('a manual trip keeps ordinary words as its label', async () => {
    const maps = new FakeMapsAdapter({ matches: () => true });
    const session = await newSession(buildApp({ maps }));
    const ref = await findRef(session, '230 Elizabeth Avenue');
    const preview = await session.post('/routes/preview', { origin: GPS, stops: [ref] });
    const { routeRef } = RoutePreviewResponse.parse(preview.body);
    const proposal = await session.post('/proposals', { routeRef });
    await confirm(session, ProposalRef.parse(proposal.body));
    expect(await ownerDb.stop.findFirstOrThrow()).toMatchObject({
      userLabel: '230 Elizabeth Avenue',
    });
  });
});

it('checks each label again where the proposal is built', () => {
  const refs = new RefStore();
  const typed = '47.12345 / -52.12345';
  const stop = (category: 'fuel' | null) => ({ placeId: 'ChIJfake_x', category, label: typed });
  // As if the first check had let them through.
  const routeRef = refs.issueRoute(
    {
      distanceMeters: 1,
      durationSeconds: 1,
      legs: [],
      encodedPolyline: '',
      source: 'google_routes_traffic_aware',
    },
    SESSION,
    {
      originLabel: typed,
      stops: [stop('fuel'), stop(null), stop(null)],
      etaIso: '2026-12-19T12:00:00.000Z',
    },
  );
  const { payload } = buildProposal(refs, TIME_ZONE, {
    userId: 'user-a',
    sessionId: SESSION,
    routeRef,
  });
  expect(payload.originLabel).toBe('Start');
  expect(payload.stops.map(({ userLabel }) => userLabel)).toEqual([
    'Gas station',
    'Stop',
    'Destination',
  ]);
});

it('refuses a coordinate that the model records as the destination', async () => {
  const typed = '47.12345 / -52.12345';
  const maps = new FakeMapsAdapter({ matches: () => true });
  const model = new FakeModelAdapter([
    { tools: [intent([], null, typed), SEARCH] },
    { tools: [SOLVE] },
    { tools: [{ name: 'cannot_plan', input: { reason: 'needs_more_info' } }] },
  ]);
  const session = await newSession(buildApp({ maps, model }));
  await session.post('/ai/plan-turn', { text: `Take me to ${typed}`, origin: GPS });
  expect(maps.calls).toEqual([]);
});
