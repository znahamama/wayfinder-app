// The session bootstrap: on a fresh load the first call that needs a session waits for one
// GET /api/v1/me, so calls sent at once share one cookie instead of each making a session.
import { HealthResponse } from '@wayfinder/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteMe, getJson, listTrips, resetSession, searchPlaces } from '../src/api';

type Pending = { path: string; answer: (res: Response | Error) => void };

/** A fetch whose every call waits until the test answers it. */
function deferredFetch() {
  const pending: Pending[] = [];
  const fetchMock = vi.fn(
    (path: string) =>
      new Promise<Response>((resolve, reject) => {
        pending.push({
          path,
          answer: (res) => (res instanceof Error ? reject(res) : resolve(res)),
        });
      }),
  );
  vi.stubGlobal('fetch', fetchMock);
  const paths = () => fetchMock.mock.calls.map(([path]) => path);
  /** Answers the oldest unanswered call to `path`. */
  const answer = (path: string, res: Response | Error) => {
    const index = pending.findIndex((call) => call.path === path);
    const [call] = index >= 0 ? pending.splice(index, 1) : [];
    if (!call) throw new Error(`no pending call to ${path}`);
    call.answer(res);
  };
  return { paths, answer };
}

const ME = '/api/v1/me';
const SEARCH = '/api/v1/places/search';
const TRIPS = '/api/v1/trips';
const me = () => Response.json({ sessionId: 's' });
const noTrips = () => Response.json({ trips: [], timeZone: 'America/St_Johns', nextCursor: null });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => resetSession());
afterEach(() => vi.unstubAllGlobals());

describe('the session bootstrap', () => {
  it('holds a search started at once on a fresh load until /me has answered', async () => {
    const net = deferredFetch();
    const search = searchPlaces({ query: 'Avalon Mall' });
    await settle();
    expect(net.paths()).toEqual([ME]);
    net.answer(ME, me());
    await settle();
    expect(net.paths()).toEqual([ME, SEARCH]);
    const [, init] = vi.mocked(fetch).mock.calls[0] ?? [];
    expect(init).toMatchObject({ credentials: 'same-origin' });
    net.answer(SEARCH, Response.json({ candidates: [] }));
    await expect(search).resolves.toEqual({ candidates: [] });
  });

  it('makes exactly one bootstrap request for several calls at once', async () => {
    const net = deferredFetch();
    const calls = [listTrips(), listTrips(), listTrips()];
    await settle();
    expect(net.paths()).toEqual([ME]);
    net.answer(ME, me());
    await settle();
    expect(net.paths()).toEqual([ME, TRIPS, TRIPS, TRIPS]);
    for (let i = 0; i < 3; i += 1) net.answer(TRIPS, noTrips());
    await Promise.all(calls);
    void listTrips();
    await settle();
    expect(net.paths().filter((path) => path === ME)).toHaveLength(1);
  });

  it('does not block when the bootstrap fails, and the next call tries it again', async () => {
    const net = deferredFetch();
    const first = listTrips();
    await settle();
    net.answer(ME, new TypeError('network down'));
    await settle();
    expect(net.paths()).toEqual([ME, TRIPS]);
    net.answer(TRIPS, new TypeError('network down'));
    await expect(first).rejects.toMatchObject({ code: 'unreachable' });

    const second = listTrips();
    await settle();
    expect(net.paths()).toEqual([ME, TRIPS, ME]);
    net.answer(ME, Response.json({}, { status: 503 }));
    await settle();
    net.answer(TRIPS, noTrips());
    await expect(second).resolves.toMatchObject({ trips: [] });

    void listTrips();
    await settle();
    expect(net.paths()).toEqual([ME, TRIPS, ME, TRIPS, ME]);
  });

  it('bootstraps a new session after all data is deleted', async () => {
    const net = deferredFetch();
    const deleting = deleteMe();
    await settle();
    net.answer(ME, me());
    await settle();
    expect(net.paths()).toEqual([ME, ME]);
    net.answer(ME, new Response('null', { status: 200 }));
    await deleting;

    void listTrips();
    await settle();
    expect(net.paths()).toEqual([ME, ME, ME]);
    net.answer(ME, me());
    await settle();
    expect(net.paths()).toEqual([ME, ME, ME, TRIPS]);
  });

  it('never holds /api/v1/health', async () => {
    const net = deferredFetch();
    const health = getJson('/api/v1/health', HealthResponse);
    await settle();
    expect(net.paths()).toEqual(['/api/v1/health']);
    net.answer('/api/v1/health', Response.json({ status: 'ok', db: 'ok' }));
    await health.catch(() => undefined);
    expect(net.paths()).toEqual(['/api/v1/health']);
  });
});
