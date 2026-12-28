// The order of the stops, as the user stated it. Only explicit words between two kinds of stop
// count: "coffee after gas", "gas, then coffee", "before coffee, get gas", "first gas and coffee".
// A list alone states no order.
import type { Category } from '@wayfinder/shared';
import type { Mention } from './categoryWords.js';
import { overlap, type TimeReading } from './timeExpressions.js';

const set = (words: string) => new Set(words.split(' '));
/** Words that may stand between a cue and the stop it is about. */
const FILLER = set(
  'a an the some my maybe possibly please i we want need would like to get getting grab grabbing ' +
    'pick picking up stop stopping for at by visit visiting go going have also quick , - and',
);
const JOINS = set('and , & or plus');

const OPENING = set('and but so then please or');
type Both = [readonly Mention[], readonly Mention[]];

interface Group {
  mentions: Mention[];
  from: number;
  to: number;
}

/** Pairs of kinds of stop: the first must be visited before the second. */
export type Precedence = readonly [Category, Category];

export interface StopWords {
  precedence: Precedence[];
  /** The kinds of stop in the order of their first mention. */
  mentioned: Category[];
}

export function readStopOrder(
  { tokens, mentions, spans }: TimeReading,
  /** Where the destination was named. "The supermarket" is no stop there. */
  destination: { from: number; to: number } | undefined,
  categories: readonly Category[],
): StopWords {
  const stops = mentions.filter(
    (mention) =>
      categories.includes(mention.category) && !(destination && overlap(mention, destination)),
  );
  const word = (at: number) => tokens[at]?.word ?? '';
  const words = (from: number, to: number) => tokens.slice(from, to).map((token) => token.word);
  const spansIn = (from: number, to: number) => spans.filter((s) => overlap(s, { from, to }));
  /** "Gas before 5 and coffee" is about a time, "coffee for half an hour, then gas" is not. */
  const hasTime = (from: number, to: number) =>
    spansIn(from, to).some(({ type }) => type !== 'duration');

  /** "After gas, get coffee": the cue opens its part of the sentence. */
  const leading = (from: number): 'after' | 'before' | undefined => {
    let at = from - 1;
    while (FILLER.has(word(at)) && !JOINS.has(word(at))) at -= 1;
    const cue = word(at);
    const opens = tokens[at - 1]?.kind !== 'word' || OPENING.has(word(at - 1));
    return opens && (cue === 'after' || cue === 'before') ? cue : undefined;
  };

  // "gas and coffee before the pharmacy": what is joined in a list shares the cue.
  const groups: Group[] = [];
  for (const mention of stops) {
    const last = groups.at(-1);
    const between = last && words(last.to, mention.from);
    const joined =
      between?.every((w) => FILLER.has(w) || JOINS.has(w)) && between.some((w) => JOINS.has(w));
    const listed = between?.includes(',') && last && leading(last.from);
    if (last && joined && !listed) {
      last.mentions.push(mention);
      last.to = mention.to;
    } else groups.push({ mentions: [mention], from: mention.from, to: mention.to });
  }

  const precedence: Precedence[] = [];
  const state = (first: readonly Mention[], second: readonly Mention[]) => {
    for (const a of first) {
      for (const b of second)
        if (a.category !== b.category) precedence.push([a.category, b.category]);
    }
  };

  groups.forEach((group, i) => {
    // "First gas and coffee", "gas first and coffee", "coffee, but gas first".
    const { mentions: own } = group;
    const firstAt = own.findIndex(({ from, to }) => {
      let at = from - 1;
      while (FILLER.has(word(at)) && !JOINS.has(word(at))) at -= 1;
      return word(at) === 'first' || word(to) === 'first';
    });
    const first = own[firstAt];
    if (first)
      state(
        [first],
        [...own.filter((m) => m !== first), ...groups.slice(i + 1).flatMap((g) => g.mentions)],
      );
    const last = own.at(-1);
    // "Gas and coffee afterwards", "gas and coffee after that".
    if (last && own.length > 1 && isAfterwards(words(last.to, last.to + 2))) {
      state(own.slice(0, -1), [last]);
    }

    const next = groups[i + 1];
    if (!next) return;
    const lengths = spansIn(group.to, next.from).filter(({ type }) => type === 'duration');
    const between = tokens
      .slice(group.to, next.from)
      .filter((_, at) => {
        const [from, to] = [group.to + at, group.to + at + 1];
        return !lengths.some((length) => overlap(length, { from, to }));
      })
      .map((token) => token.word);
    const cue = between.findIndex((w) => !FILLER.has(w));
    const said = between[cue];
    const rest = between.slice(cue + 1);
    const followed = said === 'followed';
    const clear = rest.every((w) => FILLER.has(w) || w === 'that' || w === 'then');
    if (said && clear && !hasTime(group.to, next.from)) {
      if (said === 'then' || said === 'afterwards' || followed) state(own, next.mentions);
      else if (said === 'before') state(own, next.mentions);
      else if (said === 'after') {
        // "gas, after that coffee" against "coffee after gas".
        if (rest.includes('that')) state(own, next.mentions);
        else state(next.mentions, own);
      }
    }
    // "After gas, get coffee", "before coffee, get gas".
    const lead = cue < 0 && leading(group.from);
    if (lead) state(...((lead === 'after' ? [own, next.mentions] : [next.mentions, own]) as Both));
    if (next.mentions.length === 1 && isAfterwards(words(next.to, next.to + 2)) && cue < 0) {
      state(own, next.mentions);
    }
    if (next.mentions.some(({ to }) => word(to) === 'first')) state(next.mentions, own);
  });
  return { precedence, mentioned: [...new Set(stops.map(({ category }) => category))] };
}

function isAfterwards([first, second]: string[]): boolean {
  if (first === 'afterwards' || first === 'later') return true;
  return first === 'after' && (second === undefined || [',', '.', 'that'].includes(second));
}

/** Every stated pair can be read from this order. */
export function followsOrder(
  order: readonly Category[],
  precedence: readonly Precedence[],
): boolean {
  return precedence.every(([a, b]) => {
    const [first, last] = [order.indexOf(a), order.lastIndexOf(b)];
    return first < 0 || last < 0 || first < last;
  });
}
