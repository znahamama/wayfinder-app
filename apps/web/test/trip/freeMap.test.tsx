// @vitest-environment jsdom
// Where the map of a trip ends on a phone: above the bar, the sheet "Add a stop" and the open menu.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { FreeMap } from '../../src/trip/FreeMap';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('says how much of the window is below what is free, and forgets it with the trip', () => {
  let freeEnds = 640;
  let tell: () => void = () => undefined;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(run: () => void) {
        tell = run;
      }
      observe = () => undefined;
      disconnect = () => undefined;
    },
  );
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    return new DOMRect(0, 0, 390, this.matches('.wf-trip-free') ? freeEnds : 844);
  });
  const below = () => document.documentElement.style.getPropertyValue('--wf-trip-below');
  const root = createRoot(document.createElement('div'));
  act(() => root.render(<FreeMap />));
  expect(below()).toBe('204px');
  freeEnds = 300; // the sheet is open
  tell();
  expect(below()).toBe('544px');
  act(() => root.unmount());
  expect(below()).toBe('');
});
