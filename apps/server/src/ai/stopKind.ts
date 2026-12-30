// What tells the recorded stops of one request apart. Eight kinds of stop are on the list. A stop
// that is none of them, such as a mall, is known by its name alone. Each of those has a key of its
// own, so that two of them never share their places, their order or the length of their visit.
import { Category, matchesCategory } from '@wayfinder/shared';
import { z } from 'zod';

/** What the model records for a stop. `other`: none of the kinds, so it needs the name of a place. */
export const StopCategory = Category.or(z.literal('other'));
export type StopCategory = z.infer<typeof StopCategory>;

/** A kind of stop, or the one stop that is known by its name alone: "place 2" is the second stop. */
export type StopKind = Category | `place ${number}`;

export const isCategory = (kind: string): kind is Category =>
  (Category.options as readonly string[]).includes(kind);

/** One key for each recorded stop, in the order of the record. */
export const kindsOf = (stops: readonly { category: StopCategory }[]): StopKind[] =>
  stops.map(({ category }, i): StopKind => (category === 'other' ? `place ${i + 1}` : category));

/** Only the kinds that are on the list. */
export const categoriesOf = (stops: readonly { category: StopCategory }[]): Category[] =>
  stops.flatMap(({ category }) => (category === 'other' ? [] : category));

/**
 * The kind of a place that was found. One that the user asked for by its name alone has the kind
 * that Google gives first: "Esso" is a gas station then, with everything that is checked for one.
 */
export function categoryOfPlace(
  kind: StopKind,
  { primaryType }: { primaryType?: string | undefined },
): Category | undefined {
  if (isCategory(kind)) return kind;
  return Category.options.find((one) => matchesCategory(one, { types: null, primaryType }));
}
