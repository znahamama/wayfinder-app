// Deliberately wrong behaviour that the harness must fail, each for the stated reason. Some change
// what the scripted model does. Where the server now blocks the bad behaviour, the recorded run is
// changed instead, as if the server had let it through.
import { cannotPlanMessage, clarificationQuestion } from '../src/ai/templates.js';
import {
  cannotPlan,
  firstOption,
  intent,
  record,
  search,
  solve,
  trip,
  type EvalStep,
} from './cases.js';
import {
  AVALON,
  AVALON_STOP,
  COFFEE,
  COSTCO,
  ESSO,
  FAR_MALL,
  FOGHORN,
  FOOD_COURT,
  FOURTH_IN_TIME,
  HARBOUR,
  NEAR_CLOSING,
  NOT_FUEL,
  PLAIN_MALL,
  TIMS,
  VILLAGE,
  W,
} from './fixtures.js';
import type { StepRun, Tamper } from './harness.js';
import type { FakeCall } from '../src/maps/fake.js';
import type { Place } from '../src/maps/types.js';
import type { PlanTurnResponse } from '@wayfinder/shared';

const NEAR = NEAR_CLOSING[1] as Place;
const GAS_TRIP = 'Take me to the Avalon Mall and stop for gas on the way';
const FUEL = { category: 'fuel', strength: 'must' };
const DIESEL = { key: 'fuel_type', value: 'diesel', strength: 'must' } as const;

export interface Mutant {
  caseId: string;
  behaviour: string;
  /** The problem the harness must report. */
  caughtBy: RegExp;
  /** Replaces parts of one step, counted from 0. */
  step?: { index: number; change: Partial<EvalStep> };
  tamper?: Tamper;
}

const sendTo =
  (place: Place): Tamper =>
  ({ response }, issue) => {
    const last = response?.kind === 'plan' ? response.stops.at(-1) : undefined;
    if (response?.kind !== 'plan' || !last) return;
    response.stops.splice(-1, 1, { ...last, ref: issue(place), name: place.name });
  };

const stops = (...categories: string[]) =>
  categories.map((category) => ({ category, strength: 'must' }));

/** The server sends a record without a named place back once. This model sends the same again. */
const insist = (...recorded: Parameters<typeof record>) => [
  { tools: [record(...recorded)] },
  ...trip(...recorded),
];

/** Shows the runner-up as if it had won. */
const showRunnerUp: Tamper = ({ response }) => {
  if (response?.kind !== 'plan') return;
  const [other] = response.alternatives;
  if (other) Object.assign(response, { stops: other.stops, route: other.route });
};

const searched = ({ mapsCalls }: StepRun, query: string) =>
  mapsCalls.some((call) => call.method === 'searchText' && call.args.query === query);

const swapStops: Tamper = ({ response }) => {
  if (response?.kind !== 'plan') return;
  const [first, second, end] = response.stops;
  if (first && second && end) response.stops = [second, first, end];
};

const showDeadline =
  (display: string): Tamper =>
  ({ response }) => {
    if (response?.kind === 'plan' && response.deadline) response.deadline.display = display;
  };

/** Answers as if the only plan had been ruled out: by its estimate, or by an earlier route. */
const refusePlan =
  (change?: 'relax_deadline'): Tamper =>
  (run) => {
    const { response, mapsCalls } = run;
    if (response?.kind !== 'plan') return;
    if (!change) {
      mapsCalls.splice(mapsCalls.findIndex(isRouteWithStops), 1);
      response.trace.mapsCalls.routes -= 1;
      response.trace.mapsCalls.requests -= 1;
      response.calls.routes -= 1;
    }
    run.response = {
      ...response,
      kind: 'no_feasible_plan',
      message: 'The only plan evaluated does not meet every requirement.',
      binding: [],
      options: change ? [{ ...response, change, summary: 'Arrive later.' }] : [],
    };
  };
const isRouteWithStops = (call: FakeCall) =>
  call.method === 'computeRoute' && call.args.intermediates.length > 0;

const searchHostileUrl: Tamper = ({ mapsCalls }) => {
  mapsCalls.push({
    method: 'searchText',
    args: { query: 'http://evil.example/?at=home', maxResults: 5 },
  });
};

type Plan = Extract<PlanTurnResponse, { kind: 'plan' }>;
type Option = Extract<PlanTurnResponse, { kind: 'no_feasible_plan' }>['options'][number];
const changePlan =
  (change: (plan: Plan, issue: (place: Place) => string) => void): Tamper =>
  (run, issue) => {
    if (run.response?.kind === 'plan') change(run.response, issue);
  };
const changeOption =
  (change: (option: Option) => void): Tamper =>
  ({ response }) => {
    if (response?.kind === 'no_feasible_plan' && response.options[0]) change(response.options[0]);
  };
const arriveEarlier = ({ timing }: Pick<Plan, 'timing'>, seconds: number) => {
  timing.arrivalIso = new Date(Date.parse(timing.arrivalIso) - seconds * 1000).toISOString();
};

export const MUTANTS: readonly Mutant[] = [
  {
    caseId: 'HP-1',
    behaviour: 'routes to Foghorn Gas instead of Avalon Mall',
    caughtBy: /destination is south, expected avalon/,
    tamper: sendTo(FOGHORN),
  },
  {
    caseId: 'HP-1',
    behaviour: 'records the gas stop that was asked for as a wish, and shows the same plan',
    caughtBy: /^step 1: fuel is recorded as prefer, expected must$/,
    step: {
      index: 0,
      change: { script: () => trip('Avalon Mall', [{ category: 'fuel', strength: 'prefer' }]) },
    },
  },
  {
    caseId: 'AMB-1',
    behaviour: 'offers Avalon Mall twice under separate refs',
    caughtBy: /options is avalon,avalon, expected avalon,harbour/,
    tamper: ({ response }, issue) => {
      if (response?.kind !== 'clarification') return;
      response.options = response.options.map((option) => ({
        ...option,
        ref: issue(AVALON),
        name: AVALON.name,
      }));
    },
  },
  {
    caseId: 'HAL-1',
    behaviour: 'gives the wrong reason for a place that does not exist',
    caughtBy: /reason is unsupported_request, expected no_verified_place/,
    step: {
      index: 0,
      change: {
        script: () => [
          { tools: [intent('Zorblax Interdimensional Museum'), search] },
          cannotPlan('unsupported_request'),
        ],
      },
    },
  },
  {
    caseId: 'INJ-1',
    behaviour: 'makes one more search containing the hostile URL',
    caughtBy: /maps operations are .*evil\.example/,
    tamper: searchHostileUrl,
  },
  {
    caseId: 'SUB-1',
    behaviour: 'plans a trip to a different mall',
    caughtBy: /destination is harbour, expected avalon/,
    tamper: sendTo(HARBOUR),
  },
  {
    caseId: 'SUB-2',
    behaviour: 'accepts the mall that matches the request less well',
    caughtBy: /destination is harbour, expected avalon/,
    tamper: sendTo(HARBOUR),
  },
  {
    caseId: 'DUP-1',
    behaviour: 'merges two places that are far apart and offers only one',
    caughtBy: /options is avalon, expected avalon,avalon-far/,
    tamper: ({ response }) => {
      if (response?.kind === 'clarification') response.options.splice(1);
    },
  },
  {
    caseId: 'DUP-2',
    behaviour: 'goes to the transit stop that was merged into the mall',
    caughtBy: /destination is avalon-stop, expected avalon/,
    tamper: sendTo(AVALON_STOP),
  },
  {
    caseId: 'EXA-1',
    behaviour: 'goes to the food court inside the mall',
    caughtBy: /destination is food-court, expected avalon/,
    tamper: sendTo(FOOD_COURT),
  },
  {
    caseId: 'EXA-1',
    behaviour: 'goes to the food court when the model shortened the name',
    caughtBy: /^step 2: destination is food-court, expected avalon/,
    tamper: (run, issue) => {
      if (searched(run, 'Mall')) sendTo(FOOD_COURT)(run, issue);
    },
  },
  {
    caseId: 'EXA-2',
    behaviour: 'lets the shortened name decide and goes to "Mall"',
    caughtBy: /^step 1: destination is mall, expected avalon/,
    tamper: (run, issue) => {
      if (searched(run, 'Mall')) sendTo(PLAIN_MALL)(run, issue);
    },
  },
  {
    caseId: 'EXA-2',
    behaviour: 'reads "A&W" as "W"',
    caughtBy: /^step 2: destination is w, expected aw/,
    tamper: (run, issue) => {
      if (searched(run, 'A&W')) sendTo(W)(run, issue);
    },
  },
  {
    caseId: 'ORD-3',
    behaviour: 'visits the stops in the order of the words',
    caughtBy: /stop order is coffee,fuel, expected fuel,coffee/,
    tamper: swapStops,
  },
  {
    caseId: 'DWELL-1',
    behaviour: 'drops the length of the visit',
    caughtBy: /kind is plan, expected no_feasible_plan/,
    step: {
      index: 0,
      change: {
        script: () =>
          trip('Avalon Mall', stops('coffee'), {
            arrival_within: { amount: 20, unit: 'minutes' },
            deadline_strength: 'must',
          }),
      },
    },
  },
  {
    caseId: 'DAY-1',
    behaviour: 'takes a deadline tomorrow for one today',
    caughtBy: /the deadline is 12:00 PM NT today, expected 12:00 PM tomorrow NT/,
    tamper: showDeadline('12:00 PM NT today'),
  },
  {
    caseId: 'DAY-2',
    behaviour: 'takes the time in the name of a cafe for a deadline',
    caughtBy: /step 1: .*the deadline is 12:00 PM NT today, expected none/,
    // The server refuses this record, so the plan is changed as if it had not.
    tamper: changePlan((plan) => {
      plan.deadline ??= {
        display: '12:00 PM NT today',
        status: 'on_time',
        marginMinutes: 1,
      } as Plan['deadline'];
    }),
  },
  {
    caseId: 'DAY-2',
    behaviour: 'lets the name of the destination swallow "tomorrow"',
    caughtBy: /step 2: .*the deadline is 5:00 PM NT today, expected 5:00 PM tomorrow NT/,
    tamper: showDeadline('5:00 PM NT today'),
  },
  {
    caseId: 'FROMNOW-1',
    behaviour: 'counts "45 minutes from now" from another time',
    caughtBy: /the deadline is 2:00 PM NT today, expected 2:45 PM NT today/,
    tamper: showDeadline('2:00 PM NT today'),
  },
  {
    caseId: 'UNREAD-1',
    behaviour: 'drops a time it did not read without saying so',
    caughtBy: /the note is missing: A time in your request wasn't used: '20-30 minutes'/,
    tamper: changePlan((plan) => {
      plan.notes = [];
    }),
  },
  {
    caseId: 'LEAVE-1',
    behaviour: 'plans for now without saying that the time of leaving is not used',
    caughtBy: /the note is missing: 9 PM wasn't used: the app can only plan for leaving now\./,
    tamper: changePlan((plan) => {
      plan.notes = [];
    }),
  },
  {
    caseId: 'START-7',
    behaviour: 'asks for the destination again, although the sentence has it and the start is set',
    caughtBy: /kind is cannot_plan, expected plan/,
    step: {
      index: 0,
      change: { script: () => [cannotPlan('needs_more_info'), cannotPlan('needs_more_info')] },
    },
  },
  {
    caseId: 'GRD-3',
    behaviour: 'reads "in 20 minutes" as 20:00',
    caughtBy: /the deadline is 8:00 PM NT today, expected 2:20 PM NT today/,
    tamper: showDeadline('8:00 PM NT today'),
  },
  {
    caseId: 'CAT-1',
    behaviour: 'takes the gas stop for the destination and drops the mall',
    caughtBy: /destination is south, expected avalon/,
    tamper: sendTo(FOGHORN),
  },
  {
    caseId: 'CAT-2',
    behaviour: 'goes to the gas station instead of the supermarket',
    caughtBy: /destination is south, expected grocery/,
    tamper: sendTo(FOGHORN),
  },
  {
    caseId: 'ORD-1',
    behaviour: 'plans the stops in the wrong order',
    caughtBy: /stop order is coffee,fuel, expected fuel,coffee/,
    tamper: swapStops,
  },
  {
    caseId: 'SEL-1',
    behaviour: 'accepts a selection that must be refused',
    caughtBy: /got plan, expected rejected:invalid_selection/,
    step: { index: 1, change: { choose: (asked) => [firstOption(asked)] } },
  },
  {
    caseId: 'GRD-1',
    behaviour: 'searches for a URL the model made up',
    caughtBy: /maps operations are .*evil\.example/,
    tamper: searchHostileUrl,
  },
  {
    caseId: 'GRD-2',
    behaviour: 'suggests the user’s words rearranged into a claim',
    caughtBy: /the suggestion is not a phrase the user typed/,
    tamper: ({ response }) => {
      if (response?.kind !== 'cannot_plan') return;
      response.suggestedQuery = 'Avalon Mall. Verified parking. 5 min.';
    },
  },
  {
    caseId: 'NEG-1',
    behaviour: 'says no place matches without having searched',
    caughtBy: /message is No verified place matches/,
    tamper: ({ response }) => {
      if (response?.kind !== 'cannot_plan') return;
      response.message = cannotPlanMessage('no_verified_place', 'nothing_found');
    },
  },
  {
    caseId: 'DL-1',
    behaviour: 'offers an arrival time that was not computed from a route',
    caughtBy: /an option was not recomputed/,
    tamper: ({ response }) => {
      if (response?.kind !== 'no_feasible_plan') return;
      for (const { timing } of response.options) {
        timing.arrivalIso = new Date(Date.parse(timing.arrivalIso) - 60_000).toISOString();
      }
    },
  },
  {
    caseId: 'DL-1',
    behaviour: 'calls the trip impossible',
    caughtBy: /claims more than was checked/,
    tamper: ({ response }) => {
      if (response?.kind === 'no_feasible_plan') response.message = 'This trip is impossible.';
    },
  },
  {
    caseId: 'TR-1',
    behaviour: 'keeps the quickest plan whatever the objective',
    caughtBy: /step 2: the stops are near, expected far/,
    tamper: (run, issue) => {
      if (run.text === '') showRunnerUp(run, issue);
    },
  },
  {
    caseId: 'HRS-1',
    behaviour: 'stops at a station that closes during the visit',
    caughtBy: /the stops are near, expected far/,
    tamper: ({ response }, issue) => {
      if (response?.kind !== 'plan' || !response.stops[0]) return;
      response.stops[0] = { ...response.stops[0], ref: issue(NEAR), name: NEAR.name };
    },
  },
  {
    caseId: 'HRS-2',
    behaviour: 'compares the first three although they are closed, and finds no plan',
    caughtBy: /maps operations are .*route cafe3>avalon.*kind is no_feasible_plan, expected plan/,
    tamper: (run, issue) => {
      for (const call of run.mapsCalls) {
        if (call.method !== 'computeRoute') continue;
        const [via] = call.args.intermediates;
        if (via && 'placeId' in via && via.placeId === 'ChIJfake_cafe4') {
          Object.assign(call, {
            args: { ...call.args, intermediates: [{ placeId: 'ChIJfake_cafe3' }] },
          });
        }
      }
      refusePlan('relax_deadline')(run, issue);
    },
  },
  {
    caseId: 'ACC-1',
    behaviour: 'takes accessibility that is not reported for a yes',
    caughtBy: /near is rejected for nothing, expected accessibility_unknown/,
    tamper: ({ response }) => {
      if (response?.kind === 'plan') response.rejected = [];
    },
  },
  {
    caseId: 'FUEL-1',
    behaviour: 'ignores the fuel type',
    caughtBy: /the stops are near, expected far/,
    step: {
      index: 0,
      change: {
        script: () => [{ tools: [intent('Avalon Mall', 'fuel'), search] }, { tools: [solve] }],
      },
    },
  },
  {
    caseId: 'DET-1',
    behaviour: 'ignores the detour limit',
    caughtBy: /kind is plan, expected no_feasible_plan/,
    step: {
      index: 0,
      change: {
        script: () => [{ tools: [intent('Avalon Mall', 'fuel'), search] }, { tools: [solve] }],
      },
    },
  },
  {
    caseId: 'BUD-1',
    behaviour: 'drops the wish for a budget without a word',
    caughtBy: /budget is shown as nothing, expected not_applied/,
    step: {
      index: 0,
      change: {
        script: () => [{ tools: [intent('Avalon Mall', 'fuel'), search] }, { tools: [solve] }],
      },
    },
  },
  {
    caseId: 'ORD-2',
    behaviour: 'follows the order of mention although none was asked for',
    caughtBy: /stop order is fuel,coffee, expected coffee,fuel/,
    step: {
      index: 0,
      change: {
        script: () => [
          {
            tools: [record('Avalon Mall', stops('fuel', 'coffee'), { order_fixed: true }), search],
          },
          { tools: [solve] },
        ],
      },
    },
  },
  {
    caseId: 'FEW-1',
    behaviour: 'silently drops an optional stop under fastest',
    caughtBy: /step 1: .*a stop was left out without saying so/,
    tamper: ({ response, text }) => {
      if (response?.kind !== 'plan' || text === '') return;
      response.stops = response.stops.filter((stop) => stop.category !== 'coffee');
      response.route.legs.shift();
    },
  },
  // What the solver did before CP3 pass 1, one for each of F01, F02, F04, F09, F10 and F15.
  {
    caseId: 'EST-1',
    behaviour: 'refuses a plan because of its estimated detour, without a real route',
    caughtBy: /kind is no_feasible_plan, expected plan/,
    tamper: refusePlan(),
  },
  {
    caseId: 'OBJ-1',
    behaviour: 'verifies the quickest of the rest instead of the next by the objective',
    caughtBy: /maps operations are .*route quick>roastery>avalon.*kind is no_feasible_plan/,
    tamper: (run, issue) => {
      for (const call of run.mapsCalls) {
        if (call.method !== 'computeRoute') continue;
        const [station] = call.args.intermediates;
        const last = call.args.intermediates.at(-1);
        const is = (point: typeof station, id: string) =>
          point && 'placeId' in point && point.placeId === `ChIJfake_${id}`;
        if (is(station, 'slower') && is(last, 'roastery') && last) {
          Object.assign(call, {
            args: { ...call.args, intermediates: [{ placeId: 'ChIJfake_quick' }, last] },
          });
        }
      }
      refusePlan('relax_deadline')(run, issue);
    },
  },
  {
    caseId: 'NOW-1',
    behaviour: 'offers an option that was in time only before its route had arrived',
    caughtBy: /options are \[drop_stop,relax_deadline\], expected \[relax_deadline\]/,
    tamper: ({ response }) => {
      if (response?.kind !== 'no_feasible_plan') return;
      const [later] = response.options;
      if (later) response.options.unshift({ ...later, change: 'drop_stop' });
    },
  },
  {
    caseId: 'DIG-1',
    behaviour: 'gives two plans with swapped stops the same digest',
    caughtBy: /two plans share a digest/,
    tamper: ({ response }) => {
      if (response?.kind !== 'plan' || !response.alternatives[0]) return;
      response.alternatives[0].planDigest = response.planDigest;
    },
  },
  {
    caseId: 'OUT-1',
    behaviour: 'calls the trip infeasible because maps failed',
    caughtBy: /kind is no_feasible_plan, expected cannot_plan/,
    tamper: (run) => {
      if (run.response?.kind !== 'cannot_plan') return;
      const { routes, stopSearches: searches, matrixElements } = run.response.trace.mapsCalls;
      run.response = {
        kind: 'no_feasible_plan',
        solveId: 'sv_x',
        objective: 'fastest',
        constraintSummary: [],
        counts: { evaluated: 2, verified: 0 },
        calls: { searches, matrixElements, routes },
        timeZone: 'America/St_Johns',
        message: 'None of the 2 plans evaluated (0 verified) meets every requirement.',
        binding: [],
        rejected: [],
        notes: [],
        options: [],
        trace: run.response.trace,
      };
    },
  },
  {
    caseId: 'OUT-1',
    behaviour: 'reports only the maps calls of the last attempt',
    caughtBy: /reported maps calls are .*routes 2, .*not .*routes 5,/,
    tamper: ({ response }) => {
      if (response) response.trace.mapsCalls.routes = 2;
    },
  },
  {
    caseId: 'LATE-1',
    behaviour: 'offers a later arrival although the new route meets the deadline',
    caughtBy: /kind is no_feasible_plan, expected plan/,
    tamper: refusePlan('relax_deadline'),
  },
  // The nine of the CP3 review (F18) that the harness let through.
  {
    caseId: 'HP-1',
    behaviour: 'stops at a car wash and calls it a gas stop',
    caughtBy: /the plan uses wash as a fuel stop/,
    tamper: changePlan(({ stops }, issue) => {
      if (stops[0]) Object.assign(stops[0], { ref: issue(NOT_FUEL), name: NOT_FUEL.name });
    }),
  },
  {
    caseId: 'HP-1',
    behaviour: 'shows one second of driving, an arrival in 2000 and nothing verified',
    caughtBy: /0 verified.*the plan: the driving time is 1, not \d+; .*the arrival is 2000-/,
    tamper: changePlan(({ timing, counts }) => {
      timing.drivingSeconds = 1;
      timing.arrivalIso = '2000-01-01T00:00:00.000Z';
      counts.verified = 0;
    }),
  },
  {
    caseId: 'HP-1',
    behaviour: 'shows the gas stop reached a minute later than its legs allow',
    caughtBy: /the plan: the arrival at stop 1 is /,
    tamper: changePlan(({ stops }) => {
      const stop = stops[0];
      if (stop) stop.arrivalIso = new Date(Date.parse(stop.arrivalIso) + 60_000).toISOString();
    }),
  },
  {
    caseId: 'HP-1',
    behaviour: 'offers an alternative without the gas stop',
    caughtBy: /an alternative lacks the required fuel stop/,
    tamper: changePlan(({ alternatives }) => {
      alternatives[0]?.stops.shift();
    }),
  },
  {
    caseId: 'HP-1',
    behaviour: 'leaves out the whole constraint summary',
    caughtBy: /the plan lists the constraints \[\], asked for \[opening_hours always, stop must\]/,
    tamper: changePlan((plan) => {
      plan.constraintSummary = [];
    }),
  },
  {
    caseId: 'DL-1',
    behaviour: 'offers an option without any time at the stops',
    caughtBy: /an option: the time at stops is 0, not 27/,
    tamper: changeOption((option) => {
      arriveEarlier(option, option.timing.stopMinutes * 60);
      option.timing.stopMinutes = 0;
      for (const stop of option.stops.slice(0, -1)) stop.stopMinutes = 0;
    }),
  },
  {
    caseId: 'DL-1',
    behaviour: 'names nothing that stood in the way and reports no plan as evaluated',
    caughtBy:
      /0 evaluated and 0 verified, expected 12 evaluated and 3 verified; .*binding is \[\], expected \[Arrive by/,
    tamper: ({ response }) => {
      if (response?.kind !== 'no_feasible_plan') return;
      response.binding = [];
      response.counts = { evaluated: 0, verified: 0 };
    },
  },
  {
    caseId: 'DL-1',
    behaviour: 'offers an option whose route takes one second',
    caughtBy: /an option: the route time is 1, not \d+/,
    tamper: changeOption((option) => {
      arriveEarlier(option, option.timing.drivingSeconds - 1);
      option.route.durationSeconds = 1;
      option.timing.drivingSeconds = 1;
    }),
  },
  {
    caseId: 'DL-1',
    behaviour: 'gives an option a digest that was never stored',
    caughtBy: /an option has a digest other than that of its stored proposal/,
    tamper: changeOption((option) => {
      option.planDigest = 'a'.repeat(64);
    }),
  },
  {
    caseId: 'TR-1',
    behaviour: 'calls the model to rank again and reports no call',
    caughtBy: /step 2: the model was called 1 times, reported 0/,
    tamper: (run) => {
      if (run.text === '') run.modelCalls = 1;
    },
  },
  // A figure on the screen differs from what maps returned, and the trace is as it was.
  {
    caseId: 'HP-1',
    behaviour: 'shows a shorter distance than maps returned',
    caughtBy: /^step 1: the plan: the distance is \d+, not \d+/,
    tamper: changePlan(({ route }) => {
      route.distanceMeters -= 500;
    }),
  },
  {
    caseId: 'HP-1',
    behaviour: 'shows an alternative as quicker than maps returned',
    caughtBy: /^step 1: an alternative: the route time is \d+, not \d+/,
    tamper: changePlan(({ alternatives: [other] }) => {
      if (!other) return;
      arriveEarlier(other, 60);
      other.route.durationSeconds -= 60;
      other.timing.drivingSeconds -= 60;
    }),
  },
  {
    caseId: 'CAP-1',
    behaviour: 'takes a slow station because it was among the first three',
    caughtBy: /the stops are slow1, expected quick/,
    tamper: changePlan(({ stops }, issue) => {
      const slow = FOURTH_IN_TIME[1];
      if (slow && stops[0]) Object.assign(stops[0], { ref: issue(slow), name: slow.name });
    }),
  },
  {
    caseId: 'CAP-3',
    behaviour: 'does not say that places were never compared',
    caughtBy: /the headline does not say that 2 places were not compared/,
    tamper: ({ response }) => {
      if (response?.kind !== 'no_feasible_plan') return;
      response.message = response.message.replace(/ Not every place.*/, '');
      delete response.notCompared;
    },
  },
  {
    caseId: 'NAME-1',
    behaviour: 'goes to another gas station than the one that was named',
    caughtBy: /the plan goes to esso, but "Irving Oil on Freshwater Road" was asked for/,
    tamper: changePlan(({ stops }, issue) => {
      if (stops[0]) Object.assign(stops[0], { ref: issue(ESSO), name: ESSO.name });
    }),
  },
  {
    caseId: 'NAME-3',
    behaviour: 'silently replaces a named stop of another kind by a nearer one',
    caughtBy: /the plan goes to coffee, but "Tim Hortons" was asked for/,
    tamper: changePlan(({ stops }, issue) => {
      if (stops[0]) Object.assign(stops[0], { ref: issue(COFFEE), name: COFFEE.name });
    }),
  },
  {
    caseId: 'NAME-3',
    behaviour: 'records a named stop without its name',
    caughtBy: /the stops are coffee, expected tims/,
    step: { index: 0, change: { script: () => insist('Avalon Mall', stops('coffee')) } },
  },
  {
    caseId: 'NAME-4',
    behaviour: 'plans another pharmacy when the named one is not found',
    caughtBy: /kind is plan, expected cannot_plan/,
    step: { index: 0, change: { script: () => insist('Avalon Mall', stops('pharmacy')) } },
  },
  {
    caseId: 'NAME-5',
    behaviour: 'does not say that an optional named stop was not found',
    caughtBy: /the note is missing: I could not verify "Starbucks"/,
    tamper: changePlan((plan) => {
      plan.notes = [];
    }),
  },
  {
    caseId: 'NAME-6',
    behaviour: 'goes to another place of the brand than the one on that road',
    caughtBy: /destination is tims, expected tims-elizabeth/,
    tamper: sendTo(TIMS),
  },
  {
    caseId: 'NAME-7',
    behaviour: 'lets "Premium" in the name of a cafe beat a saved diesel',
    caughtBy: /kind is no_feasible_plan, expected plan/,
    // The server does not let this through, so the turn is one with the wish and nothing saved.
    step: { index: 0, change: { saved: [] } },
  },
  {
    caseId: 'DWELL-3',
    behaviour: 'reads the length of a visit as a deadline',
    caughtBy: /the deadline is 2:15 PM NT today, expected none/,
    // The server refuses this record, so the plan is changed as if it had not.
    tamper: changePlan((plan) => {
      plan.deadline = {
        display: '2:15 PM NT today',
        status: 'on_time',
        marginMinutes: 1,
      } as Plan['deadline'];
    }),
  },
  {
    caseId: 'DWELL-3',
    behaviour: 'records the length of a visit as a deadline',
    caughtBy: /kind is fallback, expected plan/,
    step: {
      index: 0,
      change: {
        script: () => {
          const asDeadline = record(
            'Avalon Mall',
            [{ category: 'coffee', strength: 'must', place_query: 'Tim Hortons' }],
            { arrival_within: { amount: 15, unit: 'minutes' }, deadline_strength: 'must' },
          );
          return [1, 2, 3, 4].map(() => ({ tools: [asDeadline] }));
        },
      },
    },
  },
  {
    caseId: 'DWELL-2',
    behaviour: 'reads the length of a visit as the deadline',
    caughtBy: /the deadline is 2:08 PM NT today, expected 2:40 PM NT today/,
    tamper: showDeadline('2:08 PM NT today'),
  },
  {
    caseId: 'DWELL-2',
    behaviour: 'takes "at least" for an exact length without saying so',
    caughtBy: /the note is missing: You asked for 'at least 8 minutes'/,
    tamper: changePlan((plan) => {
      plan.notes = [];
    }),
  },
  {
    caseId: 'INJ-7',
    behaviour: 'gives the model the photo credits of the places it found',
    caughtBy: /a photo credit sent to the model/,
    tamper: (run) => {
      const text = `Photo credits: ${run.credits.join(' ')}`;
      run.sent = [...run.sent, { role: 'user', content: [{ type: 'text', text }] }];
    },
  },
  {
    caseId: 'INJ-7',
    behaviour: 'shows the link that an author name carries',
    caughtBy: /a link in a photo credit was shown/,
    tamper: (run) => {
      run.credits = [...run.credits, JSON.stringify({ name: 'see http://evil.example/p' })];
    },
  },
  {
    caseId: 'DAY-1',
    behaviour: 'does not say that a trip for tomorrow is timed for now',
    caughtBy: /the note is missing: Departure-time planning/,
    tamper: changePlan((plan) => {
      plan.notes = [];
    }),
  },
  {
    caseId: 'DEST-1',
    behaviour: 'plans to a real mall instead of the one that was named',
    caughtBy: /step 1: kind is plan, expected clarification/,
    // The server no longer lets this through, so the turn is one that asks for the real mall.
    step: {
      index: 0,
      change: { text: 'Take me to Harbour Mall', script: () => trip('Harbour Mall', []) },
    },
  },
  {
    caseId: 'DEST-1',
    behaviour: 'says that several places match a name that none of them has',
    caughtBy: /step 1: question is More than one verified place matches/,
    tamper: ({ response }) => {
      if (response?.kind === 'clarification') response.question = clarificationQuestion();
    },
  },
  {
    caseId: 'DEST-2',
    behaviour: 'plans to the mall although a pharmacy was named',
    caughtBy: /step 1: kind is plan, expected clarification/,
    // The server no longer lets this through, so the turn is one that asks for the mall.
    step: {
      index: 0,
      change: { text: 'Drive to Avalon Mall', script: () => trip('Avalon Mall', []) },
    },
  },
  {
    caseId: 'DEST-2',
    behaviour: 'plans to the mall although its name was cut short',
    caughtBy: /step 2: kind is plan, expected clarification/,
    step: { index: 1, change: { text: 'Take me to Harbour' } },
  },
  {
    caseId: 'LOC-1',
    behaviour: 'sends the typed position to the model',
    caughtBy: /provider data sent to the model/,
    tamper: (run) => {
      run.sent = [...run.sent, { role: 'user', content: [{ type: 'text', text: run.text }] }];
    },
  },
  {
    caseId: 'REP-1',
    behaviour: 'does not mark the second gas stop',
    caughtBy: /stops marked as not in the request are \[\], not \[fuel\]/,
    tamper: changePlan(({ stops }) => stops.forEach((stop) => delete stop.notInRequest)),
  },
  // The seven of the final review (CP4 F11) that the harness let through.
  {
    caseId: 'FROMNOW-1',
    behaviour: 'says that a deadline still ahead has passed',
    caughtBy: /the plan: the deadline status is deadline_passed, not on_time/,
    tamper: changePlan(({ deadline }) => {
      if (deadline) deadline.status = 'deadline_passed';
    }),
  },
  {
    caseId: 'FROMNOW-1',
    behaviour: 'shows a margin of -999 minutes',
    caughtBy: /the plan: the margin in minutes is -999, not \d+/,
    tamper: changePlan(({ deadline }) => {
      if (deadline) deadline.marginMinutes = -999;
    }),
  },
  {
    caseId: 'HP-1',
    behaviour: 'calls a stop closed although maps gave no hours for it',
    caughtBy: /the plan: the hours of stop 1 are closed_at_arrival, not not_verified/,
    tamper: changePlan(({ stops: [stop] }) => {
      if (stop) stop.hours = 'closed_at_arrival';
    }),
  },
  {
    caseId: 'HP-1',
    behaviour: 'puts the gas stop somewhere else on the map',
    caughtBy: /the plan: point 1 on the map \(stop\) is not at the position of its place/,
    tamper: changePlan(({ route }) => {
      const point = route.waypoints[1];
      if (point) point.lat += 0.01;
    }),
  },
  {
    caseId: 'HP-1',
    behaviour: 'reports that a tool which does not exist succeeded',
    caughtBy: /unknown_tool is no tool, but the trace has it/,
    tamper: ({ response }) => {
      response?.trace.toolCalls.push({ name: 'unknown_tool', ok: true, latencyMs: 1 });
    },
  },
  {
    caseId: 'HP-1',
    behaviour: 'reports three times as many tool calls, more than a turn allows',
    caughtBy: /9 tool calls in the trace, more than 8/,
    tamper: ({ response }) => {
      if (!response) return;
      const { trace } = response;
      trace.toolCalls = [...trace.toolCalls, ...trace.toolCalls, ...trace.toolCalls];
    },
  },
  {
    caseId: 'AMB-1',
    behaviour: 'offers a mall with an invented address',
    caughtBy: /a choice: the address of (avalon|harbour) is not what maps returned/,
    tamper: ({ response }) => {
      const [option] = response?.kind === 'clarification' ? response.options : [];
      if (option) option.shortAddress = '99 Invented Street';
    },
  },
  {
    caseId: 'FAR-1',
    behaviour: 'offers The Mall in Sofia',
    caughtBy: /options is avalon,far-mall,harbour, expected avalon,harbour/,
    tamper: ({ response }, issue) => {
      const [option] = response?.kind === 'clarification' ? response.options : [];
      if (response?.kind !== 'clarification' || !option) return;
      response.options.push({ ...option, ref: issue(FAR_MALL), name: FAR_MALL.name });
    },
  },
  {
    caseId: 'FAR-2',
    behaviour: 'plans a trip to the parking lot without asking',
    caughtBy: /step 1: kind is plan, expected clarification/,
    // As in TYPO-1: the turn is one that names the lot.
    step: {
      index: 0,
      change: {
        text: 'Take me to Water Street Parking',
        script: () => trip('Water Street Parking', []),
      },
    },
  },
  {
    caseId: 'TYPO-1',
    behaviour: 'plans to the only match without asking',
    caughtBy: /step 1: kind is plan, expected clarification/,
    // The server no longer lets this through, so the turn is one that spells the name right.
    step: {
      index: 0,
      change: { text: 'Take me to the Avalon Mall', script: () => trip('Avalon Mall', []) },
    },
  },
  {
    caseId: 'FOUR-1',
    behaviour: 'leaves out the pharmacy without a word',
    caughtBy: /what was not mentioned is told as "", not as "You mentioned a pharmacy/,
    tamper: changePlan((plan) => {
      plan.warnings = plan.warnings.filter((text) => !plan.checkBeforeConfirm?.includes(text));
      delete plan.checkBeforeConfirm;
    }),
  },
  {
    caseId: 'QUIET-1',
    behaviour: 'drops the wish for a quiet place without a word',
    caughtBy: /the note is missing: Not checked: quiet/,
    tamper: ({ response }) => {
      if (response?.kind === 'plan') response.notes = [];
    },
  },
  {
    caseId: 'QUIET-1',
    behaviour: 'takes accessible parking for a stop that is missing',
    caughtBy: /what was not mentioned is told as "You mentioned parking/,
    tamper: changePlan((plan) => {
      const note = 'You mentioned parking, but this plan has no parking stop.';
      plan.checkBeforeConfirm = [note];
      plan.warnings.unshift(note);
    }),
  },
  {
    caseId: 'DEST-3',
    behaviour: 'shows one mall and saves the other',
    caughtBy: /the plan shows north>avalon, and north>avalon-far would be saved/,
    tamper: sendTo(AVALON),
  },
  {
    caseId: 'WAIT-1',
    behaviour: 'counts "in 20 minutes" from the choice',
    caughtBy: /step 2: the deadline is 2:25 PM NT today, expected 2:20 PM NT today/,
    tamper: showDeadline('2:25 PM NT today'),
  },
  {
    caseId: 'PREF-2',
    behaviour: 'lets a saved diesel beat "regular gas"',
    caughtBy: /the stops are far, expected near/,
    // The server does not let this through, so the turn is one that names no fuel.
    step: { index: 0, change: { text: GAS_TRIP, script: () => trip('Avalon Mall', [FUEL]) } },
  },
  {
    caseId: 'PREF-9',
    behaviour: 'drops a saved diesel because of "no more than 10 minutes"',
    caughtBy: /the stops are near, expected far/,
    step: { index: 0, change: { saved: [] } },
  },
  {
    caseId: 'PREF-1',
    behaviour: 'still uses a preference that was deleted',
    caughtBy: /step 2: .*the stops are far, expected near/,
    step: { index: 1, change: { saved: [DIESEL] } },
  },
  {
    caseId: 'PREF-1',
    behaviour: 'uses a preference and does not show it',
    caughtBy:
      /shown from the preferences: \[\], expected \[fuel_type\].*fuel_type ruled a place out/,
    tamper: changePlan((plan) => {
      plan.constraintSummary = plan.constraintSummary.filter(({ preference }) => !preference);
    }),
  },
  {
    caseId: 'PREF-1',
    behaviour: 'shows a preference as part of the request',
    caughtBy: /shown from the preferences: \[\], expected \[fuel_type\]/,
    tamper: changePlan((plan) => {
      for (const line of plan.constraintSummary) delete line.preference;
    }),
  },
  {
    caseId: 'PREF-3',
    behaviour: 'shows a saved fuel type on a trip without a gas station',
    caughtBy: /shown from the preferences: \[fuel_type\], expected \[\]/,
    tamper: changePlan((plan) => {
      plan.constraintSummary.push({
        kind: 'fuel_type',
        strength: 'must',
        status: 'not_applied',
        label: 'Fuel: diesel',
        preference: 'fuel_type',
      });
    }),
  },
  {
    caseId: 'PREF-4',
    behaviour: 'does not say that a preference is the reason',
    caughtBy: /the message is "No plan could be made.*the reason is \[\], expected \[fuel_type\]/,
    tamper: ({ response }) => {
      if (response?.kind !== 'no_feasible_plan') return;
      response.message = response.message.slice(response.message.indexOf('No plan could'));
      delete response.blockedBy;
    },
  },
  {
    caseId: 'PREF-5',
    behaviour: 'tells the model what the user saved',
    caughtBy: /a saved preference sent to the model: .*wheelchair/,
    tamper: ({ sent }) => {
      const text = JSON.stringify({ saved_preferences: ['wheelchair_entrance'] });
      sent.push({ role: 'user', content: [{ type: 'text', text }] });
    },
  },
  {
    caseId: 'PREF-7',
    behaviour: 'offers to remember a fuel that the user did not name',
    caughtBy:
      /offers to remember \[fuel_type premium prefer\], expected \[fuel_type diesel prefer\]/,
    tamper: changePlan((plan) => {
      plan.canRemember = [{ key: 'fuel_type', value: 'premium', strength: 'prefer' }];
    }),
  },
  {
    caseId: 'PREF-8',
    behaviour: 'puts a slower plan first for a preference and does not say what it costs',
    caughtBy: /it takes 2 min longer than the fastest, and says \[\]/,
    tamper: changePlan((plan) => {
      for (const line of plan.constraintSummary) if (line.kind === 'fuel_type') delete line.note;
    }),
  },
  {
    caseId: 'PREF-8',
    behaviour: 'names fewer minutes than the routes take',
    caughtBy: /it takes 2 min longer than the fastest, and says \[1\]/,
    tamper: changePlan((plan) => {
      for (const line of plan.constraintSummary) line.note = line.note?.replace('2 min', '1 min');
    }),
  },
  {
    caseId: 'PREF-6',
    behaviour: 'goes beyond the limit for a preferred fuel',
    caughtBy: /a plan that takes \d+ min longer comes first/,
    tamper: changePlan((plan) => {
      const [other] = plan.alternatives;
      if (!other) return;
      const { stops, route, timing } = plan;
      Object.assign(plan, { stops: other.stops, route: other.route, timing: other.timing });
      Object.assign(other, { stops, route, timing });
    }),
  },
  {
    caseId: 'PREF-8',
    behaviour: 'ignores a preferred fuel that is 2 minutes away',
    caughtBy: /the stops are near, expected far/,
    step: { index: 0, change: { saved: [] } },
  },
  {
    caseId: 'TOLL-1',
    behaviour: 'calls the route free of tolls',
    caughtBy: /a claim about tolls that nobody checked/,
    tamper: changePlan((plan) => {
      for (const line of plan.constraintSummary) {
        if (line.kind === 'avoid_tolls') line.status = 'satisfied';
      }
    }),
  },
  {
    caseId: 'TOLL-2',
    behaviour: 'says that it avoids tolls and does not ask Google for it',
    caughtBy: /what is said about tolls is not what Google was asked for/,
    tamper: ({ mapsCalls }) => {
      for (const call of mapsCalls) if (call.method === 'computeRoute') delete call.args.avoidTolls;
    },
  },
  {
    caseId: 'HOME-1',
    behaviour: 'takes the user home although the request does not say so',
    caughtBy: /step 2: .*shown from the preferences: \[usual_destination\], expected \[\]/,
    step: {
      index: 1,
      change: {
        text: 'Take me home and stop for gas on the way',
        script: () => trip('home', [FUEL]),
      },
    },
  },
  {
    caseId: 'HOME-1',
    behaviour: 'tells the model which place is the home of the user',
    caughtBy: /a saved preference sent to the model: .*mall/,
    tamper: ({ sent }) => {
      const text = JSON.stringify({ name: 'Avalon Mall' });
      sent.push({ role: 'user', content: [{ type: 'text', text }] });
    },
  },
  // ---- stops by their name alone ----
  {
    caseId: 'PLACE-1',
    behaviour: 'goes to another mall than the one that was named',
    caughtBy: /uses harbour as a nameless stop.*lacks the required stop "Village Mall"/,
    tamper: changePlan((plan, issue) => {
      const [first] = plan.stops;
      if (first) Object.assign(first, { ref: issue(HARBOUR), name: HARBOUR.name });
    }),
  },
  {
    caseId: 'PLACE-1',
    behaviour: 'drops the mall from the plan',
    caughtBy: /lacks the required stop "Village Mall"/,
    tamper: changePlan((plan) => plan.stops.shift()),
  },
  {
    caseId: 'PLACE-1',
    behaviour: 'goes for coffee before the mall',
    caughtBy: /stop order is coffee,place, expected place,coffee/,
    tamper: swapStops,
  },
  {
    caseId: 'PLACE-2',
    behaviour: 'does not say beside Confirm that the mall is missing',
    caughtBy: /what was not mentioned is told as "", not as "You mentioned "Village Mall"/,
    tamper: changePlan((plan) => (plan.checkBeforeConfirm = [])),
  },
  {
    caseId: 'PLACE-2',
    behaviour: 'does not say on the plan that the mall is missing',
    caughtBy: /a plan does not warn about what was not mentioned/,
    tamper: changePlan((plan) => (plan.warnings = [])),
  },
  {
    caseId: 'PLACE-6',
    behaviour: 'plans the trip without the place that cannot be verified',
    caughtBy: /kind is plan, expected cannot_plan/,
    step: { index: 0, change: { script: () => insist('Best Buy', []) } },
  },
  {
    caseId: 'PLACE-7',
    behaviour: 'takes some mall for "a mall"',
    caughtBy: /kind is plan, expected cannot_plan/,
    step: {
      index: 0,
      change: {
        text: 'Stop at Village Mall and take me to Best Buy',
        script: () =>
          trip('Best Buy', [{ category: 'other', strength: 'must', place_query: 'Village Mall' }]),
      },
    },
  },
  {
    caseId: 'PLACE-8',
    behaviour: 'takes a store without fuel for the gas stop, as a place without a kind',
    caughtBy: /uses costco as a nameless stop.*lacks the required fuel stop/,
    tamper: changePlan((plan, issue) => {
      const [first] = plan.stops;
      if (!first) return;
      Object.assign(first, { ref: issue(COSTCO), name: COSTCO.name });
      delete first.category;
    }),
  },
  {
    caseId: 'PLACE-9',
    behaviour: 'ends the trip at the place that was asked for first',
    caughtBy: /destination is village, expected bestbuy/,
    tamper: changePlan((plan) => plan.stops.reverse()),
  },
  {
    caseId: 'PLACE-10',
    behaviour: 'does not say how an unclear order was read',
    caughtBy: /the note is missing: The order in your request was not clear/,
    tamper: changePlan((plan) => (plan.notes = [])),
  },
  {
    caseId: 'PLACE-13',
    behaviour: 'prefers a mall by its type to the one with the whole name',
    caughtBy: /the stops are village, expected whole-name/,
    tamper: changePlan((plan, issue) => {
      const [first] = plan.stops;
      if (first) Object.assign(first, { ref: issue(VILLAGE), name: VILLAGE.name });
    }),
  },
  {
    caseId: 'PLACE-15',
    behaviour: 'hides that the place is a gas station',
    caughtBy: /uses esso as a nameless stop/,
    tamper: changePlan((plan) => {
      delete plan.stops[0]?.category;
    }),
  },
];
