// Every honesty string of the planning screens, in one place. Components never write these
// themselves. Sentence case, no exclamation marks, nothing "smart" or "magic" about the AI.
import type {
  AccessibilityCheck,
  Category,
  DeadlineStatus,
  Objective,
  PlanStop,
  RouteSource,
  StopTimeSource,
} from '@wayfinder/shared';
import { CATEGORIES, formatDuration } from '@wayfinder/shared';
import type { ApiError } from '../api';
import type { ChipStatus } from '../ui/Chip';
import { isTyped, type AskedStop } from './askedStop';
import type { NoPlanCause, Place } from './noPlan';

export const ROUTE_SOURCE: Readonly<Record<RouteSource, string>> = {
  google_routes_traffic_aware: "Checked with Google's traffic-aware routing",
  google_routes_without_live_traffic: 'Google routing, without live traffic',
  google_routes_estimate: 'Estimated by Google routing',
};

/** Hours over a whole visit to a stop that is added to a trip. */
export const STOP_HOURS = {
  open_for_visit: 'Open for your whole visit',
  not_verified: 'Hours not known',
} as const;

export const ACCESSIBILITY: Readonly<
  Record<AccessibilityCheck['need'], Record<AccessibilityCheck['status'], string>>
> = {
  wheelchair_parking: {
    yes: 'Accessible parking',
    no: 'No accessible parking',
    unknown: 'Accessible parking unknown',
  },
  wheelchair_entrance: {
    yes: 'Accessible entrance',
    no: 'No accessible entrance',
    unknown: 'Accessible entrance unknown',
  },
};

const VISIT_SOURCE: Readonly<Record<StopTimeSource, string>> = {
  user: 'you asked',
  estimate: 'app estimate',
};

/** "10 min stop (app estimate)". A time without a source is the app's estimate. */
export function visitLength(minutes: number, source: StopTimeSource | undefined): string {
  return `${minutes} min stop (${VISIT_SOURCE[source ?? 'estimate']})`;
}

/** The same, as a screen reader hears it: "10 minute stop, app estimate". */
export function visitLengthSpoken(minutes: number, source: StopTimeSource | undefined): string {
  return `${minutes} minute stop, ${VISIT_SOURCE[source ?? 'estimate']}`;
}

export const DEADLINE_STATUS: Readonly<Record<DeadlineStatus, string>> = {
  on_time: 'On time',
  at_risk: 'At risk',
  late: 'Late',
  deadline_passed: 'Deadline passed',
  unresolvable_time: 'Not checked',
};
/** Colour means feasibility: a late arrival is amber, because it is an honest outcome. */
export const DEADLINE_CHIP: Readonly<Record<DeadlineStatus, ChipStatus>> = {
  on_time: 'onTime',
  at_risk: 'atRisk',
  late: 'atRisk',
  deadline_passed: 'atRisk',
  unresolvable_time: 'unknown',
};
/**
 * The deadline as the server read it, "4:30 PM NT today", after its status: "by 4:30 PM NT". The day
 * stays where it says something: on another one, or when the plan arrives on another one.
 */
export const deadlineBy = (display: string, sameDay: boolean) =>
  `by ${sameDay ? display.replace(/ today$/, '') : display}`;
/** For an option with a later deadline, which is not one that the user gave. */
export const ownDeadline = (askedFor: string) =>
  `Your deadline was ${askedFor}. This plan arrives later, with no time to spare.`;

/**
 * "16 min to spare" or "4 min over", from 60 minutes "1 h 15 min to spare". Null when there is no
 * margin to tell: it is not known, or the deadline had passed before leaving.
 */
export function deadlineMargin(deadline: {
  status: DeadlineStatus;
  marginMinutes: number | null;
}): string | null {
  const { status, marginMinutes } = deadline;
  if (marginMinutes === null || status === 'deadline_passed') return null;
  const minutes = Math.abs(marginMinutes);
  const length = minutes < 60 ? `${minutes} min` : formatDuration(minutes * 60);
  return marginMinutes < 0 ? `${length} over` : `${length} to spare`;
}

/** The line that stands for the requirements that are met. The others are with the warnings. */
export const requirementsMet = (n: number, all: number = n) => {
  if (n < all) return `${n} of your ${all} requirements ${n === 1 ? 'is' : 'are'} met`;
  return n === 1 ? 'Your requirement is met' : `Your ${n} requirements are met`;
};
/** Claims only what was checked: a stop card may say "Hours not verified" at the same time. */
export const automaticChecksPassed = (n: number) =>
  `${n} automatic ${n === 1 ? 'check' : 'checks'} passed`;

export const LEAVE_NOW = 'Leave now';
export const DESTINATION = 'Destination';
/** "Gas station". A stop that is none of the kinds, such as a mall, is only a stop. */
export const kindLabel = (category: Category | null | undefined): string =>
  category ? CATEGORIES[category].label : 'Stop';
/** A plan that goes straight to the destination. */
export const WITHOUT_STOP = 'Without a stop';
export const WHOLE_TRIP = 'Whole trip';
/** "9 min driving + 7 min at the stop". Null without a stop: the whole trip is driving then. */
export function tripParts(driving: string, atStops: string, stops: number): string | null {
  if (stops === 0) return null;
  return `${driving} driving + ${atStops} at the ${stops === 1 ? 'stop' : 'stops'}`;
}
/** Above the plans. A single one is no choice. */
export const chooseWay = (n: number) => (n === 1 ? 'One way found' : `Choose one of ${n} ways`);
/** The menu at its right: the order of the plans, and so which one is first. */
export const ORDER_OF_WAYS = 'Order';
export const ORDER_LABELS: Readonly<Record<Objective, string>> = {
  fastest: 'Fastest first',
  shortest_distance: 'Shortest first (fuel-use proxy)',
  accessible_first: 'Accessible first',
  fewest_stops: 'Fewest stops first',
};
/** Above the options, where no plan fits. */
export const WAYS_OUT = 'Ways to make it work';
export const YOUR_TRIP = 'Your trip';
export const RANKING_AGAIN = 'Ranking the plans again…';
/** An alternative against the winner, in the server's words: "3 minutes longer and 0.5 km farther". */
export const comparedWithFirst = (summary: string) => `Compared with the first plan: ${summary}.`;
export const NOT_IN_REQUEST = 'Not in your request';
export const DRIVING_ONLY = 'driving only';
export const STOP_NOT_INCLUDED = 'Time spent at the stop is not included.';
export const nothingSavedYet = (time: string) =>
  `Nothing is saved yet. This plan is held until ${time}.`;
/** On Review: the names of its lists, and a drive between two places. */
export const WHAT_TO_KNOW = 'What to know';
export const WHAT_WAS_CHECKED = 'What was checked';
export const driveOf = (length: string) => `${length} drive`;
export const PLAN_EXPIRED = 'This plan changed or expired';
export const PLAN_AGAIN = 'Plan again';
export const RERANKED = 'Reranked instantly, no AI call';
export const CALCULATED_NOT_GUESSED = 'Timing and ranking are calculated, not guessed by AI.';
export const REAL_PLACES = 'Only real places from Google';
export const ALL_STOPS_REQUIRED = 'All your stops are required, so this matches Fastest.';
export const resultsFromGoogle = (n: number) =>
  `${n} ${n === 1 ? 'result' : 'results'} from Google`;
/** Only what the request itself asks for: the AI sees no saved preference and no automatic check. */
export const aiReadRequest = (n: number) =>
  `AI read your request: ${n === 0 ? 'no' : n} ${n === 1 ? 'requirement' : 'requirements'}`;
export const combinationsCompared = (n: number) =>
  `${n} ${n === 1 ? 'combination' : 'combinations'} compared`;
/** The route source inside "Best N checked with …": the same claim as ROUTE_SOURCE. */
const CHECKED_WITH: Readonly<Record<RouteSource, string>> = {
  google_routes_traffic_aware: "Google's traffic-aware routing",
  google_routes_without_live_traffic: 'Google routing, without live traffic',
  google_routes_estimate: 'an estimate from Google routing',
};
export const bestChecked = (n: number, source: RouteSource) =>
  `Best ${n} checked with ${CHECKED_WITH[source]}`;

/** "How we chose": the counts, the steps from the trace, and the total. */
export const HOW_WE_CHOSE = 'How we chose';
export const TECHNICAL_DETAILS = 'Technical details';
/** "4 plans compared, 3 checked on real routes, 1 chosen". Nothing is chosen where no plan fits. */
export function countsInWords(counts: { evaluated: number; verified: number }, chosen: boolean) {
  const { evaluated, verified } = counts;
  const parts = [
    `${evaluated} ${evaluated === 1 ? 'plan' : 'plans'} compared`,
    `${verified} checked on ${verified === 1 ? 'a real route' : 'real routes'}`,
    ...(chosen ? ['1 chosen'] : []),
  ];
  return `${parts.join(', ')}.`;
}
const STEP_LABEL: Readonly<Record<string, string>> = {
  record_intent: 'Read your request',
  search_places: 'Searched for your destination',
  solve_constraints: 'Compared plans on real routes',
  ask_user: 'Asked which place you meant',
  cannot_plan: 'Stopped: no plan possible',
};
/** In place of the search, for the one that led to the answer. */
export const FOUND_DESTINATION = 'Found your destination';
/** A tool this page does not know gets no invented detail. */
export const stepLabel = (tool: string) =>
  Object.hasOwn(STEP_LABEL, tool) ? (STEP_LABEL[tool] ?? '') : 'Another step';
export const STEP_FAILED = 'Failed';
export const TRIED_AGAIN = 'Tried again';
/** "0.5 s". Null for a time too short to tell. */
export const stepTime = (ms: number) => (ms < 100 ? null : `${(ms / 1000).toFixed(1)} s`);
export const RANKED_WITHOUT_AI = 'Ranked again without AI';
interface Turn {
  latencyMs: number;
  modelCalls: number;
}
/** "4.4 s in total, 2 AI calls". Only ranking again gives plans without an AI call. */
export const turnTotal = ({ latencyMs, modelCalls }: Turn) =>
  modelCalls === 0
    ? RANKED_WITHOUT_AI
    : `${(latencyMs / 1000).toFixed(1)} s in total, ${modelCalls} AI ${modelCalls === 1 ? 'call' : 'calls'}`;
export const STEP_TIMES_NOTE =
  "Step times leave out the model's own time, and some work runs at the same time, so they don't add up to the total.";
/** The trace counts what Google was asked for the whole turn, not for one step. */
export function wholeTurn(calls: { requests: number; stopSearches: number; routes: number }) {
  const { requests, stopSearches, routes } = calls;
  const parts = [
    stopSearches > 0 && `${stopSearches} ${stopSearches === 1 ? 'search' : 'searches'} for stops`,
    routes > 0 && `${routes} ${routes === 1 ? 'route' : 'routes'}`,
  ].filter(Boolean);
  const all = `${requests === 0 ? 'no' : requests} ${requests === 1 ? 'request' : 'requests'}`;
  const among = parts.length > 0 ? `, with ${parts.join(' and ')}` : '';
  return `In the whole turn: ${all} to Google Maps${among}.`;
}

/** Speaking the request. The browser does the listening, so nothing here promises what it does. */
export const SPEAK_TRIP = 'Speak your trip';
export const VOICE_NOTICE =
  'Your browser may send your voice to its speech service. Wayfinder stores no audio.';
export const VOICE_USE = 'Use voice';
export const VOICE_NOT_NOW = 'Not now';
export const LISTENING = 'Listening…';
export const VOICE_NOTHING_HEARD = "Didn't catch that. Try again.";
export const VOICE_CUT = 'Only 500 characters fit. The rest was left out.';
/** `null`: it did not even start. */
export function voiceProblem(error: SpeechRecognitionErrorCode | null): string {
  if (error === 'not-allowed') return 'Microphone is blocked. You can type instead.';
  if (error === 'no-speech') return VOICE_NOTHING_HEARD;
  return "Voice isn't available right now.";
}

/** "Add a stop" by voice. It keeps no conversation, so a new question is called a new one. */
export const SPEAK_STOP = 'Speak your stop';
export const VOICE_UNSURE = 'This may not be all you said. Check it, then press Find a stop.';
export const LISTENING_AGAIN = 'Listening… This is a new question.';
export const ASK_ELSE = 'Ask for something else';
export const ASK_ELSE_NOTE =
  'Drops this stop and starts a new question. Say all of it: the last one is not remembered.';

/** Answers read out loud, only by a voice of the device. */
export const SPEAK_ANSWERS = 'Speak answers';
export const NO_OWN_VOICE =
  'Answers are not spoken: this device has no English voice of its own. They are on the screen.';
export const SPEECH_FAILED = 'The answer could not be spoken in this browser. It is on the screen.';
/** The sentences themselves. A name is somebody else's text: it stands alone behind our words. */
export const ALOUD = {
  kind: (label: string) => `One stop found: ${label}.`,
  name: (name: string) => `Its name on Google is ${name}.`,
  noName: 'Its name cannot be read out.',
  next: (before: string) => `It would be your next stop, before ${before}.`,
  between: (stop: string, before: string) => `It would come after ${stop}, before ${before}.`,
  arrival: (time: string, difference: string) => `The new arrival is ${time}. ${difference}.`,
  notYet: 'Nothing is added yet. Tap Add this stop.',
  added: 'Stop added.',
  unknown: 'It is not known whether the stop was added.',
  stopsChanged: 'The stops of your trip have changed. Ask again.',
} as const;

/** For ai_timeout only. Every other reason keeps the server's own message. */
export const AI_TIMEOUT = 'Planning took too long. Your request is still here.';

/** The accessible name of a plan's bubble on the map. The bubble itself shows only the minutes. */
export const bubbleTitle = (label: string, minutes: string, time: string, selected: boolean) =>
  `${selected ? `${label}, selected` : `Select ${label}`}, ${minutes}, arrives ${time}`;

/** The accessible name of a place to choose from, on the map. Its row has the same number. */
export const resultTitle = (n: number, name: string) => `Result ${n}, ${name}`;

/** The accessible name of a planned stop on the map. */
export const stopTitle = (n: number, name: string, category: string | null, time: string) =>
  [`Stop ${n}`, name, category, `arrive ${time}`].filter(Boolean).join(', ');
export const stopOfCount = (n: number, count: number) => `Stop ${n} of ${count}`;
export const arriveAt = (time: string) => `Arrive ${time}`;

/** The button on the map, and what is on the map while the camera follows the route. */
export const PREVIEW_ROUTE = 'Preview route';
export const SKIP_PREVIEW = 'Skip preview';
export const PREVIEWING = 'Previewing your route';
export const backToPlan = (name: string) => `Back to plan · ${name}`;
export const placeOfAll = (n: number, all: number) => `${n} of ${all}`;
/** Said by a screen reader. The places in between are not. */
export const PREVIEW_STARTED = 'Preview started';
export const PREVIEW_ENDED = 'Preview ended';

export const PHOTO_BY = 'Photo:';
export const VIEW_PHOTO = 'View photo on Google Maps';

/** What a place of this kind is called, and the stop there: "gas station", "the gas stop". */
const PLACE_NOUNS: Readonly<Record<Category, string>> = {
  fuel: 'gas station',
  coffee: 'coffee place',
  pharmacy: 'pharmacy',
  grocery: 'grocery store',
  restaurant: 'restaurant',
  ev_charging: 'charging station',
  parking: 'parking',
  atm: 'ATM',
};
const STOP_NOUNS: Readonly<Record<Category, string>> = {
  fuel: 'gas',
  coffee: 'coffee',
  pharmacy: 'pharmacy',
  grocery: 'grocery',
  restaurant: 'restaurant',
  ev_charging: 'charging',
  parking: 'parking',
  atm: 'ATM',
};
/** "A coffee stop", "An ATM stop". */
const aStop = ({ category, typed }: Place) =>
  category === null
    ? `A stop at ${typed}`
    : `${category === 'atm' ? 'An' : 'A'} ${STOP_NOUNS[category]} stop`;
/** A kind of place, or the name that the user gave it. */
const foundNo = ({ category, typed }: Place) =>
  category !== null && typed === null
    ? `We found no ${PLACE_NOUNS[category]}`
    : `We did not find ${typed}`;
const atAny = ({ category, typed }: Place) =>
  category !== null && typed === null ? `at any ${PLACE_NOUNS[category]}` : `at ${typed}`;
const inARow = (words: readonly string[]) =>
  words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1) ?? ''}`;
/** "the coffee stop", "the gas stop and the stop at "Costco"", "the 2 coffee stops". */
export function theStops(stops: readonly AskedStop[]): string {
  return inARow(
    [...new Set(stops)].map((kind) => {
      if (isTyped(kind)) return `the stop at ${kind}`;
      const n = stops.filter((one) => one === kind).length;
      return n === 1 ? `the ${STOP_NOUNS[kind]} stop` : `the ${n} ${STOP_NOUNS[kind]} stops`;
    }),
  );
}
const allStops = (stops: readonly AskedStop[]) =>
  stops.length < 2
    ? theStops(stops)
    : stops.length === 2
      ? 'both stops'
      : `all ${stops.length} stops`;

export const NO_PLAN_NEUTRAL = 'We found no plan that fits';
export const NO_PLAN_SEVERAL = {
  headline: NO_PLAN_NEUTRAL,
  /** Above what was asked for, where each part fits in some plan. */
  together: 'Each of these fits in some plans, but not all of them together.',
  change: 'Try another time, or leave something out.',
} as const;

export interface NoPlanWords {
  headline: string;
  /** The one fact that matters. */
  sentence: string | null;
  /** The cause in a list of several, and what was asked for in a list of what does not go together. */
  failed: string;
  wish: string;
  /** What can be changed, where there is no option. */
  change: string;
}

/**
 * Every cause for which nothing fits. Each says only that nothing was found or checked, never that
 * there is no way. "Closed" is said where Google gives hours, "not say" where it reports nothing.
 */
const NO_PLAN: {
  [K in NoPlanCause['kind']]: (cause: Extract<NoPlanCause, { kind: K }>) => NoPlanWords;
} = {
  deadline: ({ by, allChecked, stops, earliest, fitsWithout }) => {
    const when = by === null ? 'in time' : `by ${by}`;
    // A plan that was only estimated could still be in time.
    const claim = allChecked ? `You can't make it ${when}` : `We found no way to arrive ${when}`;
    let sentence = `${allChecked ? 'Every plan' : 'Every plan we checked'} arrives later.`;
    if (earliest) {
      const { time, without } = earliest;
      if (without.length > 0) {
        sentence = `Even without ${theStops(without)}, the earliest we found is ${time}.`;
      } else if (stops.length === 0) sentence = `The earliest we found is ${time}.`;
      // The headline has named the stops.
      else if (fitsWithout) {
        sentence = `With ${stops.length === 1 ? 'it' : 'them'}, the earliest we found is ${time}.`;
      } else sentence = `With ${allStops(stops)}, the earliest we found is ${time}.`;
    }
    return {
      headline: fitsWithout && stops.length > 0 ? `${claim} with ${allStops(stops)}` : claim,
      sentence: fitsWithout && !earliest ? null : sentence,
      failed: `No plan we checked arrives ${when}.`,
      wish: `Arrive ${when}`,
      change: stops.length > 0 ? 'Try a later time or fewer stops.' : 'Try a later time.',
    };
  },
  closed: ({ place, closesTooSoon, opens }) => {
    const open = closesTooSoon ? 'open for your whole visit' : 'open when you arrive';
    const headline = place ? `${foundNo(place)} ${open}` : 'We found no plan with every stop open';
    return {
      headline,
      sentence: opens,
      failed: `${headline}.`,
      wish: 'Every stop open for your whole visit',
      change: 'Try another time or another stop.',
    };
  },
  nothing_found: ({ place }) => {
    const headline = `${foundNo(place)} on the way`;
    return {
      headline,
      sentence: null,
      failed: `${headline}.`,
      wish: aStop(place),
      change:
        place.category === null
          ? 'Check the name, or leave it out.'
          : 'Try another kind of stop, or leave it out.',
    };
  },
  unmet: ({ place, needs }) => {
    const what = needs.length === 1 ? `with ${needs[0] ?? ''}` : 'that has all you need';
    const headline = `${foundNo(place)} ${what}`;
    return {
      headline,
      sentence: needs.length > 1 ? `You asked for ${inARow(needs)}.` : null,
      failed: `${headline}.`,
      wish: `${aStop(place)} with ${inARow(needs) || 'all you need'}`,
      change: 'Try another stop, or leave this requirement out.',
    };
  },
  unreported: ({ place, needs }) => {
    const headline = `We could not confirm ${inARow(needs) || 'all you need'} ${atAny(place)}`;
    return {
      headline,
      sentence: 'Google does not say whether the places we found have it.',
      failed: `${headline}. Google does not say.`,
      wish: `${aStop(place)} with ${inARow(needs) || 'all you need'}`,
      change: 'Try another stop, or leave this requirement out.',
    };
  },
  unmet_or_unreported: ({ place, needs }) => {
    const headline = `We could not confirm ${inARow(needs) || 'all you need'} ${atAny(place)}`;
    return {
      headline,
      sentence: 'Some places do not have it. For the others, Google does not say.',
      failed: `${headline}. Some do not have it, and for the others Google does not say.`,
      wish: `${aStop(place)} with ${inARow(needs) || 'all you need'}`,
      change: 'Try another stop, or leave this requirement out.',
    };
  },
  too_few: ({ needed, found }) => ({
    headline: 'We found too few different places',
    sentence: `You asked for ${needed} stops, and we found only ${found} ${found === 1 ? 'place' : 'places'} for them.`,
    failed: `We found only ${found} ${found === 1 ? 'place' : 'places'} for ${needed} stops.`,
    wish: `${needed} stops at different places`,
    change: 'Try fewer stops, or another kind of stop.',
  }),
  detour: ({ limit, stops }) => {
    const allowed = limit === null ? 'the extra driving you allowed' : `${limit} of driving`;
    const failed = `Every plan we checked adds more than ${allowed}.`;
    return {
      headline: `The ${stops === 1 ? 'stop is' : 'stops are'} too far out of the way`,
      sentence: failed,
      failed,
      wish: limit === null ? 'The extra driving you allowed' : `At most ${limit} of extra driving`,
      change: 'Allow more extra driving, or try another stop.',
    };
  },
  destination_need: ({ need }) => ({
    headline: `Your destination has no ${need}`,
    sentence: 'That is what Google reports for it.',
    failed: `Google reports that your destination has no ${need}.`,
    wish: `A destination with ${need}`,
    change: 'Try another destination, or leave this requirement out.',
  }),
  no_route: () => ({
    headline: 'We found no driving route',
    sentence: 'Google gave no route through every place.',
    failed: 'Google gave no route through every place.',
    wish: 'A driving route through every place',
    change: 'Try another stop or another destination.',
  }),
  other: ({ text }) => ({
    headline: NO_PLAN_NEUTRAL,
    sentence: text,
    failed: text,
    wish: text,
    change: 'Try another time, or leave something out.',
  }),
};
export const noPlanWords = <K extends NoPlanCause['kind']>(
  cause: Extract<NoPlanCause, { kind: K }>,
): NoPlanWords => NO_PLAN[cause.kind](cause);

/** A way out. Its title is what the user gets, and its line is what stays. */
export function optionTitleWords(
  arrival: string,
  left: readonly AskedStop[],
  change: 'drop_stop' | 'relax_deadline',
): string {
  if (left.length > 0) return `Skip ${theStops(left)}, arrive at ${arrival}`;
  return change === 'drop_stop' ? `One stop fewer, arrive at ${arrival}` : `Arrive at ${arrival}`;
}
export const optionKeeps = (kept: readonly AskedStop[]) =>
  kept.length > 0 ? `Keeps ${theStops(kept)}.` : 'No stops on the way.';
/** Behind a saved preference, where no plan fits (`savedDid` in noPlan.ts). */
export const SAVED_DID = {
  reason: 'This is the reason.',
  /** With more than one, each of them has a part in it. */
  reasons: 'This is one of the reasons.',
  narrowed: 'Some places were left out because of it.',
} as const;
export const CHANGE_REQUEST = 'Change your request';
export const WHAT_STOOD_IN_THE_WAY = 'What stands in the way:';
export const ALL_REQUIREMENTS = 'Everything that was asked for';
export const OPEN_REQUIREMENTS = 'What is not met or not known';

/** A requirement of a plan that is not met or not known, in one line. The full one is in "How we chose". */
export const DESTINATION_CLOSED = 'The destination appears to be closed at your arrival time.';
/** How the server begins its warning about a need of the user. */
export const DESTINATION_UNREPORTED = 'Google does not say whether your destination has ';
export const TOLLS_NOT_CHECKED =
  'Google was asked to avoid toll roads, but tolls were not checked.';
/** What the server puts before a wish that the plan does not meet. */
export const preferenceNotMet = (label: string) => `Preference not met: ${label}.`;

/** A change that did not work. Without an answer nobody knows whether the server did it. */
export const notDone = (what: 'saved' | 'deleted', { code, message }: ApiError): string =>
  `${code === 'unreachable' ? `This may not be ${what}` : `Not ${what}`}. ${message}`;

/** Feasibility and verification of one status line: drives the chip's colour and shape. */
export type StatusTone = 'ok' | 'notVerified' | 'unknown' | 'problem';
export interface StopStatus {
  text: string;
  tone: StatusTone;
}

/** What is known about the needs of the user at one place. Its hours have a label (hoursLabel.ts). */
export function accessStatuses({ accessibility = [] }: PlanStop): StopStatus[] {
  return accessibility.map(({ need, status }) => ({
    text: ACCESSIBILITY[need][status],
    tone: status === 'yes' ? 'ok' : status === 'no' ? 'problem' : 'unknown',
  }));
}

/** The one of them that is shown on a card that is closed: what is missing, then what is unknown. */
export function openQuestion(statuses: readonly StopStatus[]): StopStatus | undefined {
  return (
    statuses.find(({ tone }) => tone === 'problem') ??
    statuses.find(({ tone }) => tone === 'unknown')
  );
}

/** While a trip is planned. Each line changes only when the server has said so. */
export const PLANNING_TRIP = 'Planning your trip';
export const PLANNING_TITLE = {
  reading: 'Reading your request',
  finding: 'Finding the best way',
  /** Followed by the name of the destination. */
  findingTo: 'Finding the best way to',
} as const;
export const PLANNING_ROWS = {
  request: 'Reading your request',
  requestRead: 'Read your request',
  destination: 'Finding your destination',
  /** Followed by its name. */
  found: 'Found',
  stops: 'Finding stops on the way',
} as const;
export const CHECKING_TIMES = 'Checking times';
export const checkingAgainst = (deadline: string) => `Checking every plan against ${deadline}`;
export const placesMatch = (n: number) => `${n} places match`;
export const foundPlace = (name: string) => `${PLANNING_ROWS.found} ${name}`;
export const ENTER_ADDRESSES = 'Enter addresses instead';

const STOP_FOR: Readonly<Record<Category, string>> = {
  fuel: 'gas',
  coffee: 'coffee',
  pharmacy: 'a pharmacy stop',
  grocery: 'groceries',
  restaurant: 'a meal',
  ev_charging: 'charging',
  parking: 'parking',
  atm: 'an ATM stop',
};
/** "Found places for gas and coffee". A stop that the user named has the user's words. */
export function placesFoundFor(
  stops: readonly { category?: Category | undefined; typed?: string | undefined }[],
): string {
  const names = [
    ...new Set(
      stops.map(({ category, typed }) => typed ?? (category ? STOP_FOR[category] : 'a stop')),
    ),
  ];
  const last = names.pop() ?? '';
  return `Found places for ${names.length > 0 ? `${names.join(', ')} and ${last}` : last}`;
}

/** The label of the start on the map: "Start · Memorial University". */
export const startLabel = (name: string) => `Start · ${name}`;
export const YOUR_LOCATION = 'Your location';

/** The start that the request itself names. */
const asSentence = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);
export const FROM_YOUR_WORDS = 'from your words';
export const START_WORDS = {
  later: 'Your location, when you plan',
  /** After "Your words say". */
  device: 'your location',
  conflict: (name: string) => `Your words say ${name}.`,
  use: 'Use it',
  which: (typed: string, count: number) =>
    count === 1 ? 'Did you mean this place?' : `Which ${typed} do you mean?`,
  notSaved: (typed: string) =>
    `${asSentence(typed)} is not saved yet. Type the address, or save it in Preferences.`,
  notFound: (typed: string) => `No place was found for "${typed}". Type another start here.`,
  finding: 'Finding your start…',
  /** Under the request, for "to my location". */
  toDevice: "A trip can't end at your live location yet. Type the address or a place near you.",
} as const;

/** A stop picked by hand. */
export const STOP_WORDS = {
  search: 'Search for a place, like Tim Hortons',
  orKind: 'or pick a kind',
} as const;
