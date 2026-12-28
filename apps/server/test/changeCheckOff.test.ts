// The planted fault: the deadline check on confirming is missing. The evals have no database and no
// trip under way, so it is planted here, by module mocking as in defences.test.ts. The same attack
// runs twice: with the check nothing is saved, and without it the late trip gets through. So the
// check is what stops it, and nothing else.
import { randomUUID } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';
import type * as ChangeCheck from '../src/services/changeCheck.js';
import { LiveTripStore } from '../src/refs/liveTripStore.js';
import { buildApp, fakeClock, newSession, ownerDb, resetDb } from './helpers.js';
import { Driver } from './navigationHelpers.js';
import { saveTrip } from './tripHelpers.js';

const check = vi.hoisted(() => ({ off: false, asked: 0 }));
vi.mock('../src/services/changeCheck.js', async (original) => {
  const real = await original<typeof ChangeCheck>();
  const clearlyWorse: typeof real.clearlyWorse = (card, now) => {
    check.asked += 1;
    return check.off ? null : real.clearlyWorse(card, now);
  };
  return { ...real, clearlyWorse };
});

beforeEach(async () => {
  await resetDb();
  check.asked = 0;
});

/** The deadline is met on the card, and missed when it is confirmed three minutes later. */
async function confirmLate() {
  const clock = fakeClock();
  const app = buildApp({ clock, live: new LiveTripStore({ clock }) });
  const session = await newSession(app);
  const id = await saveTrip(session, 'iceberg', 'mall');
  const driver = new Driver(session, id, clock);
  await driver.start();
  await driver.view();
  type Card = {
    kind: string;
    proposal: { proposalId: string; planDigest: string };
    change: { arrivalAfterIso: string; deadline: { status: string } | null };
  };
  const ask = async () =>
    (await session.post(`/trips/${id}/changes`, { category: 'pharmacy', position: 'last' }))
      .body as Card;
  const arrival = Date.parse((await ask()).change.arrivalAfterIso);
  const deadlineAt = new Date(arrival + 2 * 60_000);
  await ownerDb.trip.update({ where: { id }, data: { deadlineAt } });
  const { proposal, change } = await ask();
  expect(change.deadline?.status).toBe('at_risk');
  clock.advance(3 * 60_000);
  const res = await session
    .post(`/trips/${id}/changes/${proposal.proposalId}/confirm`, {
      planDigest: proposal.planDigest,
    })
    .set('Idempotency-Key', randomUUID());
  const status = (await driver.view()).deadline?.status;
  return { kind: (res.body as Card).kind, stops: await ownerDb.stop.count(), status };
}

it('saves a stop that misses the deadline only when the check is missing', async () => {
  check.off = false;
  expect(await confirmLate()).toMatchObject({ kind: 'proposal', stops: 2 });
  expect(check.asked).toBe(1);

  await resetDb();
  check.off = true;
  expect(await confirmLate()).toEqual({ kind: undefined, stops: 3, status: 'late' });
  expect(check.asked).toBe(2);
});
