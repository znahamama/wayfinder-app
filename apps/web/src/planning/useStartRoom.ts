// What Start leaves out in a low window, so that the card is seen whole: first the facts, then the
// third example, then the large title. Only when that is not enough does the card scroll.
import { useLayoutEffect, useRef, type RefObject } from 'react';

/** The words are for the styles (planning.css). Each step has those of the one before it. */
const STEPS = ['', 'no-facts', 'no-facts two-examples', 'no-facts two-examples small-title'];

/**
 * Measured, not read from the height of the window: an answer, a running trip or a long request
 * need the room as well. On a phone the page scrolls and the card never does, so nothing goes.
 * `contents`: what can change its height, and does not depend on the step.
 * `mode`: the way to plan. Its switch never changes the title, or the card would jump under it: one
 * that is small by then stays small until the window changes.
 */
export function useStartRoom(
  stage: RefObject<HTMLElement | null>,
  card: RefObject<HTMLElement | null>,
  contents: readonly RefObject<HTMLElement | null>[],
  mode: string,
): void {
  const first = useRef(0);
  // Before the card is measured with its new parts.
  useLayoutEffect(() => {
    if (stage.current?.dataset.room === STEPS.at(-1)) first.current = STEPS.length - 1;
  }, [mode]);

  useLayoutEffect(() => {
    if (!stage.current || typeof ResizeObserver === 'undefined') return;
    let size = '';
    // It is called before the page is painted, so no step in between is ever seen.
    const observer = new ResizeObserver(() => {
      const now = `${stage.current?.clientWidth} ${stage.current?.clientHeight}`;
      if (now !== size) first.current = 0;
      size = now;
      for (const step of STEPS.slice(first.current)) {
        if (stage.current) stage.current.dataset.room = step;
        if (!card.current || card.current.scrollHeight <= card.current.clientHeight + 1) return;
      }
    });
    for (const { current } of [stage, ...contents]) if (current) observer.observe(current);
    return () => observer.disconnect();
  }, []);
}
