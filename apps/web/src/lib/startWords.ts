// The part of a request that may name its start, or say that it ends at the device, only to tell
// whether it has changed since the server was asked about it. What the words mean is read by the server alone.
import { DEVICE_WORDS, endsStart } from '@wayfinder/shared';

const PART = /[\p{L}\p{N}\p{M}]+(?:['’&.-]+[\p{L}\p{N}\p{M}]+)*|[.,;:!?()\n]/gu;
const isWord = (part: string | undefined) => part !== undefined && /[\p{L}\p{N}]/u.test(part);
/** The dot of "St. John's" ends nothing. */
const SHORT = new Set(['st', 'mt', 'dr']);
/** Before "at" and "in": "I'm at", "we are in", "starting at". */
const OPENS = new Set("im i'm i’m am were we're we’re are start starting".split(' '));

/** As the server compares them (tokens in ai/grounding.ts). */
const nameWords = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/['’‘ʼ`]/g, '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .match(/[\p{L}\p{N}]+(?:&[\p{L}\p{N}]+)*/gu) ?? [];
const SAYS_NOTHING = new Set(['the', 'of']);

/**
 * Every word that was typed for the start is in the name of this place: "Memorial" and "Memorial
 * University". The server checks it again and knows more spellings, so it never says less.
 */
export function hasStartWords(typed: string, name: string): boolean {
  const own = new Set(nameWords(name));
  const words = nameWords(typed).filter((word) => !SAYS_NOTHING.has(word));
  return words.length > 0 && words.every((word) => own.has(word));
}

export interface StartWords {
  /** What names the start. The same words here are the same start. Null when nothing does. */
  phrase: string | null;
  /** With the words before it, which decide whether it is one: "a gift from Costco". */
  key: string;
}

/** "To my location", "back here". Whether the trip ends there is read by the server. */
function mayEndAtDevice(parts: readonly string[]): boolean {
  const words = parts.map((part) => part.replace(/['’]/g, ''));
  return words.some(
    (word, at) =>
      (word === 'to' || word === 'back') &&
      [1, 2, 3, 4].some((n) => DEVICE_WORDS.has(words.slice(at + 1, at + 1 + n).join(' '))),
  );
}

/** Null when no word can begin a start, or nothing stands after it yet, and none may end the trip. */
export function startWords(text: string): StartWords | null {
  const all = text.toLowerCase().match(PART) ?? [];
  const parts = all.filter((part, i) => part !== '.' || !SHORT.has(all[i - 1] ?? ''));
  const found = parts.flatMap((part, at) => {
    const opens = part === 'at' || part === 'in';
    if (opens && !parts.slice(Math.max(0, at - 2), at).some((word) => OPENS.has(word))) return [];
    if (!opens && part !== 'from' && part !== 'leaving') return [];
    const rest = parts.slice(at + 1);
    const clauseEnd = rest.findIndex((next) => !isWord(next));
    const clause = clauseEnd < 0 ? rest : rest.slice(0, clauseEnd);
    const plain = clause.map((word) => word.replace(/['’]/g, ''));
    const stop = clause.findIndex((_, i) => endsStart(plain, i));
    let end = stop < 0 ? clause.length : stop;
    // "From Port to Port Pharmacy to the mall": the first "to" may belong to the name.
    if (clause[end] === 'to' || clause[end] === 'and') {
      const next = clause.indexOf('to', end + 1);
      if (next > 0) end = next;
    }
    const phrase = stop === 0 ? '' : clause.slice(0, end).join(' ');
    if (phrase === '') return [];
    const before = parts.slice(0, at);
    const context = before.slice(before.findLastIndex((word) => !isWord(word)) + 1);
    return [{ phrase, key: [...context, part, phrase].join(' ') }];
  });
  const endsThere = mayEndAtDevice(parts);
  if (found.length === 0 && !endsThere) return null;
  return {
    phrase: found.length > 0 ? found.map(({ phrase }) => phrase).join(' | ') : null,
    // Any word can change where the trip ends.
    key: endsThere ? parts.join(' ') : found.map(({ key }) => key).join(' | '),
  };
}
