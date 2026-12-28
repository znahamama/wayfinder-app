// The one card at the top of a trip. It is always the most important thing now.
import type { NavigationView } from '@wayfinder/shared';

export type CurrentCard = 'arrived' | 'closed' | 'next';

/** A closed road is ahead, and the user can still decide something about it. */
const undecided = ({ closure }: Pick<NavigationView, 'closure'>): boolean =>
  closure?.place === 'ahead' && closure.state !== 'kept' && closure.state !== 'taken';

/** Null when there is no stop ahead. At a stop there is nothing to decide about a road yet. */
export function currentCard(
  view: Pick<NavigationView, 'arrived' | 'nextStop' | 'closure'>,
): CurrentCard | null {
  if (view.arrived && view.nextStop) return 'arrived';
  if (!view.arrived && undecided(view)) return 'closed';
  return view.nextStop ? 'next' : null;
}
