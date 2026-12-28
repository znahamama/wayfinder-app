// @vitest-environment jsdom
// History: the rows, the retention text, Google's logo, and the deletions as before.
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listTrips, resetSession } from '../../src/api';
import { HistoryView, RETENTION } from '../../src/history/HistoryView';
import { stopsOnTheWay } from '../../src/history/TripRow';
import { cleanup, css, render } from '../ui/helpers';

const ZONE = 'America/St_Johns';
const ONE = 'a1b2c3d4-0000-4000-8000-000000000002';
const THREE = 'a1b2c3d4-0000-4000-8000-000000000003';
const summary = (id: string, stopCount: number, extra: object = {}) => ({
  id,
  createdAt: '2026-12-19T19:00:00.000Z',
  status: 'completed',
  destinationLabel: `trip ${id.slice(-1)}`,
  destinationName: null,
  stopCount,
  ...extra,
});
const detail = {
  id: 'a1b2c3d4-0000-4000-8000-000000000001',
  status: 'completed',
  revision: 3,
  originLabel: 'Current location',
  deadlineLocal: null,
  timeZone: ZONE,
  createdAt: '2026-12-19T19:00:00.000Z',
  confirmedAt: '2026-12-19T19:00:00.000Z',
  stops: [
    {
      kind: 'destination',
      category: null,
      label: 'mall',
      name: 'Avalon Mall',
      shortAddress: null,
      dwellMin: null,
    },
  ],
  namesAvailable: true,
};

let requests: { method: string; path: string }[];
/** Set by a test: the answer of GET /trips instead of the usual one. */
let listed: object[] | null;
/** Set by a test: what a deletion gets. */
let refused: (() => Response) | null;
const reload = vi.fn();
beforeEach(() => {
  resetSession();
  // jsdom does not open dialogs.
  HTMLDialogElement.prototype.showModal = vi.fn();
  HTMLDialogElement.prototype.close = vi.fn();
  requests = [];
  listed = null;
  refused = null;
  vi.stubGlobal(
    'fetch',
    vi.fn((path: string, init?: RequestInit) => Promise.resolve(respond(path, init))),
  );
  function respond(path: string, init?: RequestInit): Response {
    const method = init?.method ?? 'GET';
    requests.push({ method, path });
    if (path === '/api/v1/me' && method === 'GET') return Response.json({ sessionId: 's' });
    if (method === 'DELETE' && refused) return refused();
    if (method === 'DELETE') return new Response('null', { status: 200 });
    if (path === '/api/v1/trips') {
      const trips = listed ?? [
        summary(detail.id, 0, { destinationName: 'trip 1' }),
        summary(ONE, 1, { status: 'active' }),
        summary(THREE, 3, {
          status: 'cancelled',
          endReason: 'abandoned',
          endMessage: 'Ended automatically after 2 hours without location',
        }),
      ];
      return Response.json({ trips, timeZone: ZONE, nextCursor: null });
    }
    return Response.json(detail);
  }
  // The page starts again after all data is deleted.
  Object.defineProperty(window, 'location', {
    value: { ...window.location, reload },
    configurable: true,
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function settle() {
  for (let i = 0; i < 5; i++) await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
}
async function press(name: string) {
  const target = [...document.querySelectorAll('button')]
    .filter((b) => b.textContent === name)
    .at(-1);
  if (!target) throw new Error(`no button ${name}`);
  act(() => target.click());
  await settle();
}
const deletes = () => requests.filter(({ method }) => method === 'DELETE').map(({ path }) => path);

async function show() {
  const shown = render(<HistoryView />);
  await settle();
  return shown;
}

it('has no dotted line of the itinerary above the icon of a trip', async () => {
  const shown = await show();
  const row = shown.querySelector('button.wf-trip-row');
  expect(row).not.toBeNull();
  // Every rule that draws something in front of a row.
  const sheet = css('styles/planning.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const rails = [...sheet.matchAll(/([^{},]+)::before\s*(?=[,{])/g)]
    .map(([, selector]) => selector!.trim())
    .filter((selector) => selector.startsWith('.wf-trip-row'));
  expect(rails.length).toBeGreaterThan(0);
  expect(rails.filter((selector) => row?.matches(selector))).toEqual([]);
  // The rows of the itinerary keep it.
  const stop = document.createElement('section');
  stop.className = 'wf-trip-row wf-stop';
  expect(rails.every((selector) => stop.matches(selector))).toBe(true);
});

describe('History', () => {
  it('says how many stops are on the way, without the destination', () => {
    expect(stopsOnTheWay(0)).toBe('Direct');
    expect(stopsOnTheWay(1)).toBe('1 stop on the way');
    expect(stopsOnTheWay(3)).toBe('3 stops on the way');
  });

  it('shows one card per trip, with full hidden text and nothing nested inside it', async () => {
    const shown = await show();
    expect(shown.querySelector('h2')?.textContent).toBe('Trips');
    const rows = [...shown.querySelectorAll('button.wf-trip-row')];
    expect(rows).toHaveLength(3);
    for (const row of rows) expect(row.querySelector('button, a, input')).toBeNull();
    expect(rows.map((r) => r.querySelector('.wf-sr-only')?.textContent)).toEqual([
      'trip 1, Direct, Saved Dec 19, 2026, 3:30 PM NT, Completed',
      'trip 2, 1 stop on the way, Saved Dec 19, 2026, 3:30 PM NT, Active',
      'trip 3, 3 stops on the way, Saved Dec 19, 2026, 3:30 PM NT, Ended automatically after 2 hours without location',
    ]);
    expect(rows[1]?.querySelector('.wf-chip')?.textContent).toBe('Active');
  });

  it('has the retention text and Google’s logo', async () => {
    const shown = await show();
    expect(shown.textContent).toContain('Your data');
    expect(shown.textContent).toContain(RETENTION);
    expect(RETENTION).toBe(
      'Trips are deleted after 90 days, or 30 days after your last visit. No GPS history is stored.',
    );
    const logo = shown.querySelector('.wf-maps-logo img');
    expect(logo?.getAttribute('alt')).toBe('Google Maps');
    expect(logo?.getAttribute('src')).toMatch(/^\/attribution\/GoogleMaps_Logo_\w+\.svg$/);
    const height = Number(logo?.getAttribute('height'));
    expect(height).toBeGreaterThanOrEqual(16);
    expect(height).toBeLessThanOrEqual(19);
  });

  it('shows a name from Google as such, and else the label as plain text', async () => {
    listed = [summary(ONE, 0, { destinationName: 'Avalon Mall' }), summary(THREE, 0)];
    const shown = await show();
    const [named, plain] = [...shown.querySelectorAll('button.wf-trip-row')];
    const name = named?.querySelector('.wf-trip-row-name');
    expect(name?.querySelector('q.place-name')?.textContent).toBe('Avalon Mall');
    expect(name?.querySelector('small')?.textContent).toBe('Place name from Google:');
    expect(named?.querySelector('.wf-sr-only')?.textContent).toMatch(/^Avalon Mall, Direct, /);
    expect(named?.textContent).not.toContain('trip 2');
    expect(plain?.querySelector('.wf-trip-row-name')?.innerHTML).toBe('trip 3');
    expect(plain?.querySelector('.wf-sr-only')?.textContent).toMatch(/^trip 3, Direct, /);
    expect(shown.querySelector('.wf-maps-logo')).not.toBeNull();
  });

  it('has no logo beside a list without a name from Google', async () => {
    listed = [summary(ONE, 0), summary(THREE, 0)];
    const shown = await show();
    expect(shown.querySelectorAll('button.wf-trip-row')).toHaveLength(2);
    expect(shown.querySelector('.wf-maps-logo')).toBeNull();
  });

  it('deletes a trip from its detail, after the question', async () => {
    const shown = await show();
    act(() => (shown.querySelector('button.wf-trip-row') as HTMLButtonElement).click());
    await settle();
    await press('Delete trip');
    expect(shown.textContent).toContain('Delete this trip?');
    const answers = [...shown.querySelectorAll('dialog button')].map((b) => b.textContent);
    expect(answers).toEqual(['Keep this trip', 'Delete']); // "Cancel" could mean the trip
    expect(deletes()).toEqual([]);
    await press('Delete');
    expect(deletes()).toEqual([`/api/v1/trips/${detail.id}`]);
  });

  it('says first that nothing was deleted, then why, and Retry sends it again', async () => {
    const shown = await show();
    act(() => (shown.querySelector('button.wf-trip-row') as HTMLButtonElement).click());
    await settle();
    await press('Delete trip');
    const error = { code: 'db_unavailable', message: 'The database is not available' };
    refused = () => Response.json({ error }, { status: 503 });
    await press('Delete');
    const alert = shown.querySelector('[role=alert] span');
    expect(alert?.textContent).toBe('Not deleted. The database is not available.');
    refused = null;
    await press('Retry');
    expect(deletes()).toHaveLength(2);
    expect(shown.querySelector('[role=alert]')).toBeNull();
  });

  it('does not say "not deleted" when nobody knows', async () => {
    const shown = await show();
    await press('Delete all history');
    refused = () => {
      throw new TypeError('offline');
    };
    await press('Delete');
    expect(shown.querySelector('[role=alert] span')?.textContent).toMatch(
      /^This may not be deleted\. /,
    );
  });

  it('deletes all history after the question', async () => {
    const shown = await show();
    await press('Delete all history');
    expect(shown.textContent).toContain('Delete all history?');
    expect(deletes()).toEqual([]);
    await press('Delete');
    expect(deletes()).toEqual(['/api/v1/trips']);
  });

  it('deletes all data after the question, then bootstraps a new session', async () => {
    const shown = await show();
    await press('Delete all my data');
    expect(shown.textContent).toContain('Delete all my data?');
    expect(deletes()).toEqual([]);
    await press('Delete');
    expect(deletes()).toEqual(['/api/v1/me']);
    expect(reload).toHaveBeenCalled();
    // deleteMe reset the bootstrap: the next call asks for a session again first.
    const at = requests.length;
    await listTrips();
    expect(requests.slice(at)).toEqual([
      { method: 'GET', path: '/api/v1/me' },
      { method: 'GET', path: '/api/v1/trips' },
    ]);
  });
});
