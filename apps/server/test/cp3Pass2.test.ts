// CP3 pass 2: every reproduction of the Codex review of M2b (docs/REVIEW_LOG.md, CP3) for
// F05-F08 and F12, and the rerank deadline. Each one goes through a whole turn, so it also runs, and
// fails, on the commit before the fixes, 96c79a3. Tests marked "already right" pass there too.
import { beforeEach, describe, expect, it } from 'vitest';
import type { Objective } from '@wayfinder/shared';
import { FakeModelAdapter } from '../src/ai/model/fake.js';
import { FAKE_PLACES, FakeMapsAdapter } from '../src/maps/fake.js';
import type { Place } from '../src/maps/types.js';
import {
  SEARCH,
  SOLVE,
  expectKind,
  fuelTrip,
  intent,
  planner,
  prefer,
  toolCodes,
  type FakeStop,
} from './aiHelpers.js';
import { GPS, buildApp, fakeClock, newSession, ownerDb, resetDb } from './helpers.js';

const PLAZA = 'Take me to Puffin Plaza';
const within = (amount: number, unit = 'minutes') => ({ arrival_within: { amount, unit } });
const detour = (value: number) => ({ max_detour_minutes: { value, strength: 'must' } });
const tomorrow = { deadline_day: 'tomorrow' };
/** A required stop with the length of the visit that the user gave. */
const visit = (category: string, dwell_minutes: number): FakeStop => ({
  ...{ category, strength: 'must' as const },
  ...{ dwell_minutes },
});

interface Recorded {
  stops?: (string | FakeStop)[];
  clock?: string;
  destination?: string;
  extra?: Record<string, unknown>;
}
function turn(text: string, recorded: Recorded, opts: Parameters<typeof planner>[0] = {}) {
  const { stops = [], clock = null, destination, extra } = recorded;
  const script = [
    { tools: [intent(stops, clock, destination, extra), SEARCH] },
    { tools: [SOLVE] },
    { errorStatus: 400 },
  ];
  const context = planner({ script, clock: fakeClock(), ...opts });
  return { ...context, response: context.run({ text }) };
}
/** The record is refused with this code, and nothing is asked of maps. */
async function refused(text: string, recorded: Recorded, code: string) {
  const { response, maps } = turn(text, recorded);
  expect(toolCodes(await response)[0]).toBe(`record_intent:${code}`);
  expect(maps.calls).toEqual([]);
}
async function planned(text: string, recorded: Recorded, opts?: Parameters<typeof planner>[0]) {
  return expectKind(await turn(text, recorded, opts).response, 'plan');
}

describe('[F06] a number grounds only a field of its own kind', () => {
  it.each<[string, string, Recorded]>([
    ['a length of time as a clock time', `${PLAZA} in 20 minutes`, { clock: '20:00' }],
    ['the hour of "half past four" alone', `${PLAZA} by half past four`, { clock: '16:00' }],
    [
      'one and a half minutes as 90',
      `${PLAZA}, arrive in one and a half minutes`,
      { extra: within(90) },
    ],
    [
      'arrival and detour swapped',
      `${PLAZA}, maximum detour 5 minutes, arrive in 20 minutes`,
      { extra: { ...within(5), ...detour(20) } },
    ],
  ])('refuses %s', (_name, text, recorded) => refused(text, recorded, 'ungrounded_number'));

  it('accepts detour and arrival in their own fields (already right)', async () => {
    const plan = await planned(`${PLAZA}, maximum detour 5 minutes, arrive in 20 minutes`, {
      extra: { ...within(20), ...detour(5) },
    });
    expect(plan.deadline?.display).toBe('8:50 AM NT today');
  });

  it.each<[string, Recorded, string]>([
    ['by half past four', { clock: '16:30' }, '4:30 PM NT today'],
    ['by quarter to five', { clock: '16:45' }, '4:45 PM NT today'],
    ['by noon', { clock: '12:00' }, '12:00 PM NT today'],
    ['in an hour and a half', { extra: within(90) }, '10:00 AM NT today'],
    ['within 20 mins', { extra: within(20) }, '8:50 AM NT today'],
  ])('reads "%s" (already right)', async (words, recorded, display) => {
    expect((await planned(`${PLAZA} ${words}`, recorded)).deadline?.display).toBe(display);
  });
});

describe('[F12] the server reads the day', () => {
  it('refuses today for a deadline tomorrow', () =>
    refused(`${PLAZA} by noon tomorrow`, { clock: '12:00' }, 'ungrounded_day'));

  it('reads "by 5 tomorrow" as 17:00 and refuses 05:00', async () => {
    const text = `${PLAZA} by 5 tomorrow`;
    await refused(text, { clock: '05:00', extra: tomorrow }, 'ungrounded_number');
    const plan = await planned(text, { clock: '17:00', extra: tomorrow });
    expect(plan.deadline?.display).toBe('5:00 PM tomorrow NT');
  });

  it.each<[string, Recorded]>([
    [`${PLAZA} by noon Mon`, { clock: '12:00' }],
    [`On Monday in 20 minutes, take me to Puffin Plaza`, { extra: within(20) }],
    [`${PLAZA} on Monday in 20 minutes`, { extra: within(20) }],
  ])('does not check %j', async (text, recorded) => {
    const plan = await planned(text, recorded);
    expect(plan.deadline).toMatchObject({ status: 'unresolvable_time', marginMinutes: null });
    expect(plan.explanation).toContain('could not be checked');
  });

  it('is not misled by a weekday that belongs to something else', async () => {
    const market: Place = {
      ...(FAKE_PLACES[0] as Place),
      placeId: 'ChIJfake_market',
      name: 'Monday Market',
    };
    const maps = new FakeMapsAdapter({ places: [market] });
    const plan = await planned(
      'Take me to the Monday Market by 4:30',
      { clock: '16:30', destination: 'Market' },
      { maps },
    );
    expect(plan.deadline).toMatchObject({ status: 'on_time', display: '4:30 PM NT today' });
    const other = await planned(`${PLAZA} by 4:30, the Monday sale is over`, { clock: '16:30' });
    expect(other.deadline?.status).toBe('on_time');
  });

  it('renames the day when the plans are ranked again after midnight', async () => {
    const clock = fakeClock('2026-12-20T03:29:00.000Z'); // 23:59
    const { response, again } = turn(
      `${PLAZA} by noon tomorrow`,
      { clock: '12:00', extra: tomorrow },
      { clock },
    );
    const first = expectKind(await response, 'plan');
    expect(first.deadline?.display).toBe('12:00 PM tomorrow NT');
    clock.advance(2 * 60_000);
    const second = await again(first.solveId, 'shortest_distance');
    if (second.kind !== 'plan') throw new Error(second.kind);
    expect(second.deadline?.display).toBe('12:00 PM NT today');
    expect(second.explanation).toContain('12:00 PM NT today');
    expect(JSON.stringify(second.constraintSummary)).toContain('Arrive by 12:00 PM NT today');
    const instant = (plan: typeof second | typeof first) =>
      Math.floor(
        (Date.parse(plan.timing.arrivalIso) + (plan.deadline?.marginMinutes ?? 0) * 60_000) /
          60_000,
      );
    expect(Math.abs(instant(second) - instant(first))).toBeLessThanOrEqual(1);
  });
});

describe('[F08] the length of a visit that the user gave', () => {
  const TEXT = `${PLAZA} in 20 minutes, spend 30 minutes at coffee`;

  it('decides about the deadline, the options and what is stored', async () => {
    const { response, proposals } = turn(TEXT, {
      stops: [visit('coffee', 30)],
      extra: within(20),
    });
    const none = expectKind(await response, 'no_feasible_plan');
    expect(none.options.map(({ change }) => change)).toEqual(['relax_deadline']);
    expect(none.options[0]?.timing.stopMinutes).toBe(30);
    expect(none.options[0]?.stops[0]).toMatchObject({ stopMinutes: 30, stopTimeSource: 'user' });
    expect(proposals.created[0]?.stops[0]?.dwellMin).toBe(30);
  });

  it('is refused on the wrong stop', () =>
    refused(
      `${PLAZA}, get gas and spend 30 minutes at coffee`,
      { stops: [visit('fuel', 30), 'coffee'] },
      'ungrounded_number',
    ));

  it('is named when it was not used', async () => {
    const ignored = await planned(`${PLAZA}, spend 30 minutes at coffee`, { stops: ['coffee'] });
    expect(ignored.notes).toEqual(["A time in your request wasn't used: '30 minutes'"]);
    const elsewhere = await planned(`${PLAZA}, the meeting takes 45 minutes`, {});
    expect(elsewhere.notes).toEqual(["A time in your request wasn't used: '45 minutes'"]);
  });
});

describe('[F05] a stated order is the order of travel', () => {
  const ordered = (...stops: string[]): Recorded => ({ stops, extra: { order_fixed: true } });

  it('refuses the order of mention for "coffee after gas"', () =>
    refused(`${PLAZA} and get coffee after gas`, ordered('coffee', 'fuel'), 'wrong_stop_order'));

  it('refuses to leave a stated order open', () =>
    refused(
      `${PLAZA} and get coffee after gas`,
      { stops: ['fuel', 'coffee'] },
      'wrong_stop_order',
    ));

  it.each([
    ['get coffee after gas', ['fuel', 'coffee']],
    ['get coffee before gas', ['coffee', 'fuel']],
    ['gas, then coffee', ['fuel', 'coffee']],
  ])('%s: the route and the answer agree (already right)', async (words, order) => {
    const { response, maps } = turn(`${PLAZA}, ${words}`, ordered(...order));
    const plan = expectKind(await response, 'plan');
    expect(plan.stops.flatMap(({ category }) => category ?? [])).toEqual(order);
    const routes = maps.calls.flatMap((call) =>
      call.method === 'computeRoute' && call.args.intermediates.length > 0
        ? [call.args.intermediates.map((p) => ('placeId' in p ? p.placeId : ''))]
        : [],
    );
    expect(routes.length).toBeGreaterThan(0);
    for (const route of routes) {
      expect(route.map((id) => (id.includes('fuel') ? 'fuel' : 'coffee'))).toEqual(order);
    }
  });

  it('leaves the order free without a cue (already right)', async () => {
    const plan = await planned(`${PLAZA}, get gas and coffee`, { stops: ['fuel', 'coffee'] });
    expect(plan.stops.map(({ category }) => category)).toEqual(['coffee', 'fuel', undefined]);
  });

  it('drops the optional stop that was mentioned last, whatever the order recorded', async () => {
    const { response } = turn(`${PLAZA} in 16 minutes, maybe coffee after maybe a pharmacy`, {
      stops: [prefer('pharmacy'), prefer('coffee')],
      extra: { ...within(16), order_fixed: true },
    });
    const none = expectKind(await response, 'no_feasible_plan');
    const dropped = none.options.find(({ change }) => change === 'drop_stop');
    expect(dropped?.stops[0]?.category).toBe('coffee');
  });
});

describe('[F07] the destination is the one that was named', () => {
  const at = (id: string, name: string, shortAddress = `${id} Quay`): Place => ({
    ...(FAKE_PLACES[0] as Place),
    placeId: `ChIJfake_${id}`,
    name,
    shortAddress,
    location: { lat: 47.56 + id.length / 100, lng: -52.75 },
  });
  const go = (text: string, destination: string, ...places: Place[]) => {
    const maps = new FakeMapsAdapter({ places, matches: () => true });
    return turn(text, { destination }, { maps }).response;
  };
  const MALL = at('avalon', 'Avalon Mall');

  it('A: although the model shortened the name', async () => {
    const places = [MALL, at('m', 'Mall', '16 Avalon Road')];
    const plan = expectKind(await go('Take me to Avalon Mall', 'Mall', ...places), 'plan');
    expect(plan.stops.at(-1)?.name).toBe('Avalon Mall');
  });

  it('A: the longest name that was typed wins', async () => {
    const places = [at('m', 'Mall', 'Avalon Road'), at('court', 'Avalon Mall Food Court'), MALL];
    const plan = expectKind(await go('Take me to the Avalon Mall', 'Mall', ...places), 'plan');
    expect(plan.stops.at(-1)?.name).toBe('Avalon Mall');
  });

  it('A: two places with that name are still a question (already right)', async () => {
    const response = await go('Take me to Avalon Mall', 'Avalon Mall', MALL, at('far', MALL.name));
    expect(toolCodes(response)).toContain('solve_constraints:ambiguous_destination');
  });

  it('B: whatever number the deadline has', async () => {
    const maps = new FakeMapsAdapter({
      places: [at('plaza', 'Puffin Plaza'), at('court', 'Puffin Plaza Food Court', '20 Test Road')],
    });
    const plan = await planned(`${PLAZA} in 20 minutes`, { extra: within(20) }, { maps });
    expect(plan.stops.at(-1)?.name).toBe('Puffin Plaza');
  });

  it('C: A&W is not W', async () => {
    const places = [at('w', 'W'), at('aw', 'A&W Restaurant')];
    for (const text of ['Take me to A&W', 'Take me to A & W']) {
      const response = await go(text, text.slice('Take me to '.length), ...places);
      expect(expectKind(response, 'plan').stops.at(-1)?.name).toBe('A&W Restaurant');
    }
  });
});

/** Makes the next saves of proposals take this long: while inserting, or inside COMMIT. */
async function slowSave(seconds: number, when: 'insert' | 'commit') {
  await ownerDb.$executeRawUnsafe(`
    CREATE OR REPLACE FUNCTION test_slow_save() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF current_setting('test.slept', true) IS DISTINCT FROM txid_current()::text THEN
        PERFORM set_config('test.slept', txid_current()::text, true);
        PERFORM pg_sleep(${seconds});
      END IF;
      RETURN NULL;
    END $$`);
  await ownerDb.$executeRawUnsafe(
    `CREATE CONSTRAINT TRIGGER test_slow_save AFTER INSERT ON proposals
     ${when === 'commit' ? 'DEFERRABLE INITIALLY DEFERRED' : ''}
     FOR EACH ROW EXECUTE FUNCTION test_slow_save()`,
  );
}
const normalSave = () =>
  ownerDb.$executeRawUnsafe('DROP TRIGGER IF EXISTS test_slow_save ON proposals');

describe('[F19] a rerank whose 5 s end while it saves', () => {
  beforeEach(resetDb);

  async function rerankWith(seconds: number, when: 'insert' | 'commit') {
    const session = await newSession(buildApp({ model: new FakeModelAdapter(fuelTrip()) }));
    const body = { text: 'Take me to Puffin Plaza and get gas', origin: GPS };
    const first = (await session.post('/ai/plan-turn', body)).body as {
      kind: string;
      solveId: string;
      proposalId: string;
    };
    expect(first.kind).toBe('plan');
    const objective: Objective = 'shortest_distance';
    await slowSave(seconds, when);
    try {
      const answer = await session.post(`/ai/solves/${first.solveId}/rerank`, { objective });
      // The server may still be at it after it answered.
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      const old = await ownerDb.proposal.findUniqueOrThrow({ where: { id: first.proposalId } });
      return { answer, old: old.status };
    } finally {
      await normalSave();
    }
  }

  it('before COMMIT: keeps the old plans and says so (already right)', async () => {
    const { answer, old } = await rerankWith(5.5, 'insert');
    expect(answer.status).toBe(504);
    expect(answer.body).toMatchObject({ error: { code: 'provider_timeout' } });
    expect(old).toBe('pending');
  }, 20_000);

  it('during COMMIT: gives the plan that was saved', async () => {
    const { answer, old } = await rerankWith(5.5, 'commit');
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ kind: 'plan' });
    expect(old).toBe('superseded');
  }, 20_000);

  it('during a COMMIT that hangs: says that the outcome is not known', async () => {
    const { answer } = await rerankWith(8, 'commit');
    expect(answer.status).toBe(504);
    expect(answer.body).toMatchObject({
      error: { code: 'rerank_outcome_unknown', retryable: true },
    });
  }, 20_000);
});
