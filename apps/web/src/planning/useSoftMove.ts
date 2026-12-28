// The card of Start stands in the middle of the map, and at its left as soon as there is a route.
// The way between the two is shown, short and soft.
import { useLayoutEffect, useRef, type RefObject } from 'react';
import { prefersReducedMotion } from '../ui/reveal';

/** As --wf-duration-grow. */
const MOVE_MS = 220;

/**
 * Runs each time `beside` changes. The layout is the final one at once, and only what is painted moves:
 * the parts of the box around the card, and not that box, because the map measures it.
 */
export function useSoftMove(card: RefObject<HTMLElement | null>, beside: boolean): void {
  const was = useRef(beside);
  const from = useRef<DOMRect | null>(null);
  // While rendering, so before the page changes: there is no later moment to see the old place.
  if (was.current !== beside && !from.current) {
    from.current = card.current?.getBoundingClientRect() ?? null;
  }
  useLayoutEffect(() => {
    const before = from.current;
    was.current = beside;
    from.current = null;
    if (!before?.width || !card.current || prefersReducedMotion()) return;
    const now = card.current.getBoundingClientRect();
    if (!now.width) return;
    const x = before.left + before.width / 2 - (now.left + now.width / 2);
    const y = before.top - now.top;
    for (const part of card.current.parentElement?.children ?? []) {
      part.animate?.([{ transform: `translate(${x}px, ${y}px)` }, { transform: 'none' }], {
        duration: MOVE_MS,
        easing: 'ease-out',
      });
    }
  }, [beside]);
}
