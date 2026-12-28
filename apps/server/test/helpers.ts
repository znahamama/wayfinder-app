// Test wiring that mirrors production: the app connects as the APP role (TEST_DATABASE_URL);
// only fixture setup and cleanup use the OWNER role.
import { Writable } from 'node:stream';
import type { Express } from 'express';
import type { Logger } from 'pino';
import request from 'supertest';
import { PlacesSearchResponse, RoutePreviewResponse } from '@wayfinder/shared';
import { createApp, type AppDeps } from '../src/app.js';
import { loadConfig, type Config } from '../src/config.js';
import { createDb, type Db } from '../src/db.js';
import { createLogger } from '../src/logger.js';
import { FakeModelAdapter } from '../src/ai/model/fake.js';
import type { ModelAdapter } from '../src/ai/model/types.js';
import type { EnvSource } from '../src/env.js';
import { systemClock, type Clock } from '../src/clock.js';
import { FakeMapsAdapter } from '../src/maps/fake.js';
import type { MapsProvider } from '../src/maps/types.js';
import { LiveTripStore } from '../src/refs/liveTripStore.js';
import { OfferStore } from '../src/refs/offerStore.js';
import { PlaceNameCache } from '../src/refs/placeNameCache.js';
import { RefStore } from '../src/refs/refStore.js';
import { SolveStore } from '../src/refs/solveStore.js';
import { SuggestionStore } from '../src/refs/suggestionStore.js';

export const WEB_ORIGIN = 'http://localhost:5173';
export const TEST_SESSION_SECRET = 'test-only-session-secret-0123456789abcdef';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing or invalid environment variables: ${name}`);
  return value;
}

export function testConfig(overrides: EnvSource = {}): Config {
  return loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: requireEnv('TEST_DATABASE_URL'),
    SESSION_SECRET: TEST_SESSION_SECRET,
    WEB_ORIGIN,
    RATE_LIMIT_PER_MIN: '1000',
    GOOGLE_MAPS_SERVER_KEY: 'unused-in-tests',
    ANTHROPIC_API_KEY: 'unused-in-tests',
    MODEL_PRICE_INPUT_USD_PER_MTOK: '2',
    MODEL_PRICE_OUTPUT_USD_PER_MTOK: '10',
    ...overrides,
  });
}

/** Prisma client as the least-privilege app role: exactly what the server uses. */
export const appDb: Db = createDb(requireEnv('TEST_DATABASE_URL'));
/** Prisma client as the owner role, for fixtures and cleanup only. */
export const ownerDb: Db = createDb(requireEnv('TEST_MIGRATION_DATABASE_URL'));

/** The app with fake providers by default, so no test can reach Google or Anthropic. */
export function buildApp(
  opts: {
    config?: Config;
    db?: Db;
    logger?: Logger;
    maps?: MapsProvider;
    model?: ModelAdapter;
    clock?: Clock;
    live?: LiveTripStore;
    /** `createDevApp` gives the development server. */
    build?: (deps: AppDeps) => Express;
  } = {},
): Express {
  const clock = opts.clock ?? systemClock;
  const config = opts.config ?? testConfig();
  return (opts.build ?? createApp)({
    config,
    db: opts.db ?? appDb,
    logger: opts.logger ?? createLogger('silent'),
    maps: opts.maps ?? new FakeMapsAdapter(),
    model: opts.model ?? new FakeModelAdapter([]),
    refs: new RefStore({ clock }),
    offers: new OfferStore({ clock }),
    solves: new SolveStore({ clock }),
    names: new PlaceNameCache({ clock }),
    suggestions: new SuggestionStore({ clock }),
    live: opts.live ?? new LiveTripStore({ clock }),
    clock,
  });
}

export async function resetDb(): Promise<void> {
  await ownerDb.$executeRawUnsafe('TRUNCATE TABLE users, eval_runs CASCADE');
}

export async function counts(): Promise<{ users: number; sessions: number }> {
  const [users, sessions] = await Promise.all([ownerDb.user.count(), ownerDb.session.count()]);
  return { users, sessions };
}

/** Extract "wf_sid=..." from a Set-Cookie header list. */
export function sessionCookie(setCookie: string[] | string | undefined): string {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const cookie = list.find((c) => c.startsWith('wf_sid='));
  if (!cookie) throw new Error('no wf_sid cookie set');
  return cookie.split(';')[0] ?? '';
}

/** A writable stream that captures everything written to it (for logger tests). */
export function memoryStream(): { stream: Writable; output: () => string } {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _enc, cb) {
      chunks.push(chunk.toString());
      cb();
    },
  });
  return { stream, output: () => chunks.join('') };
}

/** A clock that only moves when told to. */
export function fakeClock(startIso = '2026-12-19T12:00:00.000Z'): Clock & {
  advance: (ms: number) => void;
} {
  let now = Date.parse(startIso);
  return Object.assign(() => now, {
    advance: (ms: number) => {
      now += ms;
    },
  });
}

/** One browser: keeps its session cookie and sends the Origin header. */
export async function newSession(app: Express) {
  const me = await request(app).get('/api/v1/me');
  return sessionOn(app, sessionCookie(me.headers['set-cookie']));
}

/** The browser that holds this cookie, talking to `app`. */
export function sessionOn(app: Express, cookie: string) {
  return {
    cookie,
    get: (path: string) => request(app).get(`/api/v1${path}`).set('Cookie', cookie),
    post: (path: string, body: object) =>
      request(app)
        .post(`/api/v1${path}`)
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', cookie)
        .send(body),
    put: (path: string, body: object) =>
      request(app).put(`/api/v1${path}`).set('Origin', WEB_ORIGIN).set('Cookie', cookie).send(body),
    /** Without a body, as a browser sends it. */
    delete: (path: string) =>
      request(app)
        .delete(`/api/v1${path}`)
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', cookie)
        .set('Content-Type', 'application/json'),
  };
}
export type TestSession = Awaited<ReturnType<typeof newSession>>;

/**
 * The random part of a ref that by chance holds the start of every other kind of ID. A test that
 * searches for a leaked ref uses it to show that the search finds one, and is not fooled by this.
 */
export const RANDOM = 'Ab3xsg_pl_rt_ChIJ-9Zyx';

export const GPS = { kind: 'coords', lat: 47.571234, lng: -52.731234, accuracyM: 12 } as const;

/** Search by text and return the first candidate's ref. */
export async function findRef(session: TestSession, query: string): Promise<string> {
  const res = await session.post('/places/search', { query, near: GPS });
  const ref = PlacesSearchResponse.parse(res.body).candidates[0]?.ref;
  if (!ref) throw new Error(`no fake place matches "${query}"`);
  return ref;
}

/** The AI-free journey up to the route: the last query is the destination. */
export async function previewTo(session: TestSession, ...queries: string[]) {
  const stops: string[] = [];
  for (const query of queries) stops.push(await findRef(session, query));
  return RoutePreviewResponse.parse(
    (await session.post('/routes/preview', { origin: GPS, stops })).body,
  );
}

/** Row count of every table in the public schema except Prisma's own. */
export async function rowCounts(): Promise<Record<string, number>> {
  const tables = await ownerDb.$queryRaw<{ name: string }[]>`
    SELECT table_name AS name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name <> '_prisma_migrations' ORDER BY 1`;
  const counts: Record<string, number> = {};
  for (const { name } of tables) {
    const rows = await ownerDb.$queryRawUnsafe<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM "${name}"`,
    );
    counts[name] = rows[0]?.n ?? -1;
  }
  return counts;
}

/** Every row of every table as text, except Prisma's own. */
export async function databaseText(): Promise<string> {
  const rows: string[] = [];
  for (const name of Object.keys(await rowCounts())) {
    const all = await ownerDb.$queryRawUnsafe<{ row: string }[]>(
      `SELECT row_to_json(t)::text AS row FROM "${name}" t`,
    );
    rows.push(...all.map(({ row }) => row));
  }
  return rows.join('\n');
}

/** Without timers and time stamps: 747.12 ms and 12:30:47.123Z are no coordinates. */
export const untimed = (text: string) =>
  text
    .replace(/"(?:time|startedAt|latencyMs|responseTime)":\d+(?:\.\d+)?/g, '')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, '');

/**
 * Which coordinates of `known` this text holds, whatever the shape of `known`: places, points or the
 * calls to the maps. Three decimals are enough, so a shortened one is found too.
 */
export function coordinatesIn(text: string, known: unknown): string[] {
  const short = new Set<string>();
  JSON.stringify(known, (key, value: unknown) => {
    if ((key === 'lat' || key === 'lng') && typeof value === 'number')
      short.add(/^\d+(?:\.\d{1,3})?/.exec(String(Math.abs(value)))?.[0] ?? '');
    return value;
  });
  if (short.size === 0) throw new Error('there is nothing to look for');
  const read = untimed(text);
  return [...short].filter((one) => read.includes(one));
}
