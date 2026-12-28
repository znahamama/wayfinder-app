// @vitest-environment jsdom
// Where the list of places opens. Downwards whenever about three rows fit there, because above the
// field is the request. jsdom has no layout, so the boxes are given here.
import { afterEach, expect, it, vi } from 'vitest';
import type { PlaceSuggestion } from '@wayfinder/shared';
import { SuggestionList } from '../src/SuggestionList';
import { cleanup, render } from './ui/helpers';

const ROW = 56;
const LOGO = 30;
const PANEL_END = 790;
const FIELD = 44;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** The list with so many places, under a field that begins at `top`. */
function open(places: number, top: number): HTMLElement {
  const box = (from: number, height: number) =>
    ({ top: from, bottom: from + height, left: 100, width: 300, height }) as DOMRect;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.className === 'wf-shell-panel') return box(0, PANEL_END);
    if (this.role === 'option' || this.getAttribute('role') === 'option') {
      return box([...(this.parentElement?.children ?? [])].indexOf(this) * ROW, ROW);
    }
    return box(top, FIELD);
  });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(places * ROW + LOGO);
  const items = Array.from({ length: places }, (_, i): PlaceSuggestion => ({
    suggestionRef: `sg_${i}`,
    mainText: `Tim Hortons ${i}`,
    secondaryText: "St. John's",
  }));
  render(
    <div className="wf-shell-panel">
      <div>
        <SuggestionList
          floats
          id="list"
          label="Places"
          items={items}
          active={null}
          onPick={vi.fn()}
        />
      </div>
    </div>,
  );
  const list = document.querySelector<HTMLElement>('.wf-suggestions');
  if (!list) throw new Error('no list');
  return list;
}
const isBelow = (list: HTMLElement) => list.style.bottom === 'auto';

it('opens downwards when three rows fit there, and scrolls inside', () => {
  // As at 1440 x 810: 5 places need 310 px and have 290. Above there is more room.
  const list = open(5, 450);
  expect(isBelow(list)).toBe(true);
  expect(list.style.top).toBe('500px');
  expect(list.style.maxHeight).toBe('290px');
});

it('opens upwards only when they do not fit', () => {
  // Three rows and the logo are 198 px.
  expect(isBelow(open(5, PANEL_END - FIELD - 6 - 198))).toBe(true);
  cleanup();
  const list = open(5, PANEL_END - FIELD - 6 - 197);
  expect(isBelow(list)).toBe(false);
  expect(list.style.top).toBe('auto');
});

it('needs no more room than its rows take', () => {
  expect(isBelow(open(1, PANEL_END - FIELD - 6 - 86))).toBe(true);
});

it('takes the larger side when neither has the room', () => {
  vi.stubGlobal('innerHeight', 300);
  const list = open(5, 60);
  expect(isBelow(list)).toBe(true);
});
