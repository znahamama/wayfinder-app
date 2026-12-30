// The user's words for each kind of stop. They describe a stop and not the destination, tell which
// stop a length of time belongs to, and show in which order the stops were asked for.
import type { Category } from '@wayfinder/shared';
import type { StopKind } from './stopKind.js';

/** Phrases count as phrases: "gas station" says nothing about the "station" of "train station". */
export const CATEGORY_WORDS: Readonly<Record<Category, readonly string[]>> = {
  fuel: ['gas station', 'petrol station', 'gas', 'gasoline', 'fuel', 'petrol'],
  coffee: ['coffee shop', 'coffee', 'cafe', 'café'],
  pharmacy: ['drug store', 'pharmacy', 'drugstore'],
  grocery: ['grocery store', 'grocery', 'groceries', 'supermarket'],
  restaurant: ['restaurant', 'food', 'breakfast', 'lunch', 'dinner', 'eat'],
  ev_charging: ['charging station', 'ev', 'charge', 'charging', 'charger'],
  parking: ['parking lot', 'parking garage', 'parking'],
  atm: ['cash machine', 'bank machine', 'atm', 'cash'],
};

const PHRASES = Object.entries(CATEGORY_WORDS)
  .flatMap(([category, phrases]) =>
    phrases.map((phrase) => ({ category: category as Category, words: phrase.split(' ') })),
  )
  .sort((a, b) => b.words.length - a.words.length);

/** Words `from` to `to` (not included) name this kind of stop, or the stop with this name. */
export interface Mention<Kind extends StopKind = StopKind> {
  category: Kind;
  from: number;
  to: number;
}

/** Every mention in a list of lower-case words, in order and without overlaps. */
export function categoryMentions(words: readonly string[]): Mention<Category>[] {
  const found: Mention<Category>[] = [];
  for (let at = 0; at < words.length;) {
    const match = PHRASES.find((phrase) => phrase.words.every((w, i) => words[at + i] === w));
    if (match) found.push({ category: match.category, from: at, to: at + match.words.length });
    at += match?.words.length ?? 1;
  }
  return found;
}
