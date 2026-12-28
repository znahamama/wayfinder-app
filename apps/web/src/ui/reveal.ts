/** The user asked the system for less motion. */
export const prefersReducedMotion = (): boolean =>
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/** Since the last scroll: where the pointer rests, once an event has said so. Null: it moved. */
let resting: { x: number; y: number } | 'unknown' | null = null;

/**
 * Scrolls a card or row to the middle of what is visible of the panel. On a phone the map and the
 * action bar cover the page's edges: the page's scroll padding leaves them out.
 */
export function reveal(element: Element | null | undefined): void {
  resting = 'unknown';
  element?.scrollIntoView?.({
    block: 'center',
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
  });
}

/**
 * Scrolls no further than needed to show all of `element`; if it is too tall, its top. The styles
 * keep it clear of the map and the action bar, and `--wf-keyboard` of a phone's keyboard.
 */
export function revealAll(element: HTMLElement | null): void {
  const visible = window.visualViewport;
  const covered = visible
    ? document.documentElement.clientHeight - (visible.offsetTop + visible.height)
    : 0;
  element?.style.setProperty('--wf-keyboard', `${Math.max(0, Math.round(covered))}px`);
  element?.scrollIntoView?.({
    block: 'nearest',
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
  });
}

/** `revealAll` for what has just opened, once it has grown to its height. */
export async function revealGrown(element: HTMLDetailsElement): Promise<void> {
  const growing = element.getAnimations?.({ subtree: true }) ?? [];
  await Promise.allSettled(growing.map(({ finished }) => finished));
  if (element.open) revealAll(element);
}

/** Shows the panel from its top. On a phone the page scrolls, not the panel. */
export function toTop(): void {
  // Beside the map the whole panel scrolls, and floating only its body. On Start it is the card over
  // the map, and from planning on what is in the card above its button.
  for (const selector of [
    '.wf-start-column',
    '.wf-planning-body',
    '.wf-shell-panel-body',
    '.wf-shell-panel',
  ]) {
    const box = document.querySelector(selector);
    if (box) box.scrollTop = 0;
  }
  document.documentElement.scrollTop = 0;
}

/** False while `reveal` moves rows or cards under a pointer that rests: that is not hovering. */
export function pointerMoved({ clientX: x, clientY: y }: { clientX: number; clientY: number }) {
  if (resting === 'unknown') resting = { x, y };
  if (resting && (resting.x !== x || resting.y !== y)) resting = null;
  return resting === null;
}

/**
 * The focus went to the map. The marker of the row or card it left stays raised, or it would drop
 * behind its neighbour between the press and the release, and the click would be lost.
 */
export const focusWentToMap = (event: FocusEvent): boolean =>
  event.relatedTarget instanceof Element && event.relatedTarget.closest('.wf-shell-map') !== null;
