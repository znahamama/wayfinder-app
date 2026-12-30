// A request that is only a list: "Village Mall, coffee shop, Best Buy", "First Village Mall, then
// coffee, then Best Buy". No word such as "stop at" leads to these places, so the form of the whole
// list has to: it begins with a place, goes on to others and ends at the recorded destination. A name
// or a greeting at the beginning looks much the same ("Hi, take me to Avalon Mall"), so whatever does
// not fit the form says nothing.
import { categoryMentions } from './categoryWords.js';
import {
  IN_A_SENTENCE,
  KIND_WORDS,
  NOT_IN_A_NAME,
  REGION_WORDS,
  STOPWORDS,
  STREETS,
  shorten,
  type TokenRange,
} from './grounding.js';
import { NEGATIONS } from './leftOut.js';
import { overlap } from './timeExpressions.js';

export interface ListText {
  /** One for each token, in small letters. Punctuation is empty. */
  words: readonly string[];
  raw: (at: number) => string;
  isCapital: (at: number) => boolean;
  isTime: (at: number) => boolean;
  /** The dot of "St. John's". */
  isInAName: (at: number) => boolean;
  goals: readonly TokenRange[];
  /** The recorded places, with the destination. */
  known: readonly TokenRange[];
}

const set = (words: string) => new Set(words.split(' '));

const ARTICLES = set('a an the some any another my our');
const ENDS_A_PART = set('then and plus afterwards finally lastly next');
const MARKS = set(', . ; & !');
const FIRST = set('first firstly');
/** "For 20 minutes", "by 5". */
const BEFORE_A_TIME = set('for at by around about until till before');
/** Around a kind of stop: "a quick coffee stop". */
const BESIDE_A_KIND = set('quick good nice nearby stop place');
/** Before the destination, at the end of the list. "Sarah wants to go to" is not among them. */
const LEADS_TO_THE_END = set(
  'then and plus finally lastly last next afterwards after that take bring drive get me us to the a ' +
    'my our go going head navigate please i we id want need would like can could you end ending ' +
    'finish at up over destination stop',
);
/** At the beginning, and no place. */
const NO_PLACE = set(
  'morning afternoon evening night day days week good dear greetings yo so well alright great right ' +
    'sir madam guys everyone everybody team friend buddy mom mum mommy dad daddy honey babe siri ' +
    'alexa google claude wayfinder assistant computer trip trips road errand errands thing things ' +
    'time times step leg class all up hungry thirsty tired bored sorry excuse question work plans ' +
    'itinerary list stops places request urgent important help sister brother wife husband son ' +
    'daughter mother father kids',
);
const MAX_WORDS = 5;

interface Part extends TokenRange {
  /** Without articles, times and the mark behind them. */
  at: readonly number[];
}

/** Every place of the list but the destination, as far as it is certain that it is one. */
export function listedPlaces(text: ListText): TokenRange[] {
  const { words, isCapital, isTime } = text;
  const wordAt = (at: number) => words[at] ?? '';
  const parts = partsOf(text);
  // "Hi, ...", "Tomorrow, ...".
  while (parts[0]?.at.every((at) => NO_PLACE.has(wordAt(at)) || NOT_IN_A_NAME.has(wordAt(at)))) {
    parts.shift();
  }
  const last = parts.findIndex(
    (part, i) => i > 0 && text.goals.some((goal) => overlap(goal, part)),
  );
  const opening = parts[0];
  const end = parts[last];
  const goal = end && text.goals.find((one) => overlap(one, end));
  if (!opening || !end || !goal) return [];
  const lead = words.slice(end.from, goal.from).filter(Boolean);
  if (!lead.every((word) => LEADS_TO_THE_END.has(word))) return [];

  /** A recorded place or a kind of stop, with nothing else said of it. */
  const isSettled = ({ at }: Part) => {
    const mentions = categoryMentions(at.map(wordAt));
    const isMention = (i: number) => mentions.some(({ from, to }) => from <= i && i < to);
    const isKnown = (one: number) => text.known.some(({ from, to }) => from <= one && one < to);
    return (
      at.some((one, i) => isMention(i) || isKnown(one)) &&
      at.every((one, i) => isMention(i) || isKnown(one) || BESIDE_A_KIND.has(wordAt(one)))
    );
  };
  const hasKindWord = ({ at }: Part) => at.some((one) => KIND_WORDS.has(shorten(wordAt(one))));
  /** Each word has a capital letter, or is one such as "mall". */
  const isWritten = ({ at }: Part) =>
    at.every(
      (one) => isCapital(one) || wordAt(one) === 'of' || KIND_WORDS.has(shorten(wordAt(one))),
    );
  const isName = (part: Part, isTold: boolean) => {
    const own = part.at.map(wordAt);
    // "Best Buy": behind the first word a capital letter is proof enough.
    const isOrdinary = (word: string, i: number) =>
      NO_PLACE.has(word) ||
      (!(i > 0 && (word === 'of' || isCapital(part.at[i] ?? -1))) &&
        word !== 'home' &&
        [STOPWORDS, NOT_IN_A_NAME, IN_A_SENTENCE, NEGATIONS].some((known) => known.has(word)));
    return (
      own.length > 0 &&
      own.length <= MAX_WORDS &&
      own.some((word) => /\p{L}/u.test(word)) &&
      !own.some(isOrdinary) &&
      !own.every((word) => REGION_WORDS.has(word)) &&
      (isTold || hasKindWord(part) || isWritten(part))
    );
  };

  const isFirst =
    FIRST.has(wordAt(opening.from)) ||
    FIRST.has(wordAt(opening.to - 1)) ||
    saysFirst(text, opening);
  const named: Part = { ...opening, at: opening.at.filter((at) => !isOpeningWord(wordAt(at))) };
  const isThen = words.slice(opening.to, parts[1]?.at[0]).includes('then');
  if (!isSettled(named) && !isName(named, isFirst)) return [];

  const between = parts.slice(1, last);
  /** "Village Mall, Costco, Best Buy", and not "Sarah, get coffee, then take me to Best Buy". */
  const isBare = between.every((part) => isSettled(part) || isName(part, false));
  const isAsked = (part: Part) =>
    categoryMentions(part.at.map(wordAt)).length > 0 ||
    text.known.some((one) => overlap(one, part)) ||
    isName(part, false);
  const isPlainList =
    between.length > 0 && isBare && (lead.length === 0 || between.some(isSettled));
  const isList =
    isFirst ||
    isThen ||
    isPlainList ||
    (between.length > 0 && hasKindWord(named) && between.every(isAsked));
  if (!isList) return [];

  // An address goes on behind a comma: "Costco, Stavanger Drive, St. John's".
  const isAddress = ({ at }: Part) =>
    at.some((one) => STREETS.has(wordAt(one)) || wordAt(one) === 'st' || /^\d/.test(wordAt(one)));
  const others = isBare ? between.filter((part) => isName(part, false) && !isAddress(part)) : [];
  return [named, ...others]
    .filter((part) => !isSettled(part) && !part.at.some(isTime))
    .map(({ at }) => {
      const from = at[0] ?? 0;
      // "The Rooms": with a capital letter it is a part of the name.
      const hasThe = words[from - 1] === 'the' && isCapital(from - 1) && isCapital(from);
      return { from: hasThe ? from - 1 : from, to: (at.at(-1) ?? 0) + 1 };
    });
}

/** "First stop: Village Mall". */
const isOpeningWord = (word: string) => FIRST.has(word) || word === 'stop';

/** "First, Village Mall, then ...": the word is a part of its own. */
const saysFirst = ({ words }: ListText, { from }: TokenRange) =>
  words.slice(0, from).some((word) => FIRST.has(word));

/** What stands between commas, full stops and words such as "then". */
function partsOf(text: ListText): Part[] {
  const { words, raw, isTime, isInAName } = text;
  const parts: Part[] = [];
  let at: number[] = [];
  let from = 0;
  const close = (end: number) => {
    // "First," alone opens the list.
    if (at.length > 0 && !at.every((one) => FIRST.has(words[one] ?? ''))) {
      parts.push({ from, to: end, at });
    }
    at = [];
    from = end + 1;
  };
  words.forEach((word, i) => {
    const isKnown = text.known.some((one) => one.from <= i && i < one.to);
    if (isKnown || isInAName(i)) {
      if (word !== '') at.push(i);
    } else if (ENDS_A_PART.has(word) || (word === '' && MARKS.has(raw(i)))) close(i);
    else if (word === '') {
      // A colon after "first stop". Any other mark is no list, and its part no name.
      if (raw(i) !== ':' || !at.every((one) => isOpeningWord(words[one] ?? ''))) at.push(i);
    } else if (!ARTICLES.has(word) && !isTime(i) && !(BEFORE_A_TIME.has(word) && isTime(i + 1))) {
      at.push(i);
    }
  });
  close(words.length);
  return parts;
}
