// What jsdom cannot measure: the boxes of the shell, and an observer that tells when they change.
import { act } from 'react';
import { vi } from 'vitest';

export interface Boxes {
  /** The window: its width decides between phone, tablet and desktop. */
  window: number;
  map: { width: number; height: number };
  /** The right edge of the floating panel. The map begins at 0. */
  panelRight: number;
  /** The bottom edge of the bar over the map, below the top of the map. */
  topBarBottom: number;
}

const DESKTOP: Boxes = {
  window: 1456,
  map: { width: 1456, height: 799 },
  panelRight: 456,
  topBarBottom: 0,
};

/** The boxes are those given until `set` changes them, as a window or a panel does. */
export function fakeFrame(first: Partial<Boxes> = {}) {
  let boxes = { ...DESKTOP, ...first };
  const observers = new Set<() => void>();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly run: () => void) {}
      observe = () => void observers.add(this.run);
      unobserve = () => undefined;
      disconnect = () => void observers.delete(this.run);
    },
  );
  vi.stubGlobal('innerWidth', boxes.window);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const box = (left: number, top: number, width: number, height: number) =>
      new DOMRect(left, top, width, height);
    if (this.matches('.wf-shell-map')) return box(0, 0, boxes.map.width, boxes.map.height);
    if (this.matches('.wf-shell-panel, .wf-planning-card')) {
      return box(16, 16, boxes.panelRight - 16, 700);
    }
    if (this.matches('.wf-top-bar')) return box(480, 20, 720, boxes.topBarBottom - 20);
    return box(0, 0, 0, 0);
  });
  return {
    set: (next: Partial<Boxes>) =>
      act(() => {
        boxes = { ...boxes, ...next };
        vi.stubGlobal('innerWidth', boxes.window);
        for (const run of [...observers]) run();
        window.dispatchEvent(new Event('resize'));
      }),
  };
}
