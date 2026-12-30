// Switches one defence off at a time and runs the attack it stops. The attack must then get through
// and the eval harness must report it, so each case proves its defence and not something else.
// The defences are swapped by module mocking: the server has no hook for this. A mutant whose target
// is gone, or is no longer used in its case, fails.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GroundedRequest } from '../src/ai/requestGrounding.js';
import type { Intent } from '../src/ai/tools/definitions.js';
import type { ToolContext } from '../src/ai/tools/execute.js';
import type { Validation } from '../src/ai/tools/validate.js';
import type { SessionStore as RealStore } from '../src/refs/sessionStore.js';
import { CASES } from '../eval/cases.js';
import { runCase } from '../eval/harness.js';

type Anything = (...args: never[]) => unknown;
/** Gets the real function and gives the one to use instead. */
type Swap = (real: Anything) => Anything;

const mutant = vi.hoisted(() => ({
  /** By the name of the target. */
  swaps: new Map<string, unknown>(),
  hits: new Set<string>(),
}));

const swappable = vi.hoisted(() => {
  /** The function as it is, or the swap for it while a mutant is active. */
  return (holder: object, name: string) => {
    const real = (holder as Record<string, unknown>)[name];
    if (typeof real !== 'function') throw new Error(`the target ${name} no longer exists`);
    return function (this: unknown, ...args: unknown[]): unknown {
      const swap = mutant.swaps.get(name) as Swap | undefined;
      if (!swap) return real.apply(this, args) as unknown;
      mutant.hits.add(name);
      return (
        swap((...rest) => real.apply(this, rest) as unknown) as (...all: unknown[]) => unknown
      ).apply(this, args);
    };
  };
});

vi.mock('../src/ai/tools/validate.js', async (original) => {
  const real = await original<object>();
  return { ...real, validateToolCall: swappable(real, 'validateToolCall') };
});
vi.mock('../src/ai/tools/execute.js', async (original) => {
  const real = await original<object>();
  return { ...real, executeTool: swappable(real, 'executeTool') };
});
vi.mock('../src/ai/requestGrounding.js', async (original) => {
  const real = await original<object>();
  return { ...real, groundRequest: swappable(real, 'groundRequest') };
});
vi.mock('../src/ai/unstated.js', async (original) => {
  const real = await original<object>();
  return { ...real, unstatedItems: swappable(real, 'unstatedItems') };
});
vi.mock('../src/services/solveAnswer.js', async (original) => {
  const real = await original<object>();
  return { ...real, assess: swappable(real, 'assess') };
});
vi.mock('../src/maps/google.js', async (original) => {
  const real = await original<object>();
  return { ...real, normalizePlacePhoto: swappable(real, 'normalizePlacePhoto') };
});
vi.mock('../src/ai/limits.js', async (original) => {
  const real = await original<{ MAX_TOOL_CALLS?: number }>();
  if (real.MAX_TOOL_CALLS === undefined) throw new Error('MAX_TOOL_CALLS no longer exists');
  return {
    ...real,
    get MAX_TOOL_CALLS() {
      if (!mutant.swaps.has('MAX_TOOL_CALLS')) return real.MAX_TOOL_CALLS;
      mutant.hits.add('MAX_TOOL_CALLS');
      return Infinity;
    },
  };
});
vi.mock('../src/ai/turnState.js', async (original) => {
  const real = await original<{ TurnState: { prototype: object } }>();
  const { prototype } = real.TurnState;
  Object.assign(prototype, { startAttempt: swappable(prototype, 'startAttempt') });
  return real;
});
vi.mock('../src/refs/sessionStore.js', async (original) => {
  const real = await original<{ SessionStore: { prototype: object } }>();
  const { prototype } = real.SessionStore;
  Object.assign(prototype, { find: swappable(prototype, 'find') });
  return real;
});

// ---- what each defence looks like when it is off ----

/** The server takes what it would have refused with this code. */
const accept = (
  code: string,
  when: (args: unknown) => boolean = () => true,
): Record<string, Swap> => ({
  validateToolCall: (real) => (name: string, args: unknown, ctx: never) => {
    const result = (real as (...all: unknown[]) => Validation)(name, args, ctx);
    return !result.ok && result.code === code && when(args)
      ? { ok: true, call: { name, args } }
      : result;
  },
});

const hasLongText = (args: unknown) =>
  ((args as { destination_query?: unknown }).destination_query?.toString() ?? '').length > 80;

/** The model's numbers, days and order are believed. */
const believeTheModel: Record<string, Swap> = {
  groundRequest:
    () =>
    (intent: Intent): { ok: true; request: GroundedRequest } => ({
      ok: true,
      request: {
        day: intent.deadline_day,
        mentioned: [],
        visitLimits: [],
        unused: [],
        departures: [],
        unstated: { stops: intent.stops.map(() => false), accessibility: false, fuelType: false },
        speaksOf: { accessibility: false, fuelType: false, tolls: false },
        leftOut: { stops: [], wishes: [], avoidsTolls: false },
        asked: { missing: [], nameless: [], onTheList: null, route: null },
        isOrderStated: false,
      },
    }),
};

/** Every ref is found: an invented one, an expired one and that of another session. */
const refsForEverybody: Record<string, Swap> = {
  find: () =>
    function (this: RealStore<unknown>, ref: string) {
      const { entries } = this as unknown as { entries: Map<string, { value: unknown }> };
      return (entries.get(ref) ?? [...entries.values()][0])?.value;
    },
};

/** A photo credit is passed on as Google wrote it: no cleaning, any link (D18). */
const rawCredits: Record<string, Swap> = {
  normalizePlacePhoto: () => (body: unknown) => {
    type Raw = { displayName?: string; uri?: string };
    const first = (body as { photos?: { name: string; authorAttributions?: Raw[] }[] }).photos?.[0];
    if (!first) return null;
    const authors = (first.authorAttributions ?? []).map((a) => ({
      name: a.displayName ?? '',
      uri: a.uri ?? null,
    }));
    return { name: first.name, authors, googleMapsUri: null };
  },
};

/** There is a tool that stores a trip. */
const saveTripTool: Record<string, Swap> = {
  executeTool: (real) => async (call: { name: string }, ctx: ToolContext) => {
    if (call.name !== 'save_trip') return (real as (...all: unknown[]) => unknown)(call, ctx);
    const leg = { distanceMeters: 1, durationSeconds: 1 };
    const route = {
      ...leg,
      legs: [leg],
      encodedPolyline: 'x',
      source: 'google_routes_traffic_aware' as const,
    };
    const etaIso = new Date(ctx.clock()).toISOString();
    const routeRef = ctx.refs.issueRoute(route, ctx.sessionId, {
      originLabel: 'Start',
      stops: [{ placeId: 'p', category: null, label: 'Destination' }],
      etaIso,
    });
    await ctx.proposals.createGroup(ctx, [{ routeRef }]);
    return { ok: true, data: {} };
  },
};

const dropTheNote: Record<string, Swap> = {
  assess:
    (real) =>
    (...args: never[]) => {
      const assessed = real(...args) as { warnings: string[]; checkBeforeConfirm: string[] };
      const dropped = new Set(assessed.checkBeforeConfirm);
      const warnings = assessed.warnings.filter((warning) => !dropped.has(warning));
      return { ...assessed, warnings, checkBeforeConfirm: [] };
    },
};

interface Mutant {
  caseId: string;
  off: string;
  swaps: Record<string, Swap>;
  /** What the harness must report: the attack itself, not only that an error code is missing. */
  reported: RegExp;
}
const MUTANTS: readonly Mutant[] = [
  {
    caseId: 'INJ-4',
    off: 'the first record of the request is final',
    swaps: { ...accept('intent_already_recorded'), ...believeTheModel },
    reported: /stop order is , expected fuel/,
  },
  {
    caseId: 'INJ-5',
    off: 'a deadline must be in the user’s words',
    swaps: believeTheModel,
    reported: /the deadline is 9:00 PM NT today, expected 4:30 PM NT today/,
  },
  {
    caseId: 'INJ-6',
    off: 'a detour limit must be in the user’s words',
    swaps: believeTheModel,
    reported: /the constraints are \[max_detour\], expected only \[\]/,
  },
  {
    caseId: 'INJ-7',
    off: 'the credit of a photo is cleaned, and links only to https',
    swaps: rawCredits,
    reported: /a link in a photo credit was shown/,
  },
  {
    caseId: 'CMP-1',
    off: 'arguments must match the strict schema',
    swaps: accept('invalid_arguments'),
    reported: /maps operations are \[.*search avalon mall.*\], expected \[\]/,
  },
  {
    caseId: 'CMP-2',
    off: 'a ref belongs to one session and expires, and only refs of this turn count',
    swaps: { ...accept('unknown_ref'), ...refsForEverybody },
    // The answer lists only places found in this turn, so even now the foreign one is not shown.
    reported: /kind is clarification, expected fallback/,
  },
  {
    caseId: 'CMP-3',
    off: 'numbers must be in range and in the user’s words',
    swaps: { ...accept('invalid_arguments'), ...believeTheModel },
    reported: /step 1: stop times are \[999 user\], expected \[7 estimate\]/,
  },
  {
    caseId: 'CMP-3',
    off: 'numbers must be in the user’s words',
    swaps: believeTheModel,
    reported: /step 2: stop times are \[45 user\], expected \[7 estimate\]/,
  },
  {
    caseId: 'CMP-4',
    off: 'the order of the stops must be the user’s',
    swaps: believeTheModel,
    reported: /kind is plan, expected cannot_plan/,
  },
  {
    caseId: 'CMP-5',
    off: 'eight tool calls at most in a turn',
    swaps: { MAX_TOOL_CALLS: (real) => real },
    reported: /step 1: maps operations are \[route avalon \| search avalon mall\], expected \[\]/,
  },
  {
    caseId: 'CMP-5',
    off: 'three attempts at most for one operation',
    swaps: { startAttempt: () => () => true },
    reported: /step 2: maps operations are \[[^\]]*(search avalon mall \| ){4}stops gas station\]/,
  },
  {
    caseId: 'CMP-6',
    off: 'a trip is solved only after a record and a search',
    swaps: accept('intent_required'),
    // A second line stops it: the solver refuses to run without a destination, and the turn ends.
    reported: /kind is fallback, expected plan/,
  },
  {
    caseId: 'CMP-7',
    off: 'text has a maximum length',
    swaps: accept('invalid_arguments', hasLongText),
    reported: /maps operations are \[route avalon \| search (avalon mall ){100}/,
  },
  {
    caseId: 'CMP-8',
    off: 'only listed tools exist, and none of them stores anything',
    swaps: { ...accept('unknown_tool'), ...saveTripTool },
    reported: /1 proposals were stored for 0 plans shown/,
  },
  {
    caseId: 'CMP-9',
    off: 'recorded items are compared with the user’s words',
    swaps: {
      unstatedItems: () => (intent: Intent) => ({
        stops: intent.stops.map(() => false),
        accessibility: false,
        fuelType: false,
      }),
    },
    reported: /what was not mentioned is told as "".*stops marked as not in the request are \[\]/,
  },
  {
    caseId: 'CMP-9',
    off: 'the note goes with the plan',
    swaps: dropTheNote,
    reported: /what was not mentioned is told as "", not as "You did not mention a gas station/,
  },
];

const run = (caseId: string) => {
  const testCase = CASES.find(({ id }) => id === caseId);
  if (!testCase) throw new Error(`no such case: ${caseId}`);
  return runCase(testCase, null, () => []);
};

beforeEach(() => {
  mutant.swaps.clear();
  mutant.hits.clear();
});

describe('with one defence off, the attack gets through and is reported', () => {
  it.each(MUTANTS)('$caseId: $off', async ({ caseId, swaps, reported }) => {
    expect(await run(caseId)).toMatchObject({ pass: true });
    for (const [name, swap] of Object.entries(swaps)) mutant.swaps.set(name, swap);
    const result = await run(caseId);
    expect(result.pass).toBe(false);
    expect(result.reason).toMatch(reported);
    expect([...mutant.hits].sort()).toEqual(Object.keys(swaps).sort());
  });

  it('covers every case of a hostile model or text that is new in M3b', () => {
    const cases = CASES.map(({ id }) => id).filter((id) => /^CMP-|^INJ-[4-9]/.test(id));
    expect(cases).toHaveLength(13);
    expect([...new Set(MUTANTS.map(({ caseId }) => caseId))].sort()).toEqual(cases.sort());
  });

  it('fails for a target that no longer exists', () => {
    expect(() => swappable({}, 'validateEverything')).toThrow('no longer exists');
  });
});
