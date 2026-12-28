// Retention (D9) with a clock that only moves when told to. Every rule just before, at and just
// after its boundary.
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createLogger } from '../src/logger.js';
import { LiveTripStore } from '../src/refs/liveTripStore.js';
import { PURGE_LOCK, RetentionService } from '../src/services/retention.js';
import {
  appDb,
  fakeClock,
  memoryStream,
  newSession,
  ownerDb,
  resetDb,
  testConfig,
} from './helpers.js';
import { START, savedTrip, setup, startedTrip, type Setup } from './navigationHelpers.js';
import { confirm, outcome, proposeTo, saveTrip, userIdOf } from './tripHelpers.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const AROUND = [
  ['just before', -1, false],
  ['at', 0, true],
  ['just after', 1, true],
] as const;

beforeEach(resetDb);

function jobFor(env: Pick<Setup, 'clock' | 'live'>, logger = createLogger('silent')) {
  const deps = { db: appDb, live: env.live, clock: env.clock, logger, abandonAfterMin: 120 };
  return new RetentionService(deps);
}
const alone = () => {
  const clock = fakeClock();
  const live = new LiveTripStore({ clock });
  return { clock, live, now: () => clock(), job: jobFor({ clock, live }) };
};

/** A user as the app creates one, with a trip, its stop, its proposal and a stored answer. */
async function userWithEverything(now: number) {
  const at = new Date(now);
  const expiresAt = new Date(now + 400 * DAY);
  const user = await ownerDb.user.create({
    data: {
      createdAt: at,
      lastSeenAt: at,
      sessions: { create: { createdAt: at, expiresAt } },
      preferences: { create: { key: 'fuel_type', value: 'diesel' } },
    },
  });
  const trip = await ownerDb.trip.create({
    data: {
      userId: user.id,
      originLabel: 'Current location',
      timezone: 'America/St_Johns',
      createdAt: at,
      confirmedAt: at,
      stops: {
        create: { seq: 0, kind: 'destination', providerPlaceId: 'ChIJx', userLabel: 'mall' },
      },
    },
  });
  const proposal = { userId: user.id, kind: 'new_trip' as const, payload: {}, planDigest: 'x' };
  await ownerDb.proposal.create({
    data: { ...proposal, tripId: trip.id, status: 'consumed', createdAt: at, expiresAt },
  });
  await ownerDb.idempotencyKey.create({
    data: {
      userId: user.id,
      key: randomUUID(),
      route: 'r',
      requestFingerprint: 'f',
      state: 'completed',
      expiresAt,
    },
  });
  return { userId: user.id, tripId: trip.id };
}

/** Rows of each table that belong to this user, found through the real foreign keys. */
async function rowsOf(userId: string): Promise<Record<string, number>> {
  const owned = await ownerDb.$queryRaw<{ table_name: string }[]>`
    SELECT table_name FROM information_schema.columns
    WHERE table_schema = 'public' AND column_name = 'user_id' ORDER BY 1`;
  const rows: Record<string, number> = {};
  for (const { table_name: table } of owned) {
    const [found] = await ownerDb.$queryRawUnsafe<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM "${table}" WHERE user_id = '${userId}'`,
    );
    rows[table] = found?.n ?? -1;
  }
  return rows;
}

describe('abandoned trips', () => {
  it.each(AROUND)('%s 2 hours after the last accepted sample', async (_, ms, ended) => {
    const env = setup();
    const driver = await startedTrip(env);
    await driver.drive(START);
    env.clock.advance(2 * HOUR + ms);
    const counts = await jobFor(env).runPurge();
    expect(counts?.tripsAbandoned).toBe(ended ? 1 : 0);
    const row = await ownerDb.trip.findUniqueOrThrow({ where: { id: driver.id } });
    expect(row).toMatchObject(
      ended
        ? { status: 'cancelled', endReason: 'abandoned', endedAt: new Date(env.clock()) }
        : { status: 'active', endReason: null, endedAt: null },
    );
    if (ended) expect(env.live.size).toBe(0);
  });

  it.each(AROUND)('%s 2 hours after a start that no sample followed', async (_, ms, ended) => {
    const env = setup();
    await startedTrip(env);
    env.clock.advance(2 * HOUR + ms);
    expect((await jobFor(env).runPurge())?.tripsAbandoned).toBe(ended ? 1 : 0);
  });

  it('a repeated or older sample does not extend the 2 hours', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    await driver.drive(START);
    await driver.drive(START);
    env.clock.advance(2 * HOUR - 1);
    expect((await driver.post(START)).status).toBe(200); // the same number again
    driver.seq -= 1;
    expect((await driver.post(START)).status).toBe(200); // an older one
    env.clock.advance(1);
    expect((await jobFor(env).runPurge())?.tripsAbandoned).toBe(1);
  });

  it('a sample with poor accuracy does extend them', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    env.clock.advance(2 * HOUR - 10_000);
    await driver.drive(START, 900);
    env.clock.advance(HOUR);
    expect((await jobFor(env).runPurge())?.tripsAbandoned).toBe(0);
  });

  it('cannot be resumed and is not in the way of a new trip, even before the job has run', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    const next = await saveTrip(driver.session, 'mall');
    env.clock.advance(2 * HOUR);
    expect(outcome(await driver.send(START))).toBe('409 trip_not_active');
    expect(env.live.size).toBe(0);
    expect(outcome(await driver.arrive(0))).toBe('409 trip_not_active');
    expect(outcome(await driver.next(0))).toBe('409 trip_not_active');
    expect(outcome(await driver.complete())).toBe('409 invalid_transition');
    expect(outcome(await driver.start())).toBe('409 invalid_transition');
    expect(await driver.view()).toMatchObject({ status: 'cancelled', endReason: 'abandoned' });

    const started = await driver.session
      .post(`/trips/${next}/start`, driver.body(START))
      .set('Idempotency-Key', randomUUID());
    expect(started.status).toBe(200);
  });

  it('a new trip starts although the overdue one was never looked at', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    const next = await saveTrip(driver.session, 'mall');
    env.clock.advance(2 * HOUR);
    const started = await driver.session
      .post(`/trips/${next}/start`, driver.body(START))
      .set('Idempotency-Key', randomUUID());
    expect(started.status).toBe(200);
  });

  it.each(['the list', 'its detail'])(
    'is shown as ended by %s at once, without the job',
    async (where) => {
      const env = setup();
      const driver = await startedTrip(env);
      env.clock.advance(2 * HOUR - 1);
      const look = async () => {
        const path = where === 'the list' ? '/trips' : `/trips/${driver.id}`;
        const body = (await driver.session.get(path)).body as { trips?: object[] };
        return body.trips ? body.trips[0] : body;
      };
      expect(await look()).toMatchObject({ status: 'active' });
      env.clock.advance(1);
      expect(await look()).toMatchObject({
        status: 'cancelled',
        endReason: 'abandoned',
        endMessage: 'Ended automatically after 2 hours without location',
      });
      expect(env.live.size).toBe(0);
    },
  );

  it.each([
    [120, '2 hours'],
    [60, '1 hour'],
    [90, '90 minutes'],
    [2, '2 minutes'],
    [1, '1 minute'],
  ])('with ABANDON_AFTER_MIN=%i every view says "after %s"', async (minutes, words) => {
    const config = testConfig({ ABANDON_AFTER_MIN: String(minutes) });
    const env = setup({ config });
    const driver = await startedTrip(env);
    env.clock.advance(minutes * 60_000);
    const said = { endMessage: `Ended automatically after ${words} without location` };
    expect(await driver.view()).toMatchObject(said);
    expect((await driver.session.get(`/trips/${driver.id}`)).body).toMatchObject(said);
    expect((await driver.session.get('/trips')).body).toMatchObject({ trips: [said] });
  });

  it('is named in the history, and a trip the user cancelled is not', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    const other = await savedTrip(env);
    await other.start();
    await other.cancel();
    env.clock.advance(2 * HOUR);
    await jobFor(env).runPurge();
    const list = await driver.session.get('/trips');
    expect(list.body).toMatchObject({ trips: [{ status: 'cancelled', endReason: 'abandoned' }] });
    expect((await driver.session.get(`/trips/${driver.id}`)).body).toMatchObject({
      endReason: 'abandoned',
    });
    const theirs = await other.session.get(`/trips/${other.id}`);
    expect(theirs.body).toMatchObject({ status: 'cancelled' });
    expect(theirs.body).not.toHaveProperty('endReason');
    expect(theirs.body).not.toHaveProperty('endMessage');
  });

  it('leaves the active trip of somebody else alone', async () => {
    const env = setup();
    await startedTrip(env);
    env.clock.advance(HOUR);
    const other = await startedTrip(env);
    env.clock.advance(HOUR);
    expect((await jobFor(env).runPurge())?.tripsAbandoned).toBe(1);
    expect(await other.view()).toMatchObject({ status: 'active' });
    expect(env.live.size).toBe(1);
  });
});

describe('[CP4 F06] an overdue trip whose row is locked', () => {
  /** Another transaction that holds the trip until `finish`, and may change it first. */
  async function lockTrip(id: string, lastSampleAt?: Date) {
    let finish = () => {};
    let locked = () => {};
    const ready = new Promise<void>((done) => (locked = done));
    const ended = ownerDb.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM trips WHERE id = ${id}::uuid FOR UPDATE`;
      if (lastSampleAt) await tx.trip.update({ where: { id }, data: { lastSampleAt } });
      locked();
      await new Promise<void>((done) => (finish = done));
    });
    await ready;
    return async () => {
      finish();
      await ended;
    };
  }
  const row = (id: string) => ownerDb.trip.findUniqueOrThrow({ where: { id } });

  it.each(AROUND)('%s the limit: History waits for it', async (_, ms, ended) => {
    const env = setup();
    const driver = await startedTrip(env);
    env.clock.advance(2 * HOUR + ms);
    const release = await lockTrip(driver.id);
    const list = driver.session.get('/trips').then((res) => res);
    await sleep(200);
    await release();
    const [trip] = ((await list).body as { trips: object[] }).trips;
    expect(trip).toMatchObject({ status: ended ? 'cancelled' : 'active' });
    expect(env.live.size).toBe(ended ? 0 : 1);
  });

  it('is not ended when the transaction it waited for brought a new sample', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    env.clock.advance(2 * HOUR);
    const release = await lockTrip(driver.id, new Date(env.clock()));
    const view = driver.view();
    await sleep(200);
    await release();
    expect(await view).toMatchObject({ status: 'active' });
    expect(env.live.size).toBe(1);
  });

  it('refuses a sample that got the row only after the limit, and ends the trip', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    env.clock.advance(2 * HOUR - 1);
    const release = await lockTrip(driver.id);
    driver.seq += 1;
    const sample = driver.post(START); // not overdue yet, so it goes on to its own lock
    await sleep(200);
    env.clock.advance(1);
    await release();
    expect(outcome(await sample)).toBe('409 trip_not_active');
    expect(await row(driver.id)).toMatchObject({
      status: 'cancelled',
      endReason: 'abandoned',
      lastSeq: 0,
    });
    expect(env.live.size).toBe(0);
  });

  it('is left for the next run by the purge job, which does not wait', async () => {
    const env = setup();
    const driver = await startedTrip(env);
    env.clock.advance(2 * HOUR);
    const release = await lockTrip(driver.id);
    expect((await jobFor(env).runPurge())?.tripsAbandoned).toBe(0);
    await release();
    expect((await jobFor(env).runPurge())?.tripsAbandoned).toBe(1);
  });
});

describe('the purge job', () => {
  it.each(AROUND)('proposals: %s 24 hours after their end', async (_, ms, gone) => {
    const { clock, job, now } = alone();
    const { userId } = await userWithEverything(now());
    await ownerDb.proposal.deleteMany();
    const statuses = ['pending', 'expired', 'superseded', 'rejected', 'consumed'] as const;
    const expiresAt = new Date(now() + 15 * MIN);
    await ownerDb.proposal.createMany({
      data: statuses.map((status) => ({
        userId,
        status,
        expiresAt,
        kind: 'new_trip' as const,
        payload: {},
        planDigest: 'x',
      })),
    });
    clock.advance(15 * MIN + DAY + ms);
    expect((await job.runPurge())?.proposals).toBe(gone ? statuses.length : 0);
  });

  it('a purged proposal leaves the trip it became untouched', async () => {
    const env = setup();
    const session = await newSession(env.app);
    const id = await saveTrip(session, 'iceberg', 'mall');
    const before = (await session.get(`/trips/${id}`)).body as object;
    expect(before).toMatchObject({ stops: [{ kind: 'stop' }, { kind: 'destination' }] });
    env.clock.advance(15 * MIN + DAY);
    expect(await jobFor(env).runPurge()).toMatchObject({ proposals: 1, trips: 0, users: 0 });
    expect(await ownerDb.proposal.count()).toBe(0);
    expect((await session.get(`/trips/${id}`)).body).toEqual(before);
    // Nothing points from a trip to a proposal, so no later change can make this a cascade unseen.
    const pointing = await ownerDb.$queryRaw<unknown[]>`
      SELECT conname FROM pg_constraint WHERE contype = 'f' AND confrelid = 'proposals'::regclass`;
    expect(pointing).toEqual([]);
  });

  it.each(AROUND)('idempotency keys: %s 24 hours', async (_, ms, gone) => {
    const env = setup();
    const session = await newSession(env.app);
    await saveTrip(session, 'mall');
    env.clock.advance(DAY + ms);
    expect((await jobFor(env).runPurge())?.idempotencyKeys).toBe(gone ? 1 : 0);
  });

  it.each(AROUND)('sessions: %s their expiry', async (_, ms, gone) => {
    const { clock, job, now } = alone();
    const { userId } = await userWithEverything(now());
    await ownerDb.session.updateMany({ data: { expiresAt: new Date(now() + DAY) } });
    clock.advance(DAY + ms);
    expect((await job.runPurge())?.sessions).toBe(gone ? 1 : 0);
    expect(await ownerDb.user.count({ where: { id: userId } })).toBe(1); // it still has a trip
  });

  it.each(AROUND)('trips: %s 90 days, unless active', async (_, ms, gone) => {
    const { clock, job, now } = alone();
    const { userId } = await userWithEverything(now());
    const trip = { userId, originLabel: 'x', timezone: 'UTC', createdAt: new Date(now()) };
    const confirmedAt = new Date(now());
    for (const status of ['completed', 'cancelled', 'active'] as const) {
      const lastSampleAt = new Date(now() + 90 * DAY);
      await ownerDb.trip.create({ data: { ...trip, status, confirmedAt, lastSampleAt } });
    }
    clock.advance(90 * DAY + ms);
    await ownerDb.user.updateMany({ data: { lastSeenAt: new Date(now()) } });
    expect(await job.runPurge()).toMatchObject({ trips: gone ? 3 : 0, users: 0 });
    expect(await ownerDb.trip.count({ where: { status: 'active' } })).toBe(1);
    expect(await ownerDb.stop.count()).toBe(gone ? 0 : 1);
  });

  it.each(AROUND)(
    'users: %s 30 days after they were last seen, with all they own',
    async (_, ms, gone) => {
      const { clock, job, now } = alone();
      const { userId } = await userWithEverything(now());
      const full = await rowsOf(userId);
      expect(full).toEqual({
        idempotency_keys: 1,
        preferences: 1,
        proposals: 1,
        sessions: 1,
        trips: 1,
      });
      clock.advance(30 * DAY + ms);
      const other = await userWithEverything(now());
      expect((await job.runPurge())?.users).toBe(gone ? 1 : 0);
      const none = Object.fromEntries(Object.keys(full).map((table) => [table, 0]));
      expect(await rowsOf(userId)).toEqual(gone ? none : full);
      // No orphans, and nothing of anybody else.
      expect(await ownerDb.stop.count()).toBe(gone ? 1 : 2);
      expect(await rowsOf(other.userId)).toEqual(full);
      expect(await ownerDb.user.count()).toBe(gone ? 1 : 2);
    },
  );

  it.each(AROUND)('a request moves the 30 days: %s the boundary after it', async (_, ms, gone) => {
    const env = setup();
    const session = await newSession(env.app);
    await saveTrip(session, 'mall');
    const userId = await userIdOf(session);
    env.clock.advance(29 * DAY);
    expect((await session.get('/trips')).status).toBe(200);
    const seen = await ownerDb.user.findUniqueOrThrow({ where: { id: userId } });
    expect(seen.lastSeenAt.getTime()).toBe(env.clock());
    env.clock.advance(30 * DAY + ms);
    expect((await jobFor(env).runPurge())?.users).toBe(gone ? 1 : 0);
  });

  it.each(AROUND)(
    'users without a session or a trip: %s 1 hour after they were created',
    async (_, ms, gone) => {
      const { clock, job, now } = alone();
      const at = new Date(now());
      await ownerDb.user.create({ data: { createdAt: at, lastSeenAt: at } });
      const withTrip = await userWithEverything(now());
      await ownerDb.session.deleteMany();
      const withSession = await userWithEverything(now());
      await ownerDb.trip.deleteMany({ where: { userId: withSession.userId } });
      clock.advance(HOUR + ms);
      expect((await job.runPurge())?.users).toBe(gone ? 1 : 0);
      const left = await ownerDb.user.findMany({ select: { id: true } });
      expect(left.map(({ id }) => id)).toEqual(
        expect.arrayContaining([withTrip.userId, withSession.userId]),
      );
    },
  );

  it('ends an overdue trip first, so that its user can go in the same run', async () => {
    const env = setup();
    await startedTrip(env);
    env.clock.advance(30 * DAY);
    expect(await jobFor(env).runPurge()).toMatchObject({ tripsAbandoned: 1, users: 1 });
    expect(await ownerDb.trip.count()).toBe(0);
  });

  it('does nothing the second time', async () => {
    const { clock, job, now } = alone();
    await userWithEverything(now());
    clock.advance(30 * DAY);
    expect((await job.runPurge())?.users).toBe(1);
    expect(await job.runPurge()).toEqual({
      tripsAbandoned: 0,
      proposals: 0,
      idempotencyKeys: 0,
      sessions: 0,
      trips: 0,
      users: 0,
    });
  });

  it('never runs twice at once', async () => {
    const { clock, job, now } = alone();
    await userWithEverything(now());
    clock.advance(30 * DAY);
    let finish = () => {};
    const held = ownerDb.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(${PURGE_LOCK}::bigint)::text`;
      await new Promise<void>((done) => (finish = done));
    });
    await sleep(100);
    expect(await job.runPurge()).toBeNull();
    expect(await ownerDb.user.count()).toBe(1);
    finish();
    await held;
    const both = await Promise.all([job.runPurge(), job.runPurge()]);
    expect(both.reduce((sum, counts) => sum + (counts?.users ?? 0), 0)).toBe(1);
    expect(await ownerDb.user.count()).toBe(0);
  });

  it('does not wait for a request that is using a row, and takes it the next time', async () => {
    const { clock, job, now } = alone();
    const { userId } = await userWithEverything(now());
    clock.advance(30 * DAY);
    let finish = () => {};
    const request = ownerDb.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR KEY SHARE`;
      await new Promise<void>((done) => (finish = done));
    });
    await sleep(100);
    expect((await job.runPurge())?.users).toBe(0);
    finish();
    await request;
    expect((await job.runPurge())?.users).toBe(1);
  });

  it('does not touch live data of anybody', async () => {
    const env = setup();
    await userWithEverything(env.clock());
    env.clock.advance(30 * DAY);
    const driver = await startedTrip(env);
    const pending = await proposeTo(driver.session, 'mall');
    const userId = await userIdOf(driver.session);
    const before = await rowsOf(userId);
    expect((await jobFor(env).runPurge())?.users).toBe(1);
    expect(await rowsOf(userId)).toEqual(before);
    expect(await driver.drive(START)).toMatchObject({ status: 'active' });
    expect((await confirm(driver.session, pending)).status).toBe(201);
  });

  it('logs counts only', async () => {
    const { clock, live, now } = alone();
    const { userId, tripId } = await userWithEverything(now());
    clock.advance(30 * DAY);
    const { stream, output } = memoryStream();
    await jobFor({ clock, live }, createLogger('info', stream)).runPurge();
    const line = JSON.parse(output()) as Record<string, unknown>;
    expect(line).toMatchObject({ msg: 'purge done', users: 1 });
    expect(output()).not.toContain(userId);
    expect(output()).not.toContain(tripId);
    const extra = Object.entries(line).filter(
      ([name, value]) => typeof value !== 'number' && !['msg', 'hostname'].includes(name),
    );
    expect(extra).toEqual([]);
  });
});

describe('ABANDON_AFTER_MIN', () => {
  const env = (extra: object) => ({
    DATABASE_URL: 'postgresql://a:b@localhost:5432/c',
    SESSION_SECRET: 'x'.repeat(32),
    WEB_ORIGIN: 'http://localhost:5173',
    GOOGLE_MAPS_SERVER_KEY: 'x',
    ANTHROPIC_API_KEY: 'y',
    AI_ENABLED: 'false',
    ...extra,
  });
  it('is 120 by default, and shorter only outside production', () => {
    expect(testConfig().ABANDON_AFTER_MIN).toBe(120);
    expect(loadConfig(env({ ABANDON_AFTER_MIN: '2' })).ABANDON_AFTER_MIN).toBe(2);
    const production = (minutes: string) =>
      loadConfig(env({ NODE_ENV: 'production', ABANDON_AFTER_MIN: minutes })).ABANDON_AFTER_MIN;
    expect(() => production('119')).toThrow('ABANDON_AFTER_MIN (invalid)');
    expect(production('120')).toBe(120);
  });

  it('is what the app goes by', async () => {
    const env = setup({ config: testConfig({ ABANDON_AFTER_MIN: '2' }) });
    const driver = await startedTrip(env);
    env.clock.advance(2 * MIN);
    expect(await driver.view()).toMatchObject({ status: 'cancelled', endReason: 'abandoned' });
  });
});
