// @vitest-environment jsdom
// "Pick stops yourself": the start, a stop on the way and the destination are rows of one trip, and
// the route stands below them. With the real App.
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CATEGORIES, Category } from '@wayfinder/shared';
import { fuelCafePlan, trace } from '../fixtures/increment2';
import { hasButton, mountApp, pass, press, text, unmountApp } from '../navigationHelpers';
import {
  MALL,
  START,
  chosen,
  destination,
  field,
  pickPlace,
  pickStart,
  plan,
  planningApi,
  type,
} from './planningHelpers';
import { PICKED, key, picked, suggested } from './suggestHelpers';

vi.hoisted(() => vi.stubEnv('VITE_GOOGLE_MAPS_BROWSER_KEY', 'test-key'));
vi.mock('@vis.gl/react-google-maps', async () => (await import('../map/mapMock')).mapMock());

const GAS = `pl_${'g'.repeat(22)}`;
const facts = {
  openNow: null,
  accessibility: { wheelchairParking: null, wheelchairEntrance: null },
  fuelTypes: null,
};
const stops = (...names: string[]) =>
  Response.json({
    candidates: names.map((name) => ({ ref: GAS, name, category: 'fuel', ...facts })),
  });
const refusal = (status: number, code: string) =>
  Response.json({ error: { code, message: 'Not now' } }, { status });
const route = (warnings?: string[]) =>
  Response.json({ ...fuelCafePlan().route, routeRef: `rt_${++routes}`, warnings });

let api: ReturnType<typeof planningApi>;
let routes = 0;
/** What the next requests get. A test replaces them, also with one that waits. */
let answers: Record<'route' | 'stops' | 'proposal', () => Response | Promise<Response>>;
beforeEach(() => {
  api = planningApi(fuelCafePlan());
  answers = {
    route: () => route(),
    stops: () => stops('Iceberg Fuels', 'Foghorn Gas'),
    proposal: () => {
      const { proposalId, planDigest, expiresAt } = fuelCafePlan();
      return Response.json({ proposalId, planDigest, expiresAt });
    },
  };
  const planning = globalThis.fetch as unknown as (p: string, i?: RequestInit) => Promise<Response>;
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    const body = (init?.body as string | undefined) ?? '{}';
    const own =
      (path.endsWith('/routes/preview') && answers.route) ||
      (path.endsWith('/proposals') && answers.proposal) ||
      (path.endsWith('/places/search') && body.includes('category') && answers.stops) ||
      (path.endsWith('/places/suggest') && (() => suggested(1))) ||
      (path.endsWith('/places/suggest/pick') && (() => picked('Avalon Mall')));
    if (!own) return planning(path, init);
    api.calls.push({ path, body: JSON.parse(body) });
    return own();
  });
});
afterEach(() => {
  unmountApp();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** An answer that waits until the test lets it go. */
function held(response: () => Response) {
  let go: (response: Response) => void = () => undefined;
  const promise = new Promise<Response>((resolve) => (go = resolve));
  return {
    answer: () => promise,
    arrive: async () => {
      go(response());
      await pass();
    },
  };
}
const row = (name: 'stop' | 'destination') => document.querySelector(`.wf-${name}`);
const live = (name: 'stop' | 'destination') => row(name)?.querySelector('p[role=status]');
const button = (name: string) =>
  [...document.querySelectorAll('button')].find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent) === name,
  );
const kinds = () => [...document.querySelectorAll<HTMLButtonElement>('.wf-stop-kind')];
const previews = () => api.sent('/routes/preview').map(({ body }) => body);
const stopSearches = () =>
  api.sent('/places/search').filter(({ body }) => 'category' in (body as object));

async function open(): Promise<void> {
  mountApp();
  await pass();
  await press('Pick stops yourself');
  await pickStart();
}
async function openRoute(): Promise<void> {
  await open();
  await pickPlace('Search for a destination', 'Avalon Mall');
  expect(hasButton('Confirm trip')).toBe(true);
}
async function choose(name = 'Iceberg Fuels'): Promise<void> {
  const result = [...document.querySelectorAll<HTMLElement>('.candidates button')].find((b) =>
    b.textContent.startsWith(name),
  );
  if (!result) throw new Error(`no result ${name}`);
  act(() => result.click());
  await pass();
}
async function openStop(): Promise<void> {
  await openRoute();
  await press('Add a stop on the way');
  await press('Gas station');
  await choose();
}

describe('the destination', () => {
  function expectRow(): void {
    expect(chosen('destination')).toBe('Avalon Mall');
    expect(row('destination')?.querySelector('input')).toBeNull();
    expect(document.querySelector('.wf-destination > .wf-origin-from')?.textContent).toBe('To');
    expect(live('destination')?.getAttribute('title')).toBe('Avalon Mall');
    expect(button('Change destination')?.textContent).toBe('Change');
    expect(text()).not.toContain('Going to');
  }

  it('has the chosen name in place of the typed words, from a suggestion', async () => {
    await open();
    const spoken = live('destination');
    expect(spoken?.textContent).toBe('');
    type(destination(), 'ava');
    destination().focus();
    await pass(300);
    act(() => document.querySelector<HTMLElement>('[role=option]')?.click());
    await pass();
    expectRow();
    // The same live region, filled once, and no other says it too.
    expect(live('destination')).toBe(spoken);
    const saying = [...document.querySelectorAll('[role=status], [aria-live]')].filter((part) =>
      part.textContent.includes('Avalon Mall'),
    );
    expect(saying).toEqual([spoken]);
    expect(document.activeElement).toBe(button('Change destination'));
    expect(previews()).toEqual([{ origin: { kind: 'place', ref: START }, stops: [PICKED] }]);
  });

  it('has it from a result too', async () => {
    await open();
    await pickPlace('Search for a destination', 'Avalon Mall');
    expectRow();
    expect(previews()).toEqual([{ origin: { kind: 'place', ref: START }, stops: [MALL] }]);
  });

  it('goes with "Change", with its route, and the focus is in the empty field', async () => {
    await openRoute();
    await press('Change destination');
    expect(chosen('destination')).toBeNull();
    expect(live('destination')?.textContent).toBe('');
    expect(destination().value).toBe('');
    expect(document.activeElement).toBe(destination());
    expect(document.querySelector('.wf-origin--collapsed')?.textContent).toContain('Memorial');
    expect(document.querySelector('[data-line]')).toBeNull();
    expect(text()).not.toContain('Your route');
    expect(hasButton('Confirm trip')).toBe(false);
    expect(row('stop')).toBeNull();
    expect(previews()).toHaveLength(1);
  });

  it.each(['route', 'proposal'] as const)('does not come back with a late %s', async (late) => {
    const waits = held(answers[late] as () => Response);
    answers[late] = waits.answer;
    await open();
    await pickPlace('Search for a destination', 'Avalon Mall');
    await press('Change destination');
    await waits.arrive();
    expect(chosen('destination')).toBeNull();
    expect(text()).not.toContain('Your route');
    expect(hasButton('Confirm trip')).toBe(false);
    expect(document.querySelector('[data-line]')).toBeNull();
  });

  it('empties a field that the assistant had filled in, for good', async () => {
    api.answer = () =>
      Response.json({
        kind: 'fallback',
        reason: 'ai_unavailable',
        message: 'Not now.',
        preservedText: 'to the big mall',
        suggestedQuery: 'big mall',
        trace: trace(),
      });
    mountApp();
    await pass();
    await pickStart();
    await plan('to the big mall');
    expect(destination().value).toBe('big mall');
    act(() => destination().form?.requestSubmit());
    await pass();
    await choose('Avalon Mall');
    expectRow();
    await press('Change destination');
    expect(destination().value).toBe('');
  });

  it('gives the typed words back when the places have expired', async () => {
    await openRoute();
    answers.route = () => refusal(404, 'ref_not_found');
    await press('Recalculate');
    expect(text()).toContain('Search results expired');
    expect(chosen('destination')).toBeNull();
    expect(destination().value).toBe('Avalon Mall');
    expect(text()).toContain('This route is out of date.');
    expect(hasButton('Confirm trip')).toBe(false);
  });
});

describe('the stop', () => {
  it('is a link between "From" and "To" as soon as there is a route', async () => {
    const waits = held(() => route());
    answers.route = waits.answer;
    await open();
    expect(hasButton('Add a stop on the way')).toBe(false);
    await pickPlace('Search for a destination', 'Avalon Mall');
    expect(hasButton('Add a stop on the way')).toBe(false);
    await waits.arrive();
    expect(hasButton('Add a stop on the way')).toBe(true);
    const rows = [...document.querySelectorAll('.wf-origin, .wf-stop, .wf-destination')];
    expect(rows.map((r) => r.classList.item(r.classList.length - 1))).toEqual([
      'wf-origin--collapsed',
      'wf-stop',
      'wf-destination--chosen',
    ]);
  });

  it('has every kind that the app knows, and one press searches at once', async () => {
    await openRoute();
    await press('Add a stop on the way');
    expect(kinds().map((k) => k.textContent)).toEqual(
      Category.options.map((option) => CATEGORIES[option].label),
    );
    expect(document.activeElement).toBe(field('Search for a stop'));
    expect(stopSearches()).toEqual([]);

    const waits = held(() => stops('Iceberg Fuels'));
    answers.stops = waits.answer;
    await press('Gas station');
    await press('Gas station'); // a second press while it searches
    expect(text()).toContain('Searching…');
    expect(stopSearches().map(({ body }) => body)).toEqual([
      { category: 'fuel', near: { kind: 'place', ref: START }, alongRouteRef: `rt_${routes}` },
    ]);
    await waits.arrive();
    expect(kinds()[0]?.getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelectorAll('.candidates button')).toHaveLength(1);
  });

  it('is chosen, changed and removed, with one route for each', async () => {
    await openStop();
    expect(chosen('stop')).toBe('Iceberg Fuels');
    expect(live('stop')?.getAttribute('title')).toBe('Iceberg Fuels');
    expect(document.querySelector('.wf-stop .wf-origin-from')?.textContent).toBe('Stop');
    expect(kinds()).toEqual([]);
    expect(document.activeElement).toBe(button('Change stop'));
    expect(text()).toContain('Time spent at the stop is not included.');

    await press('Change stop');
    expect(chosen('stop')).toBe('Iceberg Fuels'); // until there is another
    await press('Gas station');
    await choose('Foghorn Gas');
    expect(chosen('stop')).toBe('Foghorn Gas');

    await press('Remove stop');
    expect(chosen('stop')).toBeNull();
    expect(document.activeElement).toBe(button('Add a stop on the way'));
    expect(chosen('destination')).toBe('Avalon Mall');
    expect(previews().map((body) => (body as { stops: string[] }).stops)).toEqual([
      [MALL],
      [GAS, MALL],
      [GAS, MALL],
      [MALL],
    ]);
    expect(stopSearches()).toHaveLength(2);
  });

  it('has each drive on the dotted line, while the route is the right one', async () => {
    const legs = [
      { distanceMeters: 1200, durationSeconds: 185 },
      { distanceMeters: 4700, durationSeconds: 540 },
    ];
    const seen = () => [...document.querySelectorAll('.wf-manual > .wf-leg')];
    const around = () =>
      seen().map((leg) => [leg.textContent, leg.nextElementSibling?.classList.contains('wf-stop')]);
    await openRoute();
    // Without a stop there is one drive, and the big minutes are that drive.
    expect(seen()).toHaveLength(0);
    answers.route = () => Response.json({ ...fuelCafePlan().route, routeRef: 'rt_two', legs });
    await press('Add a stop on the way');
    await press(CATEGORIES.fuel.label);
    await choose();
    expect(around()).toEqual([
      ['3 min drive · 1.2 km', true],
      ['9 min drive · 4.7 km', false],
    ]);
    for (const leg of seen()) {
      expect(leg.getAttribute('aria-hidden')).toBe('true');
      expect(leg.querySelector('svg')).not.toBeNull();
    }
    // A screen reader hears the words that it heard before, in the summary of the route.
    const heard = [...document.querySelectorAll('.wf-route-figures ol.wf-sr-only > li')];
    expect(heard.map((li) => li.textContent)).toEqual([
      'To stop: 3 min, 1.2 km',
      'To destination: 9 min, 4.7 km',
    ]);
    const waits = held(() => route());
    answers.route = waits.answer;
    await press('Remove stop');
    expect(seen()).toHaveLength(0);
    await waits.arrive();
    expect(seen()).toHaveLength(0);
  });

  it('closes with "Cancel", and drops what is still on its way', async () => {
    await openRoute();
    await press('Add a stop on the way');
    const waits = held(() => stops('Late Fuels'));
    answers.stops = waits.answer;
    await press('Gas station');
    await press('Cancel');
    expect(kinds()).toEqual([]);
    expect(document.activeElement).toBe(button('Add a stop on the way'));
    await waits.arrive();
    await press('Add a stop on the way');
    expect(text()).not.toContain('Late Fuels');
    expect(kinds().filter((k) => k.getAttribute('aria-pressed') === 'true')).toEqual([]);
  });

  it.each([
    ['nothing is found', () => stops(), 'No verified places found.'],
    ['the search fails', () => refusal(503, 'provider_unavailable'), 'Not now'],
  ])('says in its row that %s, and can try again', async (_, answer, words) => {
    await openRoute();
    await press('Add a stop on the way');
    answers.stops = answer;
    await press('Coffee');
    expect(row('stop')?.textContent).toContain(words);
    answers.stops = () => stops('Iceberg Fuels');
    await press('Retry');
    expect(stopSearches().map(({ body }) => (body as { category: string }).category)).toEqual([
      'coffee',
      'coffee',
    ]);
    expect(row('stop')?.textContent).toContain('Iceberg Fuels');
    expect(row('stop')?.textContent).not.toContain(words);
  });

  it('takes nothing with it when its search fails after "Change" of the destination', async () => {
    await openRoute();
    await press('Add a stop on the way');
    const waits = held(() => refusal(404, 'ref_not_found'));
    answers.stops = waits.answer;
    await press('Gas station');
    await press('Change destination');
    await waits.arrive();
    expect(text()).not.toContain('Search results expired');
    expect(document.querySelector('.wf-origin--collapsed')?.textContent).toContain('Memorial');
  });

  it('goes with the destination, and stays when only the start is changed', async () => {
    await openStop();
    await press('Change');
    expect(chosen('stop')).toBe('Iceberg Fuels');
    expect(hasButton('Change stop')).toBe(false); // there is no route to search along
    await pickPlace('Search for a starting place', 'Memorial University');
    expect(previews().at(-1)).toMatchObject({ stops: [GAS, MALL] });
    await press('Change destination');
    expect(row('stop')).toBeNull();
    await pickPlace('Search for a destination', 'Avalon Mall');
    expect(previews().at(-1)).toMatchObject({ stops: [MALL] });
  });
});

describe('a stop by its name', () => {
  const TIM = `pl_${'t'.repeat(22)}`;
  const TIMS = {
    ref: TIM,
    name: 'Tim Hortons',
    shortAddress: "430 Topsail Rd, St. John's",
    ...facts,
  };
  const search = () => field('Search for a stop');
  const texts = () =>
    api.sent('/places/search').filter(({ body }) => 'alongRouteRef' in (body as object));
  /** What the search for the name of a stop gets. The destination keeps its own answer. */
  let named: () => Response | Promise<Response>;
  beforeEach(() => {
    named = () => Response.json({ candidates: [TIMS] });
    const before = globalThis.fetch as unknown as (p: string, i?: RequestInit) => Promise<Response>;
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
      const body = JSON.parse((init?.body as string | undefined) ?? '{}') as object;
      const isSearch = path.endsWith('/places/search');
      if (isSearch && 'query' in body && 'alongRouteRef' in body) {
        api.calls.push({ path, body });
        return named();
      }
      if (path.endsWith('/places/suggest/pick') && chosen('destination')) {
        api.calls.push({ path, body });
        return Response.json(TIMS);
      }
      return before(path, init);
    });
  });
  async function openSearch(): Promise<void> {
    await openRoute();
    await press('Add a stop on the way');
  }
  async function find(name = 'Tim Hortons'): Promise<void> {
    type(search(), name);
    await key(search(), 'Enter');
  }

  it('has the search first, and then the kinds', async () => {
    await openSearch();
    expect(search().placeholder).toBe('Search for a place, like Tim Hortons');
    const parts = [...document.querySelectorAll('.wf-stop input, .wf-stop-or, .wf-stop-kind')];
    expect(parts[0]).toBe(search());
    expect(parts[1]?.textContent).toBe('or pick a kind');
    expect(parts).toHaveLength(2 + Category.options.length);
  });

  it('is added at once from a suggestion near the start', async () => {
    await openSearch();
    type(search(), 'tim');
    await pass(300);
    expect(api.sent('/places/suggest').at(-1)?.body).toMatchObject({
      input: 'tim',
      near: { kind: 'place', ref: START },
    });
    act(() => document.querySelector<HTMLElement>('.wf-stop [role=option]')?.click());
    await pass();
    expect(chosen('stop')).toBe('Tim Hortons');
    expect(previews().at(-1)).toMatchObject({ stops: [TIM, MALL] });
    expect(texts()).toEqual([]);
  });

  it('is searched for along the route with Enter', async () => {
    await openSearch();
    await find();
    expect(texts().map(({ body }) => body)).toEqual([
      {
        query: 'Tim Hortons',
        near: { kind: 'place', ref: START },
        alongRouteRef: `rt_${routes}`,
      },
    ]);
    await choose('Tim Hortons');
    expect(chosen('stop')).toBe('Tim Hortons');
    expect(document.activeElement).toBe(button('Change stop'));
    // Its street, which is not said again by the live region. No kind is made up.
    expect(row('stop')?.querySelector('.wf-origin-accuracy')?.textContent).toBe('430 Topsail Rd');
    expect(live('stop')?.textContent).not.toContain('Topsail');
    expect(row('stop')?.textContent).not.toContain('Coffee');
    expect(row('stop')?.querySelector('.wf-origin-from svg')?.innerHTML).toBe(
      row('destination')?.querySelector('.wf-origin-from svg')?.innerHTML,
    );
    expect(text()).toContain('Time spent at the stop is not included.');
  });

  it('is changed to a kind, and removed', async () => {
    await openSearch();
    await find();
    await choose('Tim Hortons');
    await press('Change stop');
    expect(chosen('stop')).toBe('Tim Hortons');
    await press('Gas station');
    await choose('Foghorn Gas');
    expect(chosen('stop')).toBe('Foghorn Gas');
    await press('Remove stop');
    expect(chosen('stop')).toBeNull();
    expect(previews().map((body) => (body as { stops: string[] }).stops)).toEqual([
      [MALL],
      [TIM, MALL],
      [GAS, MALL],
      [MALL],
    ]);
  });

  it('shows what was found by the name or by the kind, never both', async () => {
    await openSearch();
    await find();
    expect(row('stop')?.textContent).toContain('Tim Hortons');
    await press('Gas station');
    expect(row('stop')?.textContent).not.toContain('Tim Hortons');
    expect(row('stop')?.textContent).toContain('Iceberg Fuels');
    expect(search().value).toBe('');
    await find();
    expect(row('stop')?.textContent).toContain('Tim Hortons');
    expect(row('stop')?.textContent).not.toContain('Iceberg Fuels');
    expect(kinds().filter((k) => k.getAttribute('aria-pressed') === 'true')).toEqual([]);
  });

  it('is saved, without a kind', async () => {
    await openSearch();
    await find();
    await choose('Tim Hortons');
    await press('Confirm trip');
    expect(api.calls.some(({ path }) => path.endsWith('/confirm'))).toBe(true);
    expect(text()).toContain('Trip saved');
  });
});

describe('the route', () => {
  const lines = () =>
    [...document.querySelectorAll('.wf-route-summary .wf-status-line--problem')].map(
      (line) => line.textContent,
    );

  it('shows every warning word for word, also those of the proposal, above "Confirm trip"', async () => {
    const warnings = ['This route has a toll road.', 'The destination may be closed.'];
    const note = 'You asked for no tolls. Check this first.';
    answers.route = () => route(warnings);
    answers.proposal = () => {
      const { proposalId, planDigest, expiresAt } = fuelCafePlan();
      return Response.json({ proposalId, planDigest, expiresAt, checkBeforeConfirm: [note] });
    };
    await openRoute();
    expect(lines()).toEqual([...warnings, note]);
    expect(document.querySelectorAll('.wf-status-line--problem svg')).toHaveLength(3);
    const confirm = button('Confirm trip');
    for (const line of document.querySelectorAll('.wf-status-line--problem')) {
      expect(line.closest('[hidden], details')).toBeNull();
      expect(
        line.compareDocumentPosition(confirm as Node) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });

  it('cannot be confirmed while it is out of date, and says so', async () => {
    await openRoute();
    const waits = held(() => refusal(503, 'provider_unavailable'));
    answers.route = waits.answer;
    await press('Recalculate');
    expect(text()).toContain('Calculating route…');
    expect(hasButton('Confirm trip')).toBe(false);
    await waits.arrive();
    expect(lines()).toEqual(['This route is out of date. It may not match your choices.']);
    expect(hasButton('Confirm trip')).toBe(false);
    answers.route = () => route();
    await press('Retry');
    expect(lines()).toEqual([]);
    expect(hasButton('Confirm trip')).toBe(true);
  });

  it('has "Confirm trip" at the bottom of the card, and only in this way to plan', async () => {
    await openRoute();
    const foot = document.querySelector('.wf-start-column > .wf-start-foot');
    expect(foot?.contains(button('Confirm trip') ?? null)).toBe(true);
    expect(foot?.hasAttribute('hidden')).toBe(false);
    await press('Describe your trip');
    expect(foot?.hasAttribute('hidden')).toBe(true);
  });

  it('has it in the bar at the bottom on a phone, where the other way has "Plan trip"', async () => {
    vi.stubGlobal('innerWidth', 390);
    await openRoute();
    const bar = () =>
      [...document.querySelectorAll('.wf-shell-action button')].map((b) => b.textContent);
    expect(bar()).toEqual(['Confirm trip']);
    await press('Describe your trip');
    expect(bar()).toEqual(['Plan trip']);
  });
});

describe('the place of the card', () => {
  const stage = () => document.querySelector('.wf-planning-stage')?.className;
  /** The card is in the middle, and at the left with a route. jsdom has no layout. */
  function layout(reduced: boolean) {
    const animate = vi.fn();
    Object.defineProperty(Element.prototype, 'animate', { value: animate, configurable: true });
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: reduced && query.includes('reduce'),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() =>
      stage()?.includes('wf-start-stage--route')
        ? new DOMRect(20, 72, 400, 500)
        : new DOMRect(212, 262, 600, 200),
    );
    return animate;
  }
  beforeEach(() => {
    vi.stubGlobal(
      'DOMRect',
      class {
        constructor(
          public left: number,
          public top: number,
          public width: number,
          public height: number,
        ) {}
      },
    );
  });
  afterEach(() => {
    Reflect.deleteProperty(Element.prototype, 'animate');
  });

  it('is beside the route in both ways to plan, and in the middle again without one', async () => {
    const animate = layout(false);
    await open();
    expect(stage()).not.toContain('--route');
    expect(animate).not.toHaveBeenCalled();
    await pickPlace('Search for a destination', 'Avalon Mall');
    expect(stage()).toContain('--route');
    // Only what is painted moves. The box that the map measures is where it stays.
    expect(animate.mock.contexts).toContain(document.querySelector('.wf-start-column'));
    expect(animate.mock.contexts).not.toContain(document.querySelector('.wf-hero'));
    expect(animate.mock.calls[0]?.[0]).toEqual([
      { transform: 'translate(292px, 190px)' },
      { transform: 'none' },
    ]);
    const moves = animate.mock.calls.length;
    await press('Describe your trip');
    expect(stage()).toContain('--route');
    expect(animate).toHaveBeenCalledTimes(moves);
    await press('Pick stops yourself');
    await press('Change destination');
    expect(stage()).not.toContain('--route');
    expect(animate.mock.calls.length).toBeGreaterThan(moves);
  });

  it('does not move with reduced motion', async () => {
    const animate = layout(true);
    await openRoute();
    expect(stage()).toContain('--route');
    expect(animate).not.toHaveBeenCalled();
  });
});

describe('the results of a search', () => {
  const names = ['Tim Hortons One', 'Tim Hortons Two', 'Tim Hortons Three'];
  beforeEach(() => {
    const before = globalThis.fetch as unknown as (p: string, i?: RequestInit) => Promise<Response>;
    vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
      const body = (init?.body as string | undefined) ?? '';
      if (!path.endsWith('/places/search') || !body.includes('Tim')) return before(path, init);
      const candidates = names.map((name, i) => ({
        ref: `pl_${String(i).repeat(22)}`,
        name,
        ...facts,
      }));
      return Promise.resolve(Response.json({ candidates }));
    });
  });
  const START_FIELD = 'Search for a starting place';
  const results = () => [...document.querySelectorAll<HTMLElement>('.candidates button')];
  const at = () => results().indexOf(document.activeElement as HTMLElement);
  /** On whatever has the focus. As in a browser, Enter presses a button unless the page handled it. */
  async function hit(name: string): Promise<void> {
    const target = document.activeElement;
    if (target instanceof HTMLInputElement) return key(target, name);
    const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true });
    act(() => void target?.dispatchEvent(event));
    if (name === 'Enter' && !event.defaultPrevented) act(() => (target as HTMLElement).click());
    await pass();
  }

  it.each<[string, () => Promise<void>, () => string | null | undefined]>([
    [
      START_FIELD,
      async () => {
        mountApp();
        await pass();
        await press('Pick stops yourself');
      },
      () => document.querySelector('.wf-origin [role=status] q')?.textContent,
    ],
    [
      'Search for a stop',
      async () => {
        await openRoute();
        await press('Add a stop on the way');
      },
      () => chosen('stop'),
    ],
    ['Search for a destination', open, () => chosen('destination')],
  ])('are reached and picked with the keyboard: %s', async (label, prepare, picked_) => {
    await prepare();
    const input = field(label);
    input.focus();
    type(input, 'Tim Hortons');
    await hit('Enter');
    expect(results()).toHaveLength(3);
    expect(document.activeElement).toBe(input);
    await hit('ArrowDown');
    expect(at()).toBe(0);
    await hit('ArrowDown');
    await hit('ArrowDown');
    await hit('ArrowDown'); // stays on the last one
    expect(at()).toBe(2);
    await hit('ArrowUp');
    expect(at()).toBe(1);
    await hit('Escape');
    expect(document.activeElement).toBe(input);
    expect(results()).toHaveLength(3);
    await hit('ArrowDown');
    await hit('ArrowUp'); // above the first one is the field
    expect(document.activeElement).toBe(input);
    await hit('ArrowDown');
    await hit('ArrowDown');
    await hit('Enter');
    expect(picked_()).toBe('Tim Hortons Two');
    expect(results()).toEqual([]);
    expect(document.activeElement?.textContent).toBe('Change');
  });
});
