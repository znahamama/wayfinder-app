// @vitest-environment jsdom
// The M3a browser check: a request in words that was not planned, next to a route made by hand.
import type { ReactNode } from 'react';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hasButton, mountApp, pass, press, text, unmountApp } from './navigationHelpers';

vi.mock('@vis.gl/react-google-maps', () => ({
  __resetModuleState: () => undefined,
  APIProvider: (props: { children: ReactNode }) => props.children,
  Map: () => null,
  useMap: () => null,
  useMapsLibrary: () => null,
}));
afterEach(unmountApp);

const REQUEST =
  'trip from Memorial University to Avalon Mall, with a gas stop at Irving Oil on Freshwater Road.';
const MESSAGE = 'I could not verify "Irving Oil on Freshwater Road" on the way (Gas station).';
const START = `pl_${'s'.repeat(22)}`;
const MALL = `pl_${'m'.repeat(22)}`;

const candidate = (ref: string, name: string) => ({
  ref,
  name,
  openNow: null,
  accessibility: { wheelchairParking: null, wheelchairEntrance: null },
  fuelTypes: null,
});
const trace = {
  traceId: '0b8f6a52-5d0c-4c53-9f0e-2f4f3f1f7a11',
  promptVersion: 'v',
  model: 'm',
  modelCalls: 1,
  toolCalls: [],
  merged_duplicates: 0,
  mapsCalls: {
    destinationSearches: 0,
    stopSearches: 0,
    matrixElements: 0,
    routes: 0,
    placeLookups: 0,
    requests: 0,
  },
  latencyMs: 1,
  inputTokens: 1,
  outputTokens: 1,
  estimatedCostUsd: 0.01,
  usageComplete: true,
};

function type(selector: string, value: string): void {
  const field = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
  if (!field) throw new Error(selector);
  const prototype = Object.getPrototypeOf(field) as object;
  act(() => {
    // The browser's own setter: React replaces the one of the field and would miss the change.
    Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const submit = async (selector: string) => {
  act(() => document.querySelector(selector)?.closest('form')?.requestSubmit());
  await pass();
};
async function pickPlace(label: string, name: string): Promise<void> {
  const box = [...document.querySelectorAll('label')].find((l) => l.textContent.includes(label));
  const input = box?.control ?? box?.querySelector('input');
  input?.setAttribute('data-test', label);
  type(`[data-test="${label}"]`, name);
  await submit(`[data-test="${label}"]`);
  const found = [...document.querySelectorAll('button')].find((b) =>
    b.textContent.startsWith(name),
  );
  act(() => found?.click());
  await pass();
}

const refused = () =>
  Response.json({ kind: 'cannot_plan', reason: 'no_verified_place', message: MESSAGE, trace });

/** A server for both journeys. As the real one does, it accepts only the newest proposal. */
function fakeApi() {
  const api = {
    asked: [] as unknown[],
    answer: refused as () => Promise<Response> | Response,
    proposals: 0,
    valid: null as string | null,
    confirmed: [] as string[],
  };
  const fetchIt = (path: string, init?: RequestInit): Promise<Response> | Response => {
    const body = JSON.parse((init?.body as string | undefined) ?? '{}') as { query?: string };
    if (path.endsWith('/places/search')) {
      const start = body.query === 'Memorial University';
      const found = start
        ? candidate(START, 'Memorial University')
        : candidate(MALL, 'Avalon Mall');
      return Response.json({ candidates: [found] });
    }
    // The start is picked by hand here, so what the words say about it is of no matter.
    if (path.endsWith('/places/start')) return Response.json({ kind: 'none' });
    if (path.endsWith('/routes/preview')) {
      const leg = { distanceMeters: 2900, durationSeconds: 300 };
      return Response.json({
        ...leg,
        routeRef: 'rt_1',
        etaIso: '2026-12-19T19:34:00.000Z',
        legs: [leg],
        waypoints: [],
        encodedPolyline: 'x',
        computedAtIso: '2026-12-19T19:29:00.000Z',
        source: 'google_routes_traffic_aware',
        timeZone: 'America/St_Johns',
      });
    }
    if (path.endsWith('/proposals')) {
      api.proposals += 1;
      api.valid = `5d0c7c1e-6a52-4b8f-9f0e-${String(api.proposals).padStart(12, '0')}`;
      return Response.json({
        proposalId: api.valid,
        planDigest: 'a'.repeat(64),
        expiresAt: '2099-12-19T19:42:00.000Z',
      });
    }
    const [, confirming] = /\/proposals\/([^/]+)\/confirm$/.exec(path) ?? [];
    if (confirming) {
      if (confirming !== api.valid) {
        const error = { code: 'proposal_superseded', message: 'A newer plan replaced this one' };
        return Response.json({ error }, { status: 409 });
      }
      api.confirmed.push(confirming);
      const tripId = '7d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f';
      return Response.json({ tripId, revision: 1, status: 'confirmed' }, { status: 201 });
    }
    if (path.endsWith('/ai/plan-turn')) {
      api.asked.push(body);
      return api.answer();
    }
    return Response.json({}, { status: 503 });
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init?: RequestInit) => fetchIt(path, init)),
  );
  return api;
}

async function pickBoth(): Promise<void> {
  await pickPlace('Search for a starting place', 'Memorial University');
  await pickPlace('Search for a destination', 'Avalon Mall');
}
async function ask(): Promise<void> {
  type('textarea', REQUEST);
  await submit('textarea');
}

it('does not offer the direct route as the answer to a request with a stop', async () => {
  const api = fakeApi();
  mountApp();
  await pickBoth();
  expect(hasButton('Confirm trip')).toBe(true); // nothing was asked yet

  await ask();
  expect(api.asked).toEqual([
    { text: REQUEST, origin: { kind: 'place', ref: START }, destinationRef: MALL },
  ]);
  expect(text()).toContain(MESSAGE);
  expect(text()).toContain('This route does not follow your request.');
  expect(hasButton('Confirm trip')).toBe(false);

  // Also while an answer is awaited, and after a failed request.
  let finish = (_: Response) => undefined as void;
  api.answer = () => new Promise((done) => (finish = done));
  await submit('textarea');
  expect(hasButton('Confirm trip')).toBe(false);
  finish(Response.json({ error: { code: 'rate_limited', message: 'x' } }, { status: 429 }));
  await pass();
  expect(hasButton('Confirm trip')).toBe(false);

  await press('Use this route anyway');
  expect(hasButton('Confirm trip')).toBe(true);
  expect(text()).not.toContain('This route does not follow your request.');
  expect(document.querySelector('textarea')?.value).toBe(REQUEST);
});

describe('an answer that comes too late', () => {
  /** Asks, and returns what lets the server answer. The browser may not stop the answer in time. */
  async function askSlowly() {
    const api = fakeApi();
    let answer = (_: Response) => undefined as void;
    api.answer = () => new Promise((done) => (answer = done));
    mountApp();
    await pickBoth();
    await ask();
    expect(text()).toContain('Planning your trip');
    return { api, late: async () => (answer(refused()), await pass()) };
  }

  it('is not shown over a route that was confirmed by hand', async () => {
    const { api, late } = await askSlowly();
    await press('Use this route anyway');
    await press('Confirm trip');
    expect(text()).toContain('Trip saved.');
    await late();
    expect(text()).not.toContain(MESSAGE);
    expect(text()).not.toContain('Planning your trip');
    expect(text()).toContain('Trip saved.');
    expect(api.confirmed).toHaveLength(1);
  });

  it('is not shown after the picks were changed by hand', async () => {
    const { late } = await askSlowly();
    await press('Change destination');
    await pickPlace('Search for a destination', 'Avalon Mall');
    expect(hasButton('Confirm trip')).toBe(true);
    await late();
    expect(text()).not.toContain(MESSAGE);
    expect(hasButton('Confirm trip')).toBe(true);
  });
});

it('says how long to wait after too many requests, and keeps what was typed', async () => {
  const api = fakeApi();
  const tooMany = (seconds?: string) => () =>
    Response.json(
      { error: { code: 'rate_limited', message: 'Too many requests, slow down', retryable: true } },
      { status: 429, headers: seconds ? { 'Retry-After': seconds } : {} },
    );
  api.answer = tooMany('42');
  mountApp();
  await pickBoth();
  await ask();
  expect(text()).toContain('Too many requests. Try again in 42 seconds.');
  expect(document.querySelector('textarea')?.value).toBe(REQUEST);
  expect(document.querySelector('.wf-destination q')?.textContent).toBe('Avalon Mall');
  api.answer = tooMany('1');
  await press('Retry');
  expect(text()).toContain('Too many requests. Try again in 1 second.');
  api.answer = tooMany();
  await press('Retry');
  expect(text()).toContain('Too many requests. Try again in a minute.');
  api.answer = refused;
  await press('Retry');
  expect(text()).toContain(MESSAGE);
});

describe('the route by hand, after an answer replaced its proposal', () => {
  const infeasible = (api: ReturnType<typeof fakeApi>) => () => {
    api.valid = null; // the plans of this answer replaced every older proposal
    return Response.json({
      kind: 'no_feasible_plan',
      solveId: 'sv_1',
      objective: 'fastest',
      constraintSummary: [],
      rejected: [],
      notes: [],
      counts: { evaluated: 1, verified: 1 },
      calls: { searches: 0, matrixElements: 0, routes: 1 },
      timeZone: 'America/St_Johns',
      message: 'No plan fits.',
      binding: [],
      options: [],
      trace,
    });
  };

  it('can still be confirmed with "Use this route anyway"', async () => {
    const api = fakeApi();
    api.answer = infeasible(api);
    mountApp();
    await pickBoth();
    await ask();
    expect(text()).toContain('No plan fits.');
    await press('Use this route anyway');
    await press('Confirm trip');
    expect(text()).not.toContain('replaced');
    expect(text()).toContain('Trip saved.');
    expect(api.confirmed).toHaveLength(1);
  });

  it('can still be confirmed when the next request is stopped by typing', async () => {
    const api = fakeApi();
    api.answer = infeasible(api);
    mountApp();
    await pickBoth();
    await ask();
    api.answer = () => new Promise(() => undefined);
    await submit('textarea');
    type('textarea', 'something else');
    await pass();
    await press('Confirm trip');
    expect(api.confirmed).toHaveLength(1);
  });
});
