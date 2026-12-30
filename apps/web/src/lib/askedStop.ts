// How a stop of the request is known: by its kind, or by a name that is none of the kinds.
import type { Category } from '@wayfinder/shared';

/** The user's words for a place, with the quotation marks that the server puts around them. */
export type Typed = `"${string}"`;
/** A stop of the request: its kind, or its name when it was asked for by that alone. */
export type AskedStop = Category | Typed;
export const isTyped = (words: string): words is Typed => /^".*"$/.test(words);
