// Wiring for AI turn tests: the real orchestrator and services on the fake model and fake maps.
import { PlanTurnLine, type Objective, type PlanTurnResponse } from '@wayfinder/shared';
import type { Logger } from 'pino';
import { FakeModelAdapter, type FakeStep } from '../src/ai/model/fake.js';
import type { ModelAdapter } from '../src/ai/model/types.js';
import { runPlanTurn, type PlanTurnInput } from '../src/ai/orchestrator.js';
import type { Clock } from '../src/clock.js';
import { createLogger } from '../src/logger.js';
import { FakeMapsAdapter } from '../src/maps/fake.js';
import { OfferStore } from '../src/refs/offerStore.js';
import { RefStore } from '../src/refs/refStore.js';
import { SolveStore } from '../src/refs/solveStore.js';
import { FakeProposals } from '../src/services/fakeProposals.js';
import { NavigationService } from '../src/services/navigation.js';
import type { SavedPreference } from '../src/services/preferences.js';
import { rerank } from '../src/services/solve.js';
import { GPS, fakeClock, type TestSession } from './helpers.js';

export const SESSION = 'session-a';
export const TIME_ZONE = 'America/St_Johns';
export const REGION = 'Newfoundland and Labrador';

/** Of claude-sonnet-5-5. */
export const PRICES = {
  inputUsdPerMtok: 2,
  cacheWriteUsdPerMtok: 2.5,
  cacheReadUsdPerMtok: 0.1,
  outputUsdPerMtok: 10,
};

export const TEXT = 'Take me to Puffin Plaza and get gas';

export interface FakeStop {
  category: string;
  strength: 'must' | 'prefer';
}
const must = (category: string): FakeStop => ({ category, strength: 'must' });
export const prefer = (category: string): FakeStop => ({ category, strength: 'prefer' });

/** What a careful model records. A category alone means a required stop. */
export function intent(
  stops: (string | FakeStop)[] = [],
  deadline: string | null = null,
  destination = 'Puffin Plaza',
  extra: Record<string, unknown> = {},
) {
  return {
    name: 'record_intent',
    input: {
      destination_query: destination,
      stops: stops.map((stop) => (typeof stop === 'string' ? must(stop) : stop)),
      order_fixed: false,
      arrival_deadline_local: deadline,
      deadline_day: 'today',
      arrival_within: null,
      deadline_strength: deadline || extra.arrival_within ? 'must' : 'prefer',
      accessibility: { need: null, strength: 'prefer' },
      fuel_type: { type: null, strength: 'prefer' },
      max_detour_minutes: { value: null, strength: 'prefer' },
      objective: 'fastest',
      unsupported: [],
      ...extra,
    },
  };
}

/** Searches for the recorded destination. */
export const SEARCH = { name: 'search_places', input: {} };
/** Plans what was recorded. */
export const SOLVE = { name: 'solve_constraints', input: {} };

/** Destination plus one fuel stop, in two model calls. A deadline must be in the user's text. */
export function fuelTrip(deadline: string | null = null): FakeStep[] {
  return [{ tools: [intent(['fuel'], deadline), SEARCH] }, { tools: [SOLVE] }];
}

export function planner(
  opts: {
    script?: FakeStep[];
    model?: ModelAdapter;
    maps?: FakeMapsAdapter;
    clock?: Clock;
    deadlineMs?: number;
    logger?: Logger;
    /** What the user has saved. Read again in every turn. */
    preferences?: readonly SavedPreference[];
  } = {},
) {
  const clock = opts.clock ?? fakeClock();
  const maps = opts.maps ?? new FakeMapsAdapter();
  const model = new FakeModelAdapter(opts.script ?? []);
  const refs = new RefStore({ clock });
  const offers = new OfferStore({ clock });
  const solves = new SolveStore({ clock });
  const proposals = new FakeProposals({ refs, clock, timeZone: TIME_ZONE });
  const logger = opts.logger ?? createLogger('silent');
  const navigation = new NavigationService({
    maps,
    refs,
    clock,
    logger,
    serviceArea: { low: { lat: 46, lng: -54 }, high: { lat: 48, lng: -52 } },
    region: REGION,
    timeZone: TIME_ZONE,
  });
  const deps = {
    enabled: true,
    model: opts.model ?? model,
    navigation,
    refs,
    offers,
    solves,
    proposals,
    preferences: { load: () => Promise.resolve([...(opts.preferences ?? [])]) },
    clock,
    logger,
    timeZone: TIME_ZONE,
    prices: PRICES,
    deadlineMs: opts.deadlineMs,
  };
  const run = (input: Partial<PlanTurnInput> = {}): Promise<PlanTurnResponse> =>
    runPlanTurn(deps, {
      userId: 'user-a',
      sessionId: SESSION,
      text: TEXT,
      origin: GPS,
      ...input,
    });
  const again = (solveId: string, objective: Objective, sessionId = SESSION) =>
    rerank(deps, { userId: 'user-a', sessionId, solveId, objective });
  /** The tool results the model received before its call number `index` (from 0). */
  const resultsBefore = (index: number) =>
    (model.requests[index]?.messages.at(-1)?.content ?? []).map((block) =>
      block.type === 'tool_result'
        ? (JSON.parse(block.content) as { ok: boolean; code?: string })
        : block,
    );
  return { run, again, deps, model, maps, refs, offers, proposals, resultsBefore };
}

/** The same turn told in lines, each checked against the shared schema. */
export async function askInLines(session: TestSession, body: object, fault?: string) {
  const req = session.post('/ai/plan-turn', body).set('Accept', 'application/x-ndjson');
  if (fault) void req.set('X-Fault-Inject', fault);
  const res = await req.buffer(true).parse((stream, done) => {
    const chunks: Buffer[] = [];
    stream.on('data', (chunk: Buffer | string) => chunks.push(Buffer.from(chunk)));
    stream.on('end', () => done(null, Buffer.concat(chunks).toString()));
  });
  const lines = String(res.body)
    .trimEnd()
    .split('\n')
    .map((line) => PlanTurnLine.parse(JSON.parse(line)));
  const steps = lines.flatMap((line) => (line.type === 'step' ? [line.step] : []));
  const last = lines.at(-1);
  if (last?.type !== 'answer' || steps.length !== lines.length - 1) {
    throw new Error(`expected steps and one answer, got ${String(res.body)}`);
  }
  return { status: res.status, steps, answer: last.answer };
}

/** Narrow a response to one kind, or fail with what it was. */
export function expectKind<R extends { kind: PlanTurnResponse['kind'] }, K extends R['kind']>(
  response: R,
  kind: K,
): Extract<R, { kind: K }> {
  if (response.kind !== kind) throw new Error(`expected ${kind}, got ${JSON.stringify(response)}`);
  return response as Extract<R, { kind: K }>;
}

export const toolCodes = (response: PlanTurnResponse) =>
  response.trace.toolCalls.map((call) => `${call.name}:${call.errorCode ?? 'ok'}`);
