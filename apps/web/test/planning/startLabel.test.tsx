// @vitest-environment jsdom
// [UX-02] A street name for a GPS start, in the real App. Without one, for whatever reason, the start
// is "Your location", and the name goes nowhere but the screen.
import { StrictMode, act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/App';
import { fuelCafePlan } from '../fixtures/increment2';
import { hasButton, mountApp, pass, press, text, unmountApp } from '../navigationHelpers';
import { cleanup, css, render, rule } from '../ui/helpers';
import { pickStart, plan } from './planningHelpers';
import { fakePosition, labelApi, labelled } from './startHelpers';

vi.hoisted(() => vi.stubEnv('VITE_GOOGLE_MAPS_BROWSER_KEY', 'test-key'));
vi.mock('@vis.gl/react-google-maps', () => ({
  __resetModuleState: () => undefined,
  APIProvider: (props: { children: ReactNode }) => props.children,
  Map: () => null,
  useMap: () => null,
  useMapsLibrary: () => null,
}));

const STREET = '230 Elizabeth Avenue';
/** The first words are for a screen reader only. */
const ALONE = 'Starting from Your location';
const FINDING = 'Finding your street…';
let api: ReturnType<typeof labelApi>;
let device: ReturnType<typeof fakePosition>;

beforeEach(() => {
  api = labelApi(fuelCafePlan());
  device = fakePosition();
});
afterEach(unmountApp);

const summary = () => document.querySelector('.wf-origin [role=status]');
const finding = () => document.querySelector('.wf-origin-finding')?.textContent ?? null;
const near = () => document.querySelector('.wf-origin-near');
const logo = () => document.querySelector('.wf-origin img[alt="Google Maps"]');
const labelCall = (nth = 0) => {
  const call = api.labels[nth];
  if (!call) throw new Error(`no label request ${nth}`);
  return call;
};
async function locate(): Promise<void> {
  mountApp();
  await pass();
  await press('Use my location');
}
function expectAlone(): void {
  expect(summary()?.textContent).toBe(ALONE);
  expect(finding()).toBeNull();
  expect(document.querySelector('[role=alert]')).toBeNull();
  expect(logo()).toBeNull();
}

describe('the display', () => {
  it('sets the start at once, then shows the name with the accuracy beneath', async () => {
    await locate();
    expect(finding()).toBe(FINDING);
    expect(summary()?.textContent).toBe('');
    expect(text()).not.toMatch(/your location/i);
    expect(labelCall().body).toEqual({ lat: 47.5738, lng: -52.7353, accuracyM: 12.4 });
    await labelCall().answer(labelled(STREET));
    expect(near()?.textContent).toBe(`Near ${STREET}`);
    expect(near()?.nextElementSibling?.textContent).toBe('Your location');
    expect(finding()).toBeNull();
    expect(text()).not.toContain('Starting from');
  });

  it.each([
    [100, 'Your location'],
    [101, 'Your approximate location'],
  ])('at %d m says "%s" beneath the name, and still sends the accuracy', async (metres, words) => {
    device.accuracy = metres;
    await locate();
    expect(labelCall().body).toMatchObject({ accuracyM: metres });
    await labelCall().answer(labelled(STREET));
    expect(near()?.nextElementSibling?.textContent).toBe(words);
  });

  it('keeps a name of 80 characters whole, on one line that ends in an ellipsis', async () => {
    const long = `230 ${'Elizabeth '.repeat(7)}Avenue`;
    expect(long).toHaveLength(80);
    await locate();
    await labelCall().answer(labelled(long));
    expect(near()?.textContent).toBe(`Near ${long}`);
    expect(near()?.getAttribute('title')).toBe(`Near ${long}`);
    const line = rule(css('styles/planning.css'), '.wf-origin-near');
    expect(line).toContain('white-space: nowrap');
    expect(line).toContain('text-overflow: ellipsis');
  });

  it('keeps the first line level with the row, whatever stands under it', () => {
    const sheet = css('styles/planning.css');
    // What stands under the line takes no height, so the row is the same before and after the name.
    expect(rule(sheet, '.wf-origin-accuracy')).toContain('position: absolute');
    expect(rule(sheet, '.wf-origin-accuracy')).toContain('top: 100%');
    expect(rule(sheet, '.wf-origin--collapsed')).toContain('align-items: center');
    expect(rule(sheet, '.wf-origin-finding')).toContain('color: var(--wf-ink-2)');
  });

  it.each([
    ['with a name', STREET, [`Near ${STREET} Your location`]],
    ['without one', null, [ALONE]],
  ])('is announced once, %s', async (_, name, expected) => {
    mountApp();
    await pass();
    // The live region is there before it has something to say, or a screen reader may miss it.
    const region = summary();
    const heard: string[] = [];
    const observer = new MutationObserver(() => heard.push(region?.textContent ?? ''));
    if (region) observer.observe(region, { childList: true, characterData: true, subtree: true });
    await press('Use my location');
    expect(heard).toEqual([]);
    await labelCall().answer(labelled(name));
    expect(summary()).toBe(region);
    expect(heard).toEqual(expected);
    observer.disconnect();
  });

  it('is announced in the start summary only', async () => {
    await locate();
    await labelCall().answer(labelled(STREET));
    const live = [...document.querySelectorAll('[role=status], [role=alert], [aria-live]')];
    expect(live.filter((region) => region.textContent.includes(STREET))).toEqual([summary()]);
    expect(document.getElementById('wf-announce')?.textContent).toBe('');
  });
});

describe('without a name', () => {
  it('says "Your location" alone for null', async () => {
    await locate();
    await labelCall().answer(labelled(null));
    expectAlone();
  });

  it('says it alone after a 429', async () => {
    await locate();
    const error = { code: 'rate_limited', message: 'Too many requests' };
    await labelCall().answer(Response.json({ error }, { status: 429 }));
    expectAlone();
    expect(text()).not.toContain('Too many requests');
  });

  it('says it alone after an error', async () => {
    await locate();
    await labelCall().fail();
    expectAlone();
  });

  it('gives up after 4 s, and ignores an answer that comes later', async () => {
    await locate();
    await pass(3_999);
    expect(labelCall().signal?.aborted).toBe(false);
    expect(finding()).toBe(FINDING);
    await pass(1);
    expect(labelCall().signal?.aborted).toBe(true);
    expectAlone();
    await labelCall().answer(labelled(STREET));
    expectAlone();
  });
});

describe('when the start changes', () => {
  it('"Change" works while the request is on its way, and stops it', async () => {
    await locate();
    await press('Change');
    expect(labelCall().signal?.aborted).toBe(true);
    await labelCall().answer(labelled(STREET));
    expect(summary()?.textContent).toBe('');
    expect(finding()).toBeNull();
    expect(text()).not.toContain(STREET);
    expect(hasButton('Use my location')).toBe(true);
  });

  it('"Change" takes the name away when it had arrived', async () => {
    await locate();
    await labelCall().answer(labelled(STREET));
    await press('Change');
    expect(summary()?.textContent).toBe('');
    expect(text()).not.toContain(STREET);
  });

  it('a new fix has its own request, and the old answer is ignored', async () => {
    await locate();
    await press('Change');
    device.lat = 47.5615;
    await press('Use my location');
    expect(api.labels).toHaveLength(2);
    expect(labelCall(1).body).toMatchObject({ lat: 47.5615 });
    await labelCall(1).answer(labelled('Water Street'));
    await labelCall(0).answer(labelled(STREET));
    expect(near()?.textContent).toBe('Near Water Street');
  });

  it('a searched start ignores the answer', async () => {
    await locate();
    await press('Change');
    await pickStart();
    await labelCall().answer(labelled(STREET));
    expect(summary()?.textContent).toContain('Memorial University');
    expect(text()).not.toContain(STREET);
    expect(api.labels).toHaveLength(1);
  });

  it('sends nothing when location is denied', async () => {
    device.denied = true;
    await locate();
    expect(document.querySelector('[role=alert]')?.textContent).toBe(
      'Location access was denied. Search for a starting place instead.',
    );
    expect(api.labels).toHaveLength(0);
  });
});

describe('one request for each fix', () => {
  it('across renders', async () => {
    await locate();
    await labelCall().answer(labelled(STREET));
    await press('Pick stops yourself');
    await press('Describe your trip');
    await press('History');
    await press('Back to planning');
    expect(near()?.textContent).toBe(`Near ${STREET}`);
    expect(api.labels).toHaveLength(1);
  });

  it('in StrictMode, which runs effects and renders twice', async () => {
    vi.useFakeTimers();
    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
    await pass();
    await press('Use my location');
    expect(api.labels).toHaveLength(1);
    await labelCall().answer(labelled(STREET));
    expect(near()?.textContent).toBe(`Near ${STREET}`);
    cleanup();
  });
});

describe('planning and privacy', () => {
  it('plans without waiting for the name', async () => {
    await locate();
    expect(finding()).toBe(FINDING);
    await plan('Avalon Mall with a gas stop');
    expect(api.sent('/ai/plan-turn')).toHaveLength(1);
    expect(hasButton('Review trip')).toBe(true);
  });

  it('never sends, stores or logs the name', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level),
    );
    await locate();
    await labelCall().answer(labelled(STREET));
    await plan('Avalon Mall with a gas stop');
    await press('Review trip');
    await press('Save for later');
    expect(api.sent('/confirm')).toHaveLength(1);
    const [turn] = api.sent('/ai/plan-turn');
    expect(turn?.body).toMatchObject({
      origin: { kind: 'coords', lat: 47.5738, lng: -52.7353, accuracyM: 12.4 },
    });
    for (const { path, body } of api.bodies) expect(path + body).not.toContain('Elizabeth');
    expect(JSON.stringify(setItem.mock.calls)).not.toContain('Elizabeth');
    expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain('Elizabeth');
    for (const log of logs) expect(JSON.stringify(log.mock.calls)).not.toContain('Elizabeth');
    vi.restoreAllMocks();
  });
});

describe("Google's logo", () => {
  it('is not repeated beside the name while the map is on screen', async () => {
    await locate();
    await labelCall().answer(labelled(STREET));
    expect(logo()).toBeNull();
  });

  it('stands beside the name, outside the live region, when the map has failed', async () => {
    await locate();
    act(() => window.gm_authFailure?.());
    expect(document.querySelector('.wf-origin-gps--no-map')).not.toBeNull();
    expect(logo()).toBeNull(); // nothing of Google's is shown yet
    await labelCall().answer(labelled(STREET));
    expect(logo()?.getAttribute('src')).toMatch(/^\/attribution\/GoogleMaps_Logo_/);
    expect(summary()?.contains(logo())).toBe(false);
    await press('Try map again');
    expect(logo()).toBeNull();
  });
});
