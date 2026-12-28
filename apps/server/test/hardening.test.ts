// The security check of M3b. The sweeps look at every route and every table there is, so something
// new is checked without anybody thinking of it.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Express } from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import * as shared from '@wayfinder/shared';
import { API_BASE } from '../src/apiBase.js';
import { FakeModelAdapter } from '../src/ai/model/fake.js';
import { createDb } from '../src/db.js';
import { FakeMapsAdapter } from '../src/maps/fake.js';
import {
  WEB_ORIGIN,
  appDb,
  buildApp,
  newSession,
  ownerDb,
  resetDb,
  testConfig,
} from './helpers.js';

interface Layer {
  route?: { path: string; methods: Record<string, boolean> };
  handle: { stack?: Layer[] };
}
/** "POST /trips/:id/start" for every route of the app, without the ones only tests have. */
function routesOf(app: Express): string[] {
  const walk = (stack: Layer[]): string[] =>
    stack.flatMap(({ route, handle }) =>
      route
        ? Object.keys(route.methods).map((method) => `${method.toUpperCase()} ${route.path}`)
        : walk(handle.stack ?? []),
    );
  const { router } = app as unknown as { router: { stack: Layer[] } };
  return walk(router.stack).filter((name) => !/ \/(echo|__boom)$/.test(name));
}
/** A request to that route with ids that fit. */
function send(app: Express, name: string) {
  const [method = '', route = ''] = name.split(' ');
  const url = route.replace(':seq', '0').replace(/:\w+/g, randomUUID());
  return request(app)[method.toLowerCase() as 'get' | 'post' | 'delete'](API_BASE + url);
}

/** Routes without a session bucket. None may ever reach Google or the model. */
const NO_SESSION_BUCKET: Readonly<Record<string, string>> = {
  'GET /health': 'Asks the database for one constant, and probes have no session.',
  'GET /me': 'Reads the session that was just looked up.',
  'DELETE /me': 'One delete of the own user. It must always be possible.',
  'DELETE /trips': 'Deletes own rows. It must always be possible.',
  'DELETE /trips/:id': 'Deletes one own row. It must always be possible.',
};

/**
 * Routes whose limit answers 404, not 429 (D18): a photo that cannot be had is a category tile, for
 * whatever reason. The limit shows in the RateLimit header.
 */
const LIMITED_AS_404: Readonly<Record<string, string>> = {
  'GET /places/:ref/photo': 'Place photo image. Every failure is the same 404.',
  'GET /places/:ref/photo/credit': 'Place photo credit. Every failure is the same 404.',
};

beforeEach(resetDb);

describe('every route', () => {
  it('is in a session bucket, or is on the list of those that need none', async () => {
    const maps = new FakeMapsAdapter();
    const model = new FakeModelAdapter([]);
    const one = '1';
    const config = testConfig({
      AI_RATE_LIMIT_PER_MIN: one,
      SEARCH_RATE_LIMIT_PER_MIN: one,
      SUGGEST_RATE_LIMIT_PER_MIN: one,
      ACTION_RATE_LIMIT_PER_MIN: one,
      LOCATION_RATE_LIMIT_PER_MIN: one,
      PHOTO_RATE_LIMIT_PER_MIN: one,
    });
    const app = buildApp({ maps, model, config });
    const routes = routesOf(app);
    expect(routes.length).toBeGreaterThanOrEqual(19);
    expect(routes).toEqual(expect.arrayContaining(Object.keys(NO_SESSION_BUCKET)));
    const unlimited: string[] = [];
    for (const name of routes) {
      const { cookie } = await newSession(app);
      const id = randomUUID();
      const url = (res: request.Test) => res.set('Cookie', cookie).set('Origin', WEB_ORIGIN);
      // The same trip twice, because samples are counted for each trip.
      const again = () => {
        const [method = '', route = ''] = name.split(' ');
        const target = API_BASE + route.replace(':seq', '0').replace(/:\w+/g, id);
        const verb = method.toLowerCase() as 'get' | 'post' | 'delete';
        return url(request(app)[verb](target)).set('Content-Type', 'application/json');
      };
      const first = await again();
      expect(first.status, name).not.toBe(429);
      const second = await again();
      if (name in LIMITED_AS_404) {
        expect(second.status, name).toBe(404);
        expect(second.body, name).toEqual({ error: { code: 'not_found', message: 'No photo' } });
        expect(String(second.headers.ratelimit), name).toMatch(/\br=0\b/);
        continue;
      }
      if (second.status !== 429) {
        unlimited.push(name);
        continue;
      }
      expect(second.body, name).toEqual({
        error: {
          code: 'rate_limited',
          message: 'Too many requests, slow down',
          retryable: true,
        },
      });
      const wait = Number(second.headers['retry-after']);
      expect(wait, name).toBeGreaterThan(0);
      expect(wait, name).toBeLessThanOrEqual(60);
    }
    expect(unlimited.sort()).toEqual(Object.keys(NO_SESSION_BUCKET).sort());
    expect(routes).toEqual(expect.arrayContaining(Object.keys(LIMITED_AS_404)));
    expect(maps.calls).toEqual([]);
  });

  it('but the AI turn has no hourly limit, and its 429 names the wait', async () => {
    const app = buildApp({ config: testConfig({ PLAN_TURNS_PER_HOUR: '1' }) });
    const limited: string[] = [];
    for (const name of routesOf(app)) {
      const { cookie } = await newSession(app);
      const ask = () =>
        send(app, name)
          .set('Cookie', cookie)
          .set('Origin', WEB_ORIGIN)
          .set('Content-Type', 'application/json');
      await ask();
      const second = await ask();
      if (second.status !== 429) continue;
      limited.push(name);
      const wait = Number(second.headers['retry-after']);
      expect(wait).toBeGreaterThan(60);
      expect(wait).toBeLessThanOrEqual(3_600);
    }
    expect(limited).toEqual(['POST /ai/plan-turn']);
  });

  it('that changes something refuses a foreign page', async () => {
    const app = buildApp();
    const mutating = routesOf(app).filter((name) => !name.startsWith('GET '));
    expect(mutating.length).toBeGreaterThanOrEqual(14);
    for (const name of mutating) {
      const json = () => send(app, name).set('Content-Type', 'application/json');
      expect((await json()).status, `${name} without an Origin`).toBe(403);
      const foreign = await json().set('Origin', 'https://evil.example');
      expect(foreign.status, `${name} from another site`).toBe(403);
      const form = await send(app, name)
        .set('Origin', WEB_ORIGIN)
        .set('Content-Type', 'application/x-www-form-urlencoded');
      expect(form.status, `${name} as a form`).toBe(415);
    }
    expect(await ownerDb.user.count()).toBe(0); // refused before a session is made
  });
});

describe('buckets', () => {
  it('are separate: what was looked at does not stop a decision, and nobody uses up another', async () => {
    const app = buildApp({ config: testConfig({ SEARCH_RATE_LIMIT_PER_MIN: '1' }) });
    const session = await newSession(app);
    const create = () => session.post('/proposals', { routeRef: 'rt_x' });
    const confirm = () =>
      session
        .post(`/proposals/${randomUUID()}/confirm`, { planDigest: 'a'.repeat(64) })
        .set('Idempotency-Key', randomUUID());
    expect((await create()).status).toBe(404);
    expect((await create()).status).toBe(429);
    expect((await confirm()).status).toBe(404);
    const other = await newSession(app);
    expect((await other.post('/proposals', { routeRef: 'rt_x' })).status).toBe(404);
  });

  it('the IP limit counts bodies that cannot be read', async () => {
    const app = buildApp({ config: testConfig({ RATE_LIMIT_PER_MIN: '1' }) });
    const bad = () =>
      request(app)
        .post('/api/v1/echo')
        .set('Origin', WEB_ORIGIN)
        .set('Content-Type', 'application/json')
        .send('{"a":');
    expect((await bad()).status).toBe(400);
    expect((await bad()).status).toBe(429);
  });

  it.each([
    ['0', [200, 429]],
    ['1', [200, 200]],
  ])('with TRUST_PROXY_HOPS=%s, X-Forwarded-For gives %j', async (hops, expected) => {
    const config = testConfig({ RATE_LIMIT_PER_MIN: '1', TRUST_PROXY_HOPS: hops });
    const app = buildApp({ config });
    const from = async (ip: string) =>
      (await request(app).get('/api/v1/health').set('X-Forwarded-For', ip)).status;
    expect([await from('203.0.113.1'), await from('203.0.113.2')]).toEqual(expected);
  });
});

describe('answers', () => {
  it('allow a browser to load nothing, and can be framed by nobody', async () => {
    const { headers } = await request(buildApp()).get('/api/v1/health');
    expect(headers['content-security-policy']).toBe(
      "default-src 'none';base-uri 'none';form-action 'none';frame-ancestors 'none'",
    );
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers).not.toHaveProperty('x-powered-by');
  });

  it('a body over 100 kB is refused', async () => {
    const res = await request(buildApp())
      .post('/api/v1/echo')
      .set('Origin', WEB_ORIGIN)
      .send({ message: 'x'.repeat(101 * 1024) });
    expect(res.status).toBe(413);
  });

  const malformed: [string, number, (app: Express) => request.Test][] = [
    ['a path that cannot be decoded', 400, (app) => request(app).get('/api/v1/trips/%E0%A4%A')],
    [
      'an unknown charset',
      415,
      (app) =>
        request(app)
          .post('/api/v1/echo')
          .set('Origin', WEB_ORIGIN)
          .set('Content-Type', 'application/json; charset=klingon')
          .send('{}'),
    ],
    [
      'an unknown encoding',
      415,
      (app) =>
        request(app)
          .post('/api/v1/echo')
          .set('Origin', WEB_ORIGIN)
          .set('Content-Type', 'application/json')
          .set('Content-Encoding', 'klingon')
          .send('{}'),
    ],
  ];
  it.each(malformed)('%s is the fault of the client: %i', async (_, status, call) => {
    const res = await call(buildApp());
    expect(res.status).toBe(status);
    expect(shared.ErrorEnvelope.safeParse(res.body).success).toBe(true);
    expect(res.text).not.toContain('klingon');
  });
});

describe('production', () => {
  const production = { NODE_ENV: 'production' };

  it('an unexpected error tells the client nothing, and the test routes are not there', async () => {
    const db = createDb('postgresql://nobody:hidden@localhost:1/none', 500);
    const broken = buildApp({ config: testConfig(production), db });
    const res = await request(broken).get('/api/v1/trips');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      error: { code: 'internal_error', message: 'Something went wrong' },
    });
    const app = buildApp({ config: testConfig(production) });
    expect((await request(app).get('/api/v1/__boom')).status).toBe(404);
  });

  it('the cookie is Secure, HttpOnly and SameSite=Lax', async () => {
    const res = await request(buildApp({ config: testConfig(production) })).get('/api/v1/me');
    const [cookie] = res.headers['set-cookie'] as unknown as string[];
    expect(cookie).toMatch(/; HttpOnly; Secure; SameSite=Lax$/);
  });

  it('does not start with the secret of .env.example', () => {
    const example = readFileSync(
      path.resolve(import.meta.dirname, '../../../.env.example'),
      'utf8',
    );
    const SESSION_SECRET = /^SESSION_SECRET=(.*)$/m.exec(example)?.[1] ?? '';
    expect(SESSION_SECRET.length).toBeGreaterThanOrEqual(32); // or the length rule would do
    expect(() => testConfig({ ...production, SESSION_SECRET })).toThrow('SESSION_SECRET (invalid)');
    expect(testConfig({ SESSION_SECRET }).SESSION_SECRET).toBe(SESSION_SECRET);
  });

  it('is what npm start runs', () => {
    const file = path.resolve(import.meta.dirname, '../package.json');
    const { scripts } = JSON.parse(readFileSync(file, 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(scripts.start).toMatch(/^NODE_ENV=production /);
  });
});

describe('every text a client can send', () => {
  /** Paths of strings without an upper bound. */
  function unbounded(node: unknown, at: string): string[] {
    if (typeof node !== 'object' || node === null) return [];
    const { type, maxLength, pattern, format } = node as Record<string, unknown>;
    if ('enum' in node || 'const' in node) return [];
    const fixed = format === 'uuid' || (typeof pattern === 'string' && /\{64\}\$$/.test(pattern));
    const own = type === 'string' && maxLength === undefined && !fixed ? [at] : [];
    return [
      ...own,
      ...Object.entries(node).flatMap(([key, value]) => unbounded(value, `${at}.${key}`)),
    ];
  }
  it('has a maximum length', () => {
    const requests = Object.entries(shared as Record<string, unknown>).flatMap(([name, schema]) =>
      /(Request|Query|Sample)$/.test(name) && schema instanceof z.ZodType
        ? [[name, schema] as const]
        : [],
    );
    expect(requests.length).toBeGreaterThanOrEqual(9);
    const problems = requests.flatMap(([name, schema]) =>
      unbounded(z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }), name),
    );
    expect(problems).toEqual([]);
    expect(unbounded(z.toJSONSchema(z.object({ a: z.string() })), 'x')).toHaveLength(1);
  });
});

describe('the database role of the app', () => {
  it('reads and writes rows in every table of the app, and can do nothing else', async () => {
    const dml = ['DELETE', 'INSERT', 'SELECT', 'UPDATE'];
    const all = [...dml, 'REFERENCES', 'TRIGGER', 'TRUNCATE'];
    const found = await ownerDb.$queryRaw<{ t: string; granted: string[] }[]>`
      SELECT c.relname AS t, array_agg(p ORDER BY p) AS granted
      FROM pg_class c CROSS JOIN unnest(${all}::text[]) AS p
      WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace
        AND has_table_privilege('wayfinder_app', c.oid, p)
      GROUP BY 1 ORDER BY 1`;
    expect(found.map(({ t }) => t)).toEqual(
      expect.arrayContaining(['trips', 'users', 'eval_runs']),
    );
    for (const { t, granted } of found) expect(granted, t).toEqual(dml);
    // Prisma's own table is there, and the role has no privilege on it, not even for one column.
    const tables = await ownerDb.$queryRaw<{ t: string; columns: boolean }[]>`
      SELECT relname AS t,
        has_any_column_privilege('wayfinder_app', oid, 'SELECT, INSERT, UPDATE, REFERENCES') AS columns
      FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace`;
    const migrations = '_prisma_migrations';
    expect(tables).toContainEqual({ t: migrations, columns: false });
    expect(found.map(({ t }) => t).sort()).toEqual(
      tables.flatMap(({ t }) => (t === migrations ? [] : [t])).sort(),
    );
    await expect(appDb.$queryRawUnsafe(`SELECT 1 FROM "${migrations}"`)).rejects.toThrow(
      /permission denied/i,
    );
    const [role] = await ownerDb.$queryRaw<object[]>`
      SELECT rolsuper, rolcreatedb, rolcreaterole, rolbypassrls,
        (SELECT count(*)::int FROM pg_class WHERE relowner = r.oid) AS owned,
        has_schema_privilege(rolname, 'public', 'CREATE') AS creates
      FROM pg_roles r WHERE rolname = 'wayfinder_app'`;
    expect(role).toEqual({
      rolsuper: false,
      rolcreatedb: false,
      rolcreaterole: false,
      rolbypassrls: false,
      owned: 0,
      creates: false,
    });
    await expect(appDb.$executeRawUnsafe('DROP TABLE trips')).rejects.toThrow(/must be owner/i);
  });
});
