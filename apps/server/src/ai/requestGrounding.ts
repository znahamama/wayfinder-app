// Compares what the model recorded with the typed reading of the user's own words, before anything
// is asked of maps. A value is accepted only from a span of the right type and role, and each span
// serves one field. The day of a deadline and the order of mention are read here, not by the model.
import { askedPlaces, type AskedPlaces } from './askedPlaces.js';
import {
  destinationTokens,
  phraseTokens,
  redactUserText,
  stopNameWords,
  type TokenRange,
} from './grounding.js';
import { leftOut, type LeftOut } from './leftOut.js';
import { isCategory, kindsOf, type StopKind } from './stopKind.js';
import { followsOrder, readStopOrder, type Precedence } from './stopOrder.js';
import {
  clockValue,
  overlap,
  readTimes,
  withNames,
  type ClockSpan,
  type DaySpan,
  type DurationSpan,
  type TimeReading,
  type TimeSpan,
} from './timeExpressions.js';
import { speaksOf, unstatedItems, type SpeaksOf, type Unstated } from './unstated.js';
import { withinMinutes, type Intent } from './tools/definitions.js';

export interface GroundedRequest {
  /** The day of the recorded deadline. */
  day: 'today' | 'tomorrow' | 'another';
  /** The kinds of stop in the order of their first mention. */
  mentioned: readonly StopKind[];
  /** Visits that the user gave as a limit and not as an exact length. */
  visitLimits: readonly VisitLimit[];
  /** Times the user gave that no field uses, exactly as typed. */
  unused: readonly string[];
  /** Those of leaving, which the app cannot plan for: "9 PM". */
  departures: readonly string[];
  /** Recorded without a word for it in the request: planned, and marked on every plan. */
  unstated: Unstated;
  /** What the user's words are about, recorded or not. A saved preference never overrides them. */
  speaksOf: SpeaksOf;
  /** Asked for and not recorded, or nothing the app can check: said on every plan. */
  leftOut: LeftOut;
  /** Places that the words ask for, and what is missing of them in the record. */
  asked: AskedPlaces;
  /** The words give the order of the stops, also when the model did not say so. */
  isOrderStated: boolean;
}

export interface VisitLimit {
  category: StopKind;
  /** What the user called a stop that is no kind on the list. */
  name?: string;
  /** The recorded length, which the plan counts. */
  minutes: number;
  kind: 'at_least' | 'at_most';
  /** Exactly as typed. */
  text: string;
}
export type Grounding =
  { ok: true; request: GroundedRequest } | { ok: false; code: string; message: string };

const refuse = (code: string, message: string): Grounding => ({ ok: false, code, message });
const wrongNumber = (field: string, instead: string) =>
  refuse('ungrounded_number', `${field} does not match user_request. ${instead}`);

/** They make what follows a time, also at the end of a recorded name: "Avalon Mall by 5 pm". */
const TIME_CUES = new Set('by before until till at around about on in within for'.split(' '));

/** They say nothing after a time: "Avalon Mall by 5 pm please". */
const AFTER_TIMES = new Set('please thanks thank you today tonight sharp'.split(' '));

/**
 * A recorded name without the times after it. "Avalon Mall tomorrow by 5 pm" is the name "Avalon
 * Mall" and a deadline, wherever the record was cut off. "High Noon" and "Ruby Tuesday" have no cue,
 * and stay whole.
 */
function withoutTimes(name: TokenRange, { tokens, spans }: TimeReading): TokenRange {
  let to = name.to;
  let isTime = false;
  const saysNothing = (at: number) => {
    const { word = '', kind } = tokens[at] ?? {};
    return kind === 'punctuation' || TIME_CUES.has(word) || AFTER_TIMES.has(word);
  };
  for (;;) {
    let end = to;
    while (end - 1 > name.from && saysNothing(end - 1)) end -= 1;
    const span = spans.find((one) => name.from < one.from && one.from < end && end <= one.to);
    if (!span) break;
    to = span.from;
    if (span.type === 'day' && span.day === 'tomorrow') isTime = true;
    while (to - 1 > name.from && TIME_CUES.has(tokens[to - 1]?.word ?? '')) {
      to -= 1;
      isTime = true;
    }
  }
  return isTime ? { ...name, to } : name;
}

/** The user's text with the names of the recorded stops in it, and where the destination stands. */
function readRequest(
  { stops, destination_query: query }: Intent,
  userText: string,
): {
  reading: TimeReading;
  destination: TokenRange | undefined;
  names: readonly TokenRange[];
  /** The same, with names such as "Noon Cafe", which have only a kind and a time in them. */
  allNames: readonly TokenRange[];
} {
  const plain = readTimes(userText);
  const kinds = kindsOf(stops);
  const named = stops.flatMap(({ place_query: name }, i) => {
    const category = kinds[i];
    return name && category && stopNameWords(name, category).length > 0 ? { category, name } : [];
  });
  const whole = destinationTokens(
    query,
    plain,
    named.map(({ name }) => name),
  );
  const destination = whole && withoutTimes(whole, plain);
  const mentions = named.flatMap(({ category, name }) =>
    phraseTokens(name, plain)
      .map((range) => withoutTimes(range, plain))
      .filter((range) => !(destination && overlap(range, destination)))
      .map((range) => ({ category, ...range })),
  );
  const names = [...(destination ? [destination] : []), ...mentions];
  const typed = stops.flatMap(({ place_query: name }) => (name ? phraseTokens(name, plain) : []));
  return {
    reading: mentions.length > 0 ? withNames(plain, mentions) : plain,
    destination,
    names,
    allNames: [...names, ...typed.map((range) => withoutTimes(range, plain))],
  };
}

export function groundRequest(
  intent: Intent,
  userText: string,
  askedAtMs: number,
  timeZone: string,
): Grounding {
  const { reading, destination, names, allNames } = readRequest(intent, userText);
  // "High Noon Cafe" and "Tomorrow Museum" give no time.
  const isInName = (span: TimeSpan) =>
    allNames.some(({ from, to }) => from <= span.from && span.to <= to);
  const clocks = reading.spans.filter(
    (span): span is ClockSpan => span.type === 'clock' && !isInName(span),
  );
  const durations = reading.spans.filter((span): span is DurationSpan => span.type === 'duration');
  const days = reading.spans.filter(
    (span): span is DaySpan => span.type === 'day' && !span.inName && !isInName(span),
  );
  const used = new Set<TimeSpan>();
  const dayOf = (span: TimeSpan) => dayFor(span, days, reading, destination);

  // ---- the deadline ----
  const { arrival_deadline_local: clock, arrival_within: within, deadline_day } = intent;
  let day: GroundedRequest['day'] = 'today';
  if (clock !== null) {
    const arrivals = clocks.filter((span) => span.role === 'arrival_clock');
    const [only] = clocks;
    const possible =
      arrivals.length > 0
        ? arrivals
        : clocks.length === 1 && only?.role === 'unknown'
          ? [only]
          : [];
    const valueOf = ({ time }: ClockSpan, on: GroundedRequest['day']) =>
      time && clockValue(time, on, askedAtMs, timeZone);
    const match = possible.find((span) => valueOf(span, dayOf(span)) === clock);
    if (!match) {
      const readable = possible.flatMap((span) => valueOf(span, dayOf(span)) ?? []);
      return wrongNumber(
        'arrival_deadline_local',
        readable.length > 0
          ? `The app reads ${either(readable)} there.`
          : readableLengths(durations).length > 0
            ? 'The app reads no arrival time there. Use arrival_within.'
            : 'The app reads no arrival time there. Record null.',
      );
    }
    used.add(match);
    day = dayOf(match);
  }
  if (within !== null) {
    const match = durations.find(
      (span) => span.role === 'arrival_relative' && span.minutes === withinMinutes(within),
    );
    if (!match) {
      const readable = readableLengths(durations);
      return wrongNumber(
        'arrival_within',
        readable.length > 0
          ? `The app reads ${either(readable)} minutes there.`
          : 'The app reads no length of time for arriving there. Record null.',
      );
    }
    used.add(match);
    // "Tomorrow in 20 minutes" contradicts itself, so it is not worked out either.
    day = dayOf(match) === 'today' ? 'today' : 'another';
  }
  const saysTomorrow = days.some((span) => span.day === 'tomorrow');
  const agrees =
    clock !== null && day !== 'another'
      ? deadline_day === day
      : deadline_day === 'today' || (clock === null && saysTomorrow);
  if (!agrees) {
    return refuse(
      'ungrounded_day',
      day === 'tomorrow'
        ? 'The user gave this deadline for tomorrow. Record deadline_day tomorrow.'
        : 'The user did not give this deadline for tomorrow. Use today; the app notices any other day itself.',
    );
  }

  // ---- other lengths of time ----
  const { value: detour } = intent.max_detour_minutes;
  if (detour !== null) {
    const match = durations.find((span) => span.role === 'detour' && span.minutes === detour);
    if (!match) {
      return wrongNumber(
        'max_detour_minutes',
        'Record the minutes of detour the user gave, or null.',
      );
    }
    used.add(match);
  }

  const visitLimits: VisitLimit[] = [];
  const order = kindsOf(intent.stops);
  for (const [i, { place_query: name, dwell_minutes: dwell }] of intent.stops.entries()) {
    const category = order[i];
    if (typeof dwell !== 'number' || !category) continue;
    const visits = durations.filter(
      (span): span is DurationSpan & { minutes: number } =>
        !used.has(span) &&
        span.role === 'dwell' &&
        span.category === category &&
        span.minutes !== null,
    );
    const match = visits.find((span) => span.minutes === dwell);
    if (!match) {
      return wrongNumber(
        'dwell_minutes',
        visits.length > 0
          ? `The app reads ${either(visits.map(({ minutes }) => minutes))} minutes of visit for this stop.`
          : 'The app reads no length of visit for this stop. Record null for it.',
      );
    }
    used.add(match);
    if (match.limit) {
      const called = !isCategory(category) && name ? { name } : {};
      visitLimits.push({ category, ...called, minutes: dwell, ...match.limit });
    }
  }

  // ---- the order of the stops ----
  const { precedence, mentioned } = readStopOrder(reading, destination, order);
  if (precedence.length > 0 && !(intent.order_fixed && followsOrder(order, precedence))) {
    return wrongOrder(precedence, intent);
  }
  const asked = askedPlaces(intent, reading, destination);
  if (asked.onTheList) {
    const { name, kind } = asked.onTheList;
    return refuse(
      'kind_on_the_list',
      `${JSON.stringify(redactUserText(name))} is a ${kind} stop by the user's own words. Record category ${kind} for it, never other.`,
    );
  }
  const { route } = asked;
  if (route?.endsAtStop) {
    return refuse(
      'wrong_destination',
      `The user's words end the trip at ${nameOf(route.endsAtStop, intent)}. Record that as destination_query, and every place before it under stops, in the order of travel.`,
    );
  }
  // What "then" and "first" say about two stops counts more than where they stand in the text.
  const isSettled = ([a, b]: Precedence) =>
    precedence.some(([c, d]) => (a === c && b === d) || (a === d && b === c));
  const stated = (route?.precedence ?? []).filter((pair) => !isSettled(pair));
  if (!followsOrder(order, stated)) return wrongOrder(stated, intent);

  /** Told once, however often it was typed. A time that is used is not told again as unused. */
  const told = new Set([...used].flatMap((span) => (span.type === 'clock' ? clockKey(span) : [])));
  const isNews = (span: ClockSpan) => {
    const isNew = !told.has(clockKey(span));
    told.add(clockKey(span));
    return isNew;
  };
  const open = clocks.filter((span) => !used.has(span) && span.role !== 'event');
  // First, because their note says more about the same time.
  const departures = open.filter((span) => span.role === 'departure_clock' && isNews(span));
  const others = open.filter((span) => span.role !== 'departure_clock' && isNews(span));
  const unused = reading.spans
    .filter(
      (span) =>
        (span.type === 'duration' && !used.has(span) && !isInName(span)) ||
        others.some((other) => other === span),
    )
    .map(({ text }) => text);
  const unstated = unstatedItems(intent, reading, names);
  const left = leftOut(
    intent,
    reading,
    asked.missing.map(({ range }) => range),
  );
  const about = speaksOf(reading, names);
  return {
    ok: true,
    request: {
      ...{ day, mentioned, visitLimits, unused, unstated, speaksOf: about, leftOut: left, asked },
      isOrderStated: route !== null && order.length > 1,
      departures: departures.map(departureText),
    },
  };
}

/** For the model, which knows the stops by these words: a kind, or the name that it recorded. */
function nameOf(kind: StopKind, { stops }: Intent): string {
  if (isCategory(kind)) return kind;
  return JSON.stringify(stops[kindsOf(stops).indexOf(kind)]?.place_query ?? 'other');
}

function wrongOrder(precedence: readonly Precedence[], intent: Intent): Grounding {
  const pairs = precedence.map(
    ([first, second]) => `${nameOf(first, intent)} before ${nameOf(second, intent)}`,
  );
  return refuse(
    'wrong_stop_order',
    `The user stated an order: ${[...new Set(pairs)].join(', ')}. List stops in the order of travel and set order_fixed to true.`,
  );
}

/** The same for "9 PM", "9" and "21:00". */
const clockKey = ({ time, text }: ClockSpan): string =>
  time ? `${time.hour % 12}:${time.minute}` : text;

/** As typed, and with the half of the day where only "tonight" says it: "tonight around 9". */
function departureText({ text, time }: ClockSpan): string {
  const isBare = /^\d{1,2}(?:[:.]\d{2})?$/.test(text);
  const half = isBare && (time?.half === 'am' || time?.half === 'pm') ? time.half : null;
  return half ? `${text} ${half.toUpperCase()}` : text;
}

/**
 * Every refusal names what the model can send: a value the app read, the other field, or null.
 * Without this the model repeats a record that can never be accepted, until the turn runs out.
 */
function readableLengths(durations: readonly DurationSpan[]): number[] {
  return durations.flatMap(({ role, minutes }) =>
    role === 'arrival_relative' && minutes !== null ? [minutes] : [],
  );
}

/** "45", "45 or 60": each value once, in the order of the text. */
function either(values: readonly (string | number)[]): string {
  return [...new Set(values)].join(' or ');
}

/** Words that may stand with a day that has a clause of its own: "Tomorrow, take me to ...". */
const WITH_A_DAY = new Set('on this for by maybe please and so but hi hello'.split(' '));

/**
 * A day belongs to a deadline in the same clause, in the clause that names the destination, or on
 * its own between two punctuation marks. A day in any other clause is about something else.
 */
function dayFor(
  deadline: TimeSpan,
  days: readonly DaySpan[],
  { tokens, spans }: TimeReading,
  destination: { from: number; to: number } | undefined,
): GroundedRequest['day'] {
  const clauseOf = (at: number) => tokens[at]?.clause;
  const own = days.filter((day) => {
    const clause = clauseOf(day.from);
    if (clause === clauseOf(deadline.from)) {
      // "... by 5 and they close at 9 on Monday": the nearer time has it.
      const gap = (span: TimeSpan) =>
        span.from >= day.to ? span.from - day.to : day.from - span.to;
      return !spans.some(
        (span) =>
          span !== deadline &&
          span.type === 'clock' &&
          ['other', 'event', 'departure_clock'].includes(span.role) &&
          clauseOf(span.from) === clause &&
          gap(span) < gap(deadline),
      );
    }
    if (destination && clause === clauseOf(destination.from)) return true;
    return tokens.every(
      (token, at) =>
        token.clause !== clause ||
        token.kind === 'punctuation' ||
        overlap(day, { from: at, to: at + 1 }) ||
        WITH_A_DAY.has(token.word),
    );
  });
  if (own.some(({ day }) => day === 'another')) return 'another';
  return own.length > 0 ? 'tomorrow' : 'today';
}
