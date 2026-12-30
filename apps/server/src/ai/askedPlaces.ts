// The places that the user's own words ask to go to: "take me to Village Mall", "stop at Best Buy".
// The model can leave one of them out, and then nothing else in the turn knows about it. So code reads
// them here, compares them with the record, and works out their order when the user said "take me to"
// more than once. Words are compared, not meaning. The rules and their limits are in DECISIONS, "A
// stop can be any place by its name".
import { DEVICE_WORDS, type Category } from '@wayfinder/shared';
import { categoryMentions } from './categoryWords.js';
import {
  ABBREVIATED,
  IN_A_SENTENCE,
  KIND_WORDS,
  MAYBE_STREETS,
  NOT_IN_A_NAME,
  NO_GOAL,
  STOPWORDS,
  STREETS,
  destinationNameWords,
  isKindOfPlace,
  leadsTo,
  phraseTokens,
  shorten,
  startCue,
  tokens,
  type TokenRange,
} from './grounding.js';
import { BEGINS, NEGATIONS, isNegated, isQuestion, startOf } from './leftOut.js';
import { listedPlaces } from './listedPlaces.js';
import type { Precedence } from './stopOrder.js';
import { isCategory, kindsOf, type StopKind } from './stopKind.js';
import { overlap, type TimeReading } from './timeExpressions.js';
import type { Intent } from './tools/definitions.js';

/** A place that was asked for and that the record does not have. */
export interface MissingPlace {
  /** Exactly as typed. */
  text: string;
  /** Only a kind of place, such as "mall", and no name. */
  isNameless: boolean;
  /** Right behind words such as "take me to" or "stop at". Otherwise it may be no stop. */
  isCertain: boolean;
  range: TokenRange;
}

export interface AskedPlaces {
  /** A stop recorded as `other` that the words call one of our kinds: "gas at Costco". */
  onTheList: { name: string; kind: Category } | null;
  missing: readonly MissingPlace[];
  /** The kind of place of each stop that has no name: "mall". */
  nameless: readonly string[];
  /** Only when the user said "take me to" for more than one place. */
  route: StatedRoute | null;
}

export interface StatedRoute {
  precedence: readonly Precedence[];
  /** The recorded stop where the user's words end the trip, instead of the recorded destination. */
  endsAtStop: StopKind | null;
  /** The words do not say it for certain. Then nothing is refused, and the plan says how it was read. */
  isUnclear: boolean;
}

const set = (words: string) => new Set(words.split(' '));

const ARTICLES = set('the a an some any another');
const OWN = set('my our');
/** Before "to", next to the words of a trip: "and to Best Buy", "then to". */
const GOES_ON = set('and then first finally lastly also over');
const STOPS = set('stop stopping stops');
/** Between "stop" and the place: "stop off quickly at". */
const STOP_FILLER = set('off over quickly briefly first also maybe in by at for along near');
const STOP_AT = set('at by in for near');
const IN_TIME = set('before after');
const PASSES = set('swing swinging drop dropping pop popping pass passing go going run running');
const PASSES_BY = set('by past into');
const VISITS = set('visit visiting');
const TAKES = set('take bring drive get go going head heading drop back');
/** "A meeting at", "I was at", "setting out at": no stop of this trip. */
const EVENTS = set(
  'meeting appointment class party job work working was were live lives met saw ' +
    'setting starting leaving departing out parked',
);
/** They end a name, unless they have a capital letter themselves. */
const ENDS_A_NAME = set(
  'but or because with without via while that which who avoiding less more than as if when where ' +
    'and then after before until only just near within along through around if plus afterwards',
);
/** Behind "stop at" and "to", and no place that can be looked up. */
const NO_NAME = set(
  'least once all any there here it them him her someone somewhere anywhere something place places ' +
    'traffic light lights red corner side end start beginning border sign time moment point one two ' +
    'three least most fast cheap safe quick usual same other next last work way',
);
/** "Gas at Costco". */
const OF_A_PLACE = set('at from in inside');
/** "Costco for gas", "Costco to get gas". */
const FOR_A_KIND = set('for to get buy grab pick up fill with on some');
const JOINS = set('and plus &');

type Lead = 'goal' | 'stop' | 'other';
interface Item extends TokenRange {
  lead: Lead;
  isCertain: boolean;
  /** Where the words that lead to it begin. */
  cue: number;
}

export function askedPlaces(
  intent: Intent,
  reading: TimeReading,
  destination: TokenRange | undefined,
): AskedPlaces {
  const reader = new PlaceReader(intent, reading, destination);
  return { ...reader.compare(), onTheList: reader.onTheList(), route: reader.route() };
}

class PlaceReader {
  /** One for each token. Punctuation that ends something is empty. */
  private readonly words: readonly string[];
  /** The same with the punctuation, as leftOut.ts reads it. */
  private readonly plain: readonly { word: string; isTime: boolean }[];
  private readonly hasSmallLetters: boolean;
  private readonly kinds: readonly StopKind[];
  /** Where each recorded stop with a name stands. */
  private readonly named: readonly { kind: StopKind; range: TokenRange }[];
  private readonly goals: readonly TokenRange[];
  private readonly starts: readonly TokenRange[];
  private readonly items: readonly Item[];

  constructor(
    private readonly intent: Intent,
    private readonly reading: TimeReading,
    private readonly destination: TokenRange | undefined,
  ) {
    const { text, tokens: read } = reading;
    const word = (at: number) => tokens(read[at]?.word ?? '').join(' ');
    this.words = read.map(({ kind }, at) => (kind === 'punctuation' ? '' : word(at)));
    this.plain = read.map((token, at) => ({
      word: token.kind === 'punctuation' ? token.word : word(at),
      isTime: false,
    }));
    this.hasSmallLetters = /\p{Ll}/u.test(text);
    this.kinds = kindsOf(intent.stops);
    this.named = intent.stops.flatMap(({ place_query: name }, i) => {
      const kind = this.kinds[i];
      return name && kind ? phraseTokens(name, reading).map((range) => ({ kind, range })) : [];
    });
    this.goals = phraseTokens(intent.destination_query, reading);
    this.starts = startOf(
      this.plain.map((one) => one.word),
      [...this.goals, ...this.named.map(({ range }) => range)],
    );
    this.items = this.readItems();
  }

  // ---- what stands in the text ----

  private readItems(): Item[] {
    const items: Item[] = [];
    const isTaken = (range: TokenRange) => items.some((item) => overlap(item, range));
    for (let at = 0; at < this.words.length; at += 1) {
      const word = this.words[at];
      const cue = this.cueAt(at);
      if (!cue || this.starts.some((range) => overlap(range, { from: at, to: at + 1 }))) continue;
      const found = this.phraseAt(cue.name, cue.needsCapital);
      if (!found || isTaken(found)) continue;
      if (cue.lead === 'other' && !this.isLoosePlace(at, found)) continue;
      // "Take me to A, then B" goes on with the trip, "stop at A, then B" with the stops.
      const isAfterAStop = word === 'then' && items.at(-1)?.lead === 'stop';
      const lead = isAfterAStop ? 'stop' : cue.lead;
      const first: Item = { ...found, lead, isCertain: cue.isCertain, cue: at };
      items.push(first, ...this.listAfter(first));
    }
    // Last, so that the words that lead to a place are read as they are without a list.
    for (const range of this.listed()) {
      if (!isTaken(range)) items.push({ ...range, lead: 'stop', isCertain: true, cue: range.from });
    }
    return items.sort((a, b) => a.from - b.from);
  }

  private listed(): TokenRange[] {
    const { words, reading, destination, goals } = this;
    return listedPlaces({
      ...{ words, known: this.known() },
      goals: [...(destination ? [destination] : []), ...goals],
      raw: (at) => reading.tokens[at]?.raw ?? '',
      isCapital: (at) => this.isCapital(at),
      isTime: (at) => this.isTime(at),
      isInAName: (at) => this.isInAName(at),
    });
  }

  /** Words that lead to a place, and where its name begins. */
  private cueAt(
    at: number,
  ): { name: number; lead: Lead; isCertain: boolean; needsCapital: boolean } | null {
    const { words } = this;
    const word = words[at] ?? '';
    const before = words[at - 1] ?? '';
    const cue = (name: number, lead: Lead, isCertain = true, needsCapital = false) => ({
      ...{ name, lead, isCertain, needsCapital },
    });
    const isAfterStart = this.starts.some(({ to }) => to === at);
    // "And after that to Best Buy".
    const isAfterThat = ['that', 'this'].includes(before) && IN_TIME.has(words[at - 2] ?? '');
    if (word === 'to' && (leadsTo(before) || GOES_ON.has(before) || isAfterStart || isAfterThat)) {
      return cue(at + 1, 'goal');
    }
    if (word === 'home' && this.isTakenHome(at)) return cue(at, 'goal');
    if (STOPS.has(word) && before !== 'a') {
      let name = at + 1;
      while (STOP_FILLER.has(words[name] ?? '') || this.isTime(name)) name += 1;
      const between = words.slice(at + 1, name);
      if (!between.some((one) => STOP_AT.has(one))) return null;
      // "Stop for milk" is no place, and "stop for McDonald's" is.
      return cue(name, 'stop', true, between.at(-1) === 'for');
    }
    if (VISITS.has(word)) return cue(at + 1, 'stop');
    if (PASSES.has(word) && PASSES_BY.has(words[at + 1] ?? '')) return cue(at + 2, 'stop');
    if (word === 'then') return cue(at + 1, 'goal', true, true);
    // "Take me to Best Buy after Village Mall". It can be said of anything, so it is only noted.
    if (IN_TIME.has(word)) return cue(at + 1, 'other', false, true);
    // It can be a road too.
    if (word === 'via' || word === 'through') return cue(at + 1, 'other', false, true);
    // "A stop at Best Buy" is certain. "Milk at Costco" may be said of something else.
    if (word === 'at') return cue(at + 1, 'other', STOPS.has(before), true);
    return null;
  }

  private isTakenHome(at: number): boolean {
    const { words } = this;
    const before = words[at - 1] ?? '';
    return TAKES.has(before) || (['me', 'us'].includes(before) && TAKES.has(words[at - 2] ?? ''));
  }

  /** "At" and "via" say less than "stop at": not a street, a start or the place of a meeting. */
  private isLoosePlace(at: number, { to }: TokenRange): boolean {
    const { words } = this;
    if (startCue(words, at) !== undefined) return false;
    const last = words[to - 1] ?? '';
    // "Before Sarah calls", and not "after Village Mall, please".
    const next = words[to] ?? '';
    if (IN_TIME.has(words[at] ?? '')) return next === '' || GOES_ON.has(next);
    if (STREETS.has(last) || MAYBE_STREETS.has(last)) return false;
    if (words.slice(Math.max(0, at - 3), at).some((word) => EVENTS.has(word))) return false;
    // "Tim Hortons at the Avalon Mall": where the recorded one is.
    return words[at] !== 'at' || !this.known().some((range) => range.to === at);
  }

  /** "Costco and Best Buy", "Costco, Best Buy and Sobeys". Only with capital letters. */
  private listAfter(first: Item): Item[] {
    const { words, reading } = this;
    const raw = (at: number) => reading.tokens[at]?.raw ?? '';
    const found: Item[] = [];
    let last: Item = first;
    for (;;) {
      const whole = this.known().find((range) => overlap(range, last));
      let at = Math.max(last.to, whole?.to ?? 0);
      const hasComma = raw(at) === ',';
      if (hasComma) at += 1;
      const isJoined = JOINS.has(words[at] || raw(at));
      if (isJoined) at += 1;
      if ((!hasComma && !isJoined) || this.cueAt(at)) return found;
      const next = this.phraseAt(at, true);
      // "Avalon Mall, Sarah is waiting".
      if (!next || IN_A_SENTENCE.has(words[next.to] ?? '')) return found;
      const isCertain = first.isCertain && (isJoined || first.lead === 'stop');
      last = { ...next, lead: first.lead, isCertain, cue: at };
      found.push(last);
    }
  }

  /** The name that begins here, without its article. */
  private phraseAt(start: number, needsCapital: boolean): TokenRange | null {
    const { words } = this;
    let from = start;
    while (ARTICLES.has(words[from] ?? '') && !this.isCapital(from)) from += 1;
    const hasCapital = this.isCapital(from);
    if ((needsCapital && !hasCapital) || !words[from] || this.isTime(from)) return null;
    const isOwn = OWN.has(words[from] ?? '');
    let to = from;
    for (let at = from; at < words.length && !this.isTime(at); at += 1) {
      const word = words[at] ?? '';
      if (word === '') {
        if (this.isInAName(at)) continue;
        break;
      }
      const isFirst = at === from;
      const isWord = this.isCapital(at) || (isFirst && isOwn);
      if (word === 'of' && !isFirst) continue;
      if (!isWord && this.endsAName(word)) break;
      // Behind a capital letter only words such as "mall" go on in small ones.
      const goesOn = isWord || isFirst || !hasCapital || KIND_WORDS.has(shorten(word));
      if (!goesOn && !this.isKindOfStop(at)) break;
      to = at + 1;
    }
    const name = words.slice(from, to).filter(Boolean);
    const isPlace =
      name.some((word) => /\p{L}/u.test(word)) &&
      !DEVICE_WORDS.has(name.join(' ')) &&
      (hasCapital || (name.length <= 5 && !name.some((word) => NO_NAME.has(word))));
    return isPlace ? { from, to } : null;
  }

  private endsAName = (word: string) =>
    ENDS_A_NAME.has(word) ||
    (STOPWORDS.has(word) && word !== 'home') ||
    [NOT_IN_A_NAME, IN_A_SENTENCE, NO_GOAL, BEGINS, NEGATIONS].some((known) => known.has(word));

  private isCapital(at: number): boolean {
    const { raw = '', kind } = this.reading.tokens[at] ?? {};
    return this.hasSmallLetters && kind === 'word' && /^\p{Lu}/u.test(raw);
  }

  /** The dot of "St. John's", the hyphen of "Wal-Mart" and the "&" of "A&W". */
  private isInAName(at: number): boolean {
    const { tokens: read } = this.reading;
    const [before, here, after] = [read[at - 1], read[at], read[at + 1]];
    if (!before || !here || !after) return false;
    if (here.raw === '.') return ABBREVIATED.has(before.word);
    if (here.raw === '&') return this.isCapital(at + 1);
    return here.raw === '-' && before.end === here.start && here.end === after.start;
  }

  private isTime(at: number): boolean {
    return this.reading.spans.some(
      (span) => (span.type !== 'day' || !span.inName) && span.from <= at && at < span.to,
    );
  }

  private isKindOfStop(at: number): boolean {
    return categoryMentions(this.words).some(({ from, to }) => from <= at && at < to);
  }

  // ---- the kinds on the list ----

  /**
   * The way for places without a kind must not lead around the check of a kind. So `other` is refused
   * for a name that says a kind itself, "Shell gas station", and for one that the words tie to a kind:
   * "gas at Costco", "Costco for gas", "the Costco pharmacy".
   */
  onTheList(): AskedPlaces['onTheList'] {
    const mentions = categoryMentions(this.words);
    for (const { category, place_query: name } of this.intent.stops) {
      if (category !== 'other' || !name) continue;
      for (const { from, to } of phraseTokens(name, this.reading)) {
        const tied = mentions.find((mention) => {
          if (mention.from < to && from < mention.to) return true;
          const gap =
            mention.to <= from
              ? this.words.slice(mention.to, from)
              : this.words.slice(to, mention.from);
          const link = gap.filter((word) => !ARTICLES.has(word));
          const ties = mention.to <= from ? OF_A_PLACE : FOR_A_KIND;
          return link.every((word) => ties.has(word));
        });
        if (tied) return { name, kind: tied.category };
      }
    }
    return null;
  }

  // ---- compared with the record ----

  private known(): TokenRange[] {
    const { destination, goals, named } = this;
    return [...(destination ? [destination] : []), ...goals, ...named.map(({ range }) => range)];
  }

  compare(): Pick<AskedPlaces, 'missing' | 'nameless'> {
    const { words, plain, intent } = this;
    const recordedWords = [
      intent.destination_query,
      ...intent.stops.flatMap(({ place_query }) => place_query ?? []),
    ].map((name) => new Set(tokens(name).map(shorten)));
    const isRecorded = (range: TokenRange) => {
      const own = this.significant(range);
      return (
        this.known().some((other) => overlap(other, range) || this.isSameAs(range, other)) ||
        // Said again, in fewer words: "the mall" after "Avalon Mall".
        recordedWords.some((name) => own.length > 0 && own.every((word) => name.has(word)))
      );
    };
    const open = this.items.filter((item) => {
      const inside = words.slice(item.from, item.to);
      const kinds = categoryMentions(inside);
      const isKind = (_: string, i: number) => kinds.some(({ from, to }) => from <= i && i < to);
      const others = inside.filter((word, i) => word !== '' && !isKind(word, i));
      // A kind of stop alone is read in leftOut.ts, and so is "a good coffee shop".
      const isOnlyAKind =
        kinds.length > 0 &&
        (!this.isCapital(item.from) || others.every((word) => KIND_WORDS.has(shorten(word))));
      return (
        !isOnlyAKind &&
        !isRecorded(item) &&
        !this.starts.some((range) => overlap(range, item)) &&
        !isNegated(item.from, plain, []) &&
        !isQuestion(item.from, plain)
      );
    });
    const seen = new Set<string>();
    const isNew = (item: Item) => {
      const key = this.significant(item).join(' ');
      const isFirst = !seen.has(key);
      seen.add(key);
      return isFirst;
    };
    const missing = open.filter(isNew).map((item): MissingPlace => ({
      text: this.textOf(item),
      isNameless: this.isNameless(item),
      isCertain: item.isCertain,
      range: { from: item.from, to: item.to },
    }));
    // A recorded stop without a name is this one, also when its words were not recorded.
    const { nameless, unnamed } = this.recordedNameless();
    const taken = missing.filter(({ isNameless }) => isNameless).slice(0, unnamed);
    return {
      missing: missing.filter((one) => !taken.includes(one)),
      nameless: [...nameless, ...taken.map(({ text }) => text)],
    };
  }

  /** "Avalon, the Mall": the words behind the comma say what it is. */
  private isSameAs(range: TokenRange, other: TokenRange): boolean {
    const { tokens: read } = this.reading;
    const gap = read.slice(range.to, other.from).map(({ raw }) => raw.toLowerCase());
    return gap.join(' ') === ', the' && isKindOfPlace(this.textOf(other));
  }

  private recordedNameless(): { nameless: string[]; unnamed: number } {
    const others = this.intent.stops.filter(({ category }) => category === 'other');
    const nameless = others.flatMap(({ place_query: name }) => {
      const range = name ? phraseTokens(name, this.reading)[0] : undefined;
      return range && this.isNameless(range) ? [this.textOf(range)] : [];
    });
    return { nameless, unnamed: others.filter(({ place_query: name }) => !name).length };
  }

  private significant({ from, to }: TokenRange): string[] {
    return this.words
      .slice(from, to)
      .filter((word) => word !== '' && !ARTICLES.has(word))
      .map(shorten);
  }

  private isNameless(range: TokenRange): boolean {
    return destinationNameWords(this.textOf(range)).length === 0;
  }

  private textOf({ from, to }: TokenRange): string {
    const { text, tokens: read } = this.reading;
    return text.slice(read[from]?.start, read[to - 1]?.end);
  }

  // ---- the order, when the user said "take me to" more than once ----

  route(): StatedRoute | null {
    const { items, words } = this;
    const goals = items.filter(({ lead }) => lead === 'goal');
    const [first, ...later] = goals;
    if (!first || later.length === 0) return null;

    const directions = later.map((goal) => this.directionOf(goal));
    // "Before you take me to Best Buy, take me to Village Mall".
    const opening = words.slice(Math.max(0, first.cue - 5), first.cue);
    const isBefore = opening.includes('before') && !opening.includes('');
    const back = directions.filter((direction) => direction === 'back').length + (isBefore ? 1 : 0);
    const isUnclear = directions.includes('both') || (back > 0 && later.length > 1) || back > 1;

    // Each goal with the stops that are said behind it, in the order of travel.
    const parts = goals.map((goal) => [goal]);
    const isReversed = back === 1 && !isUnclear;
    for (const stop of this.stopsBetween(goals)) {
      const part = parts.findLast(([goal]) => goal && goal.from < stop.from);
      if (part && this.directionOf(stop) !== 'back') part.push(stop);
      else (part ?? parts[0])?.unshift(stop);
    }
    const ordered = isReversed ? parts.reverse() : parts;
    const end = goals[isReversed ? 0 : goals.length - 1];
    const sequence = ordered.flat();
    const before = sequence.slice(0, end ? sequence.indexOf(end) : undefined);
    const kinds = before.flatMap((item) => this.kindOf(item) ?? []);
    const endKind = end && this.kindOf(end);
    // "Take me to a coffee shop" at the end: a kind of stop cannot be the destination.
    const isEndAKind = endKind !== undefined && isCategory(endKind) && !this.isNamed(end);
    const precedence = kinds.flatMap((kind, i) =>
      kinds.slice(i + 1).flatMap((next): Precedence[] => (next === kind ? [] : [[kind, next]])),
    );
    return {
      precedence: isUnclear ? [] : precedence,
      endsAtStop: isUnclear || isEndAKind ? null : (endKind ?? null),
      isUnclear: isUnclear || isEndAKind,
    };
  }

  /** Stops that are said beside the goals: by their name, or by a kind that is recorded. */
  private stopsBetween(goals: readonly Item[]): Item[] {
    const asItem = ({ from, to }: TokenRange): Item => ({
      ...{ from, to, lead: 'stop', isCertain: true, cue: from },
    });
    const kinds = categoryMentions(this.words).filter(({ category }) =>
      this.kinds.includes(category),
    );
    const stops = [...this.named.map(({ range }) => range), ...kinds].filter(
      (range) => !goals.some((goal) => overlap(goal, range)),
    );
    return stops
      .filter((stop, i) => !stops.slice(0, i).some((other) => overlap(other, stop)))
      .map(asItem)
      .sort((a, b) => a.from - b.from);
  }

  /** What the words around it say of what was asked for before it. */
  private directionOf(item: Item): 'on' | 'back' | 'both' {
    const { words, items } = this;
    const previous = items.findLast((other) => other.to <= item.from);
    let from = previous?.to ?? 0;
    // "Village Mall first, then take me to": the word belongs to the place before it.
    if (words[from] === 'first') from += 1;
    const lead = words.slice(from, item.from).filter(Boolean);
    const after = words.slice(item.to, item.to + 2);
    const isThat = (word: string | undefined) => ['that', 'this', 'it'].includes(word ?? '');
    const says = (cue: string) => lead.some((word, i) => word === cue && isThat(lead[i + 1]));
    const isBack =
      lead.includes('first') ||
      lead.includes('beforehand') ||
      says('before') ||
      // "Take me to A after you take me to B".
      lead.some((word, i) => word === 'after' && lead.length > i + 1 && !isThat(lead[i + 1])) ||
      after[0] === 'first' ||
      after[0] === 'beforehand' ||
      (after[0] === 'before' && isThat(after[1]));
    const isOn =
      ['then', 'afterwards', 'finally', 'lastly'].some((word) => lead.includes(word)) ||
      says('after') ||
      after[0] === 'afterwards' ||
      after[0] === 'last' ||
      (after[0] === 'after' && isThat(after[1]));
    if (isBack && isOn) return 'both';
    return isBack ? 'back' : 'on';
  }

  private isNamed = (range: TokenRange | undefined) =>
    range !== undefined && this.named.some((stop) => overlap(stop.range, range));

  /** The recorded stop that these words are. Undefined for the destination and for what is missing. */
  private kindOf(item: TokenRange): StopKind | undefined {
    const { destination } = this;
    if (destination && overlap(destination, item)) return undefined;
    const named = this.named.find(({ range }) => overlap(range, item));
    if (named) return named.kind;
    const words = this.words.slice(item.from, item.to);
    return categoryMentions(words).find(({ category }) => this.kinds.includes(category))?.category;
  }
}
