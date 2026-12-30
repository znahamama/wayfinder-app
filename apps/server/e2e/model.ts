// The model of the browser tests. It answers by the text of the request, and finds its place in the
// script by the replies that are already in the conversation. It keeps nothing between calls, so
// tests can run in any order and at the same time.
import { FakeModelAdapter, type FakeStep } from '../src/ai/model/fake.js';
import {
  ModelError,
  type ModelAdapter,
  type ModelTurn,
  type TurnRequest,
} from '../src/ai/model/types.js';

/** What the tests type. */
export const REQUESTS = {
  gas: 'Take me to Puffin Plaza Mall and get gas',
  startInWords: 'Take me from Codfish College to Puffin Plaza Mall',
  gasWithDeadline: 'Take me to Puffin Plaza Mall and get gas, I need to be there in 60 minutes',
  whichMall: 'Take me to the mall and get gas',
  tooMuch: 'Get me to Puffin Plaza Mall in 10 minutes with stops for gas, coffee and a pharmacy',
  stepByStep: 'Take me to Lupin Lookout and get gas, I need to be there in 60 minutes',
  whichMallSlowly: 'Take me to a mall and get gas',
  tooSlow: 'Please bring me to Puffin Plaza Mall and find gas',
  diesel: 'Take me to Puffin Plaza Mall and stop for diesel',
  home: 'Take me home',
  mallThenCoffee: 'Take me to Village Mall, stop at a coffee shop and take me to Best Buy',
  forgetful: 'Take me to Village Mall, get a coffee and take me to Best Buy',
  restaurant: 'Take me to Puffin Plaza Mall and stop at a restaurant',
  addPharmacy:
    'After the gas station, also stop at a pharmacy, but I still have to make my deadline',
} as const;

const MALL = 'Puffin Plaza Mall';
/** As long as a test needs to see that nothing is there too early. */
const READING_MS = 800;

/** What a careful model records. Every stop is a must. */
function intent(
  destination: string,
  /** Kinds. A name with capital letters is a place that is none of them. */
  stops: string[],
  withinMinutes?: number,
  fuel: string | null = null,
) {
  return {
    name: 'record_intent',
    input: {
      destination_query: destination,
      stops: stops.map((stop) => ({
        ...(/^[A-Z]/.test(stop) ? { category: 'other', place_query: stop } : { category: stop }),
        strength: 'must',
      })),
      order_fixed: false,
      arrival_deadline_local: null,
      deadline_day: 'today',
      arrival_within: withinMinutes ? { amount: withinMinutes, unit: 'minutes' } : null,
      deadline_strength: withinMinutes ? 'must' : 'prefer',
      accessibility: { need: null, strength: 'prefer' },
      fuel_type: { type: fuel, strength: fuel ? 'must' : 'prefer' },
      max_detour_minutes: { value: null, strength: 'prefer' },
      objective: 'fastest',
      unsupported: [],
    },
  };
}
const SEARCH = { name: 'search_places', input: {} };
const SOLVE = { name: 'solve_constraints', input: {} };

const trip = (...recorded: Parameters<typeof intent>): FakeStep[] => [
  { tools: [intent(...recorded), SEARCH] },
  { tools: [SOLVE] },
];

/** `chosen`: the user has already answered the question about the destination. */
const SCRIPTS: Readonly<Record<string, (chosen: boolean) => FakeStep[]>> = {
  [REQUESTS.gas]: () => trip(MALL, ['fuel']),
  [REQUESTS.startInWords]: () => trip(MALL, []),
  [REQUESTS.gasWithDeadline]: () => trip(MALL, ['fuel'], 60),
  [REQUESTS.whichMall]: (chosen) =>
    chosen
      ? [{ tools: [intent('mall', ['fuel']), SOLVE] }]
      : [
          { tools: [intent('mall', ['fuel']), SEARCH] },
          {
            tools: (seen) => [
              { name: 'ask_user', input: { option_refs: seen.map(({ ref }) => ref) } },
            ],
          },
        ],
  // Each step of these can be seen: the maps are slow for this destination too (heldMaps.ts).
  [REQUESTS.stepByStep]: () => [
    { tools: [intent('Lupin Lookout', ['fuel'], 60), SEARCH], delayMs: READING_MS },
    { tools: [SOLVE] },
  ],
  [REQUESTS.whichMallSlowly]: () => [
    { tools: [intent('mall', ['fuel']), SEARCH] },
    {
      tools: (seen) => [{ name: 'ask_user', input: { option_refs: seen.map(({ ref }) => ref) } }],
      delayMs: READING_MS,
    },
  ],
  [REQUESTS.tooMuch]: () => trip(MALL, ['fuel', 'pharmacy', 'coffee'], 10),
  // The second answer comes long after the 10 s that a turn may take.
  [REQUESTS.tooSlow]: () => [
    { tools: [intent(MALL, ['fuel']), SEARCH] },
    { tools: [SOLVE], delayMs: 60_000 },
  ],
  [REQUESTS.diesel]: () => trip(MALL, ['fuel'], undefined, 'diesel'),
  [REQUESTS.home]: () => trip('home', []),
  // As on a trip that somebody else tried: the mall is left out at first. The server asks for it, once.
  [REQUESTS.mallThenCoffee]: () => [
    { tools: [intent('Best Buy', ['coffee']), SEARCH] },
    ...trip('Best Buy', ['Village Mall', 'coffee']),
  ],
  [REQUESTS.forgetful]: () => [
    { tools: [intent('Best Buy', ['coffee']), SEARCH] },
    ...trip('Best Buy', ['coffee']),
  ],
  [REQUESTS.restaurant]: () => trip(MALL, ['restaurant']),
  [REQUESTS.addPharmacy]: () => [
    {
      tools: [
        {
          name: 'record_change',
          input: { category: 'pharmacy', placement: 'after', anchor_category: 'fuel' },
        },
      ],
    },
  ],
};

/** The JSON that every request of the app begins with. The warm-up of the server has none. */
function firstMessage({ messages }: TurnRequest) {
  const block = messages[0]?.content[0];
  if (block?.type !== 'text' || !block.text.startsWith('{')) return null;
  return JSON.parse(block.text) as { user_request: string; selected_destination?: unknown };
}

export class ScriptedModel implements ModelAdapter {
  readonly model = 'scripted-model';

  async createTurn(request: TurnRequest): Promise<ModelTurn> {
    const asked = firstMessage(request);
    if (!asked) return new FakeModelAdapter([{ text: 'ok' }]).createTurn(request);
    const script = SCRIPTS[asked.user_request]?.(asked.selected_destination !== undefined);
    const step = script?.[request.messages.filter(({ role }) => role === 'assistant').length];
    if (!step) {
      console.error(`The scripted model has no answer for: ${asked.user_request}`);
      throw new ModelError(false, 400);
    }
    return new FakeModelAdapter([step]).createTurn(request);
  }
}
