import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { PlanTurnResponse } from '@wayfinder/shared';
import { ModelError, type ModelAdapter } from '../src/ai/model/types.js';
import { toModelError } from '../src/ai/model/anthropic.js';
import { ProviderUnavailable } from '../src/maps/errors.js';
import { FAKE_PLACES, FakeMapsAdapter } from '../src/maps/fake.js';
import type { Place } from '../src/maps/types.js';
import {
  SEARCH,
  SESSION,
  SOLVE,
  expectKind,
  fuelTrip,
  intent,
  planner,
  toolCodes,
} from './aiHelpers.js';
import { RANDOM, fakeClock, coordinatesIn, untimed } from './helpers.js';
import Anthropic from '@anthropic-ai/sdk';

/** A model that never finishes and ignores cancellation, recording when it was cancelled. */
function stuckModel(first?: ModelAdapter) {
  const abortedAfterMs: number[] = [];
  const model: ModelAdapter = {
    model: 'stuck',
    createTurn: (request) => {
      if (first) {
        const use = first;
        first = undefined;
        return use.createTurn(request);
      }
      const started = performance.now();
      request.signal.addEventListener('abort', () =>
        abortedAfterMs.push(performance.now() - started),
      );
      return new Promise(() => undefined);
    },
  };
  return { model, abortedAfterMs };
}

describe('planning', () => {
  it('builds a verified plan with the stop time in the arrival', async () => {
    const { run, maps, model } = planner({ script: fuelTrip() });
    const plan = expectKind(await run(), 'plan');
    expect(PlanTurnResponse.parse(plan)).toEqual(plan);
    expect(plan.stops.map((s) => [s.name, s.category, s.stopMinutes])).toEqual([
      ['Iceberg Fuels', 'fuel', 7],
      ['Puffin Plaza Mall', undefined, undefined],
    ]);
    expect(plan.route.legs).toHaveLength(2);
    expect(plan.timing.drivingSeconds).toBe(plan.route.durationSeconds);
    expect(Date.parse(plan.timing.arrivalIso)).toBe(Date.parse(plan.route.etaIso) + 7 * 60_000);
    expect(plan.explanation).toContain('stop time is an app estimate');
    expect(plan.deadline).toBeUndefined();
    expect(plan.trace).toMatchObject({ modelCalls: 2, inputTokens: 2000, outputTokens: 200 });
    expect(plan.trace.estimatedCostUsd).toBe(0.006);
    expect(maps.calls.map((c) => c.method)).toEqual([
      'searchText',
      'computeRoute', // direct
      'searchText', // gas stations along it
      'computeMatrix',
      'computeRoute', // one for each of the two plans
      'computeRoute',
    ]);
    // The model never sees coordinates, place IDs or polylines. A timer such as 247.585708 is none.
    const sent = untimed(JSON.stringify(model.requests));
    // A letter after a backslash is an escaped line break, not a part of an ID.
    const TRACES = /(?<!(?<!\\)[\w-])ChIJ|47\.5|-52\.7|polyline|"lat"/i;
    expect(sent).not.toMatch(TRACES);
    expect(`${sent}"ChIJfake_mall"`).toMatch(TRACES);
    expect(sent + JSON.stringify('a\nChIJfake_mall')).toMatch(TRACES);
    const withPlace = JSON.stringify([...model.requests, { at: FAKE_PLACES[0]?.location }]);
    expect(coordinatesIn(withPlace, FAKE_PLACES)).toHaveLength(2);
    expect(coordinatesIn(sent, FAKE_PLACES)).toEqual([]);
    expect(`${sent}"pl_${RANDOM}"`).not.toMatch(TRACES);
  });

  it('counts no stop time for a direct trip', async () => {
    const script = [{ tools: [intent(), SEARCH] }, { tools: [SOLVE] }];
    const plan = expectKind(await planner({ script }).run(), 'plan');
    expect(plan.timing.stopMinutes).toBe(0);
    expect(plan.timing.arrivalIso).toBe(plan.route.etaIso);
    expect(plan.explanation).not.toContain('app estimate');
  });

  it('lets the stop time decide about the deadline', async () => {
    // Put the margin exactly on the 5 minute buffer before any stop time is added.
    const text = 'Take me to Puffin Plaza and get gas by 2 pm';
    const probe = expectKind(await planner({ script: fuelTrip() }).run(), 'plan');
    const driving = probe.timing.drivingSeconds;
    expect(driving).toBeLessThan(50 * 60);
    const deadlineMs = Date.parse('2026-12-19T17:30:00Z'); // 14:00 local
    const startingAt = (beforeDeadlineS: number) =>
      fakeClock(new Date(deadlineMs - beforeDeadlineS * 1000).toISOString());

    const direct = [{ tools: [intent([], '14:00'), SEARCH] }, { tools: [SOLVE] }];
    const directTrip = planner({ script: [{ tools: [intent(), SEARCH] }, { tools: [SOLVE] }] });
    const directDriving = expectKind(await directTrip.run(), 'plan').timing.drivingSeconds;
    const onTime = planner({ script: direct, clock: startingAt(directDriving + 300) });
    expect(expectKind(await onTime.run({ text }), 'plan').deadline).toMatchObject({
      status: 'on_time',
      marginMinutes: 5,
      display: '2:00 PM NT today',
    });

    const at = (seconds: number, strength = 'must') => {
      const record = intent(['fuel'], '14:00', undefined, { deadline_strength: strength });
      const script = [{ tools: [record, SEARCH] }, { tools: [SOLVE] }];
      return planner({ script, clock: startingAt(seconds) }).run({ text });
    };
    const status = async (seconds: number, strength?: string) =>
      expectKind(await at(seconds, strength), 'plan').deadline?.status;
    expect(await status(driving + 7 * 60 + 300)).toBe('on_time');
    expect(await status(driving + 7 * 60 + 299)).toBe('at_risk');
    expect(await status(driving + 7 * 60)).toBe('at_risk'); // exactly on time
    // In time if stops were free, but they are not.
    expectKind(await at(driving + 300), 'no_feasible_plan');
    expect(await status(driving + 300, 'prefer')).toBe('late');
  });

  it('asks with verified options, then plans with the selection', async () => {
    const places: Place[] = [
      ...FAKE_PLACES,
      { ...(FAKE_PLACES[0] as Place), placeId: 'ChIJfake_mall2', name: 'Dory Mall' },
    ];
    const { run, refs } = planner({
      maps: new FakeMapsAdapter({ places }),
      script: [
        { tools: [intent([], null, 'mall'), SEARCH] },
        {
          tools: (seen) => [
            {
              name: 'ask_user',
              input: { option_refs: seen.map((c) => c.ref) },
            },
          ],
        },
        // The second turn: nothing needs searching.
        { tools: [intent([], null, 'mall'), SOLVE] },
      ],
    });
    const text = 'Take me to the mall';
    const asked = expectKind(await run({ text }), 'clarification');
    expect(asked.options.map((o) => o.name)).toEqual(['Puffin Plaza Mall', 'Dory Mall']);
    const chosen = asked.options[1]?.ref ?? '';
    expect(refs.resolvePlace(chosen, SESSION).name).toBe('Dory Mall');
    const selections = [{ offerId: asked.offerId, slot: 'destination' as const, ref: chosen }];
    const plan = expectKind(await run({ text, selections }), 'plan');
    expect(plan.stops).toEqual([
      // B1 (increment 2) adds the arrival and the opening hours to every place.
      { ref: chosen, name: 'Dory Mall', arrivalIso: plan.timing.arrivalIso, hours: 'not_verified' },
    ]);
    expect(plan.trace.modelCalls).toBe(1);
  });

  it('never shows model text', async () => {
    const script = fuelTrip().map((step) => ({ ...step, text: 'MODEL PROSE 5 minutes away' }));
    const response = await planner({ script }).run();
    expectKind(response, 'plan');
    expect(JSON.stringify(response)).not.toContain('MODEL PROSE');
  });
});

describe('the solver gets only what was recorded and verified', () => {
  it('needs an intent and one destination', async () => {
    const { run } = planner({
      script: [{ tools: [SOLVE] }, { tools: [intent(), SOLVE] }, { text: 'x' }, { text: 'x' }],
    });
    expect(toolCodes(await run())).toEqual([
      'solve_constraints:intent_required',
      'record_intent:ok',
      'solve_constraints:no_destination',
    ]);
  });

  it('plans to the destination the user selected, whatever a search finds', async () => {
    const { run, refs, offers } = planner({
      script: [{ tools: [intent(), SEARCH] }, { tools: [SOLVE] }],
    });
    const campus = refs.issuePlace(FAKE_PLACES[1] as Place, SESSION);
    const text = 'Take me to Puffin Plaza';
    const offerId = offers.create([campus], text, SESSION, 0);
    const selections = [{ offerId, slot: 'destination' as const, ref: campus }];
    const plan = expectKind(await run({ text, selections }), 'plan');
    expect(plan.stops.map((stop) => stop.name)).toEqual(['Codfish College']);
  });

  it('runs parallel calls, then the terminal one, and ignores anything after it', async () => {
    const response = await planner({
      script: [{ tools: [intent(), SEARCH] }, { tools: [SOLVE, SEARCH] }],
    }).run();
    expectKind(response, 'plan');
    expect(toolCodes(response)).toEqual([
      'record_intent:ok',
      'search_places:ok',
      'solve_constraints:ok',
    ]);
  });

  it('takes no arguments from the model', async () => {
    const { run } = planner({
      script: [
        { tools: [intent(), SEARCH] },
        { tools: [{ ...SOLVE, input: { objective: 'fewest_stops' } }] },
        { tools: [SOLVE] },
      ],
    });
    const response = await run();
    expectKind(response, 'plan');
    expect(toolCodes(response)).toContain('solve_constraints:invalid_arguments');
  });
});

describe('limits and failures', () => {
  it('stops at 4 model calls', async () => {
    const script = Array.from({ length: 6 }, () => ({ tools: [SEARCH] }));
    const { run, model } = planner({ script });
    const response = expectKind(await run(), 'fallback');
    expect(response).toMatchObject({
      reason: 'ai_invalid_output',
      preservedText: 'Take me to Puffin Plaza and get gas',
    });
    expect(model.requests).toHaveLength(4);
  });

  it('stops at 8 tool executions', async () => {
    const { run, maps } = planner({ script: [{ tools: Array(9).fill(SEARCH) }] });
    expectKind(await run(), 'fallback');
    expect(maps.calls).toHaveLength(0); // refused as a whole, before any work starts
  });

  it('corrects one text-only reply, then falls back', async () => {
    const recovered = planner({ script: [{ text: 'Sure!' }, ...fuelTrip()] });
    expectKind(await recovered.run(), 'plan');
    const { run, model } = planner({ script: [{ text: 'Sure!' }, { text: 'Really!' }] });
    expect(expectKind(await run(), 'fallback').reason).toBe('ai_invalid_output');
    expect(model.requests).toHaveLength(2);
  });

  it('does not use a refusal or a truncated reply', async () => {
    for (const stopReason of ['refusal', 'max_tokens']) {
      const script = [{ tools: [intent(), SEARCH], stopReason }];
      const { run, maps } = planner({ script });
      expect(expectKind(await run(), 'fallback').reason).toBe('ai_invalid_output');
      expect(maps.calls).toHaveLength(0);
    }
  });

  it('retries a transport error once, never a rejected request', async () => {
    for (const errorStatus of [429, 500, 529]) {
      const { run } = planner({ script: [{ errorStatus }, ...fuelTrip()] });
      expect(expectKind(await run(), 'plan').trace.modelCalls).toBe(3);
      const twice = planner({ script: [{ errorStatus }, { errorStatus }, ...fuelTrip()] });
      expect(expectKind(await twice.run(), 'fallback').reason).toBe('ai_unavailable');
      expect(twice.model.requests).toHaveLength(2);
    }
    const { run, model } = planner({ script: [{ errorStatus: 400 }, ...fuelTrip()] });
    expect(expectKind(await run(), 'fallback').reason).toBe('ai_unavailable');
    expect(model.requests).toHaveLength(1);
  });

  it('does not retry a transport error with under 3 s left', async () => {
    const { run, model } = planner({
      script: [{ errorStatus: 529 }, ...fuelTrip()],
      deadlineMs: 2_900,
    });
    expect(expectKind(await run(), 'fallback').reason).toBe('ai_unavailable');
    expect(model.requests).toHaveLength(1);
  });

  it('recovers from a failed maps call and shows it in the trace', async () => {
    const maps = new FakeMapsAdapter();
    maps.failNext(1);
    const [first, ...rest] = fuelTrip();
    const { run, resultsBefore } = planner({
      maps,
      script: [first ?? {}, { tools: [SEARCH] }, ...rest],
    });
    const response = await run();
    expectKind(response, 'plan');
    expect(resultsBefore(1)[1]).toMatchObject({ code: 'provider_unavailable', retryable: true });
    expect(toolCodes(response).slice(0, 3)).toEqual([
      'record_intent:ok',
      'search_places:provider_unavailable',
      'search_places:ok',
    ]);
  });

  describe('Google is unavailable twice in a turn', () => {
    // [second review, M4] No search is on that page, and planning by hand needs the same service.
    const DOWN =
      'The maps service did not respond, so the places could not be checked. Your request is still here. Try again in a moment.';
    const NO_ROUTES =
      'The maps service did not respond, so no route could be computed. Your request is still here. Try again in a moment.';
    const again = { tools: [SEARCH] };
    const open = { tools: [intent(['fuel']), SEARCH] };
    class Down extends FakeMapsAdapter {
      constructor(
        private readonly method: 'searchText' | 'computeRoute',
        private readonly reason: 'http_5xx' | 'timeout' | 'rate_limited' = 'http_5xx',
      ) {
        super();
      }
      private refuse(method: string): Promise<never> | undefined {
        return method === this.method
          ? Promise.reject(new ProviderUnavailable(this.reason))
          : undefined;
      }
      override searchText(...args: Parameters<FakeMapsAdapter['searchText']>) {
        const answer = super.searchText(...args);
        return this.refuse('searchText') ?? answer;
      }
      override computeRoute(...args: Parameters<FakeMapsAdapter['computeRoute']>) {
        const answer = super.computeRoute(...args);
        return this.refuse('computeRoute') ?? answer;
      }
    }

    it.each([
      ['http_5xx', 'provider_unavailable'],
      ['timeout', 'provider_timeout'],
      ['rate_limited', 'provider_rate_limited'],
    ] as const)('places, %s: ends at the second failure', async (reason, code) => {
      const maps = new Down('searchText', reason);
      const { run, model } = planner({ maps, script: [open, again, again, again] });
      const response = expectKind(await run(), 'cannot_plan');
      expect(response).toMatchObject({ message: DOWN, suggestedQuery: 'Puffin Plaza' });
      expect(model.requests).toHaveLength(2);
      expect(response.trace.modelCalls).toBe(2);
      expect(toolCodes(response)).toEqual([
        'record_intent:ok',
        `search_places:${code}`,
        `search_places:${code}`,
      ]);
      expect(maps.calls).toHaveLength(2);
      expect(response.trace.mapsCalls.requests).toBe(2);
    });

    it('routes: ends at the second failure, and asks for nothing more', async () => {
      const maps = new Down('computeRoute');
      const solve = { tools: [SOLVE] };
      const { run, model } = planner({ maps, script: [open, solve, solve, solve] });
      const response = expectKind(await run(), 'cannot_plan');
      expect(response.message).toBe(NO_ROUTES);
      expect(model.requests).toHaveLength(3);
      expect(toolCodes(response).slice(2)).toEqual([
        'solve_constraints:provider_unavailable',
        'solve_constraints:provider_unavailable',
      ]);
      expect(maps.calls.map(({ method }) => method)).toEqual([
        'searchText',
        'computeRoute',
        'computeRoute',
      ]);
    });

    it('counts failures of different tools together, and skips the rest of the reply', async () => {
      const maps = new Down('computeRoute');
      maps.failNext(1); // the first search
      const both = { tools: [SEARCH, SOLVE] };
      const { run, model } = planner({ maps, script: [open, both, again] });
      const response = expectKind(await run(), 'cannot_plan');
      expect(model.requests).toHaveLength(2);
      expect(toolCodes(response)).toEqual([
        'record_intent:ok',
        'search_places:provider_unavailable',
        'search_places:ok',
        'solve_constraints:provider_unavailable',
      ]);
      // The second failed search of a reply leaves its solve unasked.
      const places = new Down('searchText');
      const second = planner({ maps: places, script: [open, both, again] });
      expect(toolCodes(await second.run())).toEqual([
        'record_intent:ok',
        'search_places:provider_unavailable',
        'search_places:provider_unavailable',
      ]);
    });

    it('a refused argument after one failure does not end the turn', async () => {
      const maps = new FakeMapsAdapter();
      maps.failNext(1);
      const refused = { tools: [{ name: 'search_places', input: { lat: 47.5 } }] };
      const { run, resultsBefore } = planner({
        maps,
        script: [open, refused, { tools: [SEARCH, SOLVE] }],
      });
      const response = await run();
      expectKind(response, 'plan');
      expect(resultsBefore(2)[0]).toMatchObject({ code: 'invalid_arguments' }); // the model got it
      expect(toolCodes(response)).toEqual([
        'record_intent:ok',
        'search_places:provider_unavailable',
        'search_places:invalid_arguments',
        'search_places:ok',
        'solve_constraints:ok',
      ]);
    });

    it('no results after one failure do not end it either', async () => {
      const maps = new FakeMapsAdapter({ places: [] });
      maps.failNext(1);
      const giveUp = { tools: [{ name: 'cannot_plan', input: { reason: 'no_verified_place' } }] };
      const { run, model } = planner({ maps, script: [open, again, giveUp] });
      const response = expectKind(await run(), 'cannot_plan');
      expect(model.requests).toHaveLength(3);
      expect(response.message).toContain('No verified place matches your request.');
    });
  });

  it('repeats only the part of a solve that failed', async () => {
    class OneFailure extends FakeMapsAdapter {
      private failed = false;
      constructor(private readonly method: 'computeRoute' | 'computeMatrix') {
        super();
      }
      private fail(method: string) {
        if (this.failed || method !== this.method) return;
        this.failed = true;
        this.failNext(1);
      }
      override computeRoute(...args: Parameters<FakeMapsAdapter['computeRoute']>) {
        this.fail('computeRoute');
        return super.computeRoute(...args);
      }
      override computeMatrix(...args: Parameters<FakeMapsAdapter['computeMatrix']>) {
        this.fail('computeMatrix');
        return super.computeMatrix(...args);
      }
    }
    const script = [{ tools: [intent(['fuel']), SEARCH] }, { tools: [SOLVE] }, { tools: [SOLVE] }];
    for (const method of ['computeRoute', 'computeMatrix'] as const) {
      const maps = new OneFailure(method);
      const response = await planner({ maps, script }).run();
      expectKind(response, 'plan');
      expect(toolCodes(response).slice(2)).toEqual([
        'solve_constraints:provider_unavailable',
        'solve_constraints:ok',
      ]);
      const count = (name: string) => maps.calls.filter((call) => call.method === name).length;
      expect(count('searchText')).toBe(2); // the destination and the gas stations, once each
      expect(count('computeRoute') + count('computeMatrix')).toBe(3 + 1 + 1);
    }
  });

  it('maps SDK errors to retryable or not', () => {
    const http = (status: number) =>
      toModelError(Anthropic.APIError.generate(status, undefined, 'x', new Headers()));
    expect([429, 500, 529].map((s) => http(s).retryable)).toEqual([true, true, true]);
    expect([400, 401, 403].map((s) => http(s).retryable)).toEqual([false, false, false]);
    expect(toModelError(new Anthropic.APIConnectionError({ message: 'x' })).retryable).toBe(true);
    expect(toModelError(new Anthropic.APIUserAbortError())).toBeInstanceOf(ModelError);
  });
});

describe('the turn deadline', () => {
  it('gives each call only the remaining budget', async () => {
    const opening = planner({ script: [{ tools: [intent(), SEARCH], delayMs: 300 }] }).model;
    const { model, abortedAfterMs } = stuckModel(opening);
    const { run } = planner({ model, deadlineMs: 500 });
    const started = performance.now();
    const response = expectKind(await run(), 'fallback');
    expect(performance.now() - started).toBeLessThan(700);
    expect(response).toMatchObject({ reason: 'ai_timeout', suggestedQuery: 'Puffin Plaza' });
    expect(abortedAfterMs).toHaveLength(1);
    expect(abortedAfterMs[0]).toBeLessThan(250); // 500 ms minus the 300 ms already spent
  });

  it('cancels maps calls too', async () => {
    const maps = new FakeMapsAdapter();
    maps.delay(5_000);
    const { run } = planner({ maps, script: fuelTrip(), deadlineMs: 150 });
    const started = performance.now();
    expect(expectKind(await run(), 'fallback').reason).toBe('ai_timeout');
    expect(performance.now() - started).toBeLessThan(400);
  });

  it('discards a plan that arrives late', async () => {
    const [first, last] = fuelTrip();
    const { run, maps } = planner({
      script: [first ?? {}, { ...last, delayMs: 200, ignoreAbort: true }],
      deadlineMs: 100,
    });
    const response = await run();
    expectKind(response, 'fallback');
    const before = structuredClone(response);
    const calls = maps.calls.length;
    await sleep(200);
    expect(response).toEqual(before);
    expect(maps.calls).toHaveLength(calls); // the late call was not even executed
  });
});

describe('refs from elsewhere', () => {
  it('never uses a ref from another session or an earlier turn', async () => {
    const ask = (...refs: string[]) => ({ name: 'ask_user', input: { option_refs: refs } });
    const { run, refs } = planner({
      script: [
        { tools: [intent(), SEARCH] },
        { tools: (seen) => [ask(foreign, seen[0]?.ref ?? '')] },
        { tools: (seen) => [ask(earlier, seen[0]?.ref ?? '')] },
        { tools: [SOLVE] },
      ],
    });
    const foreign = refs.issuePlace(FAKE_PLACES[1] as Place, 'someone-else');
    const earlier = refs.issuePlace(FAKE_PLACES[1] as Place, SESSION);
    const response = await run();
    expectKind(response, 'plan');
    expect(toolCodes(response).filter((c) => c === 'ask_user:unknown_ref')).toHaveLength(2);
    expect(JSON.stringify(response)).not.toContain('Codfish');
  });
});
