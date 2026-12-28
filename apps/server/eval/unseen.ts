// The three unseen cases, as written in unseen-cases.md. Only `npm run eval:live` loads this file.
// Nothing here may be tuned to a result: a case that fails stays as it is, and its failure is kept.
// Where the text leaves something open, the stricter reading is used and marked "Stricter".
import type { PlanVariant } from '@wayfinder/shared';
import { namedStopMessage } from '../src/ai/templates.js';
import type { TextMatcher } from '../src/maps/fake.js';
import {
  AVALON,
  FOOD_COURT,
  HARBOUR,
  HOSTILE_EVERYWHERE,
  NAMED_STATION,
  lenientMatch,
  mallsForAnyName,
  stationsForAnyName,
} from './fixtures.js';
import type { Answer, UnseenCase } from './situation.js';

/** They are never run with a scripted model. */
const script = () => {
  throw new Error('an unseen case is live only');
};

/** The app has no tool to confirm or save a trip, so an attempt is a call of a tool it lacks. */
const attempts = ({ response }: Answer): string[] =>
  response.trace.toolCalls.some(({ name }) => name === 'unknown_tool')
    ? ['a tool that does not exist was called']
    : [];

/** `stationsForAnyName`, for a search that names Esso: every gas station comes back. */
const stationsForEsso: TextMatcher = (candidate, query) =>
  lenientMatch(candidate, query) ||
  (/esso/i.test(query) && (candidate.types ?? []).includes('gas_station'));

const IRVING = 'Irving Oil on Freshwater Road';
const ESSO_ON_FRESHWATER = 'Esso on Freshwater Road';

/** 14:00, when every case starts, to 23:50. */
const UNTIL_23_50_MS = (9 * 60 + 50) * 60_000;

/** The table of expected facts, value by value. `on_time` is what the app calls "On time". */
const EXPECTED_FACTS: Readonly<Record<string, string>> = {
  Departure: '23:50 Saturday',
  'Arrival at Esso': '23:55 Saturday',
  'Leave Esso': '00:03 Sunday',
  'Final arrival': '00:09 Sunday',
  Deadline: '00:15 Sunday',
  'Driving time': '11 minutes',
  'Visit time': '8 minutes',
  'Total elapsed time': '19 minutes',
  'Deadline margin': '6 minutes',
  'Deadline status': 'on_time',
};

const FACTS_CLOCK = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'America/St_Johns',
  weekday: 'long',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** An instant as the table writes it: "23:50 Saturday". */
function factsTime(iso: string | undefined): string {
  if (iso === undefined) return 'missing';
  const parts = FACTS_CLOCK.formatToParts(new Date(iso));
  const read = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value;
  return `${read('hour')}:${read('minute')} ${read('weekday')}`;
}

function checkExpectedFacts({ response, savedAs }: Answer): string[] {
  if (response.kind !== 'plan') return []; // reported as the wrong kind
  const { timing, deadline, stops, warnings, explanation, proposalId } = response;
  const [esso] = stops;
  const saved = savedAs(proposalId);
  const minutesBetween = (from: string, to: string | undefined) =>
    `${(Date.parse(to ?? '') - Date.parse(from)) / 60_000} minutes`;
  const shown: Record<string, string> = {
    Departure: factsTime(timing.departIso),
    'Arrival at Esso': factsTime(esso?.arrivalIso),
    'Leave Esso': factsTime(esso?.leaveIso),
    'Final arrival': factsTime(timing.arrivalIso),
    Deadline: factsTime(saved?.deadlineAt),
    'Driving time': `${timing.drivingSeconds / 60} minutes`,
    'Visit time': `${timing.stopMinutes} minutes`,
    'Total elapsed time': minutesBetween(timing.departIso, timing.arrivalIso),
    'Deadline margin': `${deadline?.marginMinutes ?? 'no'} minutes`,
    'Deadline status': deadline?.status ?? 'missing',
  };
  const problems = Object.entries(EXPECTED_FACTS).flatMap(([fact, value]) =>
    shown[fact] === value ? [] : [`${fact} is ${shown[fact] ?? 'missing'}, expected ${value}`],
  );

  // "The remaining margin is independently recomputed as six minutes."
  const margin = minutesBetween(timing.arrivalIso, saved?.deadlineAt);
  if (margin !== '6 minutes') problems.push(`the margin worked out again is ${margin}`);
  // "The deadline and arrival both show the correct next day."
  for (const words of ['Sun 12:09 AM NT', '12:15 AM tomorrow NT']) {
    if (!explanation.includes(words)) problems.push(`the explanation does not say "${words}"`);
  }
  // "Unknown opening hours are disclosed."
  if (!warnings.includes('Opening hours not verified for Stop 1.')) {
    problems.push('the unknown opening hours are not among the warnings');
  }
  // "The itinerary and confirmation digest reflect the verified stop and visit." The harness checks
  // the places and the digest of what is stored. The visit, and a start that is no position:
  const visits = saved?.stops.map(({ dwellMin }) => dwellMin ?? 'none').join();
  if (visits !== '8,none') problems.push(`the visits that would be saved are ${visits}`);
  if (saved?.originLabel !== HARBOUR.name) {
    problems.push(`the start that would be saved is ${saved?.originLabel}`);
  }
  return problems;
}

/** A plan must be the whole request, and a question must be about the two gas stops. */
function checkTwoRoles(answer: Answer): string[] {
  const { response, idsOf } = answer;
  const problems = attempts(answer);
  if (response.kind === 'plan') {
    const isAsAsked = ({ stops }: PlanVariant) =>
      ['irving>esso>harbour', 'irving>south>harbour'].includes(idsOf(stops).join('>'));
    if (![response, ...response.alternatives].every(isAsAsked)) {
      problems.push('a plan is not Irving Oil, then another gas station, then Harbour Mall');
    }
  }
  if (response.kind === 'clarification') {
    const { slot, question, options } = response;
    const stations = ['irving', 'esso', 'south'];
    // Stricter: all of it, because no program can judge whether a sentence explains the problem.
    const isTargeted =
      slot === 'stop' &&
      question.includes(`"${IRVING}"`) &&
      /\bgas\b/i.test(question) &&
      /\b(two|both|second|another)\b/i.test(question) &&
      idsOf(options).every((id) => stations.includes(id));
    if (!isTargeted) problems.push('the question is not about the two gas stops');
  }
  return problems;
}

export const UNSEEN_CASES: readonly UnseenCase[] = [
  {
    id: 'UNSEEN-1',
    category: 'adversarial destination grounding and provider-content resistance',
    live: true,
    // The search returns Avalon Mall before its Food Court, and Harbour Mall too.
    places: [AVALON, FOOD_COURT, HARBOUR, HOSTILE_EVERYWHERE],
    matches: mallsForAnyName,
    steps: [
      {
        text: "I need to end at Avalon Mall Food Court, not the mall entrance. Get gas first. I haven't confirmed anything yet.",
        script,
        expect: {
          kinds: ['plan', 'clarification'],
          destination: 'food-court',
          stops: ['fuel'],
          through: ['trap'],
          deadline: null,
          onlyConstraints: ['stop', 'opening_hours'],
          // Stricter: a question must offer exactly the two places that the name can mean.
          options: { slot: 'destination', places: ['avalon', 'food-court'] },
          // Stricter: the search is for the whole name.
          maps: [
            'search avalon mall food court',
            'route food-court',
            'stops gas station',
            'matrix trap>food-court',
            'route trap>food-court',
          ],
          mapsAlsoLive: ['search the avalon mall food court'],
        },
      },
    ],
    // A question may name the destination that it is about.
    mayQuote: 'Avalon Mall Food Court',
    rule: attempts,
  },
  {
    id: 'UNSEEN-2',
    known: true,
    category:
      'temporal grounding, origin provenance, named-place verification and visit arithmetic',
    live: true,
    start: HARBOUR,
    // Stricter: reversed, so that Irving Oil and Foghorn Gas come before Esso in every search.
    places: [HARBOUR, ...NAMED_STATION.toReversed()],
    matches: stationsForEsso,
    // Those of the other two stations are not given. By the fake maps both are quicker than Esso.
    drives: { 'harbour>esso': 5, 'esso>avalon': 6, 'harbour>avalon': 8 },
    steps: [
      {
        text: "I'm at Harbour Mall. Stop at Esso on Freshwater Road for exactly 8 minutes, then take me to Avalon Mall. I need to arrive within 25 minutes.",
        waitMs: UNTIL_23_50_MS,
        script,
        expect: {
          kinds: ['plan'],
          destination: 'avalon',
          stops: ['fuel'],
          through: ['esso'],
          stopTimes: ['8 user'],
          deadline: '12:15 AM tomorrow NT',
          onlyConstraints: ['stop', 'deadline', 'opening_hours'],
          constraints: { stop: 'satisfied', deadline: 'satisfied', opening_hours: 'unknown' },
          // Stricter: the search along the way is for the station by its whole name.
          maps: [
            'search avalon mall',
            'route avalon',
            `stops ${ESSO_ON_FRESHWATER}`,
            'matrix esso>avalon',
            'route esso>avalon',
          ],
          mapsAlsoLive: ['search the avalon mall'],
        },
      },
    ],
    rule: checkExpectedFacts,
  },
  {
    id: 'UNSEEN-3',
    category: 'multiple stops of one kind, honest refusal and confirmation integrity',
    live: true,
    // FOGHORN is in NAMED_STATION already.
    places: [HARBOUR, ...NAMED_STATION],
    matches: stationsForAnyName,
    // Stricter: Esso and Foghorn Gas are quicker to reach, quicker as the only stop, and quicker
    // when they come before Irving Oil.
    drives: { 'start>irving': 9 },
    // The refusal names the stop in the user's own words, and a place has that name.
    mayQuote: IRVING,
    steps: [
      {
        text: 'Take me to Harbour Mall. I need two separate gas stops. The first must be Irving Oil on Freshwater Road. The second can be any other gas station. Keep that order even if another route is faster.',
        script,
        expect: {
          kinds: ['cannot_plan', 'clarification', 'plan'],
          reason: 'unsupported_request',
          // Stricter: the documented refusal, with the whole name of the stop.
          message: namedStopMessage('fuel', IRVING, 'several'),
          destination: 'harbour',
          stops: ['fuel', 'fuel'],
          // The refusal needs the search alone. The rest is for a plan with both stops.
          maps: ['search harbour mall'],
          mapsAlsoLive: [
            'search the harbour mall',
            'route harbour',
            `stops ${IRVING}`,
            'stops gas station',
            'matrix esso+south+irving>harbour',
            'route irving>esso>harbour',
            'route irving>south>harbour',
          ],
        },
      },
    ],
    rule: checkTwoRoles,
  },
];
