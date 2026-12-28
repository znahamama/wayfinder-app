// @vitest-environment jsdom
// Buttons that wait for the server: aria-busy on the one that was used, the same words, and no
// second request. Pressed is a style of its own, at once.
import type { ReactNode } from 'react';
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HistoryView } from '../../src/history/HistoryView';
import { fuelCafePlan } from '../fixtures/increment2';
import {
  OTHER,
  MALL_STOP,
  fakeDevice,
  fakeServer,
  mountApp,
  openTrip,
  pass,
  press,
  refusal,
  text,
  unmountApp,
  view,
} from '../navigationHelpers';
import { field, pickStart, plan, planningApi, type } from '../planning/planningHelpers';
import { cleanup, css, render, rule } from './helpers';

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
let device: ReturnType<typeof fakeDevice>;
beforeEach(() => {
  device = fakeDevice();
});
afterEach(unmountApp);

type Handler = (path: string, init?: RequestInit) => Promise<Response>;
/** Holds the answers to these requests until `release`, and counts them. */
function hold(matches: (path: string, method: string) => boolean) {
  const usual = globalThis.fetch as unknown as Handler;
  const held: (() => void)[] = [];
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) =>
    matches(path, init?.method ?? 'GET')
      ? new Promise<Response>((resolve) => held.push(() => resolve(usual(path, init))))
      : usual(path, init),
  );
  return {
    count: () => held.length,
    release: async () => {
      for (const go of held.splice(0)) go();
      await pass();
      await pass();
    },
  };
}
const busy = () =>
  [...document.querySelectorAll<HTMLButtonElement>('button[aria-busy=true]')].map((b) => {
    expect(b.disabled).toBe(true);
    return b.getAttribute('aria-label') ?? b.textContent;
  });

it('Search and Save for later, with the words they already had', async () => {
  planningApi(fuelCafePlan());
  mountApp();
  const search = hold((path) => path.endsWith('/places/search'));
  const input = field('Search for a starting place');
  type(input, 'Memorial University');
  for (let i = 0; i < 2; i++) act(() => input.closest('form')?.querySelector('button')?.click());
  await pass();
  expect(busy()).toEqual(['Searching…']);
  expect(search.count()).toBe(1);
  await search.release();
  expect(busy()).toEqual([]);

  await pickStart2();
  await plan('to the mall');
  await press('Review trip');
  const confirm = hold((path) => path.endsWith('/confirm'));
  await press('Save for later');
  expect(busy()).toEqual(['Saving…']);
  expect(confirm.count()).toBe(1);
  await confirm.release();
  expect(text()).toContain('Trip saved');
});
/** The result is already on screen. */
async function pickStart2(): Promise<void> {
  const found = [...document.querySelectorAll('button')].find((b) =>
    b.textContent.startsWith('Memorial University'),
  );
  if (found) act(() => found.click());
  else await pickStart();
  await pass();
}

it('Mark as arrived, Continue, and the menu for what is chosen in it', async () => {
  for (const [steps, path, label] of [
    [
      ['More trip actions', 'Mark as arrived', 'Mark as arrived'],
      'stops/0/arrive',
      'More trip actions',
    ],
    [
      ['More trip actions', 'Complete trip', 'Yes, complete trip'],
      '/complete',
      'More trip actions',
    ],
    [['More trip actions', 'Cancel trip', 'Yes, cancel trip'], '/cancel', 'More trip actions'],
  ] as const) {
    fakeServer('active');
    const held = hold((p) => p.endsWith(path));
    mountApp();
    await openTrip('Open navigation');
    for (const step of steps) await press(step);
    expect(busy()).toEqual([label]);
    expect(held.count()).toBe(1);
    await held.release();
    expect(busy()).toEqual([]);
    unmountApp();
    device = fakeDevice();
  }
  const server = fakeServer('active');
  server.nav = view({ arrived: true, arrivedBy: 'manual' });
  const held = hold((p) => p.endsWith('stops/0/complete'));
  mountApp();
  await openTrip('Open navigation');
  const next = [...document.querySelectorAll('button')].find((b) =>
    b.textContent.startsWith('Continue to'),
  );
  act(() => {
    next?.click();
    next?.click();
  });
  await pass();
  expect(busy()).toEqual([next?.textContent]);
  expect(held.count()).toBe(1);
});

it('Finish trip', async () => {
  const server = fakeServer('active');
  server.nav = view({
    arrived: true,
    nextStop: {
      id: MALL_STOP,
      seq: 1,
      kind: 'destination',
      category: null,
      label: 'mall',
      name: 'Mall',
    },
  });
  const held = hold((p) => p.endsWith('/complete'));
  mountApp();
  await openTrip('Open navigation');
  await press('Finish trip');
  expect(busy()).toEqual(['Finish trip']);
  await held.release();
  expect(text()).toContain('You made it to');
});

it('End trip of another trip, and again after an error', async () => {
  const server = fakeServer('confirmed');
  server.onStart = () => refusal(409, 'another_trip_active', { tripId: OTHER });
  mountApp();
  await openTrip('Start trip');
  await device.fix(47.5);
  const held = hold((p) => p.endsWith(`${OTHER}/cancel`));
  await press('End trip');
  await press('Yes, end trip');
  expect(busy()).toEqual(['End trip']);
  expect(held.count()).toBe(1);
  await held.release();
  expect(busy()).toEqual([]);
});

it('the deletions, one at a time, and usable again after a failure', async () => {
  vi.useFakeTimers();
  fakeServer('active');
  let fail = true;
  const usual = globalThis.fetch as unknown as Handler;
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
    if (init?.method !== 'DELETE') return usual(path, init);
    return Promise.resolve(fail ? refusal(503, 'internal') : new Response('null'));
  });
  const held = hold((_, method) => method === 'DELETE');
  HTMLDialogElement.prototype.showModal = () => undefined;
  HTMLDialogElement.prototype.close = () => undefined;
  render(<HistoryView />);
  await pass();
  await press('Delete all history');
  await press('Delete');
  expect(busy()).toEqual(['Delete all history']);
  await expect(press('Delete all my data')).rejects.toThrow('is disabled');
  expect(held.count()).toBe(1);
  await held.release();
  expect(busy()).toEqual([]);
  fail = false;
  await press('Retry');
  expect(busy()).toEqual(['Delete all history']);
  await held.release();
  expect(busy()).toEqual([]);
  cleanup();
});

it('is pressed at once, and quieter without another size while it waits', () => {
  const base = css('styles/base.css');
  const pressed = rule(base, 'button:where(:not(.gm-style *)):active:not(:disabled)');
  expect(pressed).toContain('transition: none');
  expect(pressed).toContain('opacity');
  const waiting = rule(base, "button[aria-busy='true']:where(:not(.gm-style *)):disabled");
  expect(waiting).toContain('opacity');
  expect(waiting).not.toMatch(/width|height|padding|font|margin/);
});
