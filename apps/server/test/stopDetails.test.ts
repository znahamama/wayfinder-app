// The street of a stop and its opening times on the day are in the HTTP answer and nowhere else, like
// `hasPhoto`: not in the turn's own answer, the digest, what the model gets, the trace, the logs or
// the database.
import { beforeEach, describe, expect, it } from 'vitest';
import { PlanTurnResponse, type PlanStop, type PlanVariant } from '@wayfinder/shared';
import { FakeModelAdapter, type FakeStep } from '../src/ai/model/fake.js';
import type { ModelMessage } from '../src/ai/model/types.js';
import { createApp } from '../src/app.js';
import type { EnvSource } from '../src/env.js';
import { createLogger } from '../src/logger.js';
import { FAKE_PLACES, FakeMapsAdapter } from '../src/maps/fake.js';
import type { OpeningHours } from '../src/maps/hours.js';
import type { Place } from '../src/maps/types.js';
import { RefStore } from '../src/refs/refStore.js';
import { detailTurn } from '../src/services/stopDetails.js';
import { SEARCH, SESSION, SOLVE, askInLines, expectKind, intent, planner } from './aiHelpers.js';
import {
  GPS,
  buildApp,
  fakeClock,
  memoryStream,
  newSession,
  ownerDb,
  resetDb,
  testConfig,
  type TestSession,
} from './helpers.js';
import { confirm } from './tripHelpers.js';

beforeEach(resetDb);

const TEXT = 'Take me to Puffin Plaza and get gas';
const TIGHT = 'Take me to Puffin Plaza and get gas, I need to be there in 5 minutes';
const GAS: FakeStep[] = [{ tools: [intent(['fuel']), SEARCH] }, { tools: [SOLVE] }];
/** Every Saturday, the day of the fake clock, in hours. The first plan leaves at 8:30 AM. */
const saturday = (open: number, close: number): OpeningHours => ({
  kind: 'weekly',
  periods: [{ open: (144 + open) * 60, close: (144 + close) * 60, truncated: false }],
});
const openAt = (openingHours: OpeningHours | null): readonly Place[] =>
  FAKE_PLACES.map((place) => ({ ...place, openingHours }));
const PLACES = openAt(saturday(6, 22));
/** What must be in the answer only. */
const DETAILS = /shortAddress|Testville|openTimes/;
const withHours = (script = GAS) =>
  planner({ script, maps: new FakeMapsAdapter({ places: PLACES }) });
const within = { arrival_within: { amount: 5, unit: 'minutes' } };
const NO_PLAN: FakeStep[] = [
  { tools: [intent(['fuel'], null, 'Puffin Plaza', within), SEARCH] },
  { tools: [SOLVE] },
];

function setup(
  opts: { script?: FakeStep[]; env?: EnvSource; places?: readonly Place[]; refs?: RefStore } = {},
) {
  const { stream, output } = memoryStream();
  const clock = fakeClock();
  const maps = new FakeMapsAdapter({ places: opts.places ?? PLACES });
  const model = new FakeModelAdapter(opts.script ?? GAS);
  const refs = opts.refs ?? new RefStore({ clock });
  const app = buildApp({
    maps,
    model,
    clock,
    config: testConfig(opts.env ?? {}),
    logger: createLogger('trace', stream),
    build: (deps) => createApp({ ...deps, refs }),
  });
  return { app, maps, model, refs, logs: output };
}
const ask = async (session: TestSession, text = TEXT) =>
  PlanTurnResponse.parse((await session.post('/ai/plan-turn', { text, origin: GPS })).body);

/** What Google said of the place with this name. */
const given = ({ name }: PlanStop) => FAKE_PLACES.find((p) => p.name === name)?.shortAddress;
function expectDetails(plans: readonly PlanVariant[]) {
  expect(plans.length).toBeGreaterThan(0);
  for (const stop of plans.flatMap(({ stops }) => stops)) {
    expect(given(stop), stop.name).toBeTruthy();
    expect(stop.shortAddress).toBe(given(stop));
    expect(stop.openTimes, stop.name).toEqual([{ opens: '06:00', closes: '22:00' }]);
    expect(stop.hours).toMatch(/^open/);
  }
}
const withoutDetails = <T>(value: T): T =>
  JSON.parse(
    JSON.stringify(value, (key, v: unknown) =>
      key === 'shortAddress' || key === 'openTimes' ? undefined : v,
    ),
  ) as T;

describe('every stop has the address and the opening times of its place', () => {
  it.each([
    ['with photos', {}],
    ['with photos switched off', { PLACE_PHOTOS_ENABLED: 'false' }],
  ])('in the plan, its alternatives and another ranking, %s', async (_, env) => {
    const { app, maps } = setup({ env });
    const session = await newSession(app);
    const plan = expectKind(await ask(session), 'plan');
    expect(plan.alternatives.length).toBeGreaterThan(0);
    expect(plan.stops[0]?.category).toBe('fuel'); // never has a photo, and still has its street
    expectDetails([plan, ...plan.alternatives]);

    const asked = maps.calls.length;
    const res = await session.post(`/ai/solves/${plan.solveId}/rerank`, {
      objective: 'shortest_distance',
    });
    const again = expectKind(PlanTurnResponse.parse(res.body), 'plan');
    expectDetails([again, ...again.alternatives]);
    // Routes may be computed again. No place is asked for.
    const more = maps.calls.slice(asked).map(({ method }) => method);
    expect(more.filter((method) => /place|search/i.test(method))).toEqual([]);
  });

  it('in the options when no plan fits', async () => {
    const session = await newSession(setup({ script: NO_PLAN }).app);
    expectDetails(expectKind(await ask(session, TIGHT), 'no_feasible_plan').options);
  });

  it('in an answer that comes in lines, and not in the steps before it', async () => {
    const session = await newSession(setup().app);
    const { steps, answer } = await askInLines(session, { text: TEXT, origin: GPS });
    expectDetails([expectKind(answer, 'plan')]);
    expect(JSON.stringify(steps)).not.toMatch(DETAILS);
  });
});

describe('the field is left out, and the answer still works,', () => {
  it('when Google gave no address', async () => {
    const places = FAKE_PLACES.map((place) => ({ ...place, shortAddress: undefined }));
    const plan = expectKind(await ask(await newSession(setup({ places }).app)), 'plan');
    expect(JSON.stringify(plan)).not.toContain('shortAddress');
  });

  it('when Google gave no hours, and the plan says that they are not verified', async () => {
    const places = openAt(null);
    const plan = expectKind(await ask(await newSession(setup({ places }).app)), 'plan');
    expect(plan.stops.map(({ hours }) => hours)).toEqual(['not_verified', 'not_verified']);
    expect(JSON.stringify(plan)).not.toContain('openTimes');
  });

  it('when the times would not give the status that the plan shows', async () => {
    const { run, refs } = withHours();
    const plan = expectKind(await run({ text: TEXT }), 'plan');
    const closed = {
      ...refs,
      resolvePlace: (ref: string, session: string) => ({
        ...refs.resolvePlace(ref, session),
        openingHours: saturday(12, 13),
      }),
    } as RefStore;
    expect(plan.stops.map(({ hours }) => hours)).toEqual(['open_for_visit', 'open_at_arrival']);
    expect(JSON.stringify(detailTurn(plan, closed, SESSION))).not.toContain('openTimes');
  });

  it('when the ref has expired or belongs to another session', async () => {
    const { run, refs } = withHours();
    const plan = expectKind(await run({ text: TEXT }), 'plan');
    expectDetails([expectKind(detailTurn(plan, refs, SESSION), 'plan')]);
    expect(detailTurn(plan, refs, 'session-b')).toEqual(plan);
    expect(detailTurn(plan, new RefStore({ clock: fakeClock() }), SESSION)).toEqual(plan);
  });
});

describe('nothing else has it', () => {
  it("the turn's own answer, a ranking and the options, with their trace", async () => {
    const { run, again } = withHours();
    const plan = expectKind(await run({ text: TEXT }), 'plan');
    const ranked = await again(plan.solveId, 'shortest_distance');
    const none = await withHours(NO_PLAN).run({ text: TIGHT });
    expectKind(none, 'no_feasible_plan');
    expect(JSON.stringify([plan, ranked, none])).not.toMatch(DETAILS);
  });

  it('the digest: it is the same without an address and with other opening times', async () => {
    const other = openAt(saturday(7, 21)).map((place) => ({ ...place, shortAddress: undefined }));
    const digests = async (places: readonly Place[]) => {
      const plan = expectKind(await ask(await newSession(setup({ places }).app)), 'plan');
      return [plan, ...plan.alternatives].map(({ planDigest }) => planDigest);
    };
    expect(await digests(PLACES)).toEqual(await digests(other));
  });

  it('the model, the trace, the logs and the database, up to a saved trip', async () => {
    const { app, model, logs } = setup();
    const session = await newSession(app);
    const plan = expectKind(await ask(session), 'plan');
    const res = await session.post(`/ai/solves/${plan.solveId}/rerank`, {
      objective: 'shortest_distance',
    });
    // The plan is confirmed as it was stored, whatever was added to the answer.
    const ranked = expectKind(PlanTurnResponse.parse(res.body), 'plan');
    expect((await confirm(session, ranked)).status).toBe(201);

    expect(JSON.stringify(plan.trace)).not.toMatch(DETAILS);
    // The model gets the address of the places it chooses a destination from, as before, and none
    // of a stop.
    const blocks = model.requests.flatMap(({ messages }) =>
      messages.flatMap((m): ModelMessage['content'][number][] => [...m.content]),
    );
    const solved = blocks.flatMap((block) => (block.type === 'tool_result' ? [block.content] : []));
    expect(solved.length).toBeGreaterThan(0);
    const [station] = plan.stops;
    expect(JSON.stringify(blocks)).not.toContain(station?.shortAddress);

    expect(logs()).toContain('ai turn');
    expect(logs()).not.toMatch(DETAILS);

    const tables = await ownerDb.$queryRaw<{ name: string }[]>`
      SELECT table_name AS name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name <> '_prisma_migrations' ORDER BY 1`;
    let rows = 0;
    for (const { name } of tables) {
      const all = await ownerDb.$queryRawUnsafe<{ row: string }[]>(
        `SELECT row_to_json(t)::text AS row FROM "${name}" t`,
      );
      rows += all.length;
      expect(JSON.stringify(all), name).not.toMatch(DETAILS);
    }
    expect(rows).toBeGreaterThan(3); // user, session, proposals, trip and stops were written
  });

  it('changes nothing else of the answer', async () => {
    const { run, refs } = withHours();
    const plan = await run({ text: TEXT });
    const before = JSON.stringify(plan);
    expect(withoutDetails(detailTurn(plan, refs, SESSION))).toEqual(JSON.parse(before));
    expect(JSON.stringify(plan)).toBe(before);
  });
});
