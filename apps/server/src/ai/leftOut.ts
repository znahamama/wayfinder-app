// What the user's words ask for and the plan does not have: a kind of stop that was not recorded,
// and a wish that the app has no data for. Before this, both were dropped without a word. Words are
// compared, not meaning, and the model has no part in it. Where a word may mean something else than
// a stop, nothing is said: the rules and their limits are in DECISIONS, "Left out of the plan".
import type { Category } from '@wayfinder/shared';
import {
  BEFORE_A_START as TRIP_WORDS,
  NO_PLACE,
  destinationTokens,
  fullDestination,
  phraseTokens,
  startCue,
  tokens,
} from './grounding.js';
import type { TimeReading } from './timeExpressions.js';
import { categoriesOf } from './stopKind.js';
import type { Intent } from './tools/definitions.js';
import { STOP_NOUNS, TOLL_WORDS, kindMentions, positions, type Word } from './unstated.js';

export interface LeftOut {
  /** Kinds of stop in the text without a recorded stop, in the order of the text. */
  stops: readonly Category[];
  /** In our own words. */
  wishes: readonly string[];
  /** "No tolls", "avoid toll roads": Google can be asked for that. */
  avoidsTolls: boolean;
}

/** Words `from` to `to` (not included). */
interface Range {
  from: number;
  to: number;
}

const set = (words: string) => new Set(words.split(' '));
const phrases = (list: string) => list.split(', ').map((phrase) => phrase.split(' '));

/** Stands for a word of a name, which asks for nothing. */
const NAME = '\0';
/** The same for the name of a recorded stop: "lunch at Tim Hortons" is that stop. */
const STOP_NAME = '\0stop';
const isName = (word: string | undefined) => word === NAME || word === STOP_NAME;
const ARTICLES = set('a an the some any my our');
const ENDS = set(', . ; : ! ? ( ) but then also plus so because since if while');
const SENTENCE_ENDS = set('. ! ?');
/** "No gas and get coffee": such a word after "and" begins something new. */
export const BEGINS: ReadonlySet<string> = set(
  'stop stopping get getting grab grabbing pick picking find finding buy buying take go going visit ' +
    'visiting make fill refuel need want have drive bring then also maybe please we i id im',
);
export const NEGATIONS: ReadonlySet<string> = set(
  'no not dont without never skip already instead doesnt didnt wont nor',
);
/** "No later than 5", "not too late": nothing is refused. */
const AFTER_A_LIMIT = set(
  'later more longer less earlier too only over problem worries hurry rush',
);

// ---- words that name a kind of stop and ask for none ----

const NO_STOP = phrases(
  'ev, food court, food bank, blood bank, river bank, power bank, dog food, cat food, pet food, ' +
    'gas prices, gas price, gas money, gas mileage, fuel prices, fuel price, fuel cost, fuel costs, ' +
    'fuel economy, fuel efficient, fuel efficiency, fuel consumption, fuel use, save gas, save fuel, ' +
    'saves gas, saves fuel, saving gas, saving fuel, less gas, less fuel, least gas, least fuel, ' +
    'lowest fuel, diesel car, diesel truck, diesel van, in cash, with cash, have cash, pay cash, ' +
    'cash only, only cash, free of charge, in charge, extra charge, charge my phone, ' +
    'recharge my phone, charge my laptop, phone charger, park my car, park the car',
);
const MEALS = set('breakfast brunch lunch dinner supper meal');
/** "Before dinner", "at lunch": a time of day. */
const BEFORE_A_TIME = set('by before after until till at during');
/** "Lunch time", "a dinner party". */
const AFTER_A_MEAL = set('time hour meeting party reservation date');
const ACCESS = set(
  'accessible accessibility wheelchair wheelchairs disabled disability handicap handicapped free',
);
const PARKING_OF = set('with has have having is are');
/** "Is parking verified?" asks something. "Can you stop for gas?" is a request. */
const ASKS = set('is are was were does do did what which how when where why who will');
/** "Will you stop for gas?" is a request too, but "which pharmacy would you take?" asks something. */
const ASKS_FOR = set('will would can could');
/** Between the destination and what the user wants there: "to the mall for lunch". */
const PURPOSE = set('for to get buy pick up grab eat have do quick and or');
const STOP_AFTER_ALL = set('on along en first before');
/** "Lunch at the cafe", "groceries for dinner": one stop, said twice. */
const LINKS = set('at from in inside for');

// ---- wishes ----

const QUIET = phrases('quiet, quieter, quietest');
const TOLLS = TOLL_WORDS.map((word) => [word]);
const HIGHWAYS = phrases('highway, highways, freeway, freeways, motorway, motorways');
const PATIO = phrases('patio, patios');
const WIFI = phrases('wifi, wi fi, wi - fi');
const DRIVE_THROUGH = phrases('drive - through, drive thru, drive - thru, drivethrough, drivethru');
/** Here the refusal is the wish: "no tolls", "avoid tolls", "stay off the highway". */
const AVOIDS = set('avoid avoids avoiding');
const STAY_OFF = /\b(?:stay|staying|keep|keeping) off\b/;
const INDIFFERENT = set('mind care problem fine ok okay already');

/**
 * Compares every word of the request with the record. `places`: names of places that are missing as a whole, so their words ask
 * for nothing else.
 */
export function leftOut(
  intent: Intent,
  reading: TimeReading,
  places: readonly Range[] = [],
): LeftOut {
  const text = withoutNames(intent, reading, places);
  // The kinds are read without hyphens, as everywhere else.
  const kept = text.flatMap((word, at) => (word.word === '-' ? [] : [at]));
  const words = kept.map((at) => text[at] as Word);
  const goal = destinationTokens(intent.destination_query, reading, stopNamesOf(intent));
  const afterGoal = goal ? kept.findIndex((at) => at >= goal.to && !isName(text[at]?.word)) : -1;
  return {
    stops: missingStops(intent, words, afterGoal),
    ...otherWishes(text),
  };
}

const stopNamesOf = ({ stops }: Intent) => stops.flatMap(({ place_query }) => place_query ?? []);

/** One word for each token. The names of the destination, the start and the stops are blank. */
function withoutNames(intent: Intent, reading: TimeReading, places: readonly Range[]): Word[] {
  const { text, tokens: read } = reading;
  const words = read.map(({ word, kind }) =>
    kind === 'punctuation' ? word : tokens(word).join(' '),
  );
  const { destination_query: query, stops } = intent;
  const full = fullDestination(query, text, categoriesOf(stops));
  const goals = [...[query, full].flatMap((name) => phraseTokens(name, reading)), ...places];
  const stopNames = stopNamesOf(intent).flatMap((name) => phraseTokens(name, reading));
  const blank = [...goals, ...startOf(words, [...goals, ...stopNames])];
  const isIn = (ranges: readonly Range[], at: number) =>
    ranges.some(({ from, to }) => from <= at && at < to);
  return words.map((word, at) => ({
    word: isIn(blank, at) ? NAME : isIn(stopNames, at) ? STOP_NAME : word,
    isTime: false,
  }));
}

const BEFORE_A_START = new Set([...TRIP_WORDS, ...set(', . ; : ! ?')]);
const AFTER_A_START = set('to with via and then by for through stop stopping please , . ; : ! ?');

/**
 * "From the coffee shop on Water Street to ...", "I'm at the pharmacy, ...". "Coffee from the gas
 * station" is no start.
 */
export function startOf(words: readonly string[], names: readonly Range[]): Range[] {
  return words.flatMap((word, at) => {
    const from = startCue(words, at);
    if (from === undefined || words.slice(at + 1, at + 3).some((next) => NO_PLACE.has(next)))
      return [];
    const before = words[at - 1];
    const isStart =
      word !== 'from' ||
      before === undefined ||
      BEFORE_A_START.has(before) ||
      names.some(({ to }) => to === at);
    if (!isStart) return [];
    const length = words.slice(at + 1).findIndex((next) => AFTER_A_START.has(next));
    return [{ from, to: length < 0 ? words.length : at + 1 + length }];
  });
}

// ---- stops ----

function missingStops(intent: Intent, words: readonly Word[], afterGoal: number): Category[] {
  const at = (i: number) => words[i]?.word ?? '';
  const recorded = new Set(categoriesOf(intent.stops));
  const none = NO_STOP.flatMap((phrase) => rangesOf(phrase, words));
  const mentions = kindMentions(words);
  const between = (from: number, to: number) => words.slice(from, to).map(({ word }) => word);
  const isIn = (i: number) => mentions.some(({ from, to }) => from <= i && i < to);

  const names = words.flatMap(({ word }, i) =>
    word === STOP_NAME ? [{ from: i, to: i + 1 }] : [],
  );
  /** "Lunch at the cafe", with the cafe recorded, or "lunch at Tim Hortons". */
  const isPartOfRecorded = (range: Range) =>
    [...mentions.filter(({ category }) => recorded.has(category)), ...names].some((other) => {
      const gap =
        other.from >= range.to ? between(range.to, other.from) : between(other.to, range.from);
      const isLinked = gap.some((word) => LINKS.has(word));
      return isLinked && gap.every((word) => LINKS.has(word) || ARTICLES.has(word));
    });
  /** "To the Avalon Mall for lunch". */
  const isForTheGoal = ({ from, to }: Range) =>
    afterGoal >= 0 &&
    from > afterGoal &&
    ['for', 'to'].includes(at(afterGoal)) &&
    !STOP_AFTER_ALL.has(at(to)) &&
    between(afterGoal, from).every(
      (word, i) => PURPOSE.has(word) || ARTICLES.has(word) || isIn(afterGoal + i),
    );
  const isTimeOfDay = ({ from, to }: Range) => {
    if (!MEALS.has(at(from))) return false;
    const before = ARTICLES.has(at(from - 1)) ? at(from - 2) : at(from - 1);
    return BEFORE_A_TIME.has(before) || AFTER_A_MEAL.has(at(to));
  };
  /** Parking that belongs to a place, and is not a stop of its own. */
  const isFeature = ({ from, to }: Range) => {
    if (intent.accessibility.need === 'wheelchair_parking') return true;
    const clause = between(beginOf(from, words, mentions), endOf(to, words));
    return clause.some((word) => ACCESS.has(word)) || clause.some((word) => PARKING_OF.has(word));
  };

  const missing = mentions.filter(
    (mention) =>
      !recorded.has(mention.category) &&
      !none.some(({ from, to }) => from <= mention.from && mention.to <= to) &&
      !isNegated(mention.from, words, mentions) &&
      !isQuestion(mention.from, words) &&
      !isTimeOfDay(mention) &&
      !(mention.category === 'parking' && isFeature(mention)) &&
      !isPartOfRecorded(mention) &&
      !isForTheGoal(mention),
  );
  return [...new Set(missing.sort((a, b) => a.from - b.from).map(({ category }) => category))];
}

const rangesOf = (phrase: readonly string[], words: readonly Word[]): Range[] =>
  positions(phrase, words).map((from) => ({ from, to: from + phrase.length }));

export function isQuestion(at: number, words: readonly Word[]): boolean {
  const end = words.findIndex(({ word }, i) => i >= at && SENTENCE_ENDS.has(word));
  if (words[end]?.word !== '?') return false;
  const begin = words.findLastIndex(({ word }, i) => i < at && SENTENCE_ENDS.has(word)) + 1;
  const isRequest = words.slice(begin, at).some(({ word }, i) => {
    const before = words[begin + i - 1]?.word ?? '.';
    const isFirst = i === 0 || ENDS.has(before) || before === 'and';
    return isFirst && ASKS_FOR.has(word) && words[begin + i + 1]?.word === 'you';
  });
  if (isRequest) return false;
  // "Is there a pharmacy on the way?" asks for one.
  return ASKS.has(words[begin]?.word ?? '') && words[begin + 1]?.word !== 'there';
}

// ---- the part of a sentence that a word belongs to ----

/**
 * Where the part that holds `at` begins. "And" ends a part only before a word that begins something
 * new, and a comma does not in a list: "no gas, coffee or food".
 */
function beginOf(at: number, words: readonly Word[], items: readonly Range[]): number {
  const isItem = (i: number) => items.some(({ from, to }) => from <= i && i < to);
  for (let i = at - 1; i >= 0; i -= 1) {
    const word = words[i]?.word ?? '';
    const isList =
      word === ',' &&
      isItem(i - 1) &&
      words
        .slice(i + 1, at)
        .every(
          (next, k) =>
            ARTICLES.has(next.word) || /^(?:and|or|,)$/.test(next.word) || isItem(i + 1 + k),
        );
    if (ENDS.has(word) && !isList) return i + 1;
    if ((word === 'and' || word === '&') && BEGINS.has(words[i + 1]?.word ?? '')) return i + 1;
  }
  return 0;
}

function endOf(at: number, words: readonly Word[]): number {
  const end = words.findIndex(({ word }, i) => i >= at && (ENDS.has(word) || word === 'and'));
  return end < 0 ? words.length : end;
}

export function isNegated(at: number, words: readonly Word[], items: readonly Range[]): boolean {
  const begin = beginOf(at, words, items);
  return words
    .slice(begin, at)
    .some(
      ({ word }, i) => NEGATIONS.has(word) && !AFTER_A_LIMIT.has(words[begin + i + 1]?.word ?? ''),
    );
}

// ---- wishes ----

/** Read with hyphens, which tell "a drive-through" from "drive through the park". */
function otherWishes(words: readonly Word[]): Pick<LeftOut, 'wishes' | 'avoidsTolls'> {
  const find = (list: readonly string[][]) => list.flatMap((phrase) => rangesOf(phrase, words));
  const roads = [...find(TOLLS), ...find(HIGHWAYS)];
  const isWanted = ({ from }: Range) => !isNegated(from, words, []);
  /** "Don't avoid tolls" and "I don't mind tolls" are no such wish. */
  const isAvoided = ({ from, to }: Range) => {
    if (words.slice(to, to + 2).some(({ word }) => word === 'free')) return true;
    const begin = beginOf(from, words, roads);
    const before = words.slice(begin, from).map(({ word }) => word);
    const avoid = before.findIndex((word) => AVOIDS.has(word));
    if (avoid >= 0) return !isNegated(begin + avoid, words, roads);
    const isRefused = isNegated(from, words, roads) || STAY_OFF.test(before.join(' '));
    return isRefused && !before.some((word) => INDIFFERENT.has(word));
  };
  // Without the hyphen only where it cannot be the verb: "a drive through coffee shop".
  const kinds = kindMentions(words);
  const spaced = find([['drive', 'through']]).filter(({ to }) => {
    const next = words[to]?.word ?? '.';
    return ENDS.has(next) || kinds.some(({ from }) => from === to);
  });
  const wishes = [
    ...(find(QUIET).some(isWanted) ? ['quiet'] : []),
    ...(find(HIGHWAYS).some(isAvoided) ? ['avoiding highways'] : []),
    ...(find(PATIO).some(isWanted) ? ['patio'] : []),
    ...(find(WIFI).some(isWanted) ? ['wifi'] : []),
    ...([...find(DRIVE_THROUGH), ...spaced].some(isWanted) ? ['drive-through'] : []),
  ];
  return { wishes, avoidsTolls: find(TOLLS).some(isAvoided) };
}

// ---- what the user reads ----

/** The most stops that can be recorded (tools/definitions.ts). */
export const MAX_STOPS = 3;

const STOP_NAMES: Readonly<Record<Category, string>> = {
  fuel: 'gas',
  coffee: 'coffee',
  pharmacy: 'pharmacy',
  grocery: 'grocery',
  restaurant: 'restaurant',
  ev_charging: 'charging',
  parking: 'parking',
  atm: 'ATM',
};

/** One sentence for each kind, and once why there may be no room for it. */
export function missingStopNotes(categories: readonly Category[], recordedStops: number): string[] {
  const notes = categories.map(
    (category) =>
      `You mentioned ${STOP_NOUNS[category]}, but this plan has no ${STOP_NAMES[category]} stop.`,
  );
  const last = notes.pop();
  if (last === undefined) return [];
  return [
    ...notes,
    recordedStops >= MAX_STOPS ? `${last} Trips can have up to ${MAX_STOPS} stops.` : last,
  ];
}

/** Our words for them, never the user's. */
export const uncheckedNotes = (wishes: readonly string[]): string[] =>
  wishes.length === 0 ? [] : [`Not checked: ${wishes.join(', ')}.`];
