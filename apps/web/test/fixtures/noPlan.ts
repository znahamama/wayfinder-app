// Answers without a plan, one for each cause, in the words of the server's templates
// (solveAnswer.ts). For the tests and for the pictures. Nothing here is a real place.
import type {
  Category,
  ConstraintSummary,
  PlanOption,
  PlanStop,
  RejectedCandidate,
} from '@wayfinder/shared';
import type { NoPlanAnswer } from '../../src/planning/types';
import { noFeasiblePlan } from './increment2';

const base = noFeasiblePlan();
const [given] = base.options;
if (!given) throw new Error('the fixture has an option');
const DEPART = Date.parse(given.timing.departIso);
const after = (minutes: number) => new Date(DEPART + minutes * 60_000).toISOString();

const NOT_JUDGED = { status: 'not_applied', note: 'No plan was chosen.' } as const;
export const stopLine = (
  label: string,
  more: Partial<ConstraintSummary> = {},
): ConstraintSummary => ({ kind: 'stop', strength: 'must', label, ...NOT_JUDGED, ...more });
const COFFEE = stopLine('Coffee stop');
const GAS = stopLine('Gas station stop');
const HOURS: ConstraintSummary = {
  kind: 'opening_hours',
  strength: 'always',
  label: 'Stops open for the whole visit',
  ...NOT_JUDGED,
};
const failed = (
  kind: ConstraintSummary['kind'],
  label: string,
  note = 'Not met by any plan evaluated.',
): ConstraintSummary => ({ kind, strength: 'must', status: 'not_satisfied', label, note });
export const DEADLINE = 'Arrive by 3:40 PM NT today';
const LATE = failed('deadline', DEADLINE);

const stop = (category: Category, minutes: number): PlanStop => ({
  ref: `pl_${category}`,
  name: `A place for ${category}`,
  arrivalIso: after(minutes),
  leaveIso: after(minutes + 5),
  stopMinutes: 5,
  stopTimeSource: 'estimate',
  category,
  hours: 'open_for_visit',
});
/** Arrives so many minutes after the start, which is at 3:30 PM. */
export function option(
  change: PlanOption['change'],
  minutes: number,
  stops: readonly Category[],
  more: Partial<PlanOption> = {},
): PlanOption {
  const last = given?.stops.at(-1);
  if (!given || !last) throw new Error('the fixture has a destination');
  return {
    ...given,
    proposalId: `5d0c7c1e-6a52-4b8f-9f0e-${String(minutes).padStart(12, '0')}`,
    stops: [
      ...stops.map((one, i) => stop(one, 2 + i * 2)),
      { ...last, arrivalIso: after(minutes) },
    ],
    timing: { ...given.timing, arrivalIso: after(minutes), stopMinutes: 5 * stops.length },
    constraintSummary: [],
    warnings: [],
    change,
    summary: `The server's own sentence on the option of ${minutes} minutes.`,
    ...more,
  };
}

let refs = 0;
const turnedDown = (
  category: Category,
  reasons: RejectedCandidate['reasons'],
  label = 'the kind of stop',
): RejectedCandidate => ({
  name: `Turned down ${++refs}`,
  category,
  reasons,
  explanation: 'The reason in words.',
  label,
});

const without = (more: Partial<NoPlanAnswer>): NoPlanAnswer => ({
  ...base,
  counts: { evaluated: 3, verified: 3 },
  message: 'None of the 3 plans evaluated (3 verified) meets every requirement.',
  options: [],
  ...more,
});
const NO_PLACE = 'No plan could be made, because a required stop has no usable place.';
const ANOTHER_PLACE = 'Try another place, or leave out a requirement.';
const missing = (what: string, more: Partial<NoPlanAnswer>): NoPlanAnswer =>
  without({
    counts: { evaluated: 0, verified: 0 },
    message: NO_PLACE,
    binding: [what],
    hint: ANOTHER_PLACE,
    ...more,
  });

export interface NoPlanCase {
  answer: NoPlanAnswer;
  headline: string;
  sentence: string | null;
  lines?: string[];
  options?: string[];
  change?: string;
}

const EVERY = 'Try another stop, or leave this requirement out.';
const LEFT_OUT = {
  strength: 'prefer',
  status: 'not_satisfied',
  note: 'Optional, left out.',
} as const;

export const NO_PLAN_CASES: Record<string, NoPlanCase> = {
  'a deadline, and arriving later works': {
    answer: without({
      message:
        'None of the 3 plans evaluated (3 verified) meets every requirement. Not every place was checked in full: 17 more were not compared, because three others came first, with places not open for the visit put last.',
      notCompared: [
        'Coffee: and 17 more not compared, because three others came first, with places not open for the visit put last.',
      ],
      binding: [DEADLINE],
      constraintSummary: [COFFEE, LATE, HOURS],
      options: [option('relax_deadline', 22, ['coffee'])],
    }),
    headline: 'We found no way to arrive by 3:40 PM',
    sentence: 'With the coffee stop, the earliest we found is 3:52 PM.',
    options: ['Arrive at 3:52 PM'],
  },
  'a deadline, and leaving out a stop works too': {
    answer: without({
      binding: [DEADLINE],
      constraintSummary: [{ ...COFFEE, strength: 'prefer' }, LATE, HOURS],
      options: [
        option('drop_stop', 8, [], { constraintSummary: [{ ...COFFEE, ...LEFT_OUT }] }),
        option('relax_deadline', 22, ['coffee']),
      ],
    }),
    headline: "You can't make it by 3:40 PM with the coffee stop",
    sentence: 'With it, the earliest we found is 3:52 PM.',
    options: ['Skip the coffee stop, arrive at 3:38 PM', 'Arrive at 3:52 PM'],
  },
  'a deadline, with plans that were only estimated': {
    answer: without({
      counts: { evaluated: 9, verified: 4 },
      binding: [DEADLINE],
      constraintSummary: [GAS, COFFEE, LATE],
      options: [option('relax_deadline', 31, ['fuel', 'coffee'])],
    }),
    headline: 'We found no way to arrive by 3:40 PM',
    sentence: 'With both stops, the earliest we found is 4:01 PM.',
    options: ['Arrive at 4:01 PM'],
  },
  'a deadline without any option': {
    answer: without({
      binding: [DEADLINE],
      constraintSummary: [COFFEE, LATE],
      hint: 'No changed version of this trip could be verified either. Try a later time or other stops.',
    }),
    headline: "You can't make it by 3:40 PM",
    sentence: 'Every plan arrives later.',
    change: 'Try a later time or fewer stops.',
  },
  'no time was left for options': {
    answer: without({
      binding: [DEADLINE],
      constraintSummary: [COFFEE, LATE],
      hint: 'There was no time left to compute other options. Ask again to try once more.',
    }),
    headline: "You can't make it by 3:40 PM",
    sentence: 'Every plan arrives later.',
    change: 'There was no time left to compute other options. Ask again to try once more.',
  },
  'every place of a kind closed': {
    answer: without({
      binding: ['Stops open for the whole visit'],
      message:
        'None of the 3 plans evaluated (3 verified) meets every requirement. Pharmacy: all 3 places found on the way are closed when you would arrive. The nearest one opens on Mon, Dec 28 at 8:00 AM NT.',
      constraintSummary: [
        stopLine('Pharmacy stop'),
        failed('opening_hours', 'Stops open for the whole visit'),
      ],
      rejected: [1, 2, 3].map(() => turnedDown('pharmacy', ['closed_at_arrival'])),
    }),
    headline: 'We found no pharmacy open when you arrive',
    sentence: 'The nearest one opens on Mon, Dec 28 at 8:00 AM NT.',
    change: 'Try another time or another stop.',
  },
  'closing before the visit would end': {
    answer: without({
      binding: ['Stops open for the whole visit'],
      message:
        'The only plan evaluated (1 verified) does not meet every requirement. "The Bagel Cafe": the only place found on the way closes before your visit would end. It opens on Mon, Dec 28 at 7:00 AM NT.',
      constraintSummary: [COFFEE, failed('opening_hours', 'Stops open for the whole visit')],
      rejected: [turnedDown('coffee', ['closes_during_visit'], '"The Bagel Cafe"')],
    }),
    headline: 'We did not find "The Bagel Cafe" open for your whole visit',
    sentence: 'The only one we found opens on Mon, Dec 28 at 7:00 AM NT.',
    change: 'Try another time or another stop.',
  },
  'no place found': {
    answer: missing('Pharmacy: no verified place was found on the way', {
      constraintSummary: [
        stopLine('Pharmacy stop', {
          status: 'not_satisfied',
          note: 'no verified place was found on the way.',
        }),
      ],
    }),
    headline: 'We found no pharmacy on the way',
    sentence: null,
    change: 'Try another kind of stop, or leave it out.',
  },
  'a requirement that no place meets': {
    answer: missing('Gas station: none of the 3 places found on the way meets your requirements', {
      constraintSummary: [GAS, { ...failed('fuel_type', 'Fuel: diesel'), ...NOT_JUDGED }],
      rejected: [1, 2, 3].map(() => turnedDown('fuel', ['fuel_type_not_listed'])),
    }),
    headline: 'We found no gas station with diesel',
    sentence: null,
    change: EVERY,
  },
  'a requirement that Google does not report': {
    answer: missing(
      'Pharmacy: none of the 2 places found on the way reports everything that you require',
      {
        constraintSummary: [
          stopLine('Pharmacy stop'),
          {
            ...failed('accessibility', 'Wheelchair-accessible parking'),
            status: 'unknown',
            note: 'It leaves no place to choose.',
          },
        ],
        rejected: [1, 2].map(() => turnedDown('pharmacy', ['accessibility_unknown'])),
      },
    ),
    headline: 'We could not confirm wheelchair-accessible parking at any pharmacy',
    sentence: 'Google does not say whether the places we found have it.',
    change: EVERY,
  },
  'a requirement that some do not meet and others do not report': {
    answer: missing(
      'Pharmacy: of the 3 places found on the way, 1 does not meet your requirements, and 2 do not report everything that you require',
      {
        constraintSummary: [
          stopLine('Pharmacy stop'),
          failed('accessibility', 'Wheelchair-accessible parking'),
        ],
        rejected: [
          turnedDown('pharmacy', ['accessibility_not_available']),
          turnedDown('pharmacy', ['accessibility_unknown']),
          turnedDown('pharmacy', ['accessibility_unknown']),
        ],
      },
    ),
    headline: 'We could not confirm wheelchair-accessible parking at any pharmacy',
    sentence: 'Some places do not have it. For the others, Google does not say.',
    change: EVERY,
  },
  'a detour limit': {
    answer: without({
      binding: ['At most 5 minutes of extra driving'],
      constraintSummary: [COFFEE, failed('max_detour', 'At most 5 minutes of extra driving')],
    }),
    headline: 'The stop is too far out of the way',
    sentence: 'Every plan we checked adds more than 5 minutes of driving.',
    change: 'Allow more extra driving, or try another stop.',
  },
  'not enough different places': {
    answer: missing('Coffee, Coffee, Coffee: 3 stops need different places, and only 1 was found', {
      message:
        'No plan could be made, because there are not enough different places for the stops you asked for.',
      constraintSummary: [COFFEE, COFFEE, COFFEE],
    }),
    headline: 'We found too few different places',
    sentence: 'You asked for 3 stops, and we found only 1 place for them.',
    change: 'Try fewer stops, or another kind of stop.',
  },
  'a destination without what is needed': {
    answer: without({
      binding: ['Wheelchair-accessible entrance (the destination reports that it has none)'],
      constraintSummary: [failed('accessibility', 'Wheelchair-accessible entrance')],
    }),
    headline: 'Your destination has no wheelchair-accessible entrance',
    sentence: 'That is what Google reports for it.',
    change: 'Try another destination, or leave this requirement out.',
  },
  'no driving route': {
    answer: without({
      binding: ['A driving route through every place'],
      constraintSummary: [COFFEE],
    }),
    headline: 'We found no driving route',
    sentence: 'Google gave no route through every place.',
    change: 'Try another stop or another destination.',
  },
  'two requirements that do not go together': {
    answer: without({
      binding: [DEADLINE, 'At most 5 minutes of extra driving'],
      constraintSummary: [
        COFFEE,
        failed('deadline', DEADLINE, 'Not met by some of the plans.'),
        failed('max_detour', 'At most 5 minutes of extra driving', 'Not met by some of the plans.'),
      ],
    }),
    headline: 'We found no plan that fits',
    sentence: 'Each of these fits in some plans, but not all of them together.',
    lines: ['Arrive by 3:40 PM', 'At most 5 minutes of extra driving'],
    change: 'Try another time, or leave something out.',
  },
  'two causes at once': {
    answer: missing('Pharmacy: no verified place was found on the way', {
      binding: [
        'Pharmacy: no verified place was found on the way',
        'Gas station: none of the 3 places found on the way meets your requirements',
      ],
      constraintSummary: [
        stopLine('Pharmacy stop'),
        GAS,
        { ...failed('fuel_type', 'Fuel: diesel'), ...NOT_JUDGED },
      ],
      rejected: [turnedDown('fuel', ['fuel_type_not_listed'])],
    }),
    headline: 'We found no plan that fits',
    sentence: null,
    lines: ['We found no pharmacy on the way.', 'We found no gas station with diesel.'],
    change: 'Try another time, or leave something out.',
  },
  'words that the page does not know': {
    answer: without({ binding: ['Something new'], constraintSummary: [COFFEE] }),
    headline: 'We found no plan that fits',
    sentence: 'Something new',
    change: 'Try another time, or leave something out.',
  },
};
