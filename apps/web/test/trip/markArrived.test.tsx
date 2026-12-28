// @vitest-environment jsdom
// "Mark as arrived": the first entry of the menu, and a button in the bar in place of that while it is
// likely to be needed. Never both, and it never moves under a finger or the keyboard.
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { NavigationView } from '@wayfinder/shared';
import {
  fakeDevice,
  fakeServer,
  mountApp,
  openTrip,
  pass,
  press,
  sent,
  text,
  unmountApp,
  view,
  type FakeServer,
} from '../navigationHelpers';
import { css, rule } from '../ui/helpers';

// With the simulator on, the device is not asked for its position.
vi.hoisted(() => vi.stubEnv('VITE_ENABLE_GPS_SIM', 'false'));

let server: FakeServer;
let device: ReturnType<typeof fakeDevice>;
beforeEach(() => {
  device = fakeDevice();
  server = fakeServer('active');
});
afterEach(unmountApp);

const at = (meters: number): Partial<NavigationView> => {
  const eta = view().eta!;
  return { eta: { ...eta, next: { ...eta.next!, meters } } };
};
async function open(patch: Partial<NavigationView> = {}) {
  server.nav = { ...server.nav, ...patch };
  mountApp();
  await openTrip('Open navigation');
}
let lat = 47.5;
async function sample(patch: Partial<NavigationView>) {
  server.nav = { ...server.nav, ...patch };
  lat += 0.001;
  await device.fix(lat);
  await pass(3_000);
}
const inBar = () =>
  [...document.querySelectorAll<HTMLButtonElement>('.wf-mark-place button')].map(
    (button) => button.textContent,
  );
const entries = () =>
  [...document.querySelectorAll<HTMLElement>('[role=menuitem]')].map((item) => item.textContent);
const inMenu = async () => {
  await press('More trip actions');
  const found = entries();
  await press('More trip actions');
  return found;
};
const MARK = 'Mark as arrived';
const REST = ['Complete trip', 'Cancel trip'];

it.each<[string, Partial<NavigationView>, boolean]>([
  ['far from the stop', at(2_860), false],
  ['200 m from the stop', at(200), false],
  ['closer than 200 m', at(199), true],
  ['the server waits for a position', { waitingForLocation: true, eta: null }, true],
  ['there is no position', { position: null }, true],
])('%s: in one of the two places', async (_, patch, near) => {
  await open(patch);
  expect(inBar()).toEqual(near ? [MARK] : []);
  expect(await inMenu()).toEqual(near ? REST : [MARK, ...REST]);
});

it('is in the bar while the device gives no position, and goes back to the menu after that', async () => {
  await open();
  expect(inBar()).toEqual([]);
  await device.fail(2);
  expect(inBar()).toEqual([MARK]);
  expect(await inMenu()).toEqual(REST);
  await device.fix(47.6);
  expect(inBar()).toEqual([]);
  expect(await inMenu()).toEqual([MARK, ...REST]);
});

it('is in neither place at a stop', async () => {
  await open({ arrived: true });
  expect(document.querySelector('.wf-mark-place')).toBeNull();
  expect(await inMenu()).toEqual(REST);
});

it('asks the same question from both places', async () => {
  await open();
  const trigger = document.querySelector<HTMLButtonElement>('[aria-label="More trip actions"]')!;
  const key = (name: string) =>
    act(() => {
      const event = new KeyboardEvent('keydown', { key: name, bubbles: true });
      document.activeElement?.dispatchEvent(event);
    });
  act(() => trigger.focus());
  key('ArrowUp');
  expect(document.activeElement?.textContent).toBe(MARK); // the first entry has the focus
  key('End');
  expect(document.activeElement?.textContent).toBe('Cancel trip');
  key('Home');
  act(() => (document.activeElement as HTMLElement).click()); // Enter on a button
  await pass();
  expect(text()).toContain('Mark Iceberg Fuels as arrived?');
  expect(document.activeElement).toBe(trigger); // where the dialog gives the focus back
  await press('Cancel');
  await sample(at(150));
  await press(MARK);
  expect(text()).toContain('Mark Iceberg Fuels as arrived?');
  expect(sent(server, 'stops/0/arrive')).toHaveLength(0);
  await press(MARK);
  expect(sent(server, 'stops/0/arrive')).toHaveLength(1);
});

it('stays where it is while the menu is open or the button has the focus', async () => {
  await open();
  await press('More trip actions');
  await sample(at(150));
  expect(entries()).toEqual([MARK, ...REST]);
  expect(inBar()).toEqual([]);
  await press('More trip actions');
  expect(inBar()).toEqual([MARK]);
  const button = document.querySelector<HTMLButtonElement>('.wf-mark-place button')!;
  act(() => button.focus());
  await sample(at(900)); // after a new route
  expect(document.activeElement).toBe(button);
  act(() => button.blur());
  await sample(at(890));
  expect(inBar()).toEqual([]);
});

it('its room in the bar is there before it is', async () => {
  await open();
  expect(document.querySelector('.wf-mark-place')?.childNodes).toHaveLength(0);
  expect(rule(css('styles/trip.css'), '.wf-mark-place')).toContain(
    'width: var(--wf-trip-mark-button)',
  );
});
