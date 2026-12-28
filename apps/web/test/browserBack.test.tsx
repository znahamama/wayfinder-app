// @vitest-environment jsdom
// The browser's "back" closes History and Preferences, and does not leave the app. jsdom goes through
// its history later, as a browser does: with timers, which the tests let run.
import { act, StrictMode, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import {
  fakeDevice,
  fakeServer,
  isDriving,
  mountApp,
  openTrip,
  pass,
  press,
  reloadApp,
  text,
  unmountApp,
} from './navigationHelpers';
import { RETENTION } from '../src/history/HistoryView';
import { PRIVATE } from '../src/preferences/copy';
import { composer, type } from './planning/planningHelpers';

vi.hoisted(() => {
  vi.stubEnv('VITE_ENABLE_GPS_SIM', 'false');
});
vi.mock('@vis.gl/react-google-maps', () => ({
  __resetModuleState: () => undefined,
  APIProvider: (props: { children: ReactNode }) => props.children,
  Map: () => null,
  useMap: () => null,
  useMapsLibrary: () => null,
}));

/** Until the browser has gone through its history. */
const settled = () => pass(50);
/** Without any time for the browser in between, unlike `press`. */
const click = (label: string) =>
  act(() => [...document.querySelectorAll('button')].find((b) => b.textContent === label)?.click());
const browser = async (go: 'back' | 'forward') => {
  window.history[go]();
  await settled();
};
/** Only one of the two pages has this button, and only while it is open. */
const isOpen = (page: string) =>
  text()?.includes('Back to planning') === true &&
  text()?.includes(page === 'History' ? RETENTION : PRIVATE) === true;
const isPlanning = () => document.querySelector('.wf-planning-page:not([hidden])') !== null;
/** More than one entry above the start page would be a dead one. */
const entries = () => window.history.length;

let root: Root | undefined;
beforeEach(() => {
  fakeDevice();
  fakeServer('confirmed');
  // An entry of its own, so that nothing is left of the test before.
  window.history.pushState(null, '');
});
afterEach(async () => {
  act(() => root?.unmount());
  root = undefined;
  await settled();
  unmountApp();
});

it.each(['History', 'Preferences'])('goes from %s to planning, as it was', async (page) => {
  mountApp();
  await pass();
  type(composer(), 'Avalon Mall by 5');
  const before = entries();
  await press(page);
  expect(isOpen(page)).toBe(true);
  expect(entries()).toBe(before + 1);
  await browser('back');
  expect(isOpen(page)).toBe(false);
  expect(isPlanning()).toBe(true);
  expect(composer()?.value).toBe('Avalon Mall by 5');
  await browser('forward');
  expect(isOpen(page)).toBe(true);
});

it('"Back to planning" leaves no entry behind', async () => {
  mountApp();
  await pass();
  const before = entries();
  for (const page of ['History', 'Preferences', 'History']) {
    await press(page);
    expect(window.history.state).toEqual({ wfPage: page.toLowerCase() });
    await press('Back to planning');
    expect(isPlanning()).toBe(true);
    await settled();
    expect(window.history.state).toBeNull();
    expect(isPlanning()).toBe(true);
  }
  // Each one took the place of the one before it.
  expect(entries()).toBe(before + 1);
});

it('keeps up with quick clicks, also when React runs every effect twice', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  const container = document.createElement('div');
  document.body.replaceChildren(container);
  root = createRoot(container);
  act(() =>
    root?.render(
      <StrictMode>
        <App />
      </StrictMode>,
    ),
  );
  await pass();
  const before = entries();
  // No time for the browser between them.
  for (const button of ['History', 'Back to planning', 'Preferences', 'Back to planning']) {
    click(button);
  }
  click('Preferences');
  await settled();
  expect(isOpen('Preferences')).toBe(true);
  expect(window.history.state).toEqual({ wfPage: 'preferences' });
  expect(entries()).toBe(before + 1);
  await browser('back');
  expect(isPlanning()).toBe(true);
  expect(window.history.state).toBeNull();

  click('History');
  click('Back to planning');
  click('History');
  click('Back to planning');
  await settled();
  expect(isPlanning()).toBe(true);
  expect(window.history.state).toBeNull();
});

it('goes back to the trip that the page was opened from, and a trip has no entry', async () => {
  mountApp();
  await openTrip('Start trip');
  await settled();
  expect(window.history.state).toBeNull();
  const isTrip = () => document.querySelector('[aria-label="Trip"]') !== null;
  expect(isTrip()).toBe(true);
  await press('Preferences');
  expect(isTrip()).toBe(false);
  await browser('back');
  expect(isTrip()).toBe(true);
  expect(isDriving()).toBe(false); // it still waits for the first position
  expect(isOpen('Preferences')).toBe(false);
});

it('has no entry left when the page is loaded again', async () => {
  mountApp();
  await pass();
  await press('History');
  reloadApp();
  await settled();
  expect(isPlanning()).toBe(true);
  expect(window.history.state).toBeNull();
});
