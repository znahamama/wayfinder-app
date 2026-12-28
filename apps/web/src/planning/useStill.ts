import { useLayoutEffect, useRef, type RefObject } from 'react';

/**
 * Keeps an element where it is on the screen while what stands above it changes its height: another
 * plan can have a warning more, or one less. Call the function just before the change. Where there is
 * nothing left to scroll, the missing space goes above it and its line "Choose one of 3 ways", until
 * the next change.
 */
export function useStill(changesWith: unknown): [RefObject<HTMLDivElement | null>, () => void] {
  const box = useRef<HTMLDivElement>(null);
  const top = useRef<number | null>(null);
  useLayoutEffect(() => {
    const before = top.current;
    top.current = null;
    const element = box.current;
    if (!element) return;
    const line = element.closest('.wf-plans')?.querySelector<HTMLElement>('.wf-optimize');
    const first = line ?? element;
    first.style.marginTop = '';
    if (before === null) return;
    const moved = () => element.getBoundingClientRect().top - before;
    const card = element.closest('.wf-planning-body');
    // On a phone the page scrolls, not the card.
    const scrolls = card && card.scrollHeight > card.clientHeight;
    const scroller = scrolls ? card : document.scrollingElement;
    if (scroller) scroller.scrollTop += moved();
    const missing = -moved();
    if (missing < 1) return;
    const margin = parseFloat(getComputedStyle(first).marginTop) || 0;
    first.style.marginTop = `${margin + missing}px`;
  }, [changesWith]);
  return [
    box,
    () => {
      top.current = box.current?.getBoundingClientRect().top ?? null;
    },
  ];
}
