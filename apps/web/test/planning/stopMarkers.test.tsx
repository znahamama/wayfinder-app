// @vitest-environment jsdom
// [UX-06, UX-10] A stop on the map and its itinerary card: one focused stop drives the marker, its
// callout and the card. Also Review, where the stops do nothing and times stay on one line.
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { PlanTurnResponse } from '@wayfinder/shared';
import { TripMenu } from '../../src/trip/TripMenu';
import { mappedAlternatives, mappedPlan } from '../fixtures/increment2';
import { bubbles, clickableMarkers, marker } from '../map/mapMock';
import { addStyles, mountApp, press, text, unmountApp } from '../navigationHelpers';
import { cleanup, render } from '../ui/helpers';
import { pickStart, plan, planningApi } from './planningHelpers';

vi.hoisted(() => {
  vi.stubEnv('VITE_GOOGLE_MAPS_BROWSER_KEY', 'test-key');
});
const mapProps = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock('@vis.gl/react-google-maps', async () =>
  (await import('../map/mapMock')).mapMock((props) => mapProps.push(props)),
);
afterEach(() => {
  unmountApp();
  cleanup();
  mapProps.length = 0;
});

async function start(answer: PlanTurnResponse) {
  const api = planningApi(answer);
  mountApp();
  await pickStart();
  await plan('Avalon Mall with a gas stop and a coffee');
  return api;
}
const cards = () => [...document.querySelectorAll<HTMLElement>('.wf-it-card')];
const ringed = () => cards().map((c) => c.classList.contains('wf-it-card--focused'));
const callout = () => {
  const box = document.querySelector('.wf-callout');
  return box && [...box.children].map((line) => line.textContent);
};
const lifted = (title: string) =>
  marker(title).querySelector('.wf-stop-pin--focused') !== null &&
  Number(marker(title).dataset.z) > 6;
const key = (target: EventTarget, name: string) =>
  act(() => {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }),
    );
  });

it('opens the callout, rings and scrolls to the card, and asks the server nothing', async () => {
  const api = await start(mappedPlan());
  const scrolled = vi.fn();
  cards().forEach((card, i) => (card.scrollIntoView = () => void scrolled(i)));
  const before = api.calls.length;
  const stop = marker('Stop 2');
  act(() => stop.focus());
  act(() => stop.click());
  expect(callout()).toEqual(['Kittiwake Coffee', 'Coffee', 'Stop 2 of 2', 'Arrive 3:44 PM NT']);
  expect(ringed()).toEqual([false, true, false]);
  expect(lifted('Stop 2')).toBe(true);
  expect(scrolled.mock.calls).toEqual([[1]]);
  // Again after the user scrolled away.
  act(() => stop.click());
  expect(scrolled.mock.calls).toEqual([[1], [1]]);
  expect(document.activeElement).toBe(stop);
  const box = document.querySelector('.wf-callout');
  expect(box?.closest('[role=dialog], [aria-live], [role=status]')).toBeNull();
  expect(box?.querySelector('button, a, img, [tabindex]')).toBeNull();
  act(() => marker('Stop 1').click());
  expect(callout()?.[0]).toBe('Iceberg Fuels');
  expect(document.querySelectorAll('.wf-callout')).toHaveLength(1);
  expect(api.calls).toHaveLength(before);
});

it('highlights the marker of a hovered or focused card, without a callout', async () => {
  await start(mappedPlan());
  const [first, second, last] = cards();
  /** Moves of a real pointer: more than one, each somewhere else. */
  const fire = (card: HTMLElement | undefined, type: string) =>
    act(() => {
      for (const clientX of [1, 2]) {
        card?.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX }));
      }
    });
  fire(first, 'mousemove');
  expect(lifted('Stop 1')).toBe(true);
  expect(callout()).toBeNull();
  fire(first, 'mouseout');
  expect(lifted('Stop 1')).toBe(false);
  act(() => second?.querySelector('button')?.focus());
  expect(lifted('Stop 2')).toBe(true);
  // Pressing the raised marker takes the focus: it must not drop behind a bubble before the click.
  act(() => marker('Stop 2').focus());
  expect(lifted('Stop 2')).toBe(true);
  act(() => second?.querySelector('button')?.focus());
  act(() => second?.querySelector('button')?.blur());
  fire(last, 'mousemove');
  expect(document.querySelector('.wf-stop-pin--focused')).toBeNull();
  // Hovering another card keeps the clicked stop.
  act(() => marker('Stop 2').click());
  fire(first, 'mousemove');
  expect(callout()?.[0]).toBe('Kittiwake Coffee');
  expect(lifted('Stop 1')).toBe(true);
});

it('is cleared by Escape, the empty map and a change of plan', async () => {
  await start(mappedAlternatives());
  expect(bubbles()).toHaveLength(3);
  const pin = () => act(() => marker('Stop 1').click());
  const cleared = () => callout() === null && !ringed().includes(true);
  pin();
  expect(cleared()).toBe(false);
  key(document.body, 'Escape');
  expect(cleared()).toBe(true);
  pin();
  act(() => (mapProps.at(-1)?.onClick as () => void)());
  expect(cleared()).toBe(true);
  pin();
  act(() => bubbles()[2]?.click());
  expect(cleared()).toBe(true);
  expect(marker('Stop 1').title).toContain('Foghorn Gas');
  act(() => bubbles()[0]?.click());
  expect(cleared()).toBe(true); // not remembered for the first plan
});

it('leaves Escape to an open dialog, menu or list', async () => {
  await start(mappedPlan());
  act(() => marker('Stop 1').click());
  const dialog = document.createElement('dialog');
  dialog.open = true;
  document.body.append(dialog);
  key(document.body, 'Escape');
  expect(callout()).not.toBeNull();
  dialog.remove();
  const optimize = document.querySelector('select');
  if (!optimize) throw new Error('no list');
  key(optimize, 'Escape');
  expect(callout()).not.toBeNull();

  // The real trip menu, beside the app.
  const app = [...document.body.children];
  render(<TripMenu atDestination={false} onChoose={() => undefined} />);
  document.body.append(...app);
  act(() => document.querySelector<HTMLElement>('[aria-label="More trip actions"]')?.click());
  const item = document.querySelector('[role=menuitem]');
  if (!item) throw new Error('no menu');
  key(item, 'Escape');
  expect(document.querySelector('[role=menu]')).toBeNull();
  expect(callout()).not.toBeNull();
  key(document.body, 'Escape');
  expect(callout()).toBeNull();
});

it('has no stop to click in Review or on Confirmed, and forgets the focused one', async () => {
  await start(mappedPlan());
  act(() => marker('Stop 1').click());
  await press('Review trip');
  expect(callout()).toBeNull();
  expect(clickableMarkers()).toHaveLength(0);
  expect(marker('Stop 1').querySelector('.wf-stop-pin')).not.toBeNull();
  await press('Back to plans');
  expect(callout()).toBeNull();
  await press('Review trip');
  await press('Save for later');
  expect(text()).toContain('Trip saved');
  expect(clickableMarkers()).toHaveLength(0);
  expect(mapProps.at(-1)?.onClick).toBeUndefined();
});

it('says the day of a next-day stop, on one line in Review', async () => {
  const later = JSON.stringify(mappedPlan()).replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, (iso) =>
    new Date(Date.parse(iso) + 500 * 60_000).toISOString(),
  );
  await start(PlanTurnResponse.parse(JSON.parse(later)));
  expect(marker('Stop 2').title).toMatch(/arrive Sun 12:04 AM NT$/);
  act(() => marker('Stop 2').click());
  expect(callout()?.at(-1)).toBe('Arrive Sun 12:04 AM NT');
  await press('Review trip');
  addStyles();
  // After "Leave now" and the first stop.
  const time = [...document.querySelectorAll('.wf-review-time')][2];
  if (!time) throw new Error('no time');
  expect(time.textContent).toBe('Sun 12:04 to 12:14 AM');
  expect(getComputedStyle(time).whiteSpace).toBe('nowrap');
});
