// The model part of "add one stop to the trip under way": one call, one tool, one correction at
// most. It says which kind of stop, which name the user gave it, and where it goes in the order,
// next to a stop that the user called by its kind or its name. Which stop of the trip has that name
// is not decided here. The model never gives a place of its own, a time or a position, and what it says must agree with the user's
// own words. The text is kept nowhere.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { Category, type FallbackReason } from '@wayfinder/shared';
import { categoryMentions, type Mention } from './categoryWords.js';
import { leavesOutStreet, originalPhrase, redactUserText, stopNameWords } from './grounding.js';
import { readTimes } from './timeExpressions.js';
import {
  ModelError,
  type ModelAdapter,
  type ModelMessage,
  type ModelTurn,
  type ToolSpec,
  type ToolUseBlock,
} from './model/types.js';

export const CHANGE_PROMPT_VERSION = 'trip-change.v3';
const PROMPT = readFileSync(
  path.join(import.meta.dirname, 'prompts', `${CHANGE_PROMPT_VERSION}.md`),
  'utf8',
);

const Placement = z.enum(['next', 'after', 'before', 'last']);

/** Strict: a place, a time or a position beside these is refused. */
const RecordChange = z
  .strictObject({
    category: Category.or(z.literal('other')),
    /** The user's own words for a particular place, or for anything of another kind. */
    place_query: z.string().trim().min(1).max(200).nullish(),
    placement: Placement,
    anchor_category: Category.nullable(),
    /** The user's own words for a stop of their trip. */
    anchor_query: z.string().trim().min(1).max(200).nullish(),
  })
  .refine(
    ({ placement, anchor_category, anchor_query }) =>
      isAnchored(placement) === Boolean(anchor_category ?? anchor_query),
  );

const isAnchored = (placement: z.infer<typeof Placement>) =>
  placement === 'after' || placement === 'before';

export const CHANGE_TOOL: ToolSpec = {
  name: 'record_change',
  description: 'Record the one stop to add to the trip under way, and where it goes.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['category', 'place_query', 'placement', 'anchor_category', 'anchor_query'],
    properties: {
      category: {
        type: 'string',
        enum: [...Category.options, 'other'],
        description:
          'The kind of the new stop, from a word the user wrote, or the kind of the place they named. other: a kind that is not in this list.',
      },
      place_query: {
        anyOf: [{ type: 'string' }, { type: 'null' }],
        description:
          'The particular place or brand the user named for the new stop, copied word for word. null when they named only a kind. With other: their words for what they want to add.',
      },
      placement: {
        type: 'string',
        enum: Placement.options,
        description:
          'after or before: next to the stop in anchor_category or anchor_query. last: just before the destination. next: first, or when the user does not say where.',
      },
      anchor_category: {
        anyOf: [{ type: 'string', enum: Category.options }, { type: 'null' }],
        description:
          'The kind of stop that after or before refers to, from a word the user wrote. null for next and last, and when they gave only its name.',
      },
      anchor_query: {
        anyOf: [{ type: 'string' }, { type: 'null' }],
        description:
          'The name of the stop that after or before refers to, copied word for word. null when the user called it only by its kind, and for next and last.',
      },
    },
  },
};

/** The stop to add, as the user said it. */
export type StopWish = {
  category: Category;
  /** The particular place they named, exactly as typed. */
  name?: string;
} & (
  | { placement: 'next' | 'last' }
  | { placement: 'after' | 'before'; anchor: Category }
  /** A stop of the trip by its name, exactly as typed. */
  | { placement: 'after' | 'before'; anchorName: string }
);

export type ChangeReading =
  | { kind: 'add'; wish: StopWish }
  /** One stop, but of a kind that cannot be added. `name`: the user's words for it, if they are safe to quote. */
  | { kind: 'other_kind'; name?: string }
  /** Not a request to add one stop. */
  | { kind: 'unsupported' }
  | { kind: 'failed'; reason: FallbackReason };

/** Makes two model calls at most. `onTurn` gets the usage of each. */
export async function readTripChange(
  model: ModelAdapter,
  text: string,
  signal: AbortSignal,
  onTurn: (turn: ModelTurn) => void = () => undefined,
): Promise<ChangeReading> {
  const request = JSON.stringify({ user_request: redactUserText(text) });
  const messages: ModelMessage[] = [{ role: 'user', content: [{ type: 'text', text: request }] }];
  let refused: Refusal | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    let turn: ModelTurn;
    try {
      turn = await model.createTurn({ system: PROMPT, messages, tools: [CHANGE_TOOL], signal });
    } catch (err) {
      if (!(err instanceof ModelError)) throw err;
      return { kind: 'failed', reason: signal.aborted ? 'ai_timeout' : 'ai_unavailable' };
    }
    onTurn(turn);
    if (turn.stopReason === 'refusal' || turn.stopReason === 'max_tokens') break;
    const calls = turn.content.filter((block): block is ToolUseBlock => block.type === 'tool_use');
    const [call] = calls;
    // Without a call, or with one for each of several stops, it is not one stop to add.
    if (!call || calls.length > 1) return { kind: 'unsupported' };
    const checked = check(call, text);
    if ('wish' in checked) return { kind: 'add', wish: checked.wish };
    if ('kind' in checked) return checked;
    refused = checked;
    const content = JSON.stringify({ ok: false, message: checked.message });
    messages.push(
      { role: 'assistant', content: turn.content },
      {
        role: 'user',
        content: [{ type: 'tool_result', toolUseId: call.id, content, isError: true }],
      },
    );
  }
  if (refused?.somethingElse) return { kind: 'unsupported' };
  return { kind: 'failed', reason: 'ai_invalid_output' };
}

interface Refusal {
  message: string;
  /** The user's words ask for more than one added stop. */
  somethingElse?: true;
}

const FORMAT =
  'Call record_change with category, place_query, placement, anchor_category and anchor_query only. For after and before, anchor_category is a kind of stop or anchor_query is a name. Both are null for next and last.';

const MORE_THAN_ONE: Refusal = {
  message:
    'user_request names more than the stop you recorded. If the other stop is the one to place it after or before, record it as anchor_category, or its name as anchor_query. If the user wants anything besides adding one stop, reply unsupported without a tool call.',
  somethingElse: true,
};

const ANOTHER_ORDER: Refusal = {
  message:
    'This is not the order the user wrote. Check last, next, before and after in user_request. For before and after, record the other stop: its kind as anchor_category, or its name as anchor_query. When such a word is part of a name, copy the whole name.',
};

type Range = Pick<Mention, 'from' | 'to'>;

/** What the model recorded, compared with the user's words. */
function check(
  call: ToolUseBlock,
  text: string,
): { wish: StopWish } | Extract<ChangeReading, { kind: 'other_kind' }> | Refusal {
  if (call.name !== CHANGE_TOOL.name) return { message: FORMAT };
  const parsed = RecordChange.safeParse(call.input);
  if (!parsed.success) return { message: FORMAT };
  const { category, place_query: query, placement, anchor_category, anchor_query } = parsed.data;

  const words = wordsOf(text);
  const overlap = (a: Range, b: Range) => a.from < b.to && b.from < a.to;
  if (category === 'other') {
    const own = query ? rangesOf(words, query) : [];
    const kinds = categoryMentions(words).filter(
      (kind) => kind.category !== anchor_category && !own.some((range) => overlap(kind, range)),
    );
    // Something that can be added is not passed over in silence.
    if (kinds.length > 0 || words.some((word) => CHANGES_A_STOP.has(word))) return MORE_THAN_ONE;
    const name = own.length > 0 && query ? originalPhrase(query, text) : undefined;
    return { kind: 'other_kind', ...(name && { name }) };
  }
  // Without a link or an address in it, because the answer can quote it.
  const typed = query ? originalPhrase(query, text) : undefined;
  const names = query && typed ? namesIn(words, query, category) : [];
  if (query && names.length === 0) {
    return {
      message:
        'place_query is not the name of a place in user_request. Copy the name exactly, as one continuous phrase, or use null when the user named only a kind of stop.',
    };
  }
  if (query && leavesOutStreet(query, text)) {
    return {
      message:
        'user_request has a street right after place_query. It is part of what the user named: copy the name with its street, as one continuous phrase.',
    };
  }
  // The stop to place it after or before, when it has a name. The words of the new stop are not it.
  const anchorName = anchor_query ? originalPhrase(anchor_query, text) : undefined;
  const anchorNames =
    anchor_query && anchorName && !saysOnlyAKind(anchor_query)
      ? rangesOf(words, anchor_query).filter((range) => !names.some((name) => overlap(range, name)))
      : [];
  if (anchor_query && anchorNames.length === 0 && !anchor_category) {
    return {
      message:
        'anchor_query is not the name of another stop in user_request. Copy the name exactly, as one continuous phrase. For a kind of stop use anchor_category. Use next when no stop is named.',
    };
  }
  const byName = anchorNames.length > 0;
  const anchor = byName ? null : anchor_category;
  // The words of a name are no other kind of stop: "Lunch Box". Nor is the kind right beside the
  // name of the other stop: "the Irving gas station".
  const isInName = (kind: Mention) =>
    [...names, ...anchorNames].some((name) => overlap(kind, name)) ||
    (kind.category === anchor_category &&
      kind.category !== category &&
      anchorNames.some(({ from, to }) => kind.to === from || kind.from === to));
  const mentions = [...names, ...categoryMentions(words).filter((kind) => !isInName(kind))];
  const named = new Set(mentions.map((mention) => mention.category));
  if (!named.has(category)) {
    return {
      message:
        'category is not in user_request. Use the kind of stop the user wrote. If they named a particular place, copy its name to place_query.',
    };
  }
  if (anchor && !named.has(anchor)) {
    return { message: 'anchor_category is not in user_request. Use next when no stop is named.' };
  }
  const other = [...named].find((kind) => kind !== category && kind !== anchor);
  if (other || asksForMore(words, mentions, category)) return MORE_THAN_ONE;
  const relationTo = (kind: Category, read: typeof relation) =>
    mentions
      .filter((mention) => mention.category === kind)
      .map((mention) => read(words, mention))
      .find((found) => found !== null);
  const toAnchor = byName
    ? anchorNames.map((name) => relationToOther(words, name)).find((found) => found !== null)
    : anchor && relationTo(anchor, relationToOther);
  const toNew = relationTo(category, relation);
  if ((toAnchor && toAnchor !== placement) || (toNew && category !== anchor)) {
    return { message: 'This is not the order the user wrote. Check which stop is the new one.' };
  }
  if (isAgainstOrder(placement, orderIn(words, text, [...names, ...anchorNames]), !toAnchor)) {
    return ANOTHER_ORDER;
  }
  const stop = { category, ...(typed && { name: typed }) };
  if (placement === 'after' || placement === 'before') {
    if (byName && anchorName) return { wish: { ...stop, placement, anchorName } };
    if (anchor) return { wish: { ...stop, placement, anchor } };
  }
  if (placement === 'next' || placement === 'last') return { wish: { ...stop, placement } };
  return { message: FORMAT };
}

const splitWords = (text: string) =>
  text
    .normalize('NFKC')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
const wordsOf = (text: string) => splitWords(redactUserText(text).normalize('NFKC').toLowerCase());

/** Everywhere the recorded name stands in the text. None when it only says a kind of stop. */
function namesIn(words: readonly string[], query: string, category: Category): Mention[] {
  return saysOnlyAKind(query)
    ? []
    : rangesOf(words, query).map((range) => ({ category, ...range }));
}

const saysOnlyAKind = (query: string) =>
  Category.options.some((kind) => stopNameWords(query, kind).length === 0);

/** Everywhere the phrase stands in the text. */
function rangesOf(words: readonly string[], phrase: string): Range[] {
  const wanted = wordsOf(phrase);
  if (wanted.length === 0) return [];
  return words.flatMap((_, from) =>
    wanted.every((word, i) => words[from + i] === word) ? [{ from, to: from + wanted.length }] : [],
  );
}

const CHANGES_A_STOP = new Set(
  'remove delete skip replace swap cancel instead removing skipping replacing'.split(' '),
);
const SEVERAL = new Set('2 3 two three several both couple few'.split(' '));

const REMOVES =
  / (?:remove|delete|skip|cancel|get rid of|drop(?! me| us)|(?:take|leave)(?! me| us)(?: \S+){0,6} out) /;
/** Then it asks for more than that, or it is about something else than a stop. */
const NOT_ONLY_A_STOP =
  / (?:add|trip|journey|destination|deadline|route|toll|tolls|highway|everything) /;

/** The sentence asks to take a stop away and for nothing more. Only for one that adds no stop. */
export function asksToRemove(text: string): boolean {
  const words = ` ${wordsOf(text).join(' ')} `;
  return REMOVES.test(words) && !NOT_ONLY_A_STOP.test(words);
}

/** Words for something this feature does not do, in case the model leaves that part out. */
function asksForMore(
  words: readonly string[],
  mentions: readonly Mention[],
  category: Category,
): boolean {
  return (
    words.some((word) => CHANGES_A_STOP.has(word)) ||
    mentions.some(
      ({ category: kind, from }) => kind === category && SEVERAL.has(words[from - 1] ?? ''),
    )
  );
}

const FILLER = new Set(
  'the a an my our we i ve have are at for to get getting got stop stopping stopped visit visiting been done with'.split(
    ' ',
  ),
);

/** "after the gas station", "before we get gas": what the user wrote right before this mention. */
function relation(words: readonly string[], { from }: Range): 'after' | 'before' | null {
  let at = from - 1;
  while (FILLER.has(words[at] ?? '')) at -= 1;
  const word = words[at];
  return word === 'after' || word === 'before' ? word : null;
}

/** Being at a stop, or on the way to it: "after we finish at", "before we reach". */
const THERE = new Set(
  (
    'done finish finished finishing leave leaving left reach reaching reached arrive arriving arrived ' +
    'go going went come coming head heading eat eating ate pass passing passed'
  ).split(' '),
);
const PREPOSITIONS = new Set('the a an my our at for to with up in from'.split(' '));

/** The same for the other stop, also with one such verb in between: "after we finish at". */
function relationToOther(words: readonly string[], range: Range): 'after' | 'before' | null {
  let at = range.from;
  while (PREPOSITIONS.has(words[at - 1] ?? '')) at -= 1;
  // Not across an order of its own: "Before we leave get gas".
  if (THERE.has(words[at - 1] ?? '')) {
    at -= 1;
    while (SHORT_VERBS.has(words[at - 1] ?? '')) at -= 1;
    return relation(words, { from: at, to: at });
  }
  return relation(words, range);
}

type Order = z.infer<typeof Placement>;

/** "Next to the mall", "a last minute change". */
const NO_ORDER = {
  next: new Set('to door time week month year day hour hours minute minutes few couple'.split(' ')),
  last: new Set('minute time night week month year for about only long longer'.split(' ')),
};
const VERB_BEFORE = new Set('should will can could would must'.split(' ')); // "it should last"
const TRIP_END = new Set('there destination arrival end home'.split(' '));
/** A word with a capital letter that begins no sentence. */
const CAPITAL = /(?<=[\p{L}\p{N}][\s"'“‘]+)\p{Lu}/gu;
/** What is left of "I'm" and "we're". */
const SHORT_VERBS = new Set(['m', 're', 'll']);

/**
 * Where the user's own words put the new stop. Words in a name say nothing, and neither do times.
 * After "before" and "after" only a name is another stop: one that was recorded, or a word with a
 * capital letter. Any other word may be the destination or no place at all: "after work".
 */
function orderIn(words: readonly string[], text: string, names: readonly Range[]): Set<Order> {
  const { text: read, tokens, spans } = readTimes(redactUserText(text));
  const wordAt = (token: number) => wordsOf(read.slice(0, tokens[token]?.start)).length;
  const times = spans.map(({ from, to }) => ({ from: wordAt(from), to: wordAt(to) }));
  const isIn = (ranges: readonly Range[], at: number) =>
    ranges.some(({ from, to }) => from <= at && at < to);
  const typed = redactUserText(text);
  const capitals = new Set(
    // In a text of capital letters alone they say nothing.
    (/\p{Ll}/u.test(typed) ? [...typed.matchAll(CAPITAL)] : []).map(
      ({ index }) => splitWords(typed.slice(0, index)).length,
    ),
  );
  const found = new Set<Order>();
  for (const [at, word] of words.entries()) {
    if (isIn(names, at)) continue;
    const after = words[at + 1] ?? '';
    if (word === 'next' || word === 'last') {
      const isOther =
        NO_ORDER[word].has(after) || isIn(times, at + 1) || VERB_BEFORE.has(words[at - 1] ?? '');
      // "After the last gas station" speaks of the other stop.
      if (!isOther && relation(words, { from: at, to: at + 1 }) === null) found.add(word);
    }
    if (word === 'before' || word === 'after') {
      let to = at + 1;
      while (
        !isIn(names, to) &&
        [FILLER, SHORT_VERBS, THERE].some((known) => known.has(words[to] ?? ''))
      ) {
        to += 1;
      }
      const other = words[to] ?? '';
      const isStop = words[to + 1] === 'stop' || words[to + 1] === 'one';
      const isJust = words[at - 1] === 'just' || words[at - 1] === 'right';
      const isEnd = TRIP_END.has(other) || /^arriv/.test(words[to - 1] ?? '');
      if (word === 'after' && other === 'last' && isStop) found.add('last');
      else if (word === 'before' && other === 'next' && isStop) found.add('next');
      else if (isIn(names, to) || (capitals.has(to) && !isIn(times, to))) found.add(word);
      else if (word === 'before' && isJust && isEnd) found.add('last');
    }
  }
  return found;
}

/** `isLoose`: no "before" or "after" stands at the stop that the model recorded for it. */
function isAgainstOrder(placement: Order, said: ReadonlySet<Order>, isLoose: boolean): boolean {
  if (isAnchored(placement)) return isLoose && said.has('last');
  if (placement === 'last') return said.size > 0 && !said.has('last');
  // "Next, add a pharmacy after Tim Hortons": the stop that is named counts.
  return said.has('after') || (said.size > 0 && !said.has('next'));
}
