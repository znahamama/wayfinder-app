// POST /api/v1/places/start: the start that a request names. On the test database.
import { beforeEach, expect, it } from 'vitest';
import { StartInTextResponse } from '@wayfinder/shared';
import { createLogger } from '../src/logger.js';
import { FakeMapsAdapter } from '../src/maps/fake.js';
import {
  buildApp,
  coordinatesIn,
  databaseText,
  findRef,
  memoryStream,
  newSession,
  resetDb,
  rowCounts,
  testConfig,
  untimed,
} from './helpers.js';
import request from 'supertest';

beforeEach(resetDb);

const TEXT = 'Take me from Codfish College to Puffin Plaza Mall';
const PATH = '/places/start';

it('answers with a place that is a start like any other', async () => {
  const me = await newSession(buildApp());
  const res = await me.post(PATH, { text: TEXT }).expect(200);
  expect(res.headers['cache-control']).toBe('no-store');
  const found = StartInTextResponse.parse(res.body);
  if (found.kind !== 'place') throw new Error(`got ${found.kind}`);
  expect(found).toMatchObject({ typed: 'Codfish College', place: { name: 'Codfish College' } });
  expect(found.place.location).toEqual({ lat: 47.5738, lng: -52.7329 });
  const stops = [await findRef(me, 'Puffin Plaza Mall')];
  await me
    .post('/routes/preview', { origin: { kind: 'place', ref: found.place.ref }, stops })
    .expect(200);
});

it('gives several with their positions, and the simple answers as they are', async () => {
  const me = await newSession(buildApp());
  const several = StartInTextResponse.parse(
    (await me.post(PATH, { text: 'from the gas station to Puffin Plaza Mall' })).body,
  );
  if (several.kind !== 'several') throw new Error(`got ${several.kind}`);
  expect(several.places.length).toBeGreaterThan(1);
  expect(several.places.every(({ location }) => location)).toBe(true);
  const answer = async (text: string) =>
    (await me.post(PATH, { text }).expect(200)).body as unknown;
  expect(await answer('Take me to Puffin Plaza Mall')).toEqual({ kind: 'none' });
  expect(await answer('from here to Puffin Plaza Mall')).toEqual({ kind: 'device' });
  expect(await answer('from my house to Puffin Plaza Mall')).toEqual({
    kind: 'not_saved',
    typed: 'my house',
  });
});

it('finds only what this user has saved', async () => {
  const app = buildApp();
  const [me, other] = [await newSession(app), await newSession(app)];
  const ref = await findRef(me, 'Codfish College');
  await me
    .post('/preferences', { key: 'usual_destination', name: 'home', placeRef: ref })
    .expect(201);
  const text = 'from my place to Puffin Plaza Mall';
  expect((await me.post(PATH, { text })).body).toMatchObject({
    kind: 'saved',
    typed: 'my place',
    place: { name: 'Codfish College' },
  });
  expect((await other.post(PATH, { text })).body).toEqual({ kind: 'not_saved', typed: 'my place' });
});

it('takes a text of the usual length and nothing else', async () => {
  const me = await newSession(buildApp());
  for (const body of [{}, { text: '  ' }, { text: 'a'.repeat(501) }, { text: TEXT, near: 'x' }]) {
    await me.post(PATH, body).expect(400);
  }
  await me.post(PATH, { text: 'a'.repeat(500) }).expect(200);
});

it('needs the origin of the app, like every other request that is no reading', async () => {
  const app = buildApp();
  await request(app).post(`/api/v1${PATH}`).send({ text: TEXT }).expect(403);
});

it('has a limit of its own', async () => {
  const me = await newSession(
    buildApp({ config: testConfig({ SUGGEST_RATE_LIMIT_PER_MIN: '2' }) }),
  );
  const text = 'Take me to Puffin Plaza Mall';
  await me.post(PATH, { text }).expect(200);
  await me.post(PATH, { text }).expect(200);
  const refused = await me.post(PATH, { text }).expect(429);
  expect(refused.headers['retry-after']).toBeDefined();
  // Neither searches nor suggestions are used up by it.
  await me.post('/places/search', { query: 'mall' }).expect(200);
});

it('says that Google does not answer', async () => {
  const maps = new FakeMapsAdapter();
  const me = await newSession(buildApp({ maps }));
  maps.failNext(1);
  expect((await me.post(PATH, { text: TEXT })).status).toBeGreaterThanOrEqual(500);
});

it('logs and stores neither the text nor the place', async () => {
  const { stream, output } = memoryStream();
  const maps = new FakeMapsAdapter();
  const me = await newSession(buildApp({ maps, logger: createLogger('trace', stream) }));
  const before = await rowCounts();
  await me.post(PATH, { text: TEXT }).expect(200);
  expect(await rowCounts()).toEqual(before);
  const written = `${untimed(output())}\n${await databaseText()}`;
  expect(output()).toContain(PATH);
  expect(written).not.toMatch(/Codfish|Puffin|pl_/);
  expect(coordinatesIn(written, { lat: 47.5738, lng: -52.7329 })).toEqual([]);
});
