// B1: when each place of a plan is reached, what is known of it then, and that all of it is part
// of the plan that is digested and confirmed.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  PlanTurnResponse,
  type PlanTurnResponse as Response,
  type PlanVariant,
} from '@wayfinder/shared';
import { FakeModelAdapter } from '../src/ai/model/fake.js';
import { TOOL_SPECS, ToolArgs } from '../src/ai/tools/definitions.js';
import { FakeMapsAdapter } from '../src/maps/fake.js';
import type { Place } from '../src/maps/types.js';
import { RefStore } from '../src/refs/refStore.js';
import { buildProposal, type ProposalInput } from '../src/services/proposals.js';
import { SEARCH, SOLVE, expectKind, intent, planner, type FakeStop } from './aiHelpers.js';
import { GPS, buildApp, newSession, ownerDb, resetDb } from './helpers.js';

/** On the straight line from GPS to the mall when `aside` is 0; each 0.01 is about 1.1 km off. */
const at = (id: string, types: string[], along: number, aside = 0, extra: Partial<Place> = {}) => ({
  placeId: `ChIJfake_${id}`,
  name: `Name ${id}`,
  shortAddress: `${id} Road`,
  location: {
    lat: GPS.lat + (47.5605 - GPS.lat) * along + aside,
    lng: GPS.lng + (-52.7535 - GPS.lng) * along,
  },
  primaryType: types[0],
  types,
  openNow: null,
  openingHours: null,
  accessibility: { wheelchairParking: null, wheelchairEntrance: null },
  fuelTypes: null,
  ...extra,
});
const MALL = at('mall', ['shopping_mall'], 1, 0, {
  name: 'Puffin Plaza',
  accessibility: { wheelchairParking: true, wheelchairEntrance: true },
});
const fuel = (id: string, along: number, aside = 0, extra: Partial<Place> = {}) =>
  at(id, ['gas_station'], along, aside, extra);
const coffee = (id: string, along: number, aside = 0) => at(id, ['coffee_shop'], along, aside);
const pharmacy = (id: string, along: number, aside = 0) => at(id, ['pharmacy'], along, aside);
const THREE_FUEL = [0, 1, 2].map((i) => fuel(`fuel${i}`, 0.2 + i * 0.1, i * 0.002));
const within = (amount: number) => ({
  arrival_within: { amount, unit: 'minutes' },
  deadline_strength: 'must',
});

function trip(places: Place[], stops: (string | FakeStop)[], extra: Record<string, unknown> = {}) {
  const maps = new FakeMapsAdapter({ places: [MALL, ...places] });
  const script = [
    { tools: [intent(stops, null, undefined, extra), SEARCH] },
    { tools: [SOLVE] },
    { text: 'x' },
  ];
  return { ...planner({ script, maps }), maps };
}

const variantsOf = (response: Response): PlanVariant[] => {
  if (response.kind === 'plan') return [response, ...response.alternatives];
  if (response.kind === 'no_feasible_plan') return response.options;
  return [];
};

/** Recomputed from the route on screen: departure, legs, and the visits before each stop. */
function expectTimesAddUp(plan: PlanVariant): void {
  const depart = Date.parse(plan.timing.departIso);
  let ms = depart;
  plan.stops.slice(0, -1).forEach((stop, i) => {
    ms += (plan.route.legs[i]?.durationSeconds ?? NaN) * 1000;
    expect(stop.arrivalIso).toBe(new Date(ms).toISOString());
    ms += (stop.stopMinutes ?? NaN) * 60_000;
    expect(stop.leaveIso).toBe(new Date(ms).toISOString());
    expect(stop.hours).toMatch(/^(open_for_visit|not_verified)$/);
  });
  const destination = plan.stops.at(-1);
  expect(destination?.arrivalIso).toBe(plan.timing.arrivalIso);
  expect(destination).not.toHaveProperty('leaveIso');
  expect(destination?.hours).toMatch(/^(open_at_arrival|not_verified|closed_at_arrival)$/);
}

describe('B1 fields', () => {
  it('are on the winner and every alternative, and add up from the legs', async () => {
    const { run } = trip(THREE_FUEL, ['fuel']);
    const response = await run();
    const plan = expectKind(response, 'plan');
    expect(PlanTurnResponse.parse(response)).toEqual(response);
    expect(plan.alternatives).toHaveLength(2);
    for (const variant of variantsOf(response)) {
      expect(variant.timing.departIso).toBe(plan.timing.departIso); // one instant for all
      expectTimesAddUp(variant);
      // No accessibility need was asked for.
      for (const stop of variant.stops) expect(stop).not.toHaveProperty('accessibility');
    }
    // Opening hours are null in these places: not verified, never claimed.
    expect(plan.stops.map((stop) => stop.hours)).toEqual(['not_verified', 'not_verified']);
  });

  it('report a known opening and an accessibility need on every place', async () => {
    const open = { kind: 'weekly' as const, periods: [{ open: 0, close: null, truncated: false }] };
    const places = [
      fuel('yes', 0.3, 0, {
        openingHours: open,
        accessibility: { wheelchairParking: true, wheelchairEntrance: true },
      }),
    ];
    const need = { accessibility: { need: 'wheelchair_entrance', strength: 'prefer' } };
    const { run } = trip(places, ['fuel'], need);
    const plan = expectKind(
      await run({
        text: 'Take me to Puffin Plaza and get gas. A wheelchair accessible entrance would be good.',
      }),
      'plan',
    );
    const [stop, destination] = plan.stops;
    expect(stop?.hours).toBe('open_for_visit');
    expect(stop?.accessibility).toEqual([{ need: 'wheelchair_entrance', status: 'yes' }]);
    expect(destination?.accessibility).toEqual([{ need: 'wheelchair_entrance', status: 'yes' }]);
    expectTimesAddUp(plan);
  });

  it('say unknown when the provider does not report accessibility', async () => {
    const need = { accessibility: { need: 'wheelchair_parking', strength: 'prefer' } };
    const { run } = trip([fuel('quiet', 0.3)], ['fuel'], need);
    const plan = expectKind(
      await run({ text: 'Take me to Puffin Plaza and get gas, wheelchair parking if possible' }),
      'plan',
    );
    expect(plan.stops.map((stop) => stop.accessibility)).toEqual([
      [{ need: 'wheelchair_parking', status: 'unknown' }],
      [{ need: 'wheelchair_parking', status: 'yes' }],
    ]);
  });

  it('are on every option when nothing fits', async () => {
    const places = [fuel('f', 0.3), coffee('c', 0.5), pharmacy('p', 0.7)];
    const { run } = trip(places, ['fuel', 'coffee', 'pharmacy'], within(20));
    const response = await run({ text: 'Take me to Puffin Plaza in 20 minutes' });
    const none = expectKind(response, 'no_feasible_plan');
    expect(PlanTurnResponse.parse(response)).toEqual(response);
    expect(none.options.length).toBeGreaterThan(0);
    for (const option of none.options) expectTimesAddUp(option);
  });
});

describe('refs', () => {
  it('stay the same for the same place across the winner, the alternatives and a rerank', async () => {
    const two = [fuel('a', 0.5), fuel('b', 0.5, 0.01, { accessibility: MALL.accessibility })];
    const { run, again, refs } = trip([...two, fuel('c', 0.5, 0.02)], ['fuel']);
    const first = expectKind(await run(), 'plan');
    const second = await again(first.solveId, 'accessible_first');
    if (second.kind !== 'plan') throw new Error(second.kind);
    const shown = [first, ...first.alternatives, second, ...second.alternatives];
    const byPlace = new Map<string, Set<string>>();
    for (const { stops } of shown) {
      for (const { ref } of stops) {
        const { placeId } = refs.resolvePlace(ref, 'session-a');
        byPlace.set(placeId, (byPlace.get(placeId) ?? new Set()).add(ref));
      }
    }
    expect(byPlace.size).toBe(4); // three stations and the mall
    for (const set of byPlace.values()) expect(set.size).toBe(1);
  });
});

describe('the digest', () => {
  const ROUTE = {
    distanceMeters: 1000,
    durationSeconds: 300,
    legs: [
      { distanceMeters: 400, durationSeconds: 120 },
      { distanceMeters: 600, durationSeconds: 180 },
    ],
    encodedPolyline: 'abc',
    source: 'google_routes_traffic_aware' as const,
  };
  const TRIP = {
    originLabel: 'Current location',
    stops: [
      { placeId: 'p1', category: 'fuel' as const, label: 'Gas station' },
      { placeId: 'p2', category: null, label: 'mall' },
    ],
    etaIso: '2026-12-19T12:05:00.000Z',
  };
  type Itinerary = NonNullable<NonNullable<ProposalInput['aiPlan']>['itinerary']>;
  const ITINERARY: Itinerary = {
    departIso: '2026-12-19T12:00:00.000Z',
    stops: [
      {
        arrivalIso: '2026-12-19T12:02:00.000Z',
        leaveIso: '2026-12-19T12:09:00.000Z',
        hours: 'open_for_visit',
        accessibility: [{ need: 'wheelchair_entrance', status: 'yes' }],
      },
      {
        arrivalIso: '2026-12-19T12:12:00.000Z',
        hours: 'open_at_arrival',
        accessibility: [{ need: 'wheelchair_entrance', status: 'yes' }],
      },
    ],
  };
  const digest = (itinerary?: Itinerary, ai = true) => {
    const refs = new RefStore();
    const routeRef = refs.issueRoute(ROUTE, 's', TRIP);
    const aiPlan = {
      arrivalIso: '2026-12-19T12:12:00.000Z',
      deadline: null,
      visits: [{ minutes: 7, source: 'estimate' as const }],
      constraintSummary: [],
      warnings: [],
      ...(itinerary && { itinerary }),
    };
    const input = { userId: 'u', sessionId: 's', routeRef, ...(ai && { aiPlan }) };
    return buildProposal(refs, 'America/St_Johns', input).planDigest;
  };
  const change = (edit: (copy: Itinerary) => void) => {
    const copy = structuredClone(ITINERARY);
    edit(copy);
    return digest(copy);
  };

  it('changes with each B1 field alone', () => {
    const all = [
      digest(ITINERARY),
      digest(), // without any
      change((it) => (it.departIso = '2026-12-19T12:00:01.000Z')),
      change((it) => it.stops[0] && (it.stops[0].arrivalIso = '2026-12-19T12:03:00.000Z')),
      change((it) => it.stops[0] && (it.stops[0].leaveIso = '2026-12-19T12:10:00.000Z')),
      change((it) => it.stops[0] && (it.stops[0].hours = 'not_verified')),
      change((it) => it.stops[1] && (it.stops[1].hours = 'closed_at_arrival')),
      change(
        (it) =>
          it.stops[0] &&
          (it.stops[0].accessibility = [{ need: 'wheelchair_entrance', status: 'unknown' }]),
      ),
      change((it) => it.stops[1] && delete it.stops[1].accessibility),
    ];
    expect(new Set(all).size).toBe(all.length);
    expect(digest(ITINERARY)).toBe(digest(structuredClone(ITINERARY)));
  });
});

describe('the stored proposal', () => {
  beforeEach(resetDb);

  const asked = async (places: Place[], stops: string[], text: string, extra = {}) => {
    const script = [
      { tools: [intent(stops, null, undefined, extra), SEARCH] },
      { tools: [SOLVE] },
      { text: 'x' },
    ];
    const app = buildApp({
      maps: new FakeMapsAdapter({ places: [MALL, ...places] }),
      model: new FakeModelAdapter(script),
    });
    const session = await newSession(app);
    const res = await session.post('/ai/plan-turn', { text, origin: GPS });
    expect(res.status).toBe(200);
    return PlanTurnResponse.parse(res.body);
  };
  const expectStored = async (variants: PlanVariant[]) => {
    expect(variants.length).toBeGreaterThan(0);
    for (const { proposalId, planDigest } of variants) {
      const row = await ownerDb.proposal.findUniqueOrThrow({ where: { id: proposalId } });
      expect(row.planDigest).toBe(planDigest);
    }
  };

  it('has the digest shown with the winner and each alternative', async () => {
    const response = await asked(THREE_FUEL, ['fuel'], 'Take me to Puffin Plaza and get gas');
    expect(expectKind(response, 'plan').alternatives).toHaveLength(2);
    await expectStored(variantsOf(response));
  });

  it('has the digest shown with each option', async () => {
    const places = [fuel('f', 0.3), coffee('c', 0.5), pharmacy('p', 0.7)];
    const response = await asked(
      places,
      ['fuel', 'coffee', 'pharmacy'],
      'Take me to Puffin Plaza in 20 minutes',
      within(20),
    );
    expectKind(response, 'no_feasible_plan');
    await expectStored(variantsOf(response));
  });
});

describe('what the model is given', () => {
  const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
  const file = (name: string) => readFileSync(path.resolve(import.meta.dirname, '..', name));

  it('is byte for byte the prompt and tool schemas that were reviewed', () => {
    expect(sha(file('src/ai/prompts/planner.v3.3.md'))).toBe(PROMPT_SHA256);
    expect(sha(file('src/ai/tools/definitions.ts'))).toBe(DEFINITIONS_SHA256);
    expect(sha(JSON.stringify(TOOL_SPECS))).toBe(TOOL_SPECS_SHA256);
    expect(Object.keys(ToolArgs).sort()).toEqual(TOOL_NAMES);
  });

  it('leaves the earlier prompt, planner.v3.2, as it was at m3b', () => {
    expect(sha(file('src/ai/prompts/planner.v3.2.md'))).toBe(SUBMITTED_PROMPT_SHA256);
  });
});

// SHA-256 of the files. Pinned, so that no change to what the model is given goes unnoticed, and so
// that the test needs no git history (CI checks out without tags). The prompt and the schemas changed
// once, on 29 December: a stop can be any place by its name. To recompute, in apps/server:
//   shasum -a 256 src/ai/prompts/planner.v3.3.md src/ai/tools/definitions.ts
const PROMPT_SHA256 = '79d7d7f99af2a4cb3fc77db92255f02889ed7b5277810eb7ebb070c7d0b9f645';
const DEFINITIONS_SHA256 = '00466240d1dade874c517a2e7866797af77949fd787883afa01f3347f1844168';
/** JSON.stringify(TOOL_SPECS) as built from definitions.ts. */
const TOOL_SPECS_SHA256 = '1497e3bf10da0fc047cbabcf07ac3c9423ad1d723cad5a8a3ee1341de1fed057';
/** As at tag m3b, where it was pinned first. */
const SUBMITTED_PROMPT_SHA256 = 'dfd32ec972af0cc4c2d1c1fe4a63d498dc8d7dda55ebec544aeab9b2c34c5431';
const TOOL_NAMES = [
  'ask_user',
  'cannot_plan',
  'record_intent',
  'search_places',
  'solve_constraints',
];
