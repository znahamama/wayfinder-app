// Reads every clock time, length of time and day in the user's own words, each as one typed span
// with a role. Spans never overlap, so one number never means two things. What the model records is
// compared with these spans (requestGrounding.ts). Wording that is not certain gives a span without
// a value, or none: it grounds nothing. The limits are listed in DECISIONS, "CP3 pass 2".
import { wallClock } from '@wayfinder/shared';
import { replaceForbidden } from '../maps/sanitize.js';
import { categoryMentions, type Mention } from './categoryWords.js';
import type { StopKind } from './stopKind.js';

export interface Token {
  /** Lower case, with a straight apostrophe. */
  word: string;
  raw: string;
  kind: 'number' | 'word' | 'punctuation';
  start: number;
  end: number;
  /** The same number for every token between two punctuation marks. */
  clause: number;
}

interface Place {
  /** Tokens `from` to `to` (not included). */
  from: number;
  to: number;
  /** Exactly as typed. */
  text: string;
}

export interface ClockSpan extends Place {
  type: 'clock';
  /** `event`: of something else than the trip, such as "it closes at 9". */
  role: 'arrival_clock' | 'departure_clock' | 'event' | 'other' | 'unknown';
  /** Null when the wording is not certain, as in "half four". */
  time: ClockReading | null;
}
export interface ClockReading {
  hour: number;
  minute: number;
  /** `exact` is 24-hour notation. Null when the user did not say which half of the day. */
  half: 'am' | 'pm' | 'exact' | null;
}
export interface DurationSpan extends Place {
  type: 'duration';
  role: 'arrival_relative' | 'detour' | 'dwell' | 'other' | 'unknown';
  /** Null when it is not a whole number of minutes, or not certain, as in "20-30 minutes". */
  minutes: number | null;
  /** The kind of stop nearest to a dwell. */
  category?: StopKind;
  /** For a dwell that is no exact length. `text` has the words that say so: "at least 8 minutes". */
  limit?: { kind: 'at_least' | 'at_most'; text: string };
}
export interface DaySpan extends Place {
  type: 'day';
  day: 'tomorrow' | 'another';
  /** It belongs to a name or a thing, as in "the Monday sale". */
  inName: boolean;
}
export type TimeSpan = ClockSpan | DurationSpan | DaySpan;

export interface TimeReading {
  /** The text that the positions refer to. */
  text: string;
  tokens: readonly Token[];
  mentions: readonly Mention[];
  spans: readonly TimeSpan[];
}

const set = (words: string) => new Set(words.split(' '));

// ---- tokens ----

const TOKEN =
  /(?<number>\d+(?:[:.]\d+|h\d{2}(?!\d))?)|(?<word>(?<![\p{L}\p{M}])[ap]\.\s?m\b\.?|[\p{L}\p{M}]+(?:'[\p{L}\p{M}]+)*)|[^\s]/giu;
/** These do not end a clause. */
const JOINING = set('- ( : / & \' "');

function tokenize(text: string): Token[] {
  let clause = 0;
  return [...text.matchAll(TOKEN)].map((match) => {
    const raw = match[0];
    const kind = match.groups?.number ? 'number' : match.groups?.word ? 'word' : 'punctuation';
    if (kind === 'punctuation' && !JOINING.has(raw)) clause += 1;
    const word = raw.toLowerCase().replace(/^([ap])\.\s?m\.?$/, '$1m');
    return { word, raw, kind, start: match.index, end: match.index + raw.length, clause };
  });
}

// ---- numbers ----

const SMALL = (
  'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen ' +
  'sixteen seventeen eighteen nineteen'
).split(' ');
const TENS = 'twenty thirty forty fifty sixty'.split(' ');

const MINUTE = set('minute minutes min mins');
const HOUR = set('hour hours hr hrs h');
const VAGUE = set('few couple several');

// ---- words around a time ----

const DAY_NAME = '(?:mon|tues|wednes|thurs|fri|satur|sun)days?';
const DAY_SHORT = '(?:mon|tues?|wed|thu(?:rs?)?|fri|sat|sun)';
const MONTH =
  '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const NTH = String.raw`\d{1,2}(?:st|nd|rd|th)`;
const DAYS: readonly RegExp[] = [
  /\bday\s+after\s+tomorrow\b/gi,
  /\btomorrow\b/gi,
  new RegExp(String.raw`\b${DAY_NAME}\b`, 'gi'),
  // Short forms are also ordinary words. They need a word that introduces a day, or a time.
  new RegExp(String.raw`(?<=\b(?:by|on|before|until|next|this)\s+)${DAY_SHORT}\b`, 'gi'),
  new RegExp(
    String.raw`(?<=(?:\d|\b[ap]\.?m\.?|\bnoon|\bmidday|\bmidnight|o'clock|\b(?:${SMALL.slice(0, 12).join('|')}|thirty))\s+)${DAY_SHORT}\b`,
    'gi',
  ),
  /\b(?:Mon|Tues?|Wed|Thu(?:rs?)?|Fri|Sat|Sun)\b/g,
  /\byesterday\b|\bweekend\b|\bnext\s+(?:week|month)\b/gi,
  /\bin\s+(?:an?|\w+)\s+(?:days?|weeks?)\b/gi,
  new RegExp(String.raw`\b${MONTH}\.?\s+(?:the\s+)?\d{1,2}(?:st|nd|rd|th)?\b(?!:)`, 'gi'),
  new RegExp(String.raw`\b(?:${NTH}|\d{1,2})\s+(?:of\s+)?${MONTH}\b`, 'gi'),
  new RegExp(String.raw`(?<=\b(?:by|on|before|until)\s+the\s+)${NTH}\b`, 'gi'),
  /\b\d{4}-\d{2}-\d{2}\b/g,
  /\b(?!24\/7\b)\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/g,
];

const CLOCK_CUES = set('by before until till than at');
/** "at 5 Guys", "at 5 main street": after "at" a bare number is a time only before these. */
const AFTER_A_TIME = set(
  'tomorrow today tonight on and or then please so but if because since as in at with without to ' +
    'from for via sharp latest the i we my it by before this that when while stop stopping get ' +
    "grab take bring drive go maybe possibly ideally next thanks i'm im i'll we're we'll i'd let's",
);
const STREET = set('road rd street st avenue ave drive dr lane ln boulevard blvd place crescent');
const NOT_A_TIME = set('km kilometers kilometres miles percent stars stops people dollars');
const PAST = set('past after');
const TO = set('to before');

const NEAR = set('about around approximately roughly just only like say');
const LIMIT = set(
  'about around approximately roughly just only like say the next a an at most max maximum up to ' +
    'under less than no more of another least exactly precisely quick short longer minimum',
);
/** What makes a length of visit a limit, before it and after it. The first that fits counts. */
const LIMITS: readonly ['at_least' | 'at_most', before: RegExp, after: RegExp][] = [
  [
    'at_least',
    /\b(?:at least|no less than|minimum)\b/,
    /^(?:or (?:more|longer)|at least|minimum)\b/,
  ],
  [
    'at_most',
    /\b(?:at most|no (?:more|longer) than|less than|up to|under|max|maximum)\b/,
    /^(?:or less|at most|max|maximum|tops)\b/,
  ],
  ['at_least', /\b(?:more|longer) than\b/, /^$/],
];
const DETOUR_LIMIT = set(
  'about only a an the at most max maximum up to under less than no more of is be by should must ' +
    'within below over exceeding not limit limited time',
);
const DETOUR = set('detour detours extra');
const SPEND = set('spend spending stay staying wait waiting stop stopping linger sit visit');
const DEPARTING = set('leave leaving depart departing');
/** "It closes at 9", "my flight leaves at 9". */
const EVENT = set('close closes closing closed open opens opening starts leaves departs');
const LEAVING = new Set([...DEPARTING, ...EVENT]);
/** They say when the trip begins only right beside the time: "heading out at 9", "at 9 I'm heading". */
const SETTING_OFF = set('head heading headed start starting');
/** "Heading out around 9", "setting off at 9". */
const OUT = set('out off over there home');
/** "Tonight around 9", "leaving around 9", "around 9 I'm heading": a time without an "at". */
const ROUGHLY = set('about around approximately roughly');
const BEFORE_ROUGHLY = new Set([
  ...DEPARTING,
  ...SETTING_OFF,
  ...OUT,
  ...set('tonight today tomorrow evening morning afternoon'),
]);
const AFTER_ROUGHLY = set("tonight i i'm im i'll we we're we'll");
/** All that may stand before a time that opens a sentence: "ok so tonight around 9 I'm leaving". */
const OPENS_WITH = set(
  'at about around approximately roughly just only like say on tonight today tomorrow later this ' +
    'evening morning afternoon hi hey hello ok okay so and then well please',
);
/** Between such a time and the verb: "at 9 PM tonight, I'll be leaving". */
const WHO_LEAVES = set(
  "tonight today tomorrow sharp , i i'm im i'll ill i'd id we we're we'll am are will be want need " +
    "have like would plan planning to let's lets us",
);
/** "At 9 it closes", "at 9 the store closes". */
const WHAT_CLOSES = /^(?:it |they |(?:the|that) (?:\S+ ){1,3}?)(?:closes?|opens?)\b/;
/** "Open for 20 minutes", "drive for 20 minutes": no visit, whatever stop stands near. */
const NO_VISIT_FOR = set('drive drives driving travel travelling traveling ride riding');
const ARRIVING = set('arrive arriving there reach be get');

/** Reads `userText` without its links, coordinates and identifiers. */
export function readTimes(userText: string): TimeReading {
  const text = replaceForbidden(userText, ' | ')
    .normalize('NFKC')
    .replace(/[’‘ʼ`]/g, "'");
  const tokens = tokenize(text);
  return new Reader(text, tokens).read();
}

/** Words between a kind of stop and its name: "gas at Esso", "Esso to get gas". */
const NAME_LINKS = set(
  'at from in for the a an my some to get getting grab grabbing buy pick up stop',
);

/**
 * The same text read again with the names of the recorded stops, which count like words for their
 * kind: "Esso for 8 minutes" is a visit, and "Tim Hortons after gas" an order. A name takes the place
 * of the words in it, and is one mention with its kind: "coffee at Tim Hortons".
 */
export function withNames({ text, tokens }: TimeReading, names: readonly Mention[]): TimeReading {
  const isPart = (one: Mention, other: Mention) =>
    overlap(one, other) && one.to - one.from < other.to - other.from;
  const own = names.filter((name) => !names.some((other) => isPart(name, other)));
  const kinds: readonly Mention[] = categoryMentions(tokens.map(({ word }) => word)).filter(
    (kind) => !own.some((name) => overlap(kind, name)),
  );
  const mentions: Mention[] = [];
  for (const mention of [...own, ...kinds].sort((a, b) => a.from - b.from)) {
    const last = mentions.at(-1);
    const isSame =
      last?.category === mention.category &&
      kinds.includes(last) !== kinds.includes(mention) &&
      tokens.slice(last.to, mention.from).every(({ word }) => NAME_LINKS.has(word));
    if (isSame) mentions.splice(-1, 1, { ...last, to: mention.to });
    else mentions.push(mention);
  }
  return new Reader(text, tokens, mentions).read();
}

class Reader {
  constructor(
    private readonly text: string,
    private readonly tokens: readonly Token[],
    private readonly mentions: readonly Mention[] = categoryMentions(
      tokens.map(({ word }) => word),
    ),
  ) {}

  read(): TimeReading {
    const { text, tokens, mentions } = this;
    const days = this.days();
    const taken = new Map(days.map((day) => [day.from, day]));
    const spans: TimeSpan[] = [];
    for (let at = 0; at < tokens.length;) {
      const span = taken.get(at) ?? this.duration(at) ?? this.clock(at);
      const clashes = days.some((day) => span && day !== span && overlap(day, span));
      if (span && !clashes) spans.push(span);
      at = span && !clashes ? span.to : at + 1;
    }
    for (const span of spans) {
      if (span.type === 'duration') this.giveRole(span);
      if (span.type === 'clock') this.giveClockRole(span);
    }
    // "Gas before 5, and the mall by 6": with several deadlines, the one of a stop is not the trip's.
    for (const role of ['arrival_clock', 'arrival_relative'] as const) {
      const all = spans.filter(
        (span): span is ClockSpan | DurationSpan => span.type !== 'day' && span.role === role,
      );
      const ofStops = all.filter(({ from }) => this.followsMention(from));
      if (ofStops.length < all.length) ofStops.forEach((span) => (span.role = 'other'));
    }
    return { text, tokens, mentions, spans };
  }

  // ---- looking around ----

  private word(at: number): string {
    return this.tokens[at]?.word ?? '';
  }
  private is(at: number, ...words: string[]): boolean {
    return words.includes(this.word(at));
  }
  private place(from: number, to: number): Place {
    const [start, end] = [this.tokens[from]?.start, this.tokens[to - 1]?.end];
    return { from, to, text: this.text.slice(start, end) };
  }
  /** The first token to the left in the same clause that is not one of `skipped`. */
  private left(from: number, skipped: ReadonlySet<string>): number {
    const clause = this.tokens[from]?.clause;
    let at = from - 1;
    while (
      this.tokens[at]?.clause === clause &&
      (skipped.has(this.word(at)) || this.is(at, ':', '('))
    )
      at -= 1;
    return this.tokens[at]?.clause === clause ? at : -1;
  }
  private clauseWords(at: number): string[] {
    const clause = this.tokens[at]?.clause;
    return this.tokens.filter((token) => token.clause === clause).map(({ word }) => word);
  }
  /** "gas before 5": the time comes right after a kind of stop. */
  private followsMention(from: number): boolean {
    const cue = this.left(from, NEAR);
    return this.mentions.some(({ to }) => to === cue || to === from);
  }

  // ---- numbers ----

  /** A whole number in digits or words, and where it ends. */
  private number(at: number): { value: number; next: number } | null {
    const token = this.tokens[at];
    if (!token) return null;
    if (/^\d{1,3}$/.test(token.word)) return { value: Number(token.word), next: at + 1 };
    const small = SMALL.indexOf(token.word) + 1;
    if (small > 0) return { value: small, next: at + 1 };
    const tens = TENS.indexOf(token.word);
    if (tens < 0) return null;
    const value = 20 + tens * 10;
    const unitAt = this.is(at + 1, '-') ? at + 2 : at + 1;
    const unit = SMALL.indexOf(this.word(unitAt)) + 1;
    // "twenty five minutes", but not the 20 of "twenty five-minute stops".
    return unit > 0 && unit < 10
      ? { value: value + unit, next: unitAt + 1 }
      : { value, next: at + 1 };
  }

  // ---- lengths of time ----

  private duration(at: number): DurationSpan | null {
    const read = this.durationAt(at);
    if (!read) return null;
    const { next } = read;
    const minutes = read.minutes !== null && Number.isInteger(read.minutes) ? read.minutes : null;
    // "10 minutes to 4" is a time of day.
    if ((this.clock(at)?.to ?? 0) > next) return null;
    return { type: 'duration', role: 'unknown', minutes, ...this.place(at, next) };
  }

  private durationAt(at: number): { minutes: number | null; next: number } | null {
    const unit = (i: number) => (HOUR.has(this.word(i)) ? 60 : MINUTE.has(this.word(i)) ? 1 : 0);
    if (this.is(at, 'hour') && this.is(at - 1, 'next')) return { minutes: 60, next: at + 1 };
    const article = this.is(at, 'a', 'an');
    const first = article ? at + 1 : at;

    if (VAGUE.has(this.word(first))) {
      const next = this.is(first + 1, 'of', 'more') ? first + 2 : first + 1;
      return unit(next) ? { minutes: null, next: next + 1 } : null;
    }
    // Half an hour, a half hour, a quarter of an hour, three quarters of an hour.
    const quarters = this.is(at, 'three') && this.is(at + 1, 'quarters');
    if (this.is(first, 'half', 'quarter') || quarters) {
      let next = quarters ? at + 2 : first + 1;
      if (this.is(next, 'of')) next += 1;
      if (this.is(next, 'a', 'an')) next += 1;
      if (this.is(next, '-')) next += 1;
      const part = quarters ? 0.75 : this.is(first, 'half') ? 0.5 : 0.25;
      return unit(next) ? { minutes: part * unit(next), next: next + 1 } : null;
    }

    const token = this.tokens[at];
    const compact = token && /^(\d{1,2})h(\d{2})$/.exec(token.word);
    if (compact) {
      const minutesLeft = this.is(at + 1, 'm', 'min', 'mins');
      const cue = this.left(at, LIMIT);
      if (!minutesLeft && !this.is(cue, 'in', 'within')) return null;
      const minutes = Number(compact[1]) * 60 + Number(compact[2]);
      return { minutes, next: at + (minutesLeft ? 2 : 1) };
    }
    if (token && /[:.]/.test(token.word) && token.kind === 'number') {
      const next = this.is(at + 1, '-') ? at + 2 : at + 1;
      if (!unit(next)) return null;
      const minutes = token.word.includes(':') ? null : Number(token.word) * unit(next);
      return { minutes, next: next + 1 };
    }

    const amount = article ? { value: 1, next: at + 1 } : this.number(at);
    if (!amount) return null;
    let { value, next } = amount;
    // "20-30 minutes", "20 to 30 minutes", "20 or 30 minutes" could be either.
    if (!article && this.is(next, '-', '–', '—', 'to', 'or')) {
      const upper = this.number(next + 1);
      if (upper && unit(upper.next)) return { minutes: null, next: upper.next + 1 };
    }
    const andAHalf = (i: number) =>
      this.is(i, 'and') && this.is(i + 1, 'a') && this.is(i + 2, 'half');
    if (andAHalf(next)) {
      value += 0.5;
      next += 3;
    }
    if (this.is(next, '-')) next += 1;
    const size = unit(next);
    if (!size) return null;
    next += 1;
    if (andAHalf(next)) return { minutes: (value + 0.5) * size, next: next + 3 };
    if (size === 60) {
      const rest = this.is(next, 'and') ? next + 1 : next;
      if (this.is(rest, 'a') && this.is(rest + 1, 'quarter'))
        return { minutes: value * 60 + 15, next: rest + 2 };
      const more = this.number(rest);
      const moreUnit = more && (this.is(more.next, '-') ? more.next + 1 : more.next);
      if (more && moreUnit && MINUTE.has(this.word(moreUnit))) {
        return { minutes: value * 60 + more.value, next: moreUnit + 1 };
      }
    }
    return { minutes: value * size, next };
  }

  // ---- clock times ----

  private clock(at: number): ClockSpan | null {
    const read = this.clockAt(at);
    if (!read) return null;
    let { next } = read;
    const { time } = read;
    if (time && (time.hour > 23 || time.minute > 59)) return null;
    if (time && this.is(next, 'am', 'pm')) {
      if (time.half === null) time.half = this.is(next, 'am') ? 'am' : 'pm';
      next += 1;
    }
    if (this.is(next, "o'clock")) {
      next += 1;
      if (time?.half === null && this.is(next, 'am', 'pm')) {
        time.half = this.is(next, 'am') ? 'am' : 'pm';
        next += 1;
      }
    }
    // "By 4 or 5" could be either.
    if (this.is(next, 'or') && this.tokens[next + 1]?.kind === 'number') {
      return { type: 'clock', role: 'unknown', time: null, ...this.place(at, next + 2) };
    }
    if (time?.half === null) time.half = this.partOfDay(at, time.hour);
    return { type: 'clock', role: 'unknown', time, ...this.place(at, next) };
  }

  private clockAt(at: number): { time: ClockReading | null; next: number } | null {
    const token = this.tokens[at];
    if (!token) return null;
    const reading = (hour: number, minute: number, text = ''): ClockReading => ({
      hour,
      minute,
      half: hour > 12 || hour === 0 || /^0\d/.test(text) ? 'exact' : null,
    });
    if (this.is(at, 'noon', 'midday')) {
      return { time: { hour: 12, minute: 0, half: 'pm' }, next: at + 1 };
    }
    if (this.is(at, 'midnight')) return { time: { hour: 12, minute: 0, half: 'am' }, next: at + 1 };

    // Half past four, a quarter to five, ten to 4, 10 minutes past 4.
    const first = this.is(at, 'a') && this.is(at + 1, 'quarter') ? at + 1 : at;
    const named = this.is(first, 'half') ? 30 : this.is(first, 'quarter') ? 15 : null;
    const amount = named === null ? this.number(at) : { value: named, next: first + 1 };
    if (amount && amount.value > 0 && amount.value < 60 && !this.is(at - 1, 'from', 'between')) {
      const side =
        named === null && MINUTE.has(this.word(amount.next)) ? amount.next + 1 : amount.next;
      const past = PAST.has(this.word(side));
      const hour = this.number(side + 1);
      if ((past || TO.has(this.word(side))) && hour && hour.value >= 1 && hour.value <= 12) {
        if (!this.endsLikeATime(hour.next, true)) return null;
        const { value } = hour;
        const time = past
          ? reading(value, amount.value)
          : reading(value - 1 || 12, 60 - amount.value);
        return { time, next: hour.next };
      }
      // "Half four" is 4:30 to some and 3:30 to others.
      const bare = named === 30 ? this.number(amount.next) : null;
      if (bare && bare.value <= 12 && this.endsLikeATime(bare.next, true)) {
        return { time: null, next: bare.next };
      }
    }

    const cue = this.word(this.left(at, NEAR));
    const isRough = ROUGHLY.has(this.word(at - 1));
    const beforeCue = this.word(this.left(at, NEAR) - 1);
    const isLoose =
      cue === 'tonight' ||
      (isRough && BEFORE_ROUGHLY.has(cue)) ||
      (cue === 'after' && (DEPARTING.has(beforeCue) || AFTER_ROUGHLY.has(this.word(at + 1))));
    const cued = CLOCK_CUES.has(cue) || isLoose;
    const marked = (i: number) => this.is(i, 'am', 'pm', "o'clock");
    const parts = /^(\d{1,2})([:.h])(\d{2})$/.exec(token.word);
    if (parts) {
      const [, h = '', mark, m = ''] = parts;
      if (mark === '.' && !cued && !marked(at + 1)) return null;
      return { time: reading(Number(h), Number(m), h), next: at + 1 };
    }
    const bareFits = (next: number) =>
      marked(next) ||
      (cued && this.endsLikeATime(next, cue === 'at' || isLoose)) ||
      (isRough && AFTER_ROUGHLY.has(this.word(next)));
    if (/^\d{4}$/.test(token.word)) {
      const [h, m] = [token.word.slice(0, 2), token.word.slice(2)];
      return bareFits(at + 1) ? { time: reading(Number(h), Number(m), h), next: at + 1 } : null;
    }
    const hour = this.number(at);
    if (!hour || hour.value > 24) return null;
    const minute = this.number(hour.next); // "four thirty"
    if (minute && minute.value >= 10 && minute.value < 60 && bareFits(minute.next)) {
      return { time: reading(hour.value, minute.value), next: minute.next };
    }
    return bareFits(hour.next) ? { time: reading(hour.value, 0), next: hour.next } : null;
  }

  /** What follows does not turn the number into an address, a name or an amount. */
  private endsLikeATime(next: number, strict: boolean): boolean {
    const token = this.tokens[next];
    if (!token || this.is(next, 'am', 'pm', "o'clock")) return true;
    if (token.kind === 'punctuation') return !this.is(next, '-', '/', '%', '$', '&', "'");
    if (token.kind === 'number') return false;
    if (
      AFTER_A_TIME.has(token.word) ||
      new RegExp(`^(?:${DAY_NAME}|${DAY_SHORT})$`).test(token.word)
    )
      return true;
    if (strict || /^\p{Lu}/u.test(token.raw)) return false;
    if (HOUR.has(token.word) || MINUTE.has(token.word) || NOT_A_TIME.has(token.word)) return false;
    return ![next, next + 1, next + 2].some((i) => STREET.has(this.word(i)));
  }

  /** "In the morning", "this evening", "tomorrow morning", "tonight", in the same clause. */
  private partOfDay(at: number, hour: number): 'am' | 'pm' | null {
    const words = this.clauseWords(at).join(' ');
    const said = (parts: string) =>
      new RegExp(`\\b(?:in the|this|tomorrow|${DAY_NAME}) (?:${parts})\\b`).test(words);
    const [morning, later] = [said('morning'), said('afternoon|evening')];
    if (morning !== later) return morning ? 'am' : 'pm';
    const night = /\b(?:tonight|at night|tomorrow night)\b/.test(words);
    return night && hour >= 5 && hour <= 11 ? 'pm' : null;
  }

  // ---- days ----

  private days(): DaySpan[] {
    const { text, tokens } = this;
    const found: DaySpan[] = [];
    for (const pattern of DAYS) {
      for (const match of text.matchAll(pattern)) {
        const [start, end] = [match.index, match.index + match[0].length];
        const from = tokens.findIndex((token) => token.end > start);
        const to = tokens.findLastIndex((token) => token.start < end) + 1;
        const day = match[0].toLowerCase() === 'tomorrow' ? 'tomorrow' : 'another';
        const span = { type: 'day' as const, day, inName: false, ...this.place(from, to) } as const;
        if (found.some((other) => overlap(other, span))) continue;
        found.push({ ...span, inName: this.isDayInName(span) });
      }
    }
    return found;
  }

  /** "The Monday sale", "every Friday", "Friday Market". */
  private isDayInName({ from, to, day, text }: Place & Pick<DaySpan, 'day'>): boolean {
    if (day === 'tomorrow' || !new RegExp(`^(?:${DAY_NAME}|${DAY_SHORT})$`, 'i').test(text)) {
      return false;
    }
    if (this.is(from - 1, 'every', 'each')) return true;
    const next = this.tokens[to];
    if (next?.kind !== 'word' || AFTER_A_TIME.has(next.word) || next.word === 'noon') return false;
    if (/^(?:morning|afternoon|evening|night|midnight|midday)$/.test(next.word)) return false;
    if (this.is(from - 1, 'the', 'a', 'an', 'my', 'our')) return true;
    return (
      /^\p{Lu}/u.test(next.raw) && !this.is(from - 1, 'by', 'on', 'before', 'until', 'next', 'this')
    );
  }

  // ---- roles ----

  private giveRole(span: DurationSpan): void {
    const { from, to } = span;
    const cue = this.left(from, LIMIT);
    if (this.isDetour(from, to)) span.role = 'detour';
    else if (this.is(cue, 'in', 'within')) {
      const elsewhere = this.is(to, 'of') || LEAVING.has(this.verbBefore(from));
      span.role = elsewhere ? 'other' : 'arrival_relative';
    } else if (this.isDwell(from, to)) {
      span.role = 'dwell';
      span.category = this.nearestCategory(from, to);
      span.limit = this.limitOf(from, to);
    } else if (
      (this.is(to, 'to') &&
        this.is(to + 1, 'get', 'arrive', 'reach') &&
        !this.is(to + 2, 'ready')) ||
      (this.is(to, 'to') && this.is(to + 1, 'be') && this.is(to + 2, 'there', 'at'))
    ) {
      const what = this.mentions.some((mention) => mention.from <= to + 3 && mention.from > to + 1);
      span.role = what ? 'unknown' : 'arrival_relative';
    } else if (this.isFromNow(from, to, cue)) {
      span.role = 'arrival_relative'; // "arrive by about 45 minutes from now"
    } else if (
      this.is(cue, 'have') &&
      this.is(cue - 1, 'i', 'we') &&
      this.saysNoPurpose(from, to)
    ) {
      span.role = 'arrival_relative'; // "I have 40 minutes", for the whole trip
    }
  }

  /**
   * "45 minutes from now" after "by" or a word of arriving ("arrive", "get there", "be there"),
   * with "about" or "around" allowed between. Never after a verb of leaving in the same clause.
   */
  private isFromNow(from: number, to: number, cue: number): boolean {
    if (!this.is(to, 'from') || !this.is(to + 1, 'now')) return false;
    if (LEAVING.has(this.verbBefore(from))) return false;
    return this.is(cue, 'by') || ARRIVING.has(this.word(cue));
  }

  /** Nothing follows in the clause, as in "I have 40 minutes", and no stop is named as its purpose. */
  private saysNoPurpose(from: number, to: number): boolean {
    const goesOn = this.tokens[to]?.clause === this.tokens[from]?.clause;
    return !goesOn && !this.is(to + 1, 'for', 'at', 'in') && !this.namesPlaceOfStop(from);
  }

  /** "At the pharmacy", "for coffee", "to the coffee stop", in the clause of this token. */
  private namesPlaceOfStop(at: number): boolean {
    return this.mentions.some(({ from }) => {
      const before = this.is(from - 1, 'a', 'an', 'the', 'my', 'some') ? from - 2 : from - 1;
      const sameClause = this.tokens[from]?.clause === this.tokens[at]?.clause;
      return sameClause && this.is(before, 'at', 'for', 'in', 'to');
    });
  }

  private isDetour(from: number, to: number): boolean {
    let next = to;
    while (this.is(next, '-', 'of', 'max', 'maximum', 'at', 'most', 'or', 'less')) next += 1;
    if (DETOUR.has(this.word(next)) || this.is(next, 'additional', 'longer')) return true;
    if (this.is(to, 'out') && this.is(to + 1, 'of') && this.is(to + 3, 'way')) return true;
    if (this.is(to, 'off') && (this.is(to + 1, 'route') || this.is(to + 2, 'route', 'way', 'path')))
      return true;
    const cue = this.word(this.left(from, DETOUR_LIMIT));
    // "Add at most 5 minutes", but not "add 5 minutes", nor "add at most 5 minutes at the pharmacy".
    const limited = this.is(from - 1, 'most', 'than', 'to', 'max', 'maximum', 'only');
    const adds = limited && ['add', 'adds', 'adding'].includes(cue);
    const atAStop = this.is(to, 'at', 'for', 'in', 'of') || this.namesPlaceOfStop(from);
    return DETOUR.has(cue) || (adds && !atAStop);
  }

  private isDwell(from: number, to: number): boolean {
    const mentionAt = (at: number) => this.mentions.some((mention) => mention.from === at);
    const skipArticle = (at: number) => (this.is(at, 'a', 'an', 'the', 'some') ? at + 1 : at);
    let next = this.is(to, '-') ? to + 1 : to;
    if (this.is(next, 'stop', 'break', 'visit') || mentionAt(next)) return true;
    if (this.is(next, 'at', 'in', 'for', 'to', 'of')) next = skipArticle(next + 1);
    if (next > to && mentionAt(next)) return true;
    const before = this.left(from, LIMIT);
    if (SPEND.has(this.word(before))) return true;
    // "Coffee (30 min)", but not "coffee 30 minutes before the mall", nor "from here".
    const isGap = this.is(to, 'before', 'after', 'from', 'away', 'into');
    if (!isGap && this.mentions.some((mention) => mention.to === before + 1)) return true;
    if (!this.is(before, 'for')) return false;
    if (SPEND.has(this.word(this.left(before, LIMIT)))) return true;
    const verb = this.word(before - 1);
    if (LEAVING.has(verb) || NO_VISIT_FOR.has(verb)) return false;
    const clause = this.tokens[from]?.clause;
    return this.mentions.some((mention) => this.tokens[mention.from]?.clause === clause);
  }

  /** "At least 8 minutes", "8 minutes or less". Undefined for an exact or a rough length. */
  private limitOf(from: number, to: number): DurationSpan['limit'] {
    const clause = this.tokens[from]?.clause;
    const isBefore = (at: number) => this.tokens[at]?.clause === clause && LIMIT.has(this.word(at));
    let start = from;
    while (isBefore(start - 1)) start -= 1;
    const words = (first: number, end: number) =>
      this.tokens.slice(first, end).map(({ word }) => word);
    const before = words(start, from).join(' ');
    const after = words(to, to + 2).join(' ');
    for (const [kind, isBeforeIt, isAfterIt] of LIMITS) {
      const said = isAfterIt.exec(after)?.[0];
      if (!said && !isBeforeIt.test(before)) continue;
      const end = to + (said ? said.split(' ').length : 0);
      return { kind, text: this.place(start, end).text };
    }
    return undefined;
  }

  private nearestCategory(from: number, to: number): StopKind | undefined {
    const clause = this.tokens[from]?.clause;
    // "20 minutes at the pharmacy" says it outright, however near another one is.
    let next = this.is(to, '-') ? to + 1 : to;
    if (this.is(next, 'at', 'in', 'for', 'of')) next += 1;
    if (this.is(next, 'a', 'an', 'the', 'some')) next += 1;
    const linked = next > to && this.mentions.find((mention) => mention.from === next);
    if (linked) return linked.category;
    const distance = (mention: Mention) =>
      mention.from >= to ? mention.from - to : from - mention.to;
    return this.mentions
      .filter((mention) => this.tokens[mention.from]?.clause === clause)
      .sort((a, b) => distance(a) - distance(b))[0]?.category;
  }

  private giveClockRole(span: ClockSpan): void {
    const cue = this.left(span.from, NEAR);
    const isLimit = this.is(cue, 'by', 'before', 'until', 'till', 'than');
    // "Leave now and be there by 9", "leaving now for the mall by 9": the time is of the arrival.
    const verbAt = this.verbAt(span.from);
    const isNow = DEPARTING.has(this.word(verbAt)) && this.isNow(verbAt + 1);
    const verb = isNow ? '' : this.word(verbAt);
    const isEvent =
      EVENT.has(verb) ||
      (DEPARTING.has(verb) && this.is(verbAt - 1, 'is')) || // "my bus is leaving at 9"
      (!verb && !isLimit && this.isOfWhatCloses(span.to));
    if (isEvent) span.role = 'event';
    else if (DEPARTING.has(verb) || (!isLimit && this.isSettingOff(span, cue))) {
      span.role = 'departure_clock';
    } else if (this.is(cue, 'after', 'since', 'from')) span.role = 'other';
    else if (isLimit || verb) span.role = 'arrival_clock';
  }

  private isNow(at: number): boolean {
    return this.is(at, 'now') || (this.is(at, 'right') && this.is(at + 1, 'now'));
  }

  /** "Heading out at 9", "starting at 9", and "tonight around 9 I'm heading to the airport". */
  private isSettingOff({ from, to }: ClockSpan, cue: number): boolean {
    const clause = this.tokens[from]?.clause;
    const last = this.is(cue, 'at', 'after') ? cue - 1 : cue;
    let verb = last;
    while (OUT.has(this.word(verb))) verb -= 1;
    const isVerb =
      SETTING_OFF.has(this.word(verb)) || (verb < last && this.is(verb, 'set', 'setting'));
    if (isVerb && this.tokens[verb]?.clause === clause) return true;

    const before = this.tokens.slice(0, from).filter((token) => token.clause === clause);
    // "My flight is at 9 I'm heading to the airport" is no time of leaving.
    if (!before.every(({ word, kind }) => OPENS_WITH.has(word) || kind === 'punctuation'))
      return false;
    let next = to;
    while (WHO_LEAVES.has(this.word(next))) next += 1;
    return DEPARTING.has(this.word(next)) || SETTING_OFF.has(this.word(next));
  }

  /** What comes right after the time closes or opens then: "at 9 it closes", not "it closes at 10". */
  private isOfWhatCloses(to: number): boolean {
    const clause = this.tokens[to]?.clause;
    const after = this.tokens.slice(to).filter((token) => token.clause === clause);
    const said = WHAT_CLOSES.exec(after.map(({ word }) => word).join(' '))?.[0];
    return said !== undefined && !this.is(to + said.split(' ').length, 'at', 'by');
  }

  /** The last verb of arriving or leaving before this token in its clause, or ''. */
  private verbBefore(at: number): string {
    return this.word(this.verbAt(at));
  }
  /** Where that verb is, or -1. */
  private verbAt(at: number): number {
    const clause = this.tokens[at]?.clause;
    return this.tokens.findLastIndex(
      (token, i) =>
        i < at && token.clause === clause && (LEAVING.has(token.word) || ARRIVING.has(token.word)),
    );
  }
}

export function overlap(a: Pick<Place, 'from' | 'to'>, b: Pick<Place, 'from' | 'to'>): boolean {
  return a.from < b.to && b.from < a.to;
}

// ---- values ----

/** Without AM or PM, a time is the one from this hour on, up to 12 hours later. */
const FIRST_HOUR = 7;

/**
 * 24-hour HH:MM. A time without AM or PM lies between 07:00 and 18:59. Only when that has passed
 * today, and the other half of the day has not, it is the other one.
 */
export function clockValue(
  { hour, minute, half }: ClockReading,
  day: 'today' | 'tomorrow' | 'another',
  askedAtMs: number,
  timeZone: string,
): string {
  const format = (h: number) => `${String(h).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  if (half === 'exact') return format(hour);
  const morning = hour % 12;
  if (half) return format(half === 'pm' ? morning + 12 : morning);
  const usual = morning >= FIRST_HOUR ? morning : morning + 12;
  const other = (usual + 12) % 24;
  const now = wallClock(askedAtMs, timeZone);
  const passed = (h: number) => h * 60 + minute < now.hour * 60 + now.minute;
  return format(day === 'today' && passed(usual) && !passed(other) ? other : usual);
}
