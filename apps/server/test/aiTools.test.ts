import { describe, expect, it } from 'vitest';
import { FAKE_PLACES } from '../src/maps/fake.js';
import type { Place } from '../src/maps/types.js';
import type { Chosen } from '../src/refs/offerStore.js';
import { RefStore } from '../src/refs/refStore.js';
import { TOOL_SPECS, ToolArgs, type ToolName } from '../src/ai/tools/definitions.js';
import { validateToolCall } from '../src/ai/tools/validate.js';
import { argShape } from '../src/ai/trace.js';
import { TurnState } from '../src/ai/turnState.js';
import { SESSION, TIME_ZONE, intent } from './aiHelpers.js';
import { fakeClock } from './helpers.js';

const REF = `pl_${'a'.repeat(22)}`;
const VALID: Record<ToolName, Record<string, unknown>> = {
  record_intent: intent(['fuel'], '16:30').input,
  search_places: {},
  solve_constraints: {},
  ask_user: { option_refs: [REF, REF] },
  cannot_plan: { reason: 'unsupported_request' },
};

const hours = (amount: number) => ({ amount, unit: 'hours' });
const detour = (value: number) => ({ value, strength: 'must' });

describe('tool schemas', () => {
  it.each(Object.keys(VALID) as ToolName[])(
    '%s accepts valid arguments, rejects extras',
    (name) => {
      const schema = ToolArgs[name];
      expect(schema.safeParse(VALID[name]).success).toBe(true);
      for (const extra of [
        { lat: 47.5 },
        { coordinates: [1, 2] },
        { placeId: 'ChIJx' },
        { url: 'x' },
      ]) {
        expect(schema.safeParse({ ...VALID[name], ...extra }).success).toBe(false);
      }
    },
  );

  it('enforces the limits the wire schema cannot express', () => {
    const bad: [ToolName, unknown][] = [
      ['record_intent', { ...VALID.record_intent, destination_query: 'x'.repeat(81) }],
      ['record_intent', intent(['fuel', 'fuel', 'fuel', 'fuel']).input],
      ['record_intent', intent(['casino']).input],
      ['record_intent', intent([], '24:00').input],
      ['record_intent', intent([], '4:30').input],
      ['record_intent', intent([], '16:30', undefined, { arrival_within: hours(1) }).input],
      ['record_intent', intent([], null, undefined, { arrival_within: hours(0) }).input],
      ['record_intent', intent([], null, undefined, { arrival_within: hours(24) }).input],
      ['record_intent', intent([], null, undefined, { max_detour_minutes: detour(0) }).input],
      ['record_intent', intent([], null, undefined, { max_detour_minutes: detour(61) }).input],
      ['record_intent', intent([], null, undefined, { objective: 'cheapest' }).input],
      ['record_intent', intent([], '15:00', undefined, { deadline_day: 'monday' }).input],
      ['record_intent', intent([], null, undefined, { unsupported: ['budget', 'budget'] }).input],
      ['search_places', { query: 'mall' }],
      ['solve_constraints', { objective: 'fastest' }],
      ['solve_constraints', { destination_ref: REF }],
      ['ask_user', { option_refs: [REF] }],
      ['ask_user', { option_refs: Array(6).fill(REF) }],
      ['ask_user', { option_refs: ['ChIJabcdefghijklmnopqrstu', REF] }],
      ['ask_user', { option_refs: ['http://evil.example', REF] }],
    ];
    for (const [name, input] of bad) {
      expect(ToolArgs[name].safeParse(input).success, JSON.stringify(input)).toBe(false);
    }
  });

  it('closes every object on the wire and covers the same tools and fields as zod', () => {
    expect(TOOL_SPECS.map((tool) => tool.name).sort()).toEqual(Object.keys(ToolArgs).sort());
    const visit = (node: unknown): void => {
      if (typeof node !== 'object' || node === null) return;
      if ('properties' in node) {
        const { properties, required, additionalProperties } = node as Record<string, object>;
        expect(additionalProperties).toBe(false);
        expect(required).toEqual(Object.keys(properties ?? {}));
      }
      Object.values(node).forEach(visit);
    };
    for (const { name, inputSchema } of TOOL_SPECS) {
      visit(inputSchema);
      expect(inputSchema.required).toEqual(Object.keys(ToolArgs[name as ToolName].shape));
      // Keywords the API rejects in strict schemas.
      expect(JSON.stringify(inputSchema)).not.toMatch(/"(maxLength|minLength|maxItems|minItems)"/);
    }
  });
});

describe('validation pipeline', () => {
  function setup(chosen: Chosen = {}, userText = 'Take me to Puffin Plaza') {
    const refs = new RefStore();
    const state = new TurnState(chosen);
    const issue = (index = 0, session = SESSION) =>
      refs.issuePlace(FAKE_PLACES[index] as Place, session);
    const code = (name: string, input: unknown) => {
      const result = validateToolCall(name, input, {
        ...{ state, refs, sessionId: SESSION, userText },
        ...{ askedAtMs: fakeClock()(), timeZone: TIME_ZONE },
      });
      return result.ok ? 'ok' : result.code;
    };
    const record = (categories: string[] = []) => {
      state.intent = ToolArgs.record_intent.parse(intent(categories).input);
    };
    return { state, issue, code, record };
  }
  const candidate = (ref: string) => ({
    ref,
    name: 'x',
    openNow: null,
    accessibility: { wheelchairParking: null, wheelchairEntrance: null },
    fuelTypes: null,
  });

  it('checks the name, then the arguments, then refs, then phase rules', () => {
    const { state, issue, code, record } = setup();
    expect(code('send_email', { to: 'x' })).toBe('unknown_tool');
    expect(code('toString', {})).toBe('unknown_tool');
    // Bad arguments, an unknown ref and no intent: the arguments are reported.
    expect(code('ask_user', { option_refs: [REF, REF], lat: 1 })).toBe('invalid_arguments');
    // An unknown ref and no intent: the ref is reported.
    expect(code('ask_user', { option_refs: [REF, REF] })).toBe('unknown_ref');
    const refs = [issue(0), issue(1)];
    state.setDestinations(refs.map(candidate), refs.map(candidate));
    for (const [name, input] of [
      ['ask_user', { option_refs: refs }],
      ['search_places', {}],
      ['solve_constraints', {}],
    ] as const) {
      expect(code(name, input)).toBe('intent_required');
    }
    record();
    expect(code('ask_user', { option_refs: refs })).toBe('ok');
    expect(code('solve_constraints', {})).toBe('ambiguous_destination');
    state.setDestinations(refs.map(candidate), refs.slice(0, 1).map(candidate));
    expect(code('solve_constraints', {})).toBe('ok');
    expect(code('record_intent', intent().input)).toBe('intent_already_recorded');
  });

  it('accepts only refs issued in this turn that belong to this session', () => {
    const { state, issue, code } = setup();
    const ask = (ref: string) => code('ask_user', { option_refs: [ref, ref] });
    expect(ask(issue())).toBe('unknown_ref'); // own session, but from an earlier turn
    const foreign = issue(0, 'someone-else');
    state.setDestinations([candidate(foreign)], [candidate(foreign)]);
    expect(ask(foreign)).toBe('unknown_ref');
    const selected = setup({ destination: REF });
    // Selected, but not known to this store.
    expect(selected.code('ask_user', { option_refs: [REF, REF] })).toBe('unknown_ref');
  });

  it('refuses numbers the user did not give', () => {
    const text = 'Puffin Plaza in 20 minutes, at most ten minutes of detour';
    const outcome = (extra: object, clock: string | null = null) =>
      setup({}, text).code('record_intent', intent([], clock, undefined, { ...extra }).input);
    const within = (amount: number) => ({ arrival_within: { amount, unit: 'minutes' } });
    expect(outcome(within(20))).toBe('ok');
    expect(outcome(within(25))).toBe('ungrounded_number');
    expect(outcome({}, '14:20')).toBe('ungrounded_number'); // calculated from "in 20 minutes"
    expect(outcome({ max_detour_minutes: detour(10) })).toBe('ok');
    expect(outcome({ max_detour_minutes: detour(15) })).toBe('ungrounded_number');
  });

  it('offers only different destinations, all the best ones, and never asks twice', () => {
    const { state, issue, code, record } = setup();
    record(['fuel']);
    const [a, sameAsA, b, stop] = [issue(0), issue(0), issue(1), issue(2)];
    const destinations = [a, sameAsA, b].map(candidate);
    state.setDestinations(destinations, [candidate(a), candidate(b)]);
    const ask = (...option_refs: string[]) => code('ask_user', { option_refs });
    expect(ask(a, b)).toBe('ok');
    expect(ask(a, a)).toBe('invalid_options');
    expect(ask(a, sameAsA)).toBe('invalid_options'); // the same place under two refs
    expect(ask(a, stop)).toBe('unknown_ref'); // known to the session, not found in this turn
    expect(ask(sameAsA, b)).toBe('invalid_options');
    const again = setup({ destination: a });
    again.record();
    const refs = [again.issue(0), again.issue(1)];
    again.state.setDestinations(refs.map(candidate), refs.map(candidate));
    expect(again.code('ask_user', { option_refs: refs })).toBe('already_selected');
  });

  it('[F05] allows three attempts per operation, cleared by nothing', () => {
    const state = new TurnState({});
    const attempts = [1, 2, 3, 4].map((n) => {
      const allowed = state.startAttempt('a');
      state.finishAttempt('a', n === 2 ? undefined : 'provider_timeout');
      return allowed;
    });
    expect(attempts).toEqual([true, true, true, false]);
    expect(state.startAttempt('b')).toBe(true);
    state.finishAttempt('b', undefined);
    expect(state.evidence).toBe('maps_failed'); // the success of b does not excuse a
  });

  it.each([
    [['solve_constraints:{}', 'route:mall'], 'routes_failed'],
    [['solve_constraints:{}', 'matrix:mall:a,b'], 'routes_failed'],
    [['solve_constraints:{}', 'verify:mall:a'], 'routes_failed'],
    [['solve_constraints:{}', 'stops:fuel::mall'], 'maps_failed'],
    [['search_places:{}'], 'maps_failed'],
    [['search_places:{}', 'route:mall'], 'maps_failed'],
  ])('[second review, M4] knows what failed: %j is %s', (keys, evidence) => {
    const state = new TurnState({});
    for (const key of keys) state.finishAttempt(key, 'provider_unavailable');
    expect(state.evidence).toBe(evidence);
  });
});

describe('argument shapes', () => {
  it('keeps known names and lengths only', () => {
    const input = { destination_query: 'secret', 'secret key': 'x' };
    expect(argShape('record_intent', input)).toEqual({ destination_query: 6, unknownKeys: 1 });
    expect(argShape('made_up', { secret: 'x' })).toEqual({ unknownKeys: 1 });
    expect(argShape('search_places', 'secret')).toEqual({});
  });
});
