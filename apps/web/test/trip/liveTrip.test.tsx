// @vitest-environment jsdom
// A trip under way in the real App: errors of the user's own actions, the arrival while the device
// reports nothing, and what a screen reader hears of a deadline that comes closer.
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NavigationView } from '@wayfinder/shared';
import {
  askArrived,
  FUEL_STOP,
  MALL_STOP,
  NEW_STOP,
  TRIP,
  fakeDevice,
  fakeServer,
  hasButton,
  mountApp,
  openTrip,
  pass,
  press,
  refusal,
  sent,
  text,
  unmountApp,
  view,
  type FakeServer,
} from '../navigationHelpers';

vi.hoisted(() => {
  vi.stubEnv('VITE_GOOGLE_MAPS_BROWSER_KEY', 'test-key');
  vi.stubEnv('VITE_ENABLE_GPS_SIM', 'false');
});
vi.mock('@vis.gl/react-google-maps', () => ({
  __resetModuleState: () => undefined,
  APIProvider: (props: { children: ReactNode }) => props.children,
  Map: (props: { children: ReactNode }) => <div>{props.children}</div>,
  AdvancedMarker: () => null,
  Polyline: () => null,
  useMap: () => null,
  useMapsLibrary: () => null,
}));

let device: ReturnType<typeof fakeDevice>;
beforeEach(() => {
  device = fakeDevice();
});
afterEach(unmountApp);

const alerts = () => [...document.querySelectorAll('[role=alert]')].map((a) => a.textContent);
const heard = () => document.getElementById('wf-announce')?.textContent;

/** The next answer to a call that ends like this is a failure. The others are as before. */
function failNext(rest: string, code = 'provider_unavailable') {
  const real = globalThis.fetch;
  let failures = 1;
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
    if (failures === 0 || !path.endsWith(`/${rest}`)) return real(path, init);
    failures -= 1;
    return Promise.resolve(refusal(502, code, { message: `failed: ${rest}` }));
  });
}
let lat = 47.5;
/** One more position of the device, which the server takes. */
async function sample() {
  lat += 0.001;
  await device.fix(lat);
  await pass(3_000);
}
async function underWay(patch: Partial<NavigationView> = {}): Promise<FakeServer> {
  const server = fakeServer('active');
  server.nav = { ...server.nav, ...patch };
  mountApp();
  await openTrip('Open navigation');
  await sample();
  return server;
}

it('opens the arrival, the way on and the end at the top, and leaves the page alone in between', async () => {
  const server = await underWay();
  const page = document.documentElement;
  page.scrollTop = 300;
  await sample();
  expect(page.scrollTop).toBe(300);
  server.nav = { ...server.nav, revision: 3, arrived: true };
  await sample();
  expect(text()).toContain('Arrived at Iceberg Fuels');
  expect(page.scrollTop).toBe(0);

  page.scrollTop = 300;
  await press('Continue to next stop');
  expect(page.scrollTop).toBe(0);

  await press('More trip actions');
  await press('Cancel trip');
  page.scrollTop = 300;
  await press('Yes, cancel trip');
  expect(text()).toContain('Trip cancelled');
  expect(page.scrollTop).toBe(0);
});

describe('an action that failed', () => {
  it('Continue: the error survives samples, Retry repeats Continue, and success clears it', async () => {
    const server = await underWay({ arrived: true });
    failNext('stops/0/complete');
    await press('Continue to next stop');
    expect(alerts()).toEqual(['failed: stops/0/complete. Retry']);
    const before = sent(server, 'location').length;
    for (let i = 0; i < 4; i++) await sample();
    expect(sent(server, 'location').length).toBe(before + 4);
    expect(alerts()).toEqual(['failed: stops/0/complete. Retry']);

    await press('Retry');
    expect(sent(server, 'stops/0/complete')).toHaveLength(1); // the failed one never got there
    expect(alerts()).toEqual([]);
    expect(text()).toContain('Puffin Plaza Mall');
  });

  it('Mark as arrived: goes when GPS sees the arrival after all', async () => {
    const server = await underWay();
    failNext('stops/0/arrive');
    await askArrived(); // the button, then the same words in the dialog
    await press('Mark as arrived');
    await sample();
    expect(alerts()).toEqual(['failed: stops/0/arrive. Retry']);
    server.nav = { ...server.nav, revision: 3, arrived: true };
    await sample();
    expect(text()).toContain('Arrived at Iceberg Fuels');
    expect(alerts()).toEqual([]);
  });

  describe('Mark as arrived, when another stop was put first meanwhile (review 2)', () => {
    /** Another tab added a stop. This page does not know yet. */
    const addFirst = (server: FakeServer) => {
      const nextStop = {
        ...{ id: NEW_STOP, seq: 0, kind: 'stop' as const, category: 'pharmacy' as const },
        ...{ label: 'Pharmacy', name: 'Gull Drugs' },
      };
      server.nav = { ...server.nav, revision: 3, nextStop, stopsLeft: 3, stopCount: 3 };
    };

    it('is for the stop that the question named, and marks no other one', async () => {
      const server = await underWay();
      await askArrived();
      addFirst(server);
      await sample(); // now the page knows, and the question is still open
      expect(text()).toContain('Gull Drugs');
      expect(text()).toContain('Mark Iceberg Fuels as arrived?');
      await press('Mark as arrived');
      expect(sent(server, 'stops/0/arrive').map(({ body }) => body)).toEqual([
        { stopId: FUEL_STOP },
      ]);
      expect(text()).not.toContain('Arrived at');
      expect(alerts()).toEqual(['stop_not_next. Retry']);
    });

    it('shows the new next stop, and Retry does not send the old one again', async () => {
      const server = await underWay();
      await askArrived();
      addFirst(server);
      await press('Mark as arrived');
      await pass();
      expect(text()).toContain('Gull Drugs');
      expect(alerts()).toEqual(['stop_not_next. Retry']);
      await press('Retry');
      expect(sent(server, 'stops/0/arrive')).toHaveLength(1);
      expect(alerts()).toEqual([]);
    });

    it('Retry after a lost answer still means the stop that was named', async () => {
      const server = await underWay();
      failNext('stops/0/arrive');
      await askArrived();
      await press('Mark as arrived');
      addFirst(server);
      await sample();
      await press('Retry');
      expect(sent(server, 'stops/0/arrive').map(({ body }) => body)).toEqual([
        { stopId: FUEL_STOP },
      ]);
      expect(text()).not.toContain('Arrived at');
    });
  });

  it('Cancel trip: stays over an arrival, and goes when another action starts', async () => {
    const server = await underWay();
    failNext('cancel');
    await press('More trip actions');
    await pass();
    await chooseCancel();
    server.nav = { ...server.nav, revision: 3, arrived: true };
    await sample();
    expect(alerts()).toEqual(['failed: cancel. Retry']); // the trip is still not cancelled
    await press('Continue to next stop');
    expect(alerts()).toEqual([]);
  });

  it('Finish: a Retry that works still shows the time of the finish', async () => {
    const last = {
      id: MALL_STOP,
      seq: 1,
      kind: 'destination' as const,
      category: null,
      label: 'mall',
      name: 'M',
    };
    await underWay({ arrived: true, nextStop: last, stopsLeft: 1 });
    failNext('complete');
    await press('Finish trip');
    await sample();
    expect(alerts()).toEqual(['failed: complete. Retry']);
    await press('Retry');
    expect(text()).toContain('Trip completed.');
    expect(text()).toMatch(/Finished at \d/);
  });

  it('a failed sample is another matter: the next one that works clears it', async () => {
    const server = await underWay();
    const works = server.onSample;
    server.onSample = () => refusal(500, 'internal_error');
    await sample();
    expect(alerts()).toEqual(['internal_error. Retry']);
    server.onSample = works;
    await sample();
    expect(alerts()).toEqual([]);
  });
});

async function chooseCancel() {
  const item = [...document.querySelectorAll<HTMLElement>('[role=menuitem]')].find(
    (i) => i.textContent === 'Cancel trip',
  );
  item?.click();
  await pass();
  await press('Yes, cancel trip');
}

describe('a device that reports no new position', () => {
  const later = (minutes: number) => ({
    arrivalIso: new Date(Date.parse('2026-12-19T19:57:00.000Z') + minutes * 60_000).toISOString(),
    asOfIso: new Date(Date.parse('2026-12-19T19:30:20.000Z') + minutes * 60_000).toISOString(),
    drivingMinutes: 17,
    stopMinutes: 10,
    stopTimeUnknown: false,
    next: {
      arrivalIso: new Date(Date.parse('2026-12-19T19:39:00.000Z') + minutes * 60_000).toISOString(),
      ...{ minutes: 8, meters: 2_860 },
    },
  });

  it('asks for the view after 60 s and then once a minute, and shows the later arrival', async () => {
    const server = await underWay();
    const asked = () => sent(server, 'navigation').length;
    const first = asked();
    server.nav = { ...server.nav, lastSeq: 2, eta: later(1) };
    await pass(56_000); // 3 s of the minute went by with the sample
    expect(asked()).toBe(first);
    await pass(1_000);
    expect(asked()).toBe(first + 1);
    expect(text()).toContain('Final arrival 4:28 PM');
    server.nav = { ...server.nav, eta: later(2) };
    await pass(60_000);
    expect(asked()).toBe(first + 2);
    expect(text()).toContain('Final arrival 4:29 PM');
  });

  it('does not ask while positions come in, nor after the trip or the page is closed', async () => {
    const server = await underWay();
    const first = sent(server, 'navigation').length;
    for (let i = 0; i < 30; i++) await sample(); // 90 s
    expect(sent(server, 'navigation')).toHaveLength(first);
    await press('History');
    await pass(180_000);
    expect(sent(server, 'navigation')).toHaveLength(first);
  });
});

describe('what a screen reader hears of the deadline', () => {
  const deadline = (status: 'on_time' | 'at_risk' | 'late', marginMinutes: number) => ({
    display: '4:30 PM NT today',
    status,
    marginMinutes,
    worseAfterReroute: false,
  });

  it('each change of the status once, and no new minute', async () => {
    const server = await underWay({ deadline: deadline('on_time', 9) });
    const said: (string | undefined | null)[] = [heard()];
    const watch = new MutationObserver(() => said.push(heard()));
    const region = document.getElementById('wf-announce');
    if (region) watch.observe(region, { childList: true, characterData: true, subtree: true });
    for (const now of [
      deadline('on_time', 8),
      deadline('on_time', 7),
      deadline('at_risk', 4),
      deadline('at_risk', 3),
      deadline('late', -1),
      deadline('late', -2),
    ]) {
      server.nav = { ...server.nav, deadline: now };
      await sample();
    }
    watch.disconnect();
    expect(said).toEqual([
      '',
      'At risk: arrive by 4:30 PM NT today',
      'Late: arrive by 4:30 PM NT today',
    ]);
    // The time itself is in no live region.
    for (const time of ['.wf-trip-left', '.wf-trip-final']) {
      expect(document.querySelector(time)?.closest('[aria-live],[role=status]')).toBeNull();
    }
  });

  it('the arrival and the new status, when both come at once', async () => {
    const server = await underWay({ deadline: deadline('on_time', 6) });
    server.nav = { ...server.nav, revision: 3, arrived: true, deadline: deadline('at_risk', 4) };
    await sample();
    expect(heard()).toBe('Arrived at Iceberg Fuels. At risk: arrive by 4:30 PM NT today');
    expect(hasButton('Continue to next stop')).toBe(true);
    expect(view().deadline).toBeNull();
  });
});

describe('a trip that is over', () => {
  /** Everything the page asks for from now on, while the device goes on measuring. */
  async function afterwards(server: FakeServer): Promise<string[]> {
    const before = server.requests.length;
    for (let i = 0; i < 3; i++) {
      await device.fix(48 + i);
      await pass(5_000);
    }
    await pass(10 * 60_000);
    return server.requests.slice(before).map(({ path }) => path);
  }
  /** The trip was deleted, for example in another tab. */
  function forget(server: FakeServer) {
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      const answer = await real(path, init);
      return path.includes(`/trips/${TRIP}`) ? refusal(404, 'trip_not_found') : answer;
    });
    server.onSample = () => server.nav;
  }
  const GONE = 'This trip no longer exists.';

  it.each<[string, () => Promise<void>]>([
    ['a sample', () => device.fix(47.9)],
    ['the question after a quiet minute', async () => void (await pass(60_000))],
    [
      'Mark as arrived',
      async () => {
        await askArrived();
        await press('Mark as arrived');
      },
    ],
    [
      'Cancel trip',
      async () => {
        await press('More trip actions');
        await pass();
        await chooseCancel();
      },
    ],
  ])('no longer exists, found out by %s: nothing is sent, asked or watched', async (_, find) => {
    const server = await underWay();
    expect(device.geolocation.clearWatch).not.toHaveBeenCalled();
    forget(server);
    await find();
    expect(text()).toContain(GONE);
    expect(device.geolocation.clearWatch).toHaveBeenCalledWith(7);
    expect(await afterwards(server)).toEqual([]);
    expect(text()).toContain(GONE);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('drops the position that waits to be sent', async () => {
    const server = await underWay();
    await device.fix(47.8);
    await device.fix(47.81); // waits for its 3 s
    const samples = sent(server, 'location').length;
    forget(server);
    await askArrived();
    await press('Mark as arrived');
    expect(text()).toContain(GONE);
    await pass(10_000);
    expect(sent(server, 'location')).toHaveLength(samples);
  });

  it('stays gone when an answer from before comes late', async () => {
    const server = await underWay();
    let answer = (_: Response) => {};
    const late = new Promise<Response>((done) => (answer = done));
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', (path: string, init?: RequestInit) =>
      path.endsWith('/location') ? late : real(path, init),
    );
    await device.fix(47.8); // on its way
    failNext('navigation', 'trip_not_found');
    await pass(60_000);
    expect(text()).toContain(GONE);
    answer(Response.json({ ...server.nav, lastSeq: 9, route: undefined }));
    await pass();
    expect(text()).toContain(GONE);
    expect(await afterwards(server)).toEqual([]);
  });

  const last = {
    id: MALL_STOP,
    seq: 1,
    kind: 'destination' as const,
    category: null,
    label: 'mall',
    name: 'M',
  };
  it.each<[string, string, (server: FakeServer) => Promise<void>]>([
    [
      'cancelled',
      'Trip cancelled.',
      async () => {
        await press('More trip actions');
        await pass();
        await chooseCancel();
      },
    ],
    [
      'completed',
      'Trip completed.',
      async (server) => {
        server.nav = { ...server.nav, revision: 3, arrived: true, nextStop: last, stopsLeft: 1 };
        await sample();
        await press('Finish trip');
      },
    ],
    [
      'completed elsewhere',
      'Trip completed.',
      async (server) => {
        server.onSample = () => refusal(409, 'trip_not_active');
        server.nav = view({ status: 'completed', revision: 9, nextStop: null, eta: null });
        await sample();
      },
    ],
  ])('%s: the same', async (_, said, end) => {
    const server = await underWay();
    await end(server);
    expect(text()).toContain(said);
    expect(device.geolocation.clearWatch).toHaveBeenCalledWith(7);
    expect(await afterwards(server)).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
