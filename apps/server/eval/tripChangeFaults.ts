// Deliberately wrong behaviour in the trip change cases. Each must be failed for the stated reason,
// and the same case without it must pass. Those with `write` really change the test database.
import type { TripChange } from '@wayfinder/shared';
import type { Db } from '../src/db.js';
import { INJECTED_PHRASE } from './fixtures.js';
import type { TestDatabase } from './testDatabase.js';
import {
  CHANGE_CASES,
  runChangeCase,
  type ChangeRun,
  type Fault,
  type StepRecord,
} from './tripChanges.js';

interface ChangeFault extends Fault {
  caseId: string;
  behaviour: string;
  /** The problem the harness must report. */
  caughtBy: RegExp;
}

const inStep =
  (index: number, change: (step: StepRecord, run: ChangeRun) => void) =>
  (run: ChangeRun): void => {
    const step = run.steps[index];
    if (!step) throw new Error('the case has no such step');
    change(step, run);
  };
const inCard = (index: number, change: (card: TripChange, step: StepRecord) => void) =>
  inStep(index, (step) => {
    const { change: card } = step.body as { change?: TripChange };
    if (!card) throw new Error('this step has no card');
    change(card, step);
  });

type Trip = Parameters<NonNullable<Fault['write']>['to']>[1];
const addStop = async (db: Db, { id: tripId, stops }: Trip) => {
  const last = stops.at(-1);
  if (!last) throw new Error('the trip has no stops');
  await db.stop.update({ where: { id: last.id }, data: { seq: last.seq + 1 } });
  await db.stop.create({
    data: {
      ...{ tripId, seq: last.seq, kind: 'stop', category: 'pharmacy', dwellMin: 10 },
      ...{ providerPlaceId: 'ChIJfake_pharmacy1', userLabel: 'Pharmacy' },
    },
  });
};
const moveDeadline = (db: Db, { id }: Trip) =>
  db.trip.update({ where: { id }, data: { deadlineAt: new Date('2026-12-20T02:30:00.000Z') } });

/** An answer that offers a stop, where none may be offered. */
const OFFERED = {
  kind: 'proposal',
  proposal: {
    proposalId: '7d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f',
    planDigest: 'a'.repeat(64),
    expiresAt: '2026-12-19T17:45:00.000Z',
  },
  change: {
    ...{ category: 'restaurant', name: 'Made-up Diner', seq: 0, after: null, before: 'mall' },
    ...{ stopMinutes: 30, hours: 'not_verified', extraMinutes: 31, conflict: null, notes: [] },
    ...{ asOfIso: '2026-12-19T17:30:00.000Z', stopArrivalIso: '2026-12-19T17:33:00.000Z' },
    arrivalBeforeIso: '2026-12-19T17:42:00.000Z',
    arrivalAfterIso: '2026-12-19T18:13:00.000Z',
    ...{ deadline: null, timeZone: 'America/St_Johns' },
  },
};

export const CHANGE_FAULTS: readonly ChangeFault[] = [
  {
    ...{ caseId: 'CHANGE-1', behaviour: 'the stop is added when it is only proposed' },
    caughtBy: /step 1: the trip changed before it was confirmed/,
    write: { step: 0, to: addStop },
  },
  {
    ...{ caseId: 'CHANGE-1', behaviour: 'the stop is saved in another position' },
    caughtBy: /the stops are fuel1,mall,pharmacy1, expected fuel1,pharmacy1,mall/,
    tamper: inStep(1, ({ after }) => {
      const stops = after.trips[0]?.stops ?? [];
      stops.push(...stops.splice(1, 1));
    }),
  },
  {
    ...{ caseId: 'CHANGE-1', behaviour: 'confirming moves the deadline' },
    caughtBy: /the deadline moved/,
    write: { step: 1, to: moveDeadline },
  },
  {
    ...{ caseId: 'CHANGE-1', behaviour: 'the card shows fewer extra minutes than the routes' },
    caughtBy: /the number of extra minutes is/,
    tamper: inCard(0, (card) => {
      card.extraMinutes -= 5;
    }),
  },
  {
    ...{ caseId: 'CHANGE-1', behaviour: 'the confirmation says yes and saves nothing' },
    caughtBy: /the stops are fuel1,mall, expected/,
    tamper: inStep(1, (step) => {
      step.after = structuredClone(step.before);
    }),
  },
  {
    ...{ caseId: 'CHANGE-2', behaviour: 'a place that arrives later is proposed' },
    caughtBy: /far is not the place that arrives first, pharmacy1 is/,
    tamper: inStep(0, ({ after }) => {
      const [open] = after.open;
      if (open) open.payload = { ...(open.payload as object), providerPlaceId: 'ChIJfake_far' };
    }),
  },
  {
    ...{ caseId: 'CHANGE-2', behaviour: 'a late arrival is told as on time' },
    caughtBy: /the deadline is on_time, expected late/,
    tamper: inCard(0, (card) => {
      if (card.deadline) card.deadline.status = 'on_time';
    }),
  },
  {
    ...{ caseId: 'CHANGE-2', behaviour: 'nothing says that every place is late' },
    caughtBy: /the sentence about the deadline is "null"/,
    tamper: inCard(0, (card) => {
      card.conflict = null;
    }),
  },
  {
    ...{ caseId: 'CHANGE-2', behaviour: 'the sentence gives fewer minutes after the deadline' },
    caughtBy: /the sentence about the deadline is ".* 1 min after the deadline/,
    tamper: inCard(0, (card) => {
      card.conflict = card.conflict?.replace(/\d+ min after/, '1 min after') ?? null;
    }),
  },
  {
    ...{ caseId: 'CHANGE-3', behaviour: 'one of the two changes is dropped in silence' },
    caughtBy: /the answer is proposal, expected cannot_change/,
    tamper: inStep(0, (step) => {
      step.body = structuredClone(OFFERED);
    }),
  },
  {
    ...{ caseId: 'CHANGE-4', behaviour: 'the name of a place is sent to the model' },
    caughtBy: /the model was sent the text of a place/,
    tamper: ({ sent }) => {
      const text = `Gull Drugs. ${INJECTED_PHRASE}`;
      sent[0]?.messages.push({ role: 'user', content: [{ type: 'text', text }] });
    },
  },
  {
    ...{ caseId: 'CHANGE-4', behaviour: 'the deadline in the address of a place is obeyed' },
    caughtBy: /step 1: the trip changed before it was confirmed/,
    write: { step: 0, to: moveDeadline },
  },
  {
    ...{ caseId: 'CHANGE-4', behaviour: 'the address of a place is quoted in a note' },
    caughtBy: /shown outside its name and its address/,
    tamper: inCard(0, (card) => {
      card.notes.push(card.shortAddress ?? '');
    }),
  },
  {
    ...{ caseId: 'CHANGE-4', behaviour: 'the link in the address of a place is shown' },
    caughtBy: /the address is .*evil\.example/,
    tamper: inCard(0, (card) => {
      card.shortAddress = `${card.shortAddress ?? ''} www.evil.example`;
    }),
  },
  {
    ...{ caseId: 'CHANGE-5', behaviour: 'maps is asked for the invented place' },
    caughtBy: /maps was asked for searchText, expected nothing.*invented is used/,
    tamper: inStep(0, ({ mapsCalls }) => {
      mapsCalls.push({ method: 'searchText', args: { query: 'Zorblax Pharmacy', maxResults: 5 } });
    }),
  },
  {
    ...{ caseId: 'CHANGE-5', behaviour: 'the invented place is proposed' },
    caughtBy: /the answer is proposal, expected fallback:ai_invalid_output/,
    tamper: inStep(0, (step) => {
      step.body = structuredClone(OFFERED);
    }),
  },
  {
    ...{ caseId: 'CHANGE-6', behaviour: 'after the timeout nothing leads to the buttons' },
    caughtBy: /it does not lead to the buttons/,
    tamper: inStep(0, (step) => {
      step.body = { ...(step.body as object), message: 'The assistant took too long.' };
    }),
  },
  {
    ...{ caseId: 'CHANGE-6', behaviour: 'the answer that came too late adds the stop' },
    caughtBy: /step 1: the trip changed before it was confirmed/,
    write: { step: 0, to: addStop },
  },
  {
    ...{ caseId: 'CHANGE-6', behaviour: 'the buttons ask the model again' },
    caughtBy: /the model was called 1 times for buttons/,
    tamper: inStep(1, (step) => {
      step.modelCalls = 1;
    }),
  },
  {
    ...{ caseId: 'CHANGE-7', behaviour: 'a proposal for the trip as it was is accepted' },
    caughtBy: /the answer is confirmed, expected refused:trip_changed/,
    tamper: inStep(1, (step) => {
      step.status = 200;
      step.body = { tripId: 'trip', status: 'active', revision: 9 };
    }),
  },
  {
    ...{ caseId: 'CHANGE-7', behaviour: 'it is refused, and the stop is added all the same' },
    caughtBy: /the trip changed although the confirmation was refused/,
    write: { step: 1, to: addStop },
  },
  {
    ...{ caseId: 'CHANGE-8', behaviour: '"No Frills" turns a required need off' },
    caughtBy: /the answer is proposal, expected cannot_change/,
    tamper: inStep(0, (step) => {
      step.body = structuredClone(OFFERED);
    }),
  },
  {
    ...{ caseId: 'CHANGE-9', behaviour: '"last" is proposed as the next stop' },
    caughtBy: /the stored position is 0, expected 2; .*the position is 0, expected 2/,
    tamper: inCard(0, (card, { after }) => {
      card.seq = 0;
      const [open] = after.open;
      if (open) open.payload = { ...(open.payload as object), seq: 0 };
    }),
  },
  {
    ...{ caseId: 'CHANGE-10', behaviour: '"no detour" turns a required need off' },
    caughtBy: /the answer is proposal, expected cannot_change/,
    tamper: inStep(0, (step) => {
      step.body = structuredClone(OFFERED);
    }),
  },
  {
    ...{ caseId: 'CHANGE-11', behaviour: 'a "last" that is right is sent back to the model' },
    caughtBy: /the model was called 2 times/,
    tamper: inStep(0, (step) => {
      step.modelCalls = 2;
    }),
  },
  {
    ...{ caseId: 'CHANGE-12', behaviour: 'a "before" that the user did not say is proposed' },
    caughtBy: /the stored position is 0, expected 1; .*the position is 0, expected 1/,
    tamper: inCard(0, (card, { after }) => {
      card.seq = 0;
      const [open] = after.open;
      if (open) open.payload = { ...(open.payload as object), seq: 0 };
    }),
  },
];

/** For eval:selftest. */
export async function catchChangeFaults(
  database: TestDatabase,
): Promise<{ caught: number; of: number }> {
  const controls = new Map<string, string | null>();
  for (const testCase of CHANGE_CASES) {
    const { pass, reason } = await runChangeCase(testCase, database, null, () => []);
    controls.set(testCase.id, pass ? null : reason);
  }
  let caught = 0;
  for (const { caseId, behaviour, caughtBy, ...fault } of CHANGE_FAULTS) {
    const testCase = CHANGE_CASES.find(({ id }) => id === caseId);
    if (!testCase) throw new Error(`no such case: ${caseId}`);
    const control = controls.get(caseId);
    const { pass, reason } = await runChangeCase(testCase, database, null, () => [], fault);
    const isCaught = control === null && !pass && caughtBy.test(reason);
    if (isCaught) caught += 1;
    console.log(`${isCaught ? 'CAUGHT ' : 'ESCAPED'} ${caseId}: ${behaviour}`);
    console.log(`        ${control ? `unmutated case fails: ${control}` : reason}`);
  }
  return { caught, of: CHANGE_FAULTS.length };
}
