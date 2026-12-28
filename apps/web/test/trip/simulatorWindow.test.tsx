// @vitest-environment jsdom
// The small window of the simulator, in development only: open, folded, and after a reload.
// simulatorBuild.test.ts checks that a production build has none of it.
import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exactHaversineMeters, type LatLngPoint, type NavigationView } from '@wayfinder/shared';
import {
  addStyles,
  fakeDevice,
  fakeServer,
  mountApp,
  openTrip,
  pass,
  press,
  reloadApp,
  sent,
  text,
  unmountApp,
  type FakeServer,
} from '../navigationHelpers';

vi.hoisted(() => {
  vi.stubEnv('VITE_GOOGLE_MAPS_BROWSER_KEY', 'test-key');
  vi.stubEnv('VITE_ENABLE_GPS_SIM', 'true');
});
vi.mock('@vis.gl/react-google-maps', () => ({
  __resetModuleState: () => undefined,
  APIProvider: (props: { children: ReactNode }) => props.children,
  Map: (props: { children: ReactNode }) => <div>{props.children}</div>,
  AdvancedMarker: (props: { title: string }) => <i data-marker={props.title} />,
  Polyline: (props: { strokeColor: string }) => <i data-line={props.strokeColor} />,
  useMap: () => null,
  useMapsLibrary: () => null,
}));

let server: FakeServer;
let device: ReturnType<typeof fakeDevice>;
/** The panel of the simulator is loaded by itself. */
const settle = () =>
  vi.waitFor(async () => {
    await pass(50);
    expect(text()).toContain('Simulated GPS');
  });
async function open(patch: Partial<NavigationView> = {}) {
  server.nav = { ...server.nav, ...patch };
  mountApp();
  await openTrip('Open navigation');
  await settle();
}
beforeEach(() => {
  device = fakeDevice();
  server = fakeServer('active');
});
afterEach(unmountApp);

const button = (words: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === words);
const name = () => button('Simulated GPS');
const visible = (part: Element | null | undefined) =>
  !!part && part.closest('[hidden]') === null && getComputedStyle(part).display !== 'none';
const isOpen = () => [name()?.getAttribute('aria-expanded'), visible(button('Play'))];

describe('the window of the simulator', () => {
  it('is open the first time, with every control', async () => {
    await open();
    addStyles();
    expect(isOpen()).toEqual(['true', true]);
    for (const words of ['Play', 'Wrong turn (simulated)', 'Close the road (simulated)']) {
      expect(visible(button(words)), words).toBe(true);
    }
    for (const words of ['Speed', 'Poor accuracy (120 m)', 'Notice of the closure (optional)']) {
      expect(text()).toContain(words);
    }
  });

  it('folds to its name, which stays in view, and the drive goes on', async () => {
    await open();
    addStyles();
    await press('Play');
    await press('Simulated GPS');
    expect(name()?.getAttribute('aria-expanded')).toBe('false');
    expect(visible(button('Pause'))).toBe(false);
    expect(visible(name())).toBe(true);
    const before = sent(server, 'location').length;
    await pass(9_100);
    expect(sent(server, 'location').length).toBeGreaterThan(before);
    await press('Simulated GPS');
    expect(visible(button('Pause'))).toBe(true);
  });

  it('remembers for the tab whether it was folded', async () => {
    await open();
    await press('Simulated GPS');
    reloadApp();
    await settle();
    expect(isOpen()).toEqual(['false', false]);
    await press('Simulated GPS');
    reloadApp();
    await settle();
    expect(isOpen()).toEqual(['true', true]);
  });

  const speed = () => document.querySelector<HTMLSelectElement>('.wf-sim select');
  const choose = (value: string) =>
    act(() => {
      const box = speed();
      if (!box) throw new Error('no speed');
      box.value = value;
      box.dispatchEvent(new Event('change', { bubbles: true }));
    });

  it('remembers the speed for the tab', async () => {
    await open();
    expect(speed()?.value).toBe('1');
    expect([...(speed()?.options ?? [])].map(({ text }) => text)).toEqual([
      '1x',
      '3x',
      '5x',
      '10x',
    ]);
    choose('10');
    reloadApp();
    await settle();
    expect(speed()?.value).toBe('10');
    const places = () => sent(server, 'location').map(({ body }) => body as LatLngPoint);
    await press('Play');
    await pass(3_100);
    const [from, to] = places().slice(-2);
    if (!from || !to) throw new Error('no two positions');
    expect(exactHaversineMeters(from, to)).toBeGreaterThan(300); // ten times 42 m, from standing
    sessionStorage.setItem('wayfinder.simulator.speed', '99');
    reloadApp();
    await settle();
    expect(speed()?.value).toBe('1');
  });

  it('opens also where the tab can store nothing', async () => {
    await open();
    const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    await press('Simulated GPS');
    expect(isOpen()).toEqual(['false', false]);
    blocked.mockRestore();
  });
});

describe('after a reload, when the planned start is gone', () => {
  const samples = () => sent(server, 'location').map(({ body }) => body as { lat: number });

  it('begins at the last known position of the trip', async () => {
    await open({ position: { lat: 47.55, lng: -52.71, accuracyM: 8 } });
    reloadApp();
    await settle();
    expect(button('Play')?.disabled).toBe(false);
    expect(text()).not.toContain('Plan a route first');
    expect(samples().at(-1)).toMatchObject({ lat: 47.55, lng: -52.71 });
    expect(device.geolocation.getCurrentPosition).not.toHaveBeenCalled();
  });

  it('begins at the start of the route when no position is known', async () => {
    await open({ position: null });
    reloadApp();
    await settle();
    expect(button('Play')?.disabled).toBe(false);
    expect(samples().at(-1)).toMatchObject({ lat: 38.5, lng: -120.2 });
  });

  it('asks the device only when nothing of the trip says it', async () => {
    await open({ position: null, route: undefined });
    expect(device.geolocation.getCurrentPosition).toHaveBeenCalled();
    expect(button('Play')?.disabled).toBe(true);
  });
});
