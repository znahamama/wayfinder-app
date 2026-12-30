// Ties the destination to the user's own words, without any model judgement.
//   1. A recorded destination must be a phrase the user typed, and not just the kind of a stop.
//   2. Among the places found for it, only the one that matches the user's text best may be the
//      destination. A tie is the user's to break.
// Both rules compare words. They do not understand meaning: see DECISIONS.
import { AFTER_START, Category, DEVICE_WORDS, endsStart, matchesCategory } from '@wayfinder/shared';
import { exactHaversineMeters } from '../maps/geo.js';
import { hasForbiddenContent, replaceForbidden } from '../maps/sanitize.js';
import { LatLngSchema, type Place } from '../maps/types.js';
import { CATEGORY_WORDS, categoryMentions } from './categoryWords.js';
import { isCategory, type StopCategory, type StopKind } from './stopKind.js';
import { readTimes, type TimeReading, type Token } from './timeExpressions.js';

/** One word. An "&" inside it belongs to it, so "A&W" is never "W". */
const WORD = String.raw`[\p{L}\p{N}\p{M}]+(?:&[\p{L}\p{N}\p{M}]+)*`;
/** "A & W" is "A&W" too, but "Gas & Go" stays two words. */
const SPACED_AND = /(?<![\p{L}\p{N}\p{M}&])(\p{L})\s+&\s+(?=\p{L}(?![\p{L}\p{N}\p{M}&]))/gu;

/** Words: NFKC, lower case, apostrophes dropped, other punctuation but an inner "&" separates. */
export function tokens(text: string): string[] {
  return (
    text
      .normalize('NFKC')
      .toLowerCase()
      .replace(/['’‘ʼ`]/g, '')
      .replace(SPACED_AND, '$1&')
      .match(new RegExp(WORD, 'gu')) ?? []
  );
}

/** What the model may read: the request without links, emails, coordinates or identifiers. */
export function redactUserText(text: string): string {
  return replaceForbidden(text, '[removed]');
}

/** Where `phrase` occurs in `words` as one unbroken run: the index of each first word. */
function occurrences(phrase: readonly string[], words: readonly string[]): number[] {
  if (phrase.length === 0) return [];
  return words.flatMap((_, at) => (phrase.every((word, i) => words[at + i] === word) ? [at] : []));
}

/** `query` is one continuous phrase of the user's text. A redacted part interrupts a phrase. */
export function isGrounded(query: string, userText: string): boolean {
  const phrase = tokens(query);
  return replaceForbidden(userText, '\0')
    .split('\0')
    .some((part) => occurrences(phrase, tokens(part)).length > 0);
}

/** A word with its apostrophes, or single letters joined by a spaced "&". */
const TYPED_WORD = new RegExp(
  String.raw`(?<![\p{L}\p{N}\p{M}&])\p{L}\s+&\s+\p{L}(?![\p{L}\p{N}\p{M}&])|${WORD}(?:['’‘ʼ\x60]+${WORD})*`,
  'gu',
);

/** Tokens `from` to `to` (not included). */
export interface TokenRange {
  from: number;
  to: number;
}

/** Everywhere the phrase stands in a reading of the same text, as token positions. */
export function phraseTokens(
  query: string,
  { text, tokens: read }: Pick<TimeReading, 'text' | 'tokens'>,
): TokenRange[] {
  const words = typedWords(text);
  const phrase = tokens(query);
  return occurrences(
    phrase,
    words.map(({ word }) => word),
  ).flatMap((at) => {
    const [start, end] = [words[at]?.start ?? 0, words[at + phrase.length - 1]?.end ?? 0];
    if (hasForbiddenContent(text.slice(start, end))) return [];
    return {
      from: read.findIndex((token) => token.end > start),
      to: read.findLastIndex((token) => token.start < end) + 1,
    };
  });
}

/**
 * Where the destination stands in a reading of the same text. Not inside the longer name of a stop,
 * when it stands somewhere else too: "the Esso on Elm Road, then take me to Esso".
 */
export function destinationTokens(
  query: string,
  reading: Pick<TimeReading, 'text' | 'tokens'>,
  stopNames: readonly string[] = [],
): TokenRange | undefined {
  const found = phraseTokens(query, reading);
  const names = stopNames.flatMap((name) => phraseTokens(name, reading));
  const isPartOfAName = ({ from, to }: TokenRange) =>
    names.some((name) => name.from <= from && to <= name.to && to - from < name.to - name.from);
  return found.find((range) => !isPartOfAName(range)) ?? found[0];
}

interface TypedWord {
  word: string;
  start: number;
  end: number;
}

/** Every word with its place in the text, or none when the two cannot be brought together. */
function typedWords(userText: string): TypedWord[] {
  const words = [...userText.matchAll(TYPED_WORD)].flatMap(({ 0: run, index }) =>
    tokens(run).map((word) => ({ word, start: index, end: index + run.length })),
  );
  // Normalization can merge or split words across these runs; then the offsets mean nothing.
  const same = words.map(({ word }) => word).join(' ') === tokens(userText).join(' ');
  return same ? words : [];
}

/** The same phrase exactly as the user typed it, or undefined when it cannot be located. */
export function originalPhrase(query: string, userText: string): string | undefined {
  const words = typedWords(userText);
  const typed = words.map(({ word }) => word);
  const phrase = tokens(query);
  return occurrences(phrase, typed)
    .map((at) => userText.slice(words[at]?.start, words[at + phrase.length - 1]?.end))
    .find((text) => !hasForbiddenContent(text));
}

// ---- starting point ----

export const ABBREVIATED: ReadonlySet<string> = new Set(['st', 'mt', 'dr']);
/** "And I'm at ...": the user says this about now. After "when" or "tell her" they do not. */
const BEFORE_I_AM = new Set(
  'and but so because since as hi hey hello ok okay well yes please now currently'.split(' '),
);
const ADVERBS = new Set('now currently still just already here'.split(' '));

/**
 * Where the words begin that make what follows `words[at]` the starting point: "from", "I'm at",
 * "I am in", "starting at", "leaving". Undefined for "meet me at", "I need to be at", "when I'm at"
 * and "she is leaving". Punctuation in `words` has no letter.
 */
export function startCue(words: readonly string[], at: number): number | undefined {
  const last = words[at];
  if (last === 'from') return at;
  if (last !== 'at' && last !== 'in' && last !== 'leaving') return undefined;
  const opens = (i: number) => {
    const before = words[i - 1];
    return before === undefined || !/[\p{L}\p{N}]/u.test(before) || BEFORE_I_AM.has(before);
  };
  const cue = ADVERBS.has(words[at - 1] ?? '') ? at - 2 : at - 1;
  const word = words[cue];
  if (last === 'at' && word === 'starting') return words[cue - 1] === 'not' ? undefined : cue;
  if (last === 'at' && word === 'start') return opens(cue) ? cue : undefined;
  // "I'm" and "we're" have lost their apostrophe.
  if ((word === 'im' || word === 'were') && opens(cue)) return cue;
  const isTwoWords =
    (word === 'am' && words[cue - 1] === 'i') || (word === 'are' && words[cue - 1] === 'we');
  if (isTwoWords && opens(cue - 1)) return cue - 1;
  return last === 'leaving' && opens(at) ? at : undefined;
}

/**
 * The user's own words for the starting point, when the text says that they start there and has one
 * of `names` in full. Another place, also one whose name only begins the same, gives undefined.
 */
export function namedStart(userText: string, names: readonly string[]): string | undefined {
  const { text, read, words } = startWords(userText);
  for (const phrase of names.map(tokens)) {
    for (const at of occurrences(phrase, words)) {
      const before = words[at - 1] === 'the' ? at - 2 : at - 1;
      const next = words[at + phrase.length] ?? '';
      if (startCue(words, before) === undefined) continue;
      if (next !== '' && !endsStart(words, at + phrase.length)) continue;
      // "I'm at the mall by 5" is where they have to be.
      if (next === 'by' && words[before] !== 'from') continue;
      return text.slice(read[at]?.start, read[at + phrase.length - 1]?.end);
    }
  }
  return undefined;
}

/** The text as `startCue` reads it: a word for each token, and none for punctuation. */
function startWords(userText: string) {
  const { text, tokens: all, spans } = readTimes(userText);
  const isPart = ({ raw }: Token, i: number) => {
    const [before, after] = [all[i - 1], all[i + 1]];
    // The dot of "St. John's" ends nothing, and neither does the hyphen of "Wal-Mart".
    if (raw === '.') return ABBREVIATED.has(before?.word ?? '');
    return raw === '-' && before?.end === all[i]?.start && after?.start === all[i]?.end;
  };
  const kept = all.flatMap((token, i) => (isPart(token, i) ? [] : [i]));
  const read = kept.flatMap((i) => all[i] ?? []);
  return {
    text,
    read,
    words: read.map(({ raw, kind }) => (kind === 'punctuation' ? '' : tokens(raw).join(' '))),
    /** The word belongs to a time or to a day: "at 5", "tomorrow". */
    isTime: (at: number) =>
      spans.some(
        (span) =>
          (span.type !== 'day' || !span.inName) &&
          span.from <= (kept[at] ?? -1) &&
          (kept[at] ?? -1) < span.to,
      ),
  };
}

// ---- a starting point that nobody has set yet ----

/** What the user calls their start, before anything was looked up. */
export type StartPhrase =
  | { kind: 'device'; typed: string }
  | {
      /** `own`: "home", "work" and what begins with "my". It is never searched for by its words. */
      kind: 'own' | 'name';
      typed: string;
      /** With more of the text, where "to" or "and" may be a part of the name. */
      longer?: string;
      /** "I'm in" and "leaving" are often said of something else than a place. */
      isUnsure: boolean;
    };

/** Before "from": the words of a trip. After any other word it may be "a gift from Costco". */
export const BEFORE_A_START: ReadonlySet<string> = new Set(
  (
    'start starting leave leaving trip drive driving route go going heading headed me us ' +
    'directions travel ride'
  ).split(' '),
);
/** "I'm in need of gas" and "I'm in a hurry" are not where the user is. */
export const NO_PLACE: ReadonlySet<string> = new Set(
  'need search want dire desperate hurry rush'.split(' '),
);
const IS_OWN = new Set(['my', 'our']);
/** Such a word before the cue makes it no start of this trip: "not from home", "she is going from". */
const NOT_THIS_TRIP = new Set(
  'not dont never cannot cant wont isnt arent without instead no he she they hes shes theyre is was who'.split(
    ' ',
  ),
);
/** A phrase that begins like this names no particular place. */
const NOT_A_NAME = new Set(
  'a an any some one another there near around outside somewhere anywhere under behind it that this me you him her them now then early soon late today'.split(
    ' ',
  ),
);
/** With one of these the phrase is a sentence: "the road from the airport is closed". */
export const IN_A_SENTENCE: ReadonlySet<string> = new Set(
  (
    'is are was were be been am has have had will would can could should may must do does did when if ' +
    'because since while i im ill id we you he she they it take get give need want let show find'
  ).split(' '),
);
/** Between "to" and "from" stands one place only: "to Avalon Mall from here". */
export const NO_GOAL: ReadonlySet<string> = new Set(
  'grab pick buy collect order fetch drop see eat pickup deliver meet have a an some'.split(' '),
);
/** A name of more words is a sentence that was read wrongly. */
const MAX_START_WORDS = 10;

/**
 * The words that say where this trip starts, with the cues and the ends of `namedStart`, so that the
 * place found for them is recognised as the settled start. Undefined when no start is named, when two
 * are, and whenever it is not certain.
 */
export function startPhrase(userText: string): StartPhrase | undefined {
  const { text, read, words, isTime } = startWords(userText);
  const typedAt = (from: number, to: number) =>
    text.slice(read[from]?.start, read[to - 1]?.end).trim();

  const found = words.flatMap((cue, at): StartPhrase[] => {
    const begins = startCue(words, at);
    if (begins === undefined || (cue === 'from' && !isTripFrom(words, at, isTime))) return [];
    if (
      clauseBefore(words, begins)
        .slice(-4)
        .some((word) => NOT_THIS_TRIP.has(word))
    )
      return [];
    let from = at + 1;
    if (ADVERBS.has(words[from] ?? '') && words[from] !== 'here') from += 1;
    /** The end of the name that begins at `from`, looked for from `start` on. */
    const endFrom = (start: number) => {
      const length = words
        .slice(start)
        .findIndex((word, i) => word === '' || endsStart(words, start + i));
      return length < 0 ? words.length : start + length;
    };
    const end = endFrom(from);
    const phrase = words.slice(from, end);
    const typed = typedAt(from, end);
    if (phrase.length === 0 || phrase.length > MAX_START_WORDS) return [];
    // "Marks & Spencer" is one name, and half of it is another one.
    if (['&', '/'].includes(read[end]?.raw ?? '')) return [];
    if (DEVICE_WORDS.has(phrase.join(' '))) return [{ kind: 'device', typed }];
    const isPlace = (range: readonly string[]) =>
      !NOT_A_NAME.has(range[0] ?? '') &&
      !range.slice(0, 2).some((word) => NO_PLACE.has(word)) &&
      !range.some((word) => IN_A_SENTENCE.has(word)) &&
      !/ on (?:the|my|our) way/.test(range.join(' ')) &&
      range.some((word) => /\p{L}/u.test(word)) &&
      // "At", "in" and "from" begin what another cue reads: "leaving from", "leaving at 5".
      !['at', 'in', 'on', 'from'].includes(range[0] ?? '');
    if (!isPlace(phrase) || phrase.some((_, i) => isTime(from + i))) return [];
    // The one rule that the assistant is held to as well.
    if (namedStart(userText, [typed]) === undefined) return [];
    if (IS_OWN.has(phrase[0] ?? '') || isHome(phrase) || phrase.join(' ') === 'work') {
      return [{ kind: 'own', typed, isUnsure: false }];
    }
    // "From Port to Port Pharmacy to the mall": only with one more "to" for the way there.
    const next = endFrom(end + 1);
    const isLonger =
      (words[end] === 'to' || words[end] === 'and') &&
      words[next] === 'to' &&
      !STOPWORDS.has(words[end + 1] ?? '') &&
      !NOT_IN_A_NAME.has(words[end + 1] ?? '') &&
      isPlace(words.slice(end + 1, next));
    const name = words[from] === 'the' && phrase.length > 1 && read[from]?.raw === 'the' ? 1 : 0;
    return [
      {
        kind: 'name',
        typed: typedAt(from + name, end),
        ...(isLonger && { longer: typedAt(from + name, next) }),
        isUnsure: cue === 'in' || cue === 'leaving',
      },
    ];
  });
  const [first, ...others] = found;
  const key = ({ typed }: StartPhrase) => tokens(typed).join(' ');
  return first && others.every((other) => key(other) === key(first)) ? first : undefined;
}

/** "Home", "my house", "our place", "the house". A bare "house" or "place" is somebody's. */
const isHome = (words: readonly string[]): boolean =>
  /^(?:(?:my |our |the )?home|(?:my |our |the )(?:house|apartment)|(?:my |our )place)$/.test(
    words.join(' '),
  );
export const meansHome = (typed: string): boolean => isHome(tokens(typed));

/** The words since the last punctuation before `at`. */
function clauseBefore(words: readonly string[], at: number): string[] {
  return words.slice(words.slice(0, at).lastIndexOf('') + 1, at);
}

/** What stands before "from" speaks of a trip, or names where it goes: "to Avalon Mall from here". */
function isTripFrom(
  words: readonly string[],
  at: number,
  isTime: (at: number) => boolean,
): boolean {
  const last = words[at - 1] ?? '';
  if (last === '' || BEFORE_A_START.has(last)) return true;
  if (last === 'home') return words[at - 2] === undefined || leadsTo(words[at - 2] ?? '');
  const begin = at - clauseBefore(words, at).length;
  const to = words.lastIndexOf('to', at - 1);
  if (to < begin || !leadsTo(words[to - 1] ?? '')) return false;
  const goal = words
    .slice(to + 1, at)
    // "To Avalon Mall by 5 from ...": the time is no part of its name.
    .filter((word, i) => !isTime(to + 1 + i) && !(word === 'by' && isTime(to + 2 + i)));
  return (
    goal.length > 0 &&
    !(STOPWORDS.has(goal[0] ?? '') && !['the', 'my', 'our'].includes(goal[0] ?? '')) &&
    !goal.some((word) => NO_GOAL.has(word) || AFTER_START.has(word) || IN_A_SENTENCE.has(word))
  );
}
export const leadsTo = (word: string) =>
  word === '' ||
  BEFORE_A_START.has(word) ||
  /^(?:get|getting|way|head|heading|back|bring)$/.test(word);

// ---- a trip that would end at the device ----

/** Before "to my location" and "back here" stand only such words: "please take me", "I want to go". */
const LEADS_THERE = new Set(
  (
    'please can could would you i we id wed want need like to take bring get drive go going head ' +
    'heading navigate route directions give show me us the way back then now just ok okay hey hi hello'
  ).split(' '),
);
/** What may follow it. Any other word may make it something else: "to my location history". */
const AFTER_THERE = new Set(
  'please now by with without via from for through stop stopping in before avoiding today tonight asap'.split(
    ' ',
  ),
);
/** "And stop for gas" is on the way there. "And the mall" would be one more place to go to. */
const STILL_ON_THE_WAY = new Set('stop get grab pick find avoid'.split(' '));
const MAX_DEVICE_WORDS = 4;

/**
 * The words say that this trip ends where the device is: "to my location", "to where I am", "back
 * here". False whenever it is not certain, also when another place to go to stands behind it.
 */
export function endsAtDevice(userText: string): boolean {
  const { words } = startWords(userText);
  const start = startPhrase(userText);
  const starts = start
    ? ['longer' in start ? start.longer : undefined, start.typed].flatMap((name) =>
        name ? [tokens(name)] : [],
      )
    : [];
  const isLed = (at: number) => {
    const before = words.slice(0, at);
    // "Take me from Memorial University to my location".
    if (starts.some((name) => occurrences(name, before).includes(at - name.length))) return true;
    const cut = before.findLastIndex((word) => word === '' || word === 'and' || word === 'then');
    const own = before.slice(cut + 1);
    if (!own.every((word) => LEADS_THERE.has(word))) return false;
    // "Then back here" says nobody's trip. The beginning of the request has to say whose it is.
    return (
      own.includes('me') ||
      own.includes('us') ||
      words[0] === 'from' ||
      LEADS_THERE.has(words[0] ?? '')
    );
  };
  return words.some((word, at) => {
    const from = at + 1;
    const isBack = word === 'back' && words[from] === 'here';
    if ((word !== 'to' && !isBack) || !isLed(at)) return false;
    const lengths = Array.from({ length: MAX_DEVICE_WORDS }, (_, i) => MAX_DEVICE_WORDS - i);
    const length = lengths.find((n) => DEVICE_WORDS.has(words.slice(from, from + n).join(' ')));
    if (length === undefined) return false;
    const rest = words.slice(from + length);
    const [next = '', second = ''] = rest;
    const goesOn = next === 'and' && !STILL_ON_THE_WAY.has(second);
    if (goesOn || (next !== '' && next !== 'and' && !AFTER_THERE.has(next))) return false;
    return !rest.some((later, i) => later === 'then' || (later === 'to' && isGoal(rest[i - 1])));
  });
}
/** Before "to": another place to go to follows. "I need to be there" has none. */
const isGoal = (word = '') => word === 'and' || leadsTo(word);

// ---- named stops ----

/** As addresses write them. */
const SHORT: Readonly<Record<string, string>> = {
  road: 'rd',
  street: 'st',
  saint: 'st',
  avenue: 'ave',
  boulevard: 'blvd',
  crescent: 'cres',
  highway: 'hwy',
  parkway: 'pkwy',
  lane: 'ln',
  court: 'ct',
  place: 'pl',
  drive: 'dr',
  square: 'sq',
  terrace: 'terr',
  mount: 'mt',
  centre: 'center',
  theatre: 'theater',
};
/** One spelling for a word that is written in several ways, also without its accents. */
export const shorten = (word: string) => {
  const plain = word.normalize('NFD').replace(/\p{M}/gu, '').normalize('NFC');
  return SHORT[plain] ?? plain;
};

/**
 * The words that tell the named place from others of its kind. Empty for "a gas station", and for a
 * stop of no such kind that is only "a mall".
 */
export function stopNameWords(query: string, kind: StopCategory | StopKind): string[] {
  if (!isCategory(kind)) return destinationNameWords(query);
  return [...meaningfulTokens(query, [kind])].map(shorten);
}

/** Places to eat and drink that Google also knows under another type than the one recorded. */
const EATING =
  /_restaurant$|^(?:restaurant|cafe|coffee_shop|coffee_stand|coffee_roastery|tea_house|bakery|donut_shop|bagel_shop|dessert_shop|sandwich_shop|deli|diner|bistro|bar_and_grill|pub|meal_takeaway|meal_delivery)$/;
const GROCERY =
  /^(?:supermarket|hypermarket|grocery_store|\w+_grocery_store|food_store|market|farmers_market|warehouse_store|department_store|discount_store|discount_supermarket|convenience_store)$/;
/**
 * The other types that a place with the very name may have. None for the kinds where the type is
 * what the user needs there: nobody can say that such a place has gas, medicine or a charger.
 */
const RELATED: Readonly<Partial<Record<Category, RegExp>>> = {
  coffee: EATING,
  restaurant: EATING,
  grocery: GROCERY,
};
const withoutThe = (words: readonly string[]) => (words[0] === 'the' ? words.slice(1) : [...words]);

/**
 * The place can be the stop the user named. Every word they typed is in its name or address, and
 * its name begins with one of them: "Sobeys" is no "Pickup by Sobeys", and no shop on Sobeys Street.
 * Its type has to fit the kind of stop. A related type is enough only when the user typed the whole
 * name: a "Tim Hortons" listed as a restaurant is the coffee stop, a "Tim Hortons Hall" is not.
 */
export function isNamedStop(
  query: string,
  category: Category,
  place: Pick<Place, 'name' | 'shortAddress' | 'types' | 'primaryType'>,
): boolean {
  const words = stopNameWords(query, category);
  const typed = new Set(tokens(query).map(shorten));
  const own = withoutThe(tokens(place.name)).map(shorten);
  if (words.length === 0 || !hasWords(place, words) || !typed.has(own[0] ?? '')) return false;
  if (matchesCategory(category, place)) return true;
  const isRelated = [place.primaryType, ...(place.types ?? [])].some(
    (type) => type && RELATED[category]?.test(type),
  );
  return isRelated && own.every((word) => typed.has(word));
}

/**
 * The places that can be the named stop. Those with every word count alone, also words for a kind:
 * "The Bagel Cafe" is not Bagel House when both are there.
 */
export function namedStops<
  T extends Pick<Place, 'name' | 'shortAddress' | 'types' | 'primaryType'>,
>(places: readonly T[], query: string, category: Category): T[] {
  const named = places.filter((place) => isNamedStop(query, category, place));
  const all = [...meaningfulTokens(query, [])].map(shorten);
  const complete = named.filter((place) => hasWords(place, all));
  return complete.length > 0 ? complete : named;
}

/**
 * The places that can be a stop which is known by its name alone. The words count as for a
 * destination, and the name begins with one of them as for any named stop, so that a shop in Village
 * Mall is not that mall. The whole name wins. A name that also says a kind of stop, which the user
 * did not type, comes last: "Costco" is Costco Wholesale and not Costco Gas.
 */
export function placesOfName<
  T extends Pick<Place, 'name' | 'shortAddress' | 'types' | 'primaryType'>,
>(places: readonly T[], query: string): T[] {
  if (destinationNameWords(query).length === 0) return [];
  const typed = new Set(tokens(query).map(shorten));
  const begins = places.filter(({ name }) =>
    typed.has(withoutThe(tokens(name)).map(shorten)[0] ?? ''),
  );
  const named = namedOrMall(begins, (place) => isNamedDestination(query, place), query);
  const whole = named.filter((place) => isWholeName(query, place));
  if (whole.length > 0) return whole;
  const plain = named.filter(({ name }) => categoryMentions(tokens(name)).length === 0);
  return plain.length > 0 ? plain : named;
}

/**
 * The request without the names of its stops, for everything that looks for the destination in it:
 * "Lawtons on the way to Avalon Mall" says nothing for a Lawtons in that mall.
 */
export function withoutStopNames(
  userText: string,
  stopNames: readonly string[],
  destinationQuery: string,
): string {
  const reading = readTimes(userText);
  const goal = destinationTokens(destinationQuery, reading, stopNames);
  return stopNames
    .flatMap((name) => phraseTokens(name, reading))
    .filter(({ from, to }) => !goal || to <= goal.from || goal.to <= from)
    .sort((a, b) => b.from - a.from)
    .reduce((text, { from, to }) => {
      const [start, end] = [reading.tokens[from]?.start ?? 0, reading.tokens[to - 1]?.end ?? 0];
      return `${text.slice(0, start)} | ${text.slice(end)}`;
    }, reading.text);
}

/** Every one of these words is in the name or the address of the place. */
export function hasWords(
  { name, shortAddress }: Pick<Place, 'name' | 'shortAddress'>,
  words: readonly string[],
): boolean {
  const own = new Set(tokens(`${name} ${shortAddress ?? ''}`).map(shorten));
  return words.every((word) => own.has(word));
}

// ---- destination match ----

/** Words that say nothing about which place is meant. Documented in DECISIONS. */
export const STOPWORDS: ReadonlySet<string> = new Set(
  (
    'a an the to me my i im id we us our you take go going get bring drive driving please ' +
    'stop stopping way on at in of for from by and then with via is be there need want would like ' +
    'can could before after first route trip plan find some any near nearby nearest closest ' +
    'late hurry quick quickly asap now soon today tonight tomorrow am'
  ).split(' '),
);

/** Times and days say nothing about the place: "in 20 minutes" must not match 20 Test Road. */
function tokensWithoutTimes(userText: string): string[] {
  const { text: typed, tokens: read, spans } = readTimes(userText);
  const kept = spans.reduceRight((rest, { from, to }) => {
    const [start, end] = [read[from]?.start ?? 0, read[to - 1]?.end ?? 0];
    return `${rest.slice(0, start)} ${rest.slice(end)}`;
  }, typed);
  return tokens(kept);
}

function meaningfulTokens(userText: string, stopCategories: readonly Category[]): Set<string> {
  let text = ` ${tokensWithoutTimes(userText).join(' ')} `;
  for (const phrase of stopCategories.flatMap((category) => CATEGORY_WORDS[category])) {
    // The match keeps its closing space, so repeated words need a loop.
    while (text.includes(` ${phrase} `)) text = text.replace(` ${phrase} `, ' ');
  }
  return new Set(text.split(' ').filter((word) => word !== '' && !STOPWORDS.has(word)));
}

/**
 * The query names only a kind of stop ("gas") although that kind is also recorded as a stop, or
 * the user also named something else. Taking it for the destination would drop what they asked for.
 */
export function isCategoryInsteadOfDestination(
  query: string,
  userText: string,
  stopCategories: readonly StopCategory[],
): boolean {
  const all = Category.options;
  const namesOnly = (categories: readonly Category[]) =>
    meaningfulTokens(query, categories).size === 0;
  if (namesOnly([])) return false; // no meaningful word at all
  return (
    stopCategories.some((category) => category !== 'other' && namesOnly([category])) ||
    (namesOnly(all) && meaningfulTokens(userText, all).size > 0)
  );
}

export const STREETS: ReadonlySet<string> = new Set(
  'street road rd avenue ave boulevard blvd highway hwy crescent cres'.split(' '),
);
/** Ordinary words too, so they are a street only after "on" or "at". */
export const MAYBE_STREETS: ReadonlySet<string> = new Set(
  'st drive dr lane ln place pl court ct square sq terrace terr parkway pkwy'.split(' '),
);
/** The longest name of a street that is looked for: "St. John's Main". */
const MAX_STREET_WORDS = 3;

/**
 * The user put a street right after this name, which the phrase does not have: "Tim Hortons" of "Tim
 * Hortons on Water Street". It tells one branch from another. False when the name also stands without
 * one, and for a street behind other words, such as "near" and "then".
 */
export function leavesOutStreet(query: string, userText: string): boolean {
  const reading = readTimes(userText);
  const isTime = (at: number) => reading.spans.some(({ from, to }) => from <= at && at < to);
  const hasStreet = ({ to }: TokenRange): boolean => {
    const words = reading.tokens.slice(to).flatMap(({ raw, kind }, i, rest) => {
      // The dot of "St. John's" ends nothing.
      if (raw === '.' && ABBREVIATED.has(rest[i - 1]?.word ?? '')) return [];
      return kind === 'punctuation' || isTime(to + i) ? '' : tokens(raw).join(' ');
    });
    const isOn = words[0] === 'on' || words[0] === 'at';
    if (isOn) words.shift();
    if (words[0] === 'the') words.shift();
    const isName = (word = '') =>
      word !== '' && !['next', 'last'].includes(word) && !STOPWORDS.has(word);
    const end = words.findIndex(
      (word, at) =>
        at > 0 &&
        (STREETS.has(word) ||
          // "Avalon Mall St Johns" is no street.
          (isOn && MAYBE_STREETS.has(word) && !(word === 'st' && isName(words[at + 1])))),
    );
    return end > 0 && end <= MAX_STREET_WORDS && words.slice(0, end).every(isName);
  };
  const found = phraseTokens(query, reading);
  return found.length > 0 && found.every(hasStreet);
}

/** Words for a kind of place that is no kind of stop. Each word of "train station" is here. */
export const KIND_WORDS: ReadonlySet<string> = new Set(
  (
    'mall airport hotel motel hospital clinic school university college library museum gym church ' +
    'park beach bar pub cinema theatre stadium arena store shop shopping centre station train bus ' +
    'post office downtown'
  )
    .split(' ')
    .map(shorten),
);
/** Only words for a kind of place: "mall", "train station". */
export const isKindOfPlace = (typed: string): boolean => {
  const words = tokens(typed);
  return words.length > 0 && words.every((word) => KIND_WORDS.has(shorten(word)));
};

/** Often typed after a name. Google's short address leaves them out. */
export const REGION_WORDS: ReadonlySet<string> = new Set([
  'nl',
  'newfoundland',
  'labrador',
  'canada',
]);

/**
 * The words that a place must have to be the destination the user named. Empty when they named only
 * a kind of place ("the supermarket", "the airport"). Beside a name the kind counts too, so that
 * "Signal Hill Hotel" is not Signal Hill.
 */
export function destinationNameWords(query: string): string[] {
  const words = [...meaningfulTokens(query, Category.options)].map(shorten);
  while (words.length > 1 && REGION_WORDS.has(words.at(-1) ?? '')) words.pop();
  return words.every((word) => KIND_WORDS.has(word)) ? [] : words;
}

/**
 * The place can be the destination the user named: it has every word of the name. A kind of stop
 * beside the name counts too, by its words or by the category of the place, so that "Puffin Plaza
 * Pharmacy" is not Puffin Plaza Mall and "Shell gas station" is Shell. True for any place when
 * they named only a kind. A kind of place directly beside a kind of stop is a name: "Airport
 * Pharmacy".
 */
export function isNamedDestination(
  query: string,
  place: Pick<Place, 'name' | 'shortAddress' | 'types' | 'primaryType'>,
): boolean {
  const words = tokensWithoutTimes(query);
  let names = destinationNameWords(query);
  if (names.length === 0) {
    if (!isKindBesideStop(words)) return true;
    names = [...meaningfulTokens(query, Category.options)].map(shorten);
  }
  return hasWords(place, names) && hasTypedKinds(query, place);
}

/** Every kind of stop in the query is in the words of the place, or in its types. */
function hasTypedKinds(
  query: string,
  place: Pick<Place, 'name' | 'shortAddress' | 'types' | 'primaryType'>,
): boolean {
  const words = tokensWithoutTimes(query);
  return categoryMentions(words).every(
    ({ category, from, to }) =>
      hasWords(place, words.slice(from, to).map(shorten)) || matchesCategory(category, place),
  );
}

/** Google's type for a mall, which often has another word in its name: "Village Shopping Centre". */
const MALL_TYPE = 'shopping_mall';

/**
 * The type of the place stands for the word "mall" that the user typed. Every other word has to be
 * there as always, and one of them has to be a name that is in the name of the place. So "the mall"
 * is no particular one, and neither is a mall on Kenmount Road for "Kenmount Mall".
 */
export function isMallByType(
  query: string,
  place: Pick<Place, 'name' | 'shortAddress' | 'types' | 'primaryType'>,
): boolean {
  const words = destinationNameWords(query);
  const others = words.filter((word) => word !== 'mall');
  const isDistinctive = (word: string) => !KIND_WORDS.has(word) && !REGION_WORDS.has(word);
  return (
    others.length < words.length &&
    [place.primaryType, ...(place.types ?? [])].includes(MALL_TYPE) &&
    hasWords(place, others) &&
    others.some((word) => isDistinctive(word) && hasWords({ name: place.name }, [word])) &&
    hasTypedKinds(query, place)
  );
}

/** Those with every word of the name. Only when there is none, a mall by its type. */
export function namedOrMall<
  T extends Pick<Place, 'name' | 'shortAddress' | 'types' | 'primaryType'>,
>(places: readonly T[], isNamed: (place: T) => boolean, query: string): T[] {
  const named = places.filter(isNamed);
  return named.length > 0 ? named : places.filter((place) => isMallByType(query, place));
}

const isKindBesideStop = (words: readonly string[]) =>
  categoryMentions(words).some(({ from, to }) =>
    [words[from - 1], words[to]].some((word) => word && KIND_WORDS.has(shorten(word))),
  );

/** The recorded phrase is all there is to the name of the place, but for a leading "the". */
export function isWholeName(query: string, { name }: Pick<Place, 'name'>): boolean {
  const [typed, own] = [query, name].map((text) => {
    const words = tokens(text).map(shorten);
    return (words[0] === 'the' ? words.slice(1) : words).join(' ');
  });
  return typed !== '' && typed === own;
}

/**
 * How well the user's words fit a stop of their own trip: by its whole name, or by words of it, with
 * or without words of its address. `label` is what the user called it when they planned the trip.
 */
export function nameFits(
  typed: string,
  category: Category | null,
  place: Pick<Place, 'name' | 'shortAddress'> | null,
  label: string,
): 'whole' | 'part' | null {
  const names = [...(place ? [place] : []), { name: label }];
  if (names.some((own) => isWholeName(typed, own))) return 'whole';
  const words = [...meaningfulTokens(typed, category ? [category] : [])].map(shorten);
  const fits = names.some(
    (own) => hasWords(own, words) && words.some((word) => hasWords({ name: own.name }, [word])),
  );
  return fits ? 'part' : null;
}

/** Ordinary words that often stand next to a destination with a capital letter. */
export const NOT_IN_A_NAME: ReadonlySet<string> = new Set(
  (
    'visit head heading navigate travel reach arrive arriving leave leaving start starting show ' +
    'give let lets getting grab pick buy fill make add avoid use using have must should could ' +
    'will ill ive id im its it this that there here he she they hi hello hey ok okay thanks ' +
    'thank cheers yes no not maybe also but so or if when where what how directions destination'
  ).split(' '),
);

/** What people type after a destination. Before one, such a word can begin a name. */
const AFTER_A_NAME = new Set('eta fastest shortest quickest right'.split(' '));

/**
 * The recorded destination with the words directly around it that belong to its name: "Ghost Plaza
 * Mall" where the model recorded "Plaza Mall". Such a word has a capital letter, and only spaces
 * stand between. A name in lower case cannot be told from other words, so it stays cut short, and
 * so does everything in a text without any lower-case letter. A word for a kind of stop that is
 * also recorded as a stop names that stop, when nothing else in the text does. `after`: only the
 * words after the phrase, for a place of which it is the whole name.
 */
export function fullDestination(
  query: string,
  userText: string,
  stopCategories: readonly Category[],
  side: 'both' | 'after' = 'both',
): string {
  // Links and coordinates are punctuation in this text.
  const { text, tokens: read, spans } = readTimes(userText);
  if (!/\p{Ll}/u.test(text)) return query;
  const words = typedWords(text);
  const mentions = categoryMentions(words.map(({ word }) => word));
  const isOnlyMention = (category: Category) =>
    mentions.filter((mention) => mention.category === category).length === 1;
  const stopWords = new Set(
    mentions
      .filter(({ category }) => stopCategories.includes(category) && isOnlyMention(category))
      .flatMap(({ from, to }) => words.slice(from, to)),
  );
  const times = spans
    .filter((span) => span.type !== 'day' || !span.inName)
    .map(({ from, to }) => ({ start: read[from]?.start ?? 0, end: read[to - 1]?.end ?? 0 }));
  const isName = (typed: TypedWord) => {
    const { word, start, end } = typed;
    return (
      /^\p{Lu}/u.test(text.slice(start)) &&
      !stopWords.has(typed) &&
      !STOPWORDS.has(word) &&
      !NOT_IN_A_NAME.has(word) &&
      !times.some((time) => time.start < end && start < time.end)
    );
  };
  /** The word at `next` goes on with the name that ends or begins at `at`. */
  const goesOn = (at: number, next: number): boolean => {
    const [here, there] = [words[at], words[next]];
    if (!here || !there) return false;
    // The one shop whose name goes on with such a verb. "Best" alone would find Best Western.
    const isBestBuy = [here.word, there.word].join(' ') === 'best buy';
    if (!isBestBuy && !isName(there)) return false;
    if (next > at && AFTER_A_NAME.has(there.word)) return false;
    const [left, right] = next < at ? [there, here] : [here, there];
    return /^[^\S\r\n]+$/.test(text.slice(left.end, right.start));
  };
  const phrase = tokens(query);
  const names = occurrences(
    phrase,
    words.map(({ word }) => word),
  ).map((at) => {
    let [first, last] = [at, at + phrase.length - 1];
    while (side === 'both' && goesOn(first, first - 1)) first -= 1;
    while (goesOn(last, last + 1)) last += 1;
    return text.slice(words[first]?.start, words[last]?.end);
  });
  // Typed more than once: the shortest name counts, but a mere kind only when there is no name.
  // So "Puffin" is not cut from "Puffin Gas" when it also stands alone.
  const size = (name: string) => destinationNameWords(name).length || Infinity;
  return names.sort((a, b) => size(a) - size(b) || a.length - b.length)[0] ?? query;
}

/** More words that can stand right beside "home" and are no part of a longer name. */
const BESIDE_A_WORD = new Set(
  (
    'back straight directly safely again without avoiding within along through around until while ' +
    'once unless him them everyone everybody ride fast faster quicker instead'
  ).split(' '),
);

/**
 * The phrase stands in the text by itself at least once, whatever its capital letters. Beside "home",
 * a word such as "depot" or "funeral" that nothing explains makes another name. So does "of": "the
 * home of my friend". Where the user says that they start does not count.
 */
export function standsAlone(query: string, userText: string): boolean {
  const reading = readTimes(userText);
  const { text, tokens: read, spans } = reading;
  const words = read.map(({ raw, kind }) => (kind === 'punctuation' ? '' : tokens(raw).join(' ')));
  const isTime = (at: number) =>
    spans.some((span) => (span.type !== 'day' || !span.inName) && span.from <= at && at < span.to);
  /** No word goes on with the name on this side. "Home-depot" does, and "home, depot" does not. */
  const endsHere = (from: number, step: 1 | -1): boolean => {
    const here = read[from];
    let at = from + step;
    while (words[at] === '' && read[at]?.clause === here?.clause) at += step;
    const [next, word = ''] = [read[at], words[at]];
    if (!here || !next || next.clause !== here.clause) return true;
    if (text.slice(Math.min(here.end, next.end), Math.max(here.start, next.start)).includes('\n')) {
      return true;
    }
    if (step === 1 && word === 'of') return false;
    return (
      isTime(at) ||
      [STOPWORDS, NOT_IN_A_NAME, AFTER_A_NAME, BESIDE_A_WORD].some((known) => known.has(word))
    );
  };
  return phraseTokens(query, reading).some(({ from, to }) => {
    const before = ['my', 'our', 'the'].includes(words[from - 1] ?? '') ? from - 2 : from - 1;
    return startCue(words, before) === undefined && endsHere(from, -1) && endsHere(to - 1, 1);
  });
}

/**
 * Every word that the user typed is in the name or the address of the place, so the text may be its
 * label (UX-03). Stricter than `destinationNameWords`: kinds of places count, because here nothing
 * else says that "gas" was meant for this place. False without any word that says something.
 */
export function isNamedBy(typed: string, place: Pick<Place, 'name' | 'shortAddress'>): boolean {
  const words = tokens(typed)
    .filter((word) => !STOPWORDS.has(word))
    .map(shorten);
  while (words.length > 1 && REGION_WORDS.has(words.at(-1) ?? '')) words.pop();
  return words.length > 0 && hasWords(place, words);
}

/** How many distinct words of the text are in the name or the address of the place. */
export function sharedWords(
  { name, shortAddress }: Pick<Place, 'name' | 'shortAddress'>,
  text: string,
  stopCategories: readonly Category[],
): number {
  const own = new Set(tokens(`${name} ${shortAddress ?? ''}`));
  return [...meaningfulTokens(text, stopCategories)].filter((word) => own.has(word)).length;
}

/** The candidates sharing the most distinct words with the request, in provider order. */
export function bestMatches<T extends { name: string; shortAddress?: string }>(
  candidates: readonly T[],
  userText: string,
  stopCategories: readonly Category[],
): T[] {
  const scored = candidates.map((candidate) => ({
    candidate,
    score: sharedWords(candidate, userText, stopCategories),
  }));
  const top = Math.max(0, ...scored.map(({ score }) => score));
  return scored.filter(({ score }) => score === top).map(({ candidate }) => candidate);
}

/**
 * Settles a tie between different places by the full names that the user typed. The longest one
 * wins: "Avalon Mall" against "Mall", while "Avalon Mall Food Court" was not typed. With none, or
 * two equally long ones, the tie stays. What the model recorded does not matter here.
 */
export function preferLongestName<T extends { name: string }>(
  tied: readonly T[],
  userText: string,
): readonly T[] {
  const typed = replaceForbidden(userText, '\0').split('\0').map(tokens);
  const lengths = tied.map(({ name }) => {
    const words = tokens(name);
    if (words[0] === 'the') words.shift();
    return typed.some((part) => occurrences(words, part).length > 0) ? words.length : 0;
  });
  const longest = Math.max(0, ...lengths);
  const winners = tied.filter((_, i) => longest > 0 && lengths[i] === longest);
  return winners.length === 1 ? winners : tied;
}

// ---- duplicate entries ----

/** Two entries with one name this close are taken for one physical place. See DECISIONS. */
const DUPLICATE_RADIUS_M = 300;

const TRANSIT_STOP_TYPES = new Set([
  'bus_stop',
  'bus_station',
  'transit_station',
  'train_station',
  'subway_station',
  'light_rail_station',
]);

type PlaceFacts = Pick<Place, 'location' | 'primaryType' | 'types'>;

/**
 * Merges tied candidates that are entries for the same place: the same name, close together.
 * The entries to keep are chosen first, in the given order but transit stops last, and every
 * other entry is compared with a kept one. So nothing is dropped that is far from what is kept.
 */
export function mergeDuplicates<T extends { name: string }>(
  tied: readonly T[],
  factsOf: (candidate: T) => PlaceFacts,
): T[] {
  const isStop = (candidate: T) => isTransitStop(factsOf(candidate));
  const kept = new Set<T>();
  for (const candidate of [...tied.filter((c) => !isStop(c)), ...tied.filter(isStop)]) {
    const isDuplicate = [...kept].some(
      (other) =>
        sameName(other.name, candidate.name) &&
        areClose(factsOf(other).location, factsOf(candidate).location),
    );
    if (!isDuplicate) kept.add(candidate);
  }
  return tied.filter((candidate) => kept.has(candidate));
}

function sameName(a: string, b: string): boolean {
  const normalize = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();
  return normalize(a) === normalize(b);
}

/** False without two valid locations, so that the user is asked. */
function areClose(a: unknown, b: unknown): boolean {
  const [from, to] = [LatLngSchema.safeParse(a), LatLngSchema.safeParse(b)];
  if (!from.success || !to.success) return false;
  return exactHaversineMeters(from.data, to.data) <= DUPLICATE_RADIUS_M;
}

function isTransitStop({ primaryType, types }: PlaceFacts): boolean {
  return [primaryType, ...(types ?? [])].some((type) => type && TRANSIT_STOP_TYPES.has(type));
}
