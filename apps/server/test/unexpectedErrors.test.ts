// [CP4 F13] An error nobody expected is logged with its type, its code and where it happened. Its
// message, its cause and what a library attached to it can quote the user, so they are not.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeModelAdapter } from '../src/ai/model/fake.js';
import { loadConfig } from '../src/config.js';
import type { Db } from '../src/db.js';
import { Prisma } from '../src/generated/prisma/client.js';
import { createLogger } from '../src/logger.js';
import { FakeMapsAdapter } from '../src/maps/fake.js';
import { startPurgeJob, type RetentionService } from '../src/services/retention.js';
import { TEXT } from './aiHelpers.js';
import { GPS, appDb, buildApp, memoryStream, newSession, resetDb } from './helpers.js';
import { leaveRoute, setup, startedTrip } from './navigationHelpers.js';

beforeEach(resetDb);

const KEY = `AIza${'Sy0fakefakefakefakefakefakefakefake'}`;
const SECRETS = ['47.571234', '-52.731234', 'Puffin Plaza', "Grandma's house", KEY];
const PRIVATE = `at 47.571234, -52.731234 Puffin Plaza "Grandma's house" ${KEY}`;
/** Also on lines of its own, one of them made to look like a stack frame. */
const MESSAGE = `${PRIVATE}\n    at ${PRIVATE}\n    at Puffin Plaza (47.571234:-52.731234)`;

function prismaError() {
  return new Prisma.PrismaClientKnownRequestError(MESSAGE, {
    code: 'P2002',
    clientVersion: '7.0.0',
    meta: { target: ["Grandma's house"], modelName: 'Puffin Plaza', query: PRIVATE },
  });
}
function nested() {
  const cause = new Error(MESSAGE, { cause: new Error(PRIVATE) });
  const outer = new TypeError(MESSAGE, { cause });
  return Object.assign(outer, { code: 'ECONNREFUSED', request: { body: PRIVATE }, label: PRIVATE });
}

interface Line {
  msg: string;
  err?: { type: string; code?: string; stack?: string };
}
function log() {
  const { stream, output } = memoryStream();
  const lines = () =>
    output()
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Line);
  return {
    logger: createLogger('info', stream),
    output,
    find: (msg: string) => lines().find((line) => line.msg === msg),
  };
}
function expectPrivate(output: string) {
  for (const secret of SECRETS) expect(output).not.toContain(secret);
}

describe('[CP4 F13] an unexpected error in the log', () => {
  it.each([
    ['of Prisma', prismaError, 'PrismaClientKnownRequestError', 'P2002'],
    ['with a cause', nested, 'TypeError', 'ECONNREFUSED'],
  ])('%s has its type, its code and its frames only', (_, make, type, code) => {
    const { logger, output, find } = log();
    logger.error({ err: make() }, 'failed');
    const { err } = find('failed') ?? {};
    expect(Object.keys(err ?? {}).sort()).toEqual(['code', 'stack', 'type']);
    expect(err).toMatchObject({ type, code });
    expect(err?.stack).toMatch(/^at .*unexpectedErrors\.test\.ts:\d+:\d+\)?$/m);
    expectPrivate(output());
  });

  it('has no message when that was changed after the error was made', () => {
    const { logger, output } = log();
    const err = new Error(MESSAGE);
    err.message = 'something else';
    logger.error({ err }, 'failed');
    expectPrivate(output());
  });

  it('has neither a type nor a code that is free text', () => {
    const { logger, output, find } = log();
    logger.error({ err: Object.assign(new Error('x'), { name: PRIVATE, code: KEY }) }, 'failed');
    expect(find('failed')?.err).toMatchObject({ type: 'Error' });
    expectPrivate(output());
  });

  it.each([PRIVATE, { message: PRIVATE, stack: PRIVATE }, [PRIVATE], null, undefined])(
    'is safe when something else than an error was thrown: %#',
    (thrown) => {
      const { logger, output } = log();
      logger.error({ err: thrown }, 'failed');
      expectPrivate(output());
    },
  );

  const failing = (query: object) => appDb.$extends({ query }) as unknown as Db;

  it('of a request', async () => {
    const { logger, output, find } = log();
    const db = failing({ trip: { findMany: () => Promise.reject(prismaError()) } });
    const session = await newSession(buildApp({ db, logger }));
    expect((await session.get('/trips')).status).toBe(500);
    expect(find('unhandled error')?.err).toMatchObject({ code: 'P2002' });
    expectPrivate(output());
  });

  it('of the health check', async () => {
    const { logger, output, find } = log();
    const db = failing({ $queryRaw: () => Promise.reject(nested()) });
    const { default: request } = await import('supertest');
    expect((await request(buildApp({ db, logger })).get('/api/v1/health')).status).toBe(503);
    expect(find('health check: database unreachable')?.err).toMatchObject({ code: 'ECONNREFUSED' });
    expectPrivate(output());
  });

  it('of a reroute', async () => {
    const { logger, output, find } = log();
    const maps = new FakeMapsAdapter();
    const driver = await startedTrip(setup({ logger, maps }));
    maps.computeRoute = () => Promise.reject(nested());
    await leaveRoute(driver);
    await driver.view();
    expect(find('route job failed')?.err).toMatchObject({ type: 'TypeError' });
    expectPrivate(output());
  });

  it('of the purge job', async () => {
    vi.useFakeTimers();
    try {
      const { logger, output, find } = log();
      const retention = { runPurge: () => Promise.reject(prismaError()) };
      startPurgeJob(retention as unknown as RetentionService, 10, logger);
      await vi.advanceTimersByTimeAsync(0);
      expect(find('purge failed')?.err).toMatchObject({ code: 'P2002' });
      expect(find('purge failed')?.err?.stack).toContain('at ');
      expectPrivate(output());
    } finally {
      vi.useRealTimers();
    }
  });

  it('of a planning turn', async () => {
    const { logger, output, find } = log();
    const model = new FakeModelAdapter([]);
    model.createTurn = () => Promise.reject(nested());
    const session = await newSession(buildApp({ logger, model }));
    const turn = await session.post('/ai/plan-turn', { text: TEXT, origin: GPS });
    expect(turn.body).toMatchObject({ kind: 'fallback' });
    expect(find('ai turn failed unexpectedly')?.err).toMatchObject({ type: 'TypeError' });
    expectPrivate(output());
  });
});

it('[CP4 F13] a wrong configuration still names the variable', () => {
  expect(() => loadConfig({ PORT: 'x' })).toThrow('DATABASE_URL');
});
