// @vitest-environment jsdom
// The planning flow in the real App against a fake server: which plan is confirmed, what a new
// ranking replaces, the 409 path, clarification, and that no photo data goes back to the server.
import type { ReactNode } from 'react';
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { PlanTurnResponse } from '@wayfinder/shared';
import {
  candidateThumbCredit,
  cafeLargeCredit,
  fuelCafePlan,
  mallClarification,
  mallLargeCredit,
  trace,
  winnerWithAlternatives,
} from '../fixtures/increment2';
import { hasButton, mountApp, pass, press, text, unmountApp } from '../navigationHelpers';

vi.mock('@vis.gl/react-google-maps', () => ({
  __resetModuleState: () => undefined,
  APIProvider: (props: { children: ReactNode }) => props.children,
  Map: () => null,
  useMap: () => null,
  useMapsLibrary: () => null,
}));
afterEach(unmountApp);

const START = `pl_${'s'.repeat(22)}`;
const REQUEST = 'Avalon Mall with a gas stop and a coffee';
type Answer = PlanTurnResponse;

interface Call {
  path: string;
  body: string;
  headers: Record<string, string>;
}

/** A server for the planning endpoints. Every request is recorded with its body and headers. */
function fakeApi(first: Answer, ...more: Answer[]) {
  const api = {
    calls: [] as Call[],
    answers: [first, ...more],
    rerank: null as null | (() => Promise<Response> | Response),
    confirm: null as null | (() => Response),
  };
  const respond = (path: string, init?: RequestInit): Promise<Response> | Response => {
    if (path.endsWith('/places/search')) {
      const start = { ref: START, name: 'Memorial University', openNow: null };
      const accessibility = { wheelchairParking: null, wheelchairEntrance: null };
      return Response.json({ candidates: [{ ...start, accessibility, fuelTypes: null }] });
    }
    const photo = /\/places\/([^/]+)\/photo\/credit\?size=(\w+)$/.exec(path);
    if (photo) {
      const [, ref, size] = photo;
      if (ref === 'pl_cafe_A' && size === 'large') return Response.json(cafeLargeCredit());
      if (ref === 'pl_mall' && size === 'large') return Response.json(mallLargeCredit());
      if (ref === 'pl_mall' && size === 'thumb') return Response.json(candidateThumbCredit());
      return Response.json({ error: { code: 'not_found', message: 'x' } }, { status: 404 });
    }
    if (path.endsWith('/ai/plan-turn')) {
      const answer = api.answers.length > 1 ? api.answers.shift() : api.answers[0];
      return Response.json(answer);
    }
    if (path.endsWith('/rerank') && api.rerank) return api.rerank();
    if (/\/proposals\/[^/]+\/confirm$/.test(path)) {
      if (api.confirm) return api.confirm();
      const tripId = '7d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f';
      return Response.json({ tripId, revision: 1, status: 'confirmed' }, { status: 201 });
    }
    void init;
    return Response.json({}, { status: 503 });
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init?: RequestInit) => {
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      api.calls.push({ path, body: (init?.body as string | undefined) ?? '', headers });
      return respond(path, init);
    }),
  );
  return api;
}

function type(field: HTMLInputElement | HTMLTextAreaElement | null, value: string): void {
  if (!field) throw new Error('no field');
  const prototype = Object.getPrototypeOf(field) as object;
  act(() => {
    Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function pickStart(): Promise<void> {
  const box = [...document.querySelectorAll('label')].find((l) =>
    l.textContent.includes('Search for a starting place'),
  );
  const input = (box?.control ?? box?.querySelector('input')) as HTMLInputElement | null;
  type(input, 'Memorial University');
  act(() => input?.closest('form')?.requestSubmit());
  await pass();
  const found = [...document.querySelectorAll('button')].find((b) =>
    b.textContent.startsWith('Memorial University'),
  );
  act(() => found?.click());
  await pass();
}
async function plan(): Promise<void> {
  type(document.querySelector('textarea'), REQUEST);
  await press('Plan trip');
}
async function start(first: Answer, ...more: Answer[]) {
  const api = fakeApi(first, ...more);
  mountApp();
  await pickStart();
  await plan();
  return api;
}
const confirms = (api: ReturnType<typeof fakeApi>) =>
  api.calls.filter((call) => call.path.endsWith('/confirm'));
const radios = () => [...document.querySelectorAll<HTMLButtonElement>('[role=radio]')];
const live = () => document.getElementById('wf-announce')?.textContent;

it('confirms the plan selected, with its own proposal ID, digest and key', async () => {
  const answer = winnerWithAlternatives();
  const chosen = answer.alternatives[1];
  if (!chosen) throw new Error('no alternative');
  const api = await start(answer);
  expect(radios().map((r) => r.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
  act(() => radios()[2]?.click());
  expect(live()).toMatch(
    /^Foghorn Gas \+ Kittiwake Coffee selected, 27 min, arrives \d+:\d\d PM NT$/,
  );
  await press('Review trip');
  await press('Save for later');
  const [call, ...more] = confirms(api);
  expect(more).toHaveLength(0);
  expect(call?.path).toBe(`/api/v1/proposals/${chosen.proposalId}/confirm`);
  expect(JSON.parse(call?.body ?? '')).toEqual({ planDigest: chosen.planDigest });
  expect(call?.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
  expect(text()).toContain('Trip saved');
});

it('never sends the IDs of plans that a new ranking replaced', async () => {
  const before = winnerWithAlternatives();
  const after = { ...fuelCafePlan(), objective: 'shortest_distance' as const };
  after.proposalId = '6e0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1a';
  const api = await start(before);
  act(() => radios()[1]?.click());
  api.rerank = () => Response.json(after);
  const select = document.querySelector('select');
  act(() => {
    if (select) select.value = 'shortest_distance';
    select?.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await pass();
  expect(live()).toBe('Reranked instantly, no AI call');
  expect(radios()).toHaveLength(0); // one plan now: no selector at all
  await press('Review trip');
  await press('Save for later');
  const sent = confirms(api).map((call) => call.path);
  expect(sent).toEqual([`/api/v1/proposals/${after.proposalId}/confirm`]);
  for (const old of [before, ...before.alternatives]) {
    expect(
      api.calls.some(
        (call) => call.path.includes(old.proposalId) && old.proposalId !== after.proposalId,
      ),
    ).toBe(false);
  }
});

it('drops a ranking still on its way when the request is edited', async () => {
  const api = await start(winnerWithAlternatives());
  let finish = (_: Response) => undefined as void;
  api.rerank = () => new Promise((done) => (finish = done));
  const select = document.querySelector('select');
  act(() => {
    if (select) select.value = 'shortest_distance';
    select?.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(text()).toContain('Ranking the plans again…');
  expect(hasButton('Review trip')).toBe(true);
  expect(
    [...document.querySelectorAll('button')].find((b) => b.textContent === 'Review trip')?.disabled,
  ).toBe(true);
  await press('Edit');
  finish(Response.json(fuelCafePlan()));
  await pass();
  expect(text()).toContain('Where to?');
  expect(document.querySelector<HTMLElement>('.wf-plans')).toBeNull();
  expect(document.querySelector('textarea')?.value).toBe(REQUEST);
});

it('offers to plan again when the ranking is out of date, and keeps the plan', async () => {
  const api = await start(winnerWithAlternatives());
  api.rerank = () =>
    Response.json({
      kind: 'stale',
      solveId: 'sv_1',
      objective: 'shortest_distance',
      message: 'Times are out of date. Plan again to recheck.',
      trace: trace(),
    });
  const select = document.querySelector('select');
  act(() => {
    if (select) select.value = 'shortest_distance';
    select?.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await pass();
  expect(text()).toContain('Times are out of date. Plan again to recheck.');
  expect(radios()).toHaveLength(3);
  const asked = () => api.calls.filter((call) => call.path.endsWith('/ai/plan-turn')).length;
  expect(asked()).toBe(1);
  await press('Plan again');
  expect(asked()).toBe(2);
});

it('says how long to wait when ranking again is rate limited', async () => {
  const api = await start(winnerWithAlternatives());
  api.rerank = () =>
    Response.json(
      { error: { code: 'rate_limited', message: 'x' } },
      { status: 429, headers: { 'Retry-After': '42' } },
    );
  const select = document.querySelector('select');
  act(() => {
    if (select) select.value = 'shortest_distance';
    select?.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await pass();
  expect(text()).toContain('Try again in 42 seconds');
  expect(radios()).toHaveLength(3);
  expect(hasButton('Review trip')).toBe(true);
});

it('says the plan changed or expired on a 409, and plans again with the same request', async () => {
  const api = await start(fuelCafePlan());
  api.confirm = () =>
    Response.json(
      { error: { code: 'proposal_superseded', message: 'A newer plan replaced this one' } },
      { status: 409 },
    );
  await press('Review trip');
  await press('Save for later');
  expect(text()).toContain('This plan changed or expired');
  expect(
    [...document.querySelectorAll('button')].find((b) => b.textContent === 'Confirm and start')
      ?.disabled,
  ).toBe(true);
  await press('Plan again');
  const asked = api.calls.filter((call) => call.path.endsWith('/ai/plan-turn'));
  expect(asked).toHaveLength(2);
  expect(asked[0]?.body).toBe(asked[1]?.body);
  expect(text()).toContain('Your trip to');
});

it('shows no plan selector when there is only one plan', async () => {
  await start(fuelCafePlan());
  expect(document.querySelector('[role=radiogroup]')).toBeNull();
  expect(document.querySelector('.wf-plan-list')).toBeNull();
});

it('asks which place was meant, with the small credit of a photo in its card', async () => {
  const api = await start(mallClarification());
  await pass();
  expect(text()).toContain('Which one do you mean?');
  expect(text()).toContain('2 results from Google');
  // The select button holds no link; the credit's links sit outside it.
  for (const select of document.querySelectorAll('.wf-candidate-select')) {
    expect(select.querySelector('a')).toBeNull();
  }
  const credits = [...document.querySelectorAll('.wf-candidate')].map(
    (card) => card.querySelector('.wf-credit--line')?.textContent ?? null,
  );
  expect(credits).toEqual(['Photo: Ada Puffin · View photo on Google Maps', null]);
  const pick = document.querySelector<HTMLButtonElement>('.wf-candidate-select');
  act(() => pick?.click());
  await pass();
  const asked = api.calls.filter((call) => call.path.endsWith('/ai/plan-turn'));
  expect(JSON.parse(asked[1]?.body ?? '{}')).toMatchObject({
    selections: [{ offerId: 'of_1', slot: 'destination', ref: 'pl_mall' }],
  });
});

it('sends no photo or credit data to a planning endpoint, and stores none', async () => {
  const api = await start(mallClarification(), fuelCafePlan());
  await pass();
  const pick = [...document.querySelectorAll<HTMLButtonElement>('.wf-candidate-select')][0];
  act(() => pick?.click());
  await pass();
  // Open the café's card: its large photo and credit load.
  act(() => document.querySelector<HTMLButtonElement>('[aria-label="Details of stop 2"]')?.click());
  await pass();
  expect(text()).toContain('Cora Tern');
  await press('Review trip');
  await press('Save for later');
  const photoCalls = api.calls.filter((call) => call.path.includes('/photo/credit'));
  expect(photoCalls.length).toBeGreaterThan(0);
  const planning = api.calls.filter((call) => !call.path.includes('/photo/credit'));
  const secrets = [
    'googleusercontent',
    'imageUri',
    'photoMapsUri',
    'authors',
    'Ada Puffin',
    'Cora Tern',
    'maps/contrib',
  ];
  for (const call of planning) {
    for (const secret of secrets) expect(call.body).not.toContain(secret);
  }
  const stored = JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage });
  for (const secret of secrets) expect(stored).not.toContain(secret);
});
