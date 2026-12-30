// What the model recorded and the user's words do not show. It is planned all the same, because an
// unusual wording ("caffeine fix") cannot be told from an invention, but every plan says so and the
// user decides. Words are compared, not meaning: "don't stop for gas" counts as a mention of gas.
import { Category, type AccessibilityNeed, type FuelType } from '@wayfinder/shared';
import { CATEGORY_WORDS } from './categoryWords.js';
import { destinationTokens, phraseTokens, stopNameWords, type TokenRange } from './grounding.js';
import { isCategory, kindsOf, type StopKind } from './stopKind.js';
import type { TimeReading } from './timeExpressions.js';
import type { Intent } from './tools/definitions.js';

/** More ways to ask for a stop. They count here only, not for the order or length of a stop. */
const MORE_CATEGORY_WORDS: Readonly<Record<Category, readonly string[]>> = {
  fuel: ['gas stations', 'petrol stations', 'refuel', 'fill up', 'diesel', 'unleaded'],
  coffee: ['coffees', 'coffee shops', 'cafes', 'cafés', 'espresso', 'latte'],
  pharmacy: ['pharmacies', 'drugstores', 'prescription', 'medicine'],
  grocery: ['grocery stores', 'supermarkets'],
  restaurant: ['restaurants', 'meal', 'brunch', 'supper', 'fast food', 'bite to eat'],
  ev_charging: ['chargers', 'recharge', 'charging stations'],
  parking: ['place to park', 'somewhere to park', 'park the car', 'park my car'],
  atm: ['atms', 'bank', 'withdraw'],
};
const set = (words: string) => new Set(words.split(' '));
/** Said of several stops at once. Every other phrase means one. */
const PLURALS = new Set([
  ...['gas stations', 'petrol stations', 'coffees', 'coffee shops', 'cafes', 'cafés'],
  ...['pharmacies', 'drugstores', 'grocery stores', 'supermarkets', 'restaurants', 'chargers'],
  ...['charging stations', 'atms'],
]);
/** After the word for a stop they make it several too: "gas stops", "parking lots". */
const PLURAL_NOUNS = set('stops stations places shops stores lots garages machines');
const NUMBERS = 'zero one two three four five six seven eight nine ten'.split(' ');
const AMOUNTS: Readonly<Record<string, number>> = { both: 2, couple: 2, few: 3, several: 3 };
/** They may stand between a number and the word for a stop: "two quick coffees". */
const LINKS = set('of the my more other extra different separate quick short');
/** "Two stops to get gas", "gas at 2 stations". "Exit 5 for gas" gives no number of stops. */
const COUNTED = set('times stops places stations shops stores');
const HOW_OFTEN: Readonly<Record<string, number>> = { once: 1, twice: 2 };
const CLAUSE_ENDS = set('and then plus but also before after & + , . : ; ! ?');
/** Two mentions are two stops only with one of these in between. "Fill up with gas" is one. */
const SEPARATORS = set('and then plus also before after another second again & + , . ; ! ? \0');
/** "And another on the way back", "a second time": one more, without saying again of what. */
const AFTER_ONE_MORE = set('one time on at later before after near , . ; ! ?');

const ACCESSIBILITY_WORDS = [
  ...['wheelchair', 'wheelchairs', 'accessible', 'accessibility', 'disabled', 'disability'],
  ...['handicap', 'handicapped', 'mobility', 'step free', 'ramp', 'ramps'],
];
const FUEL_WORDS: Readonly<Record<FuelType, readonly string[]>> = {
  regular_unleaded: ['regular', 'unleaded', '87 octane'],
  midgrade: ['midgrade', 'mid grade', '89 octane'],
  premium: ['premium', 'supreme', '91 octane', '93 octane', '94 octane'],
  diesel: ['diesel'],
};

export interface Unstated {
  /** One for each recorded stop. */
  stops: readonly boolean[];
  accessibility: boolean;
  fuelType: boolean;
}

/** Whether the user's words are about it at all, in whatever sense: "not diesel" is. */
export interface SpeaksOf {
  accessibility: boolean;
  fuelType: boolean;
  tolls: boolean;
}

export interface Word {
  word: string;
  /** Part of a clock time or a length of time, so no number of stops. */
  isTime: boolean;
}
/** Words `from` to `to` (not included) ask for a stop. */
interface Mention {
  category: StopKind;
  from: number;
  to: number;
  isPlural: boolean;
  isName: boolean;
}
/** Words `from` to `to` say how many stops, or how often. */
interface Quantity {
  from: number;
  to: number;
  amount: number;
  isHowOften: boolean;
}

/** `names`: of the destination and the stops. "Premium Coffee" is no wish for premium fuel. */
export function unstatedItems(
  intent: Intent,
  reading: TimeReading,
  names: readonly TokenRange[] = [],
): Unstated {
  const destination = destinationTokens(
    intent.destination_query,
    reading,
    intent.stops.flatMap(({ place_query }) => place_query ?? []),
  );
  // The name of the destination asks for nothing: "Diesel Cafe" is no wish for fuel or coffee.
  const words = wordsOutside(destination ? [destination] : [], reading).map(({ word, at }) => ({
    word,
    isTime: reading.spans.some(({ type, from, to }) => type !== 'day' && from <= at && at < to),
  }));
  const wishes = wordsOutside([...(destination ? [destination] : []), ...names], reading);
  const says = (phrases: readonly string[]) =>
    phrases.some((phrase) => positions(phrase.split(' '), wishes).length > 0);
  const { need } = intent.accessibility;
  const { type } = intent.fuel_type;
  return {
    stops: unstatedStops(intent.stops, words, reading),
    accessibility: need !== null && !says(ACCESSIBILITY_WORDS),
    fuelType: type !== null && !says(FUEL_WORDS[type]),
  };
}

/** The words of the user, with a blank for each one that belongs to a name. */
const wordsOutside = (names: readonly TokenRange[], { tokens }: TimeReading) =>
  tokens
    .map(({ word }, at) => {
      const isName = names.some(({ from, to }) => from <= at && at < to);
      return { word: isName ? '\0' : word, isTime: false, at };
    })
    .filter(({ word }) => word !== '-');

export const TOLL_WORDS = ['toll', 'tolls', 'tollway', 'tollways'];

/** Of the words of the user alone, so it holds also for what the assistant did not record. */
export function speaksOf(reading: TimeReading, names: readonly TokenRange[] = []): SpeaksOf {
  const words = wordsOutside(names, reading);
  const ends = (phrases: readonly string[]) =>
    phrases.flatMap((phrase) => {
      const parts = phrase.split(' ');
      return positions(parts, words).map((from) => from + parts.length);
    });
  // "My regular coffee" is about coffee.
  const others = kindMentions(words).filter(({ category }) => category !== 'fuel');
  return {
    accessibility: ends(ACCESSIBILITY_WORDS).length > 0,
    fuelType: ends(Object.values(FUEL_WORDS).flat()).some(
      (end) => !others.some(({ from }) => from === end),
    ),
    tolls: ends(TOLL_WORDS).length > 0,
  };
}

// What a "no" belongs to. Read in the sentence with "#" for the words of one need and "," wherever
// punctuation stands. Apostrophes are gone: "don't" is "dont".
const NO = 'no|not|dont|without|never|doesnt|wont|nor';
/** They may stand between a "no" and its need: "I don't need a", "it does not have to be". */
const WITH_A_NO =
  'a|an|any|the|my|our|it|need|want|have|having|to|be|been|care|about|mind|worry|bother|with|' +
  'for|in|use|using|look|looking|get|take|buy|put|fill|up|require|of|special|particular|more|' +
  'longer|necessarily|really|#';
/** The last "no" of the clause, right before the need or with only such words in between. */
const NO_BEFORE = new RegExp(`^(|.* )(${NO}) ((?:(?:${WITH_A_NO}) )*)$`);
/** A plain "no" before any other word is an answer: "no it needs to be". */
const AFTER_PLAIN_NO = /^(?:$|(?:#|need|special|particular|more|longer) )/;
/** They turn a "no" around, or make it a condition: "I can't go in without a ramp". */
const TURNED = new RegExp(
  `\\b(?:${NO}|cant|cannot|couldnt|shouldnt|wouldnt|isnt|arent|avoid|avoiding|if|unless)\\b`,
);
const NOT_NEEDED = '(?:not|dont|doesnt|never) (?:needed|necessary|required|important|matter)';
/** "Wheelchair access is not needed", "wheelchair access? No, without it". */
const NO_AFTER = new RegExp(
  '^(?: (?:access|accessible|entrance|parking|fuel|gas|#))*' +
    `(?:(?: (?:is|are|was|does|do|really))* ${NOT_NEEDED}\\b|` +
    `(?: (?:,|no))* (?:${NOT_NEEDED}|without (?:it|that))(?= ,|$))`,
);

/**
 * Each mention of the phrases, true where a "no" belongs to it. "Wheelchair access and no detour"
 * has a "no" for something else. Where it is not certain, the answer is false.
 */
function denials(phrases: readonly string[], words: readonly Word[]): boolean[] {
  const need = new Set(
    phrases.flatMap((phrase) => {
      const parts = phrase.split(' ');
      return positions(parts, words).flatMap((from) => parts.map((_, i) => from + i));
    }),
  );
  const read = words.map(({ word }, at) => {
    if (need.has(at)) return '#';
    return /[\p{L}\p{N}\0]/u.test(word) ? word.replace(/['’]/g, '') : ',';
  });
  return [...need].map((at) => {
    const clause = read.slice(read.lastIndexOf(',', at) + 1, at).map((word) => `${word} `);
    const [, earlier = '', no, between = ''] = NO_BEFORE.exec(clause.join('')) ?? [];
    const isBefore = no !== undefined && !TURNED.test(earlier);
    if (isBefore && (no !== 'no' || AFTER_PLAIN_NO.test(between))) return true;
    return NO_AFTER.test(['', ...read.slice(at + 1)].join(' '));
  });
}

/**
 * The same for a sentence of which nothing about these is recorded. A word for one of them is then
 * against the saved value only with a "no" of its own each time, or when it names another fuel.
 */
export function speaksAgainst(
  reading: TimeReading,
  names: readonly TokenRange[],
  saved: FuelType | null,
): SpeaksOf {
  const about = speaksOf(reading, names);
  const words = wordsOutside(names, reading); // "No Frills" is no "no"
  const isDenied = (phrases: readonly string[]) => {
    const found = denials(phrases, words);
    return found.length > 0 && found.every(Boolean);
  };
  const own = saved ? FUEL_WORDS[saved] : [];
  const others = Object.values(FUEL_WORDS).filter((phrases) => phrases !== own);
  const namesIt = denials(own, words).length > 0;
  const namesAnother = others.some((phrases) => denials(phrases, words).includes(false));
  return {
    accessibility: about.accessibility && isDenied(ACCESSIBILITY_WORDS),
    fuelType: about.fuelType && (isDenied(own) || (!namesIt && namesAnother)),
    tolls: false, // a new stop belongs to a trip, which has settled that
  };
}

export const positions = (phrase: readonly string[], words: readonly Word[]): number[] =>
  words.flatMap((_, at) => (phrase.every((word, i) => words[at + i]?.word === word) ? [at] : []));

/** Each recorded stop uses up one that was asked for, those with a name first. The rest is extra. */
function unstatedStops(
  stops: Intent['stops'],
  words: readonly Word[],
  reading: TimeReading,
): boolean[] {
  const kinds = kindsOf(stops);
  const named = stops.map(({ place_query: query }, i): Mention[] => {
    const category = kinds[i];
    const at = query ? phraseTokens(query, reading)[0] : undefined;
    if (!query || !category || !at || stopNameWords(query, category).length === 0) return [];
    const name = reading.tokens
      .slice(at.from, at.to)
      .flatMap(({ word }) => (word === '-' ? [] : word));
    return positions(name, words).map((from) => ({
      category,
      from,
      to: from + name.length,
      isPlural: false,
      isName: true,
    }));
  });
  const mentions = [...kindMentions(words), ...named.flat()].sort((a, b) => a.from - b.from);
  const quantities = quantitiesOf(words, mentions);
  const flags = stops.map(() => true);
  for (const category of new Set(kinds)) {
    const own = kinds.flatMap((kind, i) => (kind === category ? [i] : []));
    const isNamed = (i: number) => (named[i] ?? []).length > 0;
    const namedFirst = [...own.filter(isNamed), ...own.filter((i) => !isNamed(i))];
    const asked = stopsAskedFor(category, mentions, quantities, words);
    for (const i of namedFirst.slice(0, asked)) flags[i] = false;
  }
  return flags;
}

/** Every word for a kind of stop, of all kinds. */
export function kindMentions(words: readonly Word[]): (Mention & { category: Category })[] {
  return Category.options.flatMap((category) =>
    [...CATEGORY_WORDS[category], ...MORE_CATEGORY_WORDS[category]].flatMap((phrase) => {
      const { length } = phrase.split(' ');
      return positions(phrase.split(' '), words).map((from) => {
        const to = from + length;
        const isPlural = PLURALS.has(phrase) || PLURAL_NOUNS.has(words[to]?.word ?? '');
        return { category, from, to, isPlural, isName: false };
      });
    }),
  );
}

/** How many stops of this kind the words ask for. */
function stopsAskedFor(
  category: StopKind,
  mentions: readonly Mention[],
  quantities: ReadonlyMap<Mention, readonly number[]>,
  words: readonly Word[],
): number {
  // Mentions that nothing separates are about the same stop, as in "gas at Irving".
  const groups: Mention[][] = [];
  for (const next of mentions.filter((mention) => mention.category === category)) {
    const group = groups.at(-1);
    const end = Math.max(-1, ...(group ?? []).map(({ to }) => to));
    const apart = words.slice(end, next.from).some(({ word }) => SEPARATORS.has(word));
    if (!group || (next.from >= end && apart)) groups.push([next]);
    else group.push(next);
  }
  const oneMore = words.filter(({ word }, at) => {
    const next = words[at + 1]?.word;
    const isMore =
      word === 'another' || (word === 'second' && ['a', 'the'].includes(words[at - 1]?.word ?? ''));
    if (!isMore || (next !== undefined && !AFTER_ONE_MORE.has(next))) return false;
    return nearest({ from: at, to: at + 1 }, before(at, mentions))?.category === category;
  });
  const sizes = groups.map((group) => {
    const amounts = group.flatMap((mention) => quantities.get(mention) ?? []);
    // A plural without a number is at least two.
    const unsaid = group.some(({ isPlural }) => isPlural) ? 2 : 1;
    return Math.max(
      ...(amounts.length > 0 ? amounts : [unsaid]),
      // Two names in a row are two places. One name inside another is not.
      group.filter(
        ({ isName, from }, i) =>
          isName && !group.slice(0, i).some((other) => other.isName && from < other.to),
      ).length,
    );
  });
  return sizes.reduce((sum, size) => sum + size, oneMore.length);
}

const before = (at: number, mentions: readonly Mention[]) => mentions.filter(({ to }) => to <= at);

/** With two equally near, the one after "two", and the one before "twice". */
function nearest(
  { from, to }: Pick<Quantity, 'from' | 'to'>,
  mentions: readonly Mention[],
  prefersBefore = true,
): Mention | undefined {
  const distance = (mention: Mention) =>
    mention.to <= from ? from - mention.to : Math.max(0, mention.from - to);
  const side = (mention: Mention) => (mention.to <= from === prefersBefore ? 0 : 1);
  return [...mentions].sort((a, b) => distance(a) - distance(b) || side(a) - side(b))[0];
}

/**
 * Gives each quantity to the nearest word for a stop in its clause, of whatever kind, and to no
 * other. "Twice" in a clause of its own is about the last stop before it, unless that one has a
 * quantity already: "Get gas on the way, twice".
 */
function quantitiesOf(
  words: readonly Word[],
  mentions: readonly Mention[],
): Map<Mention, readonly number[]> {
  const given = new Map<Mention, readonly number[]>();
  const left: Quantity[] = [];
  for (const quantity of readQuantities(words, mentions)) {
    const isInClause = ({ from, to }: Mention) =>
      !words
        .slice(Math.min(to, quantity.to), Math.max(from, quantity.from))
        .some(({ word }) => CLAUSE_ENDS.has(word));
    const mention = nearest(quantity, mentions.filter(isInClause), quantity.isHowOften);
    if (mention) given.set(mention, [...(given.get(mention) ?? []), quantity.amount]);
    else if (quantity.isHowOften) left.push(quantity);
  }
  for (const quantity of left) {
    const mention = nearest(quantity, before(quantity.from, mentions));
    if (mention && !given.has(mention)) given.set(mention, [quantity.amount]);
  }
  return given;
}

/** "Two gas stations", "2 stops", "two times", "twice". Any other number counts no stops. */
function readQuantities(words: readonly Word[], mentions: readonly Mention[]): Quantity[] {
  return words.flatMap(({ word, isTime }, from): Quantity[] => {
    const often = HOW_OFTEN[word];
    if (often) return [{ from, to: from + 1, amount: often, isHowOften: true }];
    const number = /^\d{1,2}$/.test(word) ? Number(word) : NUMBERS.indexOf(word);
    const amount = AMOUNTS[word] ?? number;
    if (isTime || amount <= 0) return [];
    let to = from + 1;
    while (LINKS.has(words[to]?.word ?? '')) to += 1;
    const noun = words[to]?.word ?? '';
    if (COUNTED.has(noun)) return [{ from, to: to + 1, amount, isHowOften: noun === 'times' }];
    const isBeforeStop = mentions.some((mention) => mention.from === to);
    return isBeforeStop ? [{ from, to, amount, isHowOften: false }] : [];
  });
}

// ---- what the user reads ----

export const STOP_NOUNS: Readonly<Record<Category, string>> = {
  fuel: 'a gas station',
  coffee: 'a coffee stop',
  pharmacy: 'a pharmacy',
  grocery: 'a grocery store',
  restaurant: 'a restaurant',
  ev_charging: 'EV charging',
  parking: 'parking',
  atm: 'an ATM',
};
export const NEED_NOUNS: Readonly<Record<AccessibilityNeed, string>> = {
  wheelchair_parking: 'wheelchair-accessible parking',
  wheelchair_entrance: 'a wheelchair-accessible entrance',
};

/** `in_plan`: to check before confirming. `no_plan`: there is nothing to confirm. */
type Where = 'in_plan' | 'left_out' | 'no_plan';

const ENDINGS: Readonly<Record<Where, (what: string) => string>> = {
  in_plan: (what) => `Check this ${what} before you confirm.`,
  left_out: () => 'This plan leaves it out.',
  no_plan: () => 'It was taken as part of your request.',
};
const sentence = (thing: string, what: string, where: Where) =>
  `You did not mention ${thing}. ${ENDINGS[where](what)}`;

/** `isExtra`: the user mentioned this kind of stop, but fewer of them. */
export const unstatedStopNote = (kind: StopKind, where: Where, isExtra = false) => {
  const noun = isCategory(kind) ? STOP_NOUNS[kind] : 'a place with this name';
  return sentence(isExtra ? `another ${noun.replace(/^an? /, '')}` : noun, 'stop', where);
};
export const unstatedNeedNote = (need: AccessibilityNeed, where: 'in_plan' | 'no_plan') =>
  sentence(NEED_NOUNS[need], 'requirement', where);
export const unstatedFuelNote = (fuel: FuelType, where: 'in_plan' | 'no_plan') =>
  sentence(`${fuel.replaceAll('_', ' ')} fuel`, 'requirement', where);
