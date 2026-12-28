// @vitest-environment jsdom
// The trip screens in the real App: the ⋯ menu, the arrival, and Done with its finish time.
import type { ReactNode } from 'react';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatClock } from '@wayfinder/shared';
import { forgetNames, rememberNames } from '../../src/trip/confirmedNames';
import {
  MALL_STOP,
  TRIP,
  menuNotes,
  fakeDevice,
  fakeServer,
  hasButton,
  mountApp,
  openTrip,
  pass,
  press,
  sent,
  text,
  unmountApp,
  view,
} from '../navigationHelpers';

vi.hoisted(() => {
  vi.stubEnv('VITE_GOOGLE_MAPS_BROWSER_KEY', 'test-key');
  vi.stubEnv('VITE_ENABLE_GPS_SIM', 'false');
});
vi.mock('@vis.gl/react-google-maps', () => ({
  __resetModuleState: () => undefined,
  APIProvider: (props: { children: ReactNode }) => props.children,
  Map: (props: { children: ReactNode }) => <div data-testid="map">{props.children}</div>,
  AdvancedMarker: (props: { title: string; children: ReactNode }) => (
    <i data-marker={props.title}>{props.children}</i>
  ),
  Polyline: (props: { path: unknown[] }) => <i data-line={props.path.length} />,
  useMap: () => null,
  useMapsLibrary: () => null,
}));

let device: ReturnType<typeof fakeDevice>;
beforeEach(() => {
  device = fakeDevice();
});
afterEach(() => {
  unmountApp();
  forgetNames();
});

const NAMES = [
  { name: 'Iceberg Fuels', category: 'fuel' as const },
  { name: 'Puffin Plaza Mall', category: null },
];
const DESTINATION = {
  id: MALL_STOP,
  seq: 1,
  kind: 'destination' as const,
  category: null,
  label: 'mall',
  name: 'Puffin Plaza Mall',
};
const trigger = () => document.querySelector<HTMLButtonElement>('[aria-label="More trip actions"]');
const menuItems = () => [...document.querySelectorAll<HTMLElement>('[role=menuitem]')];
const key = (target: Element | null, name: string) =>
  act(() => {
    target?.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
  });
const arrivalHeading = () =>
  document.querySelector('.wf-arrival-card .wf-arrival-title')?.textContent;

let lat = 47.5;
/** Arrives at the stop or the destination with the next sample. */
async function arriveAt(
  server: ReturnType<typeof fakeServer>,
  at: 'stop' | 'destination',
  by: 'location' | 'manual' = 'location',
) {
  const patch =
    at === 'stop'
      ? { arrived: true, arrivedBy: by }
      : { arrived: true, arrivedBy: by, nextStop: DESTINATION, stopsLeft: 1 };
  server.nav = view({ ...patch, revision: at === 'stop' ? 3 : 5 });
  server.onSample = (sample) => ({ ...server.nav, lastSeq: sample.seq, route: undefined });
  lat += 0.001;
  await device.fix(lat);
  await pass(3_000);
}

describe('the trip menu', () => {
  it('follows the menu button pattern and opens the existing confirmations', async () => {
    const server = fakeServer('active');
    mountApp();
    await openTrip('Open navigation');
    expect(hasButton('Mark as arrived')).toBe(false); // in the menu, while the stop is far
    const button = trigger();
    expect(button?.getAttribute('aria-haspopup')).toBe('menu');
    expect(button?.getAttribute('aria-expanded')).toBe('false');

    await press('More trip actions');
    expect(button?.getAttribute('aria-expanded')).toBe('true');
    expect(menuItems().map((i) => i.textContent)).toEqual([
      ...['Mark as arrived', 'Complete trip', 'Cancel trip'],
    ]);
    expect(document.activeElement).toBe(menuItems()[0]);
    key(document.activeElement, 'ArrowDown');
    expect(document.activeElement?.textContent).toBe('Complete trip');
    key(document.activeElement, 'ArrowDown');
    expect(document.activeElement?.textContent).toBe('Cancel trip');
    key(document.activeElement, 'ArrowDown');
    expect(document.activeElement?.textContent).toBe('Mark as arrived');
    key(document.activeElement, 'End');
    expect(document.activeElement?.textContent).toBe('Cancel trip');
    key(document.activeElement, 'Escape');
    await pass();
    expect(menuItems()).toHaveLength(0);
    expect(document.activeElement).toBe(button);

    await press('More trip actions');
    await press('Complete trip');
    expect(text()).toContain('Complete this trip now?');
    expect(document.activeElement).toBe(button); // where the dialog returns focus
    expect(hasButton('Cancel')).toBe(false); // beside "cancel trip" it could mean either
    await press('Keep driving');
    await press('More trip actions');
    await press('Cancel trip');
    expect(text()).toContain('Cancel this trip?');
    expect(hasButton('Cancel')).toBe(false);
    await press('Keep driving');
    expect(sent(server, 'complete')).toHaveLength(0);
    expect(sent(server, 'cancel')).toHaveLength(0);
    expect(hasButton('End trip')).toBe(false);
    expect(text()).not.toContain('End trip');
  });

  it('holds only Cancel trip at the destination', async () => {
    const server = fakeServer('active');
    mountApp();
    await openTrip('Open navigation');
    await arriveAt(server, 'destination');
    await press('More trip actions');
    expect(menuItems().map((i) => i.textContent)).toEqual(['Cancel trip']);
    expect(text()).not.toContain('End trip');
  });
});

describe('the arrival', () => {
  it('shows the arrival banner words as its heading, and how it was noticed', async () => {
    const server = fakeServer('active');
    mountApp();
    await openTrip('Open navigation');
    await arriveAt(server, 'stop', 'location');
    expect(arrivalHeading()).toBe('Arrived at Iceberg Fuels');
    expect(text()).toContain('Detected from your location');
    expect(text()).not.toContain("You've arrived");
    expect(document.querySelector('.wf-arrival-card')?.textContent).toContain('Stop 1 of 2');
    // The live region announces it once as well.
    expect(document.getElementById('wf-announce')?.textContent).toBe('Arrived at Iceberg Fuels');
  });

  it('says Marked as arrived after a manual arrival', async () => {
    const server = fakeServer('active');
    mountApp();
    await openTrip('Open navigation');
    await arriveAt(server, 'stop', 'manual');
    expect(text()).toContain('Marked as arrived');
    expect(text()).not.toContain('Detected from your location');
  });

  it('continues to the confirmed name of the next stop, at 56 px', async () => {
    rememberNames(TRIP, NAMES);
    const server = fakeServer('active');
    mountApp();
    await openTrip('Open navigation');
    await arriveAt(server, 'stop');
    const primary = document.querySelector('.wf-button--arrival');
    expect(primary?.textContent).toBe('Continue to Puffin Plaza Mall');
    expect(primary?.classList.contains('wf-button--primary')).toBe(true);
    await press('Continue to Puffin Plaza Mall');
    expect(sent(server, 'stops/0/complete')).toHaveLength(1);
  });

  it('falls back to "Continue to next stop" without a confirmed plan', async () => {
    const server = fakeServer('active');
    mountApp();
    await openTrip('Open navigation');
    await arriveAt(server, 'stop');
    expect(document.querySelector('.wf-button--arrival')?.textContent).toBe(
      'Continue to next stop',
    );
  });

  it('finishes at the destination without a question, with the same call as before', async () => {
    const server = fakeServer('active');
    mountApp();
    await openTrip('Open navigation');
    await arriveAt(server, 'destination');
    expect(arrivalHeading()).toBe('Arrived at Puffin Plaza Mall');
    await press('Finish trip');
    expect(document.querySelector('dialog')).toBeNull();
    expect(sent(server, 'complete')).toHaveLength(1);
    expect(text()).toContain('Trip completed.');
  });
});

describe('the arrival keeps the timing', () => {
  const deadline = {
    display: '4:30 PM NT today',
    status: 'on_time' as const,
    marginMinutes: 3,
    worseAfterReroute: false,
  };
  const timing = async () => {
    expect(document.querySelector('.wf-arrival-card')).not.toBeNull();
    const bar = document.querySelector('.wf-trip-bar');
    return {
      arrive: bar?.querySelector('.wf-trip-arrive > .wf-trip-short')?.textContent,
      chip: bar?.querySelector('.wf-chip > .wf-trip-short')?.textContent,
      notes: (await menuNotes()).slice(0, -1), // the last one is about the position
    };
  };
  const expected = {
    stop: {
      arrive: 'Final arrival 4:27 PM',
      chip: 'On time, 3 min to spare',
      notes: [
        'ETA 4:27 PM NT (17 min driving + 10 min at stops, as of 4:00 PM NT)',
        'On time: arrive by 4:30 PM NT today, 3 min to spare',
      ],
    },
    // The user is there: no arrival and no minutes any more.
    destination: { arrive: undefined, chip: undefined, notes: [] },
  };

  it.each(['stop', 'destination'] as const)('at the %s', async (at) => {
    const server = fakeServer('active');
    mountApp();
    await openTrip('Open navigation');
    server.nav = view({ deadline });
    await arriveAt(server, at);
    server.nav = { ...server.nav, deadline };
    await device.fix(48);
    await pass(3_000);
    expect(await timing()).toEqual(expected[at]);
    expect(document.querySelector('.wf-trip-bar [aria-label="Trip progress"]')).not.toBeNull();
  });

  it('shows how the arrival was noticed as a status line, not accent text', async () => {
    const server = fakeServer('active');
    mountApp();
    await openTrip('Open navigation');
    await arriveAt(server, 'stop', 'location');
    const line = document.querySelector('.wf-arrival-card .wf-arrival-by');
    expect(line?.classList.contains('wf-status-line')).toBe(true);
    expect(line?.querySelector('svg')).not.toBeNull();
    expect(line?.textContent).toBe('Detected from your location');
  });

  it('still shows a reroute notice while arrived, under the arrival card', async () => {
    const server = fakeServer('active');
    mountApp();
    await openTrip('Open navigation');
    await arriveAt(server, 'stop');
    server.onSample = (sample) => ({
      ...server.nav,
      lastSeq: sample.seq,
      offRoute: true,
      route: undefined,
    });
    await device.fix(48.1);
    await pass(3_000);
    const notices = document.querySelector('.wf-trip-messages');
    expect(notices?.textContent).toBe('Off route. Finding a new route…');
    expect(notices?.textContent).not.toContain('Arrived at');
    const arrival = document.querySelector('.wf-arrival-card');
    expect(notices && arrival && notices.compareDocumentPosition(arrival)).toBe(
      Node.DOCUMENT_POSITION_PRECEDING,
    );
  });
});

describe('the names after a reload', () => {
  const STOPS = [
    { kind: 'stop', category: 'fuel', label: 'Gas station', name: 'Iceberg Fuels' },
    { kind: 'destination', category: null, label: 'mall', name: 'Puffin Plaza Mall' },
  ];
  /** The details of the trip, which is where the names come from. */
  const answerDetails = (answer: () => Response | Promise<Response>) => {
    const recorded = globalThis.fetch.bind(globalThis);
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      const response = await recorded(path, init);
      if (path !== `/api/v1/trips/${TRIP}`) return response;
      const body = (await response.json()) as { stops: object[] };
      const [stop] = body.stops;
      details.push({ ...body, stops: STOPS.map((own) => ({ ...stop, ...own })) });
      return answer();
    });
  };
  const details: object[] = [];
  const steps = () =>
    [...document.querySelectorAll('.wf-trip-progress-step .wf-sr-only')].map((s) => s.textContent);
  beforeEach(() => {
    details.length = 0;
  });
  /** The history asks for the details too, so only what comes after counts. */
  const openAndCount = async () => {
    await openTrip('Open navigation');
    await pass(3_000);
  };

  it('shows the real names in the progress list, with one request', async () => {
    fakeServer('active');
    answerDetails(() => Response.json(details.at(-1)));
    mountApp();
    await openAndCount();
    expect(steps()).toEqual([
      'Stop 1, Iceberg Fuels, next',
      'Destination, Puffin Plaza Mall, upcoming',
    ]);
    const asked = details.length;
    await device.fix(47.51);
    await pass(10_000);
    expect(details).toHaveLength(asked);
  });

  it('asks for nothing when the plan was confirmed in this session', async () => {
    rememberNames(TRIP, NAMES);
    fakeServer('active');
    answerDetails(() => Response.json(details.at(-1)));
    mountApp();
    await openAndCount();
    expect(details).toHaveLength(1); // the history
    expect(steps()[0]).toBe('Stop 1, Iceberg Fuels, next');
  });

  it("falls back to the user's own word for a name that Google did not give", async () => {
    fakeServer('active');
    STOPS.splice(0, 1, { ...STOPS[0], name: null } as never);
    answerDetails(() => Response.json(details.at(-1)));
    mountApp();
    await openAndCount();
    expect(steps()).toEqual([
      'Stop 1, Gas station, next',
      'Destination, Puffin Plaza Mall, upcoming',
    ]);
  });

  it('goes on without them when they cannot be loaded, and does not keep asking', async () => {
    fakeServer('active');
    let history = true;
    answerDetails(() => {
      if (history) return ((history = false), Response.json(details.at(-1)));
      return Response.json({ error: { code: 'rate_limited', message: 'no' } }, { status: 429 });
    });
    mountApp();
    await openAndCount();
    expect(details).toHaveLength(2);
    expect(steps()).toEqual(['Stop 1, next', 'Destination, upcoming']);
    expect(text()).not.toContain('Too many');
    await device.fix(47.51);
    await pass(10_000);
    expect(details).toHaveLength(2);
    expect(hasButton('Add a stop')).toBe(true);
  });
});

describe('Done', () => {
  const FINISHED = new Date('2026-12-21T15:42:00.000Z');

  it('shows the device time of a finish in this session, in the trip zone, never the ETA', async () => {
    rememberNames(TRIP, NAMES);
    const server = fakeServer('active');
    mountApp();
    await openTrip('Open navigation');
    await arriveAt(server, 'destination');
    const eta = view().eta?.arrivalIso ?? '';
    server.onGet = () => ({ ...server.nav, timeZone: 'Asia/Tokyo' });
    vi.setSystemTime(FINISHED);
    await press('Finish trip');
    await pass();
    const done = document.querySelector('.wf-done')?.textContent ?? '';
    expect(done).toContain('You made it to');
    expect(document.querySelector('.wf-done-title q')?.textContent).toBe('Puffin Plaza Mall');
    expect(document.querySelector('.wf-done-stops')?.textContent).toContain('Iceberg Fuels');
    // The zone of the trip, not the machine's.
    expect(done).toContain('Finished at 12:42 AM Japan Time');
    expect(formatClock(FINISHED.toISOString(), 'America/St_Johns')).not.toBe('12:42 AM Japan Time');
    expect(done).not.toContain(formatClock(eta, 'Asia/Tokyo'));
    expect(done).not.toContain(formatClock(eta, 'America/St_Johns'));
    expect(hasButton('Plan another trip')).toBe(true);
    expect(hasButton('See your trips')).toBe(true);
  });

  it('captures the time after Complete trip and its confirmation too', async () => {
    fakeServer('active');
    mountApp();
    await openTrip('Open navigation');
    vi.setSystemTime(FINISHED);
    await press('More trip actions');
    await press('Complete trip');
    await press('Yes, complete trip');
    await pass();
    expect(text()).toContain('Finished at 12:12 PM NT');
    // No confirmed plan: the fallback, and no list.
    expect(text()).toContain('You made it to your destination');
    expect(document.querySelector('.wf-done-stops')).toBeNull();
  });

  it('has no finish time for a trip that was already completed when it was opened', async () => {
    const server = fakeServer('active');
    server.nav = view({ status: 'completed', nextStop: null, eta: null, arrivedBy: 'manual' });
    mountApp();
    await openTrip('Open navigation');
    expect(text()).toContain('You made it to your destination');
    expect(text()).not.toContain('Finished at');
  });

  it('shows why the app ended the trip, verbatim', async () => {
    const server = fakeServer('active');
    server.nav = view({
      status: 'cancelled',
      endReason: 'abandoned',
      endMessage: 'Ended automatically after 7 minutes without location',
      nextStop: null,
    });
    mountApp();
    await openTrip('Open navigation');
    expect(document.querySelector('.wf-done-title')?.textContent).toBe(
      'Ended automatically after 7 minutes without location.',
    );
    expect(text()).not.toContain('Finished at');
  });

  it('says Trip cancelled. after Cancel trip, and goes on to the trips', async () => {
    fakeServer('active');
    mountApp();
    await openTrip('Open navigation');
    await press('More trip actions');
    await press('Cancel trip');
    await press('Yes, cancel trip');
    expect(document.querySelector('.wf-done-title')?.textContent).toBe('Trip cancelled.');
    expect(text()).not.toContain('Finished at');
    await press('See your trips');
    expect(text()).toContain('Cancelled');
  });
});
