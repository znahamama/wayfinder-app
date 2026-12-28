// Names for places and starting points in our own data. They come from the user's words or our
// category list, never from the provider (D15).
import { CATEGORIES } from '@wayfinder/shared';
import { hasForbiddenContent, sanitizePlaceText } from '../maps/sanitize.js';
import type { FoundBy } from '../refs/refStore.js';

export const CURRENT_LOCATION = 'Current location';

/** Text with coordinates, links or identifiers in it is not used at all. */
export function labelFor({ userText, category }: FoundBy, otherwise: string): string {
  const typed = userText && !hasForbiddenContent(userText) ? sanitizePlaceText(userText) : '';
  return typed || (category ? CATEGORIES[category].label : otherwise);
}
