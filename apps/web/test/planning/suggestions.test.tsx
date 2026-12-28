// @vitest-environment jsdom
// [UX-03] Suggestions while typing, in the real App, in both search boxes. Search works as it always
// did, nothing is picked by itself, and Google's texts go nowhere but the screen.
import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { trace } from '../fixtures/increment2';
import { mountApp, pass, press, text, unmountApp } from '../navigationHelpers';
import { css } from '../ui/helpers';
import {
  START,
  chosen,
  destination,
  field,
  pickPlace,
  pickStart,
  plan,
  type,
} from './planningHelpers';
import { PICKED, key, picked, refused, suggestApi, suggested, type Call } from './suggestHelpers';

// The key is read when MapView loads, and CI has no .env. It must never depend on a local one.
vi.hoisted(() => {
  vi.stubEnv('VITE_GOOGLE_MAPS_BROWSER_KEY', 'test-key');
});
vi.mock('@vis.gl/react-google-maps', () => ({
  __resetModuleState: () => undefined,
  APIProvider: (props: { children: ReactNode }) => props.children,
  Map: () => null,
  useMap: () => null,
  useMapsLibrary: () => null,
}));

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const EXPIRED = 'That suggestion has expired. Search again.';
const MINUTES = 60_000;

let api: ReturnType<typeof suggestApi>;
beforeEach(() => {
  api = suggestApi();
});
afterEach(unmountApp);

const start = () => field('Search for a starting place');
const options = () => [...document.querySelectorAll<HTMLElement>('[role=option]')];
const list = () => document.querySelector('[role=listbox]');
const alertText = () => document.querySelector('[role=alert]')?.textContent ?? null;
const live = (input: HTMLInputElement) =>
  input.closest('.wf-place-search')?.querySelector('[aria-live=polite]')?.textContent;
const nth = (calls: Call[], n: number): Call => {
  const call = calls.at(n);
  if (!call) throw new Error(`no call ${n}`);
  return call;
};
const suggest = (n = -1) => nth(api.suggests, n);
const picking = (n = -1) => nth(api.picks, n);
const searches = () => api.sent('/places/search');

async function click(index: number): Promise<void> {
  const option = options()[index];
  if (!option) throw new Error(`no option ${index}`);
  act(() => option.click());
  await pass();
}
/** With the Search button. */
async function search(input: HTMLInputElement): Promise<void> {
  act(() => input.form?.querySelector('button')?.click());
  await pass();
}
async function openApp(manual = false): Promise<void> {
  mountApp();
  await pass();
  if (manual) await press('Pick stops yourself');
}
/** Types and waits: the request is out. */
async function ask(input: HTMLInputElement, words: string): Promise<void> {
  type(input, words);
  await pass(300);
}
async function show(input: HTMLInputElement, words = 'mem', count = 5, tag = 'Zyx') {
  await ask(input, words);
  await suggest().answer(suggested(count, tag));
}

describe('asking', () => {
  it('asks for nothing under 3 characters, spaces not counted', async () => {
    await openApp();
    await ask(start(), 'me');
    await ask(start(), ' me  ');
    await pass(5_000);
    expect(api.suggests).toHaveLength(0);
  });

  it('asks once, 300 ms after the last keystroke', async () => {
    await openApp();
    for (const words of ['m', 'me', 'mem', 'memo', 'memor']) {
      type(start(), words);
      await pass(100);
    }
    await pass(199);
    expect(api.suggests).toHaveLength(0);
    await pass(1);
    expect(api.suggests).toHaveLength(1);
    expect(suggest().body.input).toBe('memor');
    await pass(5_000);
    expect(api.suggests).toHaveLength(1);
  });

  it('stops the request in flight at the next keystroke, and drops its late answer', async () => {
    await openApp();
    await ask(start(), 'mem');
    expect(suggest().signal?.aborted).toBe(false);
    type(start(), 'memo');
    expect(suggest(0).signal?.aborted).toBe(true);
    await pass(300);
    await suggest(1).answer(suggested(2, 'New'));
    await suggest(0).answer(suggested(5, 'Old'));
    expect(options()).toHaveLength(2);
    expect(text()).not.toContain('Old Place');
  });

  it('never asks because of a prefill, focus, a pick or a render', async () => {
    api = suggestApi({
      kind: 'fallback',
      reason: 'ai_timeout',
      message: 'Too long.',
      preservedText: 'the big mall',
      trace: trace(),
      suggestedQuery: 'big mall',
    });
    await openApp();
    await pickStart();
    await plan('the big mall');
    expect(destination().value).toBe('big mall');
    act(() => destination().focus());
    await pickPlace('Search for a destination', 'Avalon Mall');
    await press('History');
    await press('Back to planning');
    await pass(5_000);
    expect(api.suggests).toHaveLength(0);
  });

  it('sends the start as near from the destination box, and nothing from the start box', async () => {
    await openApp(true);
    await ask(destination(), 'aval');
    expect(suggest().body).not.toHaveProperty('near');
    await pickStart();
    await ask(destination(), 'avalo');
    expect(suggest().body.near).toEqual({ kind: 'place', ref: START });
    await press('Change');
    await ask(start(), 'mem');
    expect(suggest().body).not.toHaveProperty('near');
  });
});

describe('the list', () => {
  it('shows both texts as plain text and ends with the Google Maps logo', async () => {
    await openApp();
    await show(start());
    expect(options().map((o) => [...o.children].map((c) => c.textContent))).toEqual([
      ['Zyx Place 0', 'Zyx Road 0'],
      ['Zyx Place 1'],
      ['Zyx Place 2', 'Zyx Road 2'],
      ['Zyx Place 3', 'Zyx Road 3'],
      ['Zyx Place 4', 'Zyx Road 4'],
    ]);
    const box = document.querySelector('.wf-suggestions');
    expect(box?.lastElementChild?.querySelector('img')?.getAttribute('src')).toMatch(
      /^\/attribution\/GoogleMaps_Logo_\w+\.svg$/,
    );
    expect(list()?.querySelector('img')).toBeNull();
    expect(css('styles/planning.css')).toMatch(
      /\n\.wf-suggestion \{[^}]*min-height: var\(--wf-target\)/,
    );
  });

  it('is inside the form, directly after the input, with no focus of its own', async () => {
    await openApp();
    await show(start());
    expect(start().closest('label')?.nextElementSibling?.className).toBe('wf-suggestions');
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    act(() => void options()[0]?.dispatchEvent(down));
    expect(down.defaultPrevented).toBe(true);
  });

  it('is brought into view when it opens', async () => {
    const scroll = vi.fn();
    HTMLElement.prototype.scrollIntoView = scroll;
    try {
      await openApp();
      await show(start());
      expect(scroll.mock.contexts).toEqual([start().form]);
      expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ block: 'nearest' }));
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    }
  });

  it('keeps the old list while the next one loads, then replaces it', async () => {
    await openApp();
    await show(start(), 'mem', 5, 'Old');
    await key(start(), 'ArrowDown');
    type(start(), 'memo');
    expect(options()).toHaveLength(5);
    expect(document.querySelector('[aria-selected=true]')).toBeNull();
    expect(start().hasAttribute('aria-activedescendant')).toBe(false);
    await pass(300);
    expect(options()).toHaveLength(5);
    await suggest().answer(suggested(2, 'New'));
    expect(options().map((o) => o.firstChild?.textContent)).toEqual(['New Place 0', 'New Place 1']);
  });

  it('goes under 3 characters', async () => {
    await openApp();
    await show(start());
    type(start(), 'me');
    expect(list()).toBeNull();
  });

  it.each([
    ['an empty answer', (call: Call) => call.answer(suggested(0))],
    ['a 429', (call: Call) => call.answer(refused(429, 'rate_limited'))],
    ['a server error', (call: Call) => call.answer(Response.json({}, { status: 503 }))],
    ['a lost connection', (call: Call) => call.fail()],
  ])('goes after %s, with no message, and Search still works', async (_, end) => {
    await openApp();
    await show(start());
    await ask(start(), 'memo');
    await end(suggest());
    expect(list()).toBeNull();
    expect(start().getAttribute('aria-expanded')).toBe('false');
    expect(live(start())).toBe('');
    expect(alertText()).toBeNull();
    await key(start(), 'Enter');
    expect(searches()).toHaveLength(1);
    expect(document.querySelector('.candidates')?.textContent).toContain('Avalon Mall');
  });

  it('is announced once when it has settled, not at each keystroke', async () => {
    await openApp();
    const said: string[] = [];
    const region = start().closest('.wf-place-search')?.querySelector('[aria-live=polite]');
    if (!region) throw new Error('no live region');
    const watch = new MutationObserver(() => {
      if (region.textContent) said.push(region.textContent);
    });
    watch.observe(region, { childList: true, characterData: true, subtree: true });
    for (const words of ['mem', 'memo', 'memor']) type(start(), words);
    await pass(300);
    expect(said).toEqual([]);
    await suggest().answer(suggested(5));
    await key(start(), 'ArrowDown');
    expect(said).toEqual(['5 suggestions']);
    await show(start(), 'memori', 1);
    await show(start(), 'memoria', 0);
    expect(said).toEqual(['5 suggestions', '1 suggestion']);
    watch.disconnect();
  });
});

describe('the keyboard', () => {
  it('moves the highlight and says so to assistive technology', async () => {
    await openApp();
    expect(start().getAttribute('role')).toBe('combobox');
    expect(start().getAttribute('aria-autocomplete')).toBe('list');
    expect(start().getAttribute('aria-expanded')).toBe('false');
    await show(start(), 'mem', 3);
    expect(start().getAttribute('aria-expanded')).toBe('true');
    expect(start().getAttribute('aria-controls')).toBe(list()?.id);
    const at = () => {
      const id = start().getAttribute('aria-activedescendant');
      const selected = options().filter((o) => o.getAttribute('aria-selected') === 'true');
      expect(selected.map((o) => o.id)).toEqual(id ? [id] : []);
      return options().findIndex((o) => o.id === id);
    };
    expect(at()).toBe(-1);
    const seen: number[] = [];
    for (const name of ['ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp', 'ArrowDown']) {
      await key(start(), name);
      seen.push(at());
    }
    expect(seen).toEqual([0, 1, 0, 2, 0]);
  });

  it('picks the highlighted option with Enter, and does not search', async () => {
    await openApp();
    await show(start());
    await key(start(), 'ArrowDown');
    await key(start(), 'ArrowDown');
    await key(start(), 'Enter');
    expect(picking().body).toEqual({
      suggestionRef: 'sg_Zyx_1',
      sessionToken: suggest().body.sessionToken,
    });
    expect(searches()).toHaveLength(0);
  });

  it('searches with Enter when nothing is highlighted, also after typing on', async () => {
    await openApp();
    await show(start());
    await key(start(), 'ArrowDown');
    type(start(), 'memo');
    await key(start(), 'Enter');
    expect(searches().map(({ body }) => body)).toEqual([{ query: 'memo' }]);
    expect(api.picks).toHaveLength(0);
    expect(list()).toBeNull();
  });

  it('closes with Escape and keeps the text; ArrowDown opens it again', async () => {
    await openApp();
    await show(start());
    await key(start(), 'Escape');
    expect(list()).toBeNull();
    expect(start().value).toBe('mem');
    expect(start().getAttribute('aria-expanded')).toBe('false');
    await key(start(), 'ArrowDown');
    expect(options()).toHaveLength(5);
    expect(options()[0]?.getAttribute('aria-selected')).toBe('true');
  });

  it('closes with Tab or a click elsewhere, picking nothing, and stays closed', async () => {
    await openApp();
    await show(start());
    await key(start(), 'ArrowDown');
    await key(start(), 'Tab');
    expect(list()).toBeNull();
    await show(start(), 'memo');
    type(start(), 'memor');
    act(() => document.querySelector('textarea')?.click());
    expect(list()).toBeNull();
    await pass(5_000);
    expect(api.suggests).toHaveLength(2);
    expect(api.picks).toHaveLength(0);
  });
});

describe('searching', () => {
  it.each([
    ['before the request', 0],
    ['while it loads', 300],
  ])('stops a suggestion %s, and none appears over the results', async (_, wait) => {
    await openApp();
    type(start(), 'mem');
    await pass(wait);
    await search(start());
    await pass(5_000);
    if (wait) {
      expect(suggest().signal?.aborted).toBe(true);
      await suggest().answer(suggested(5));
    }
    expect(api.suggests).toHaveLength(wait ? 1 : 0);
    expect(list()).toBeNull();
    expect(document.querySelector('.candidates')).not.toBeNull();
  });

  it('starts a new typing session', async () => {
    await openApp();
    await show(start());
    await search(start());
    await ask(start(), 'memo');
    expect(suggest(1).body.sessionToken).not.toBe(suggest(0).body.sessionToken);
  });
});

describe('the token', () => {
  it('is one UUID v4 for a typing session, and a new one after a pick', async () => {
    await openApp(true);
    await show(destination(), 'aval');
    await show(destination(), 'avalo');
    await show(destination(), 'av');
    await show(destination(), 'avalon');
    const [first] = api.suggests.map(({ body }) => body.sessionToken);
    expect(first).toMatch(UUID_V4);
    expect(new Set(api.suggests.map(({ body }) => body.sessionToken)).size).toBe(1);
    await click(0);
    expect(picking().body.sessionToken).toBe(first);
    await picking().answer(picked('Avalon Mall'));
    await press('Change destination');
    await ask(destination(), 'avalon m');
    expect(suggest().body.sessionToken).toMatch(UUID_V4);
    expect(suggest().body.sessionToken).not.toBe(first);
  });

  it('is new after a failed pick', async () => {
    await openApp();
    await show(start());
    await click(0);
    await picking().fail();
    await ask(start(), 'memo');
    expect(suggest(1).body.sessionToken).not.toBe(suggest(0).body.sessionToken);
  });
});

describe('picking', () => {
  it('sets the start and folds it, as a picked result does', async () => {
    await openApp();
    await show(start());
    act(() => start().focus());
    await click(0);
    await picking().answer(picked('Memorial University'));
    const folded = document.querySelector('.wf-origin--collapsed');
    expect(folded?.querySelector('[role=status] q')?.textContent).toBe('Memorial University');
    expect(document.activeElement?.textContent).toBe('Change');
  });

  it('sets the destination and asks for the route, as a picked result does', async () => {
    await openApp(true);
    await pickStart();
    await show(destination(), 'aval');
    await click(0);
    await picking().answer(picked('Avalon Mall'));
    expect(chosen('destination')).toBe('Avalon Mall');
    expect(document.querySelector('.wf-destination input')).toBeNull();
    expect(list()).toBeNull();
    const preview = api.bodies.find(({ path }) => path.endsWith('/routes/preview'));
    expect(JSON.parse(preview?.body ?? '')).toEqual({
      origin: { kind: 'place', ref: START },
      stops: [PICKED],
    });
  });

  it('picks nothing by itself', async () => {
    await openApp();
    await show(start(), 'mem', 1);
    await pass(4 * MINUTES);
    expect(api.picks).toHaveLength(0);
    expect(document.querySelector('.wf-origin--collapsed')).toBeNull();
  });

  it('works from the old list, and drops the request that waits', async () => {
    await openApp();
    await show(start(), 'mem', 5, 'Old');
    type(start(), 'memo');
    await click(1);
    await pass(5_000);
    expect(api.suggests).toHaveLength(1);
    expect(picking().body).toEqual({
      suggestionRef: 'sg_Old_1',
      sessionToken: suggest(0).body.sessionToken,
    });
    await picking().answer(picked('Memorial University'));
    expect(document.querySelector('.wf-origin--collapsed')).not.toBeNull();
  });

  it('drops a request that is already out', async () => {
    await openApp(true);
    await show(destination(), 'aval', 5, 'Old');
    await ask(destination(), 'avalo');
    await click(0);
    expect(suggest().signal?.aborted).toBe(true);
    await suggest().answer(suggested(3, 'New'));
    expect(text()).not.toContain('New Place');
    await picking().answer(picked('Avalon Mall'));
    expect(chosen('destination')).toBe('Avalon Mall');
  });

  it('clears the search results on screen', async () => {
    await openApp(true);
    type(destination(), 'aval');
    act(() => destination().form?.requestSubmit());
    await pass();
    expect(document.querySelector('.candidates')).not.toBeNull();
    await show(destination(), 'avalo');
    expect(document.querySelector('.candidates')).not.toBeNull();
    await click(0);
    await picking().answer(picked('Avalon Mall'));
    expect(document.querySelector('.candidates')).toBeNull();
  });

  it('asks once for a double click', async () => {
    await openApp();
    await show(start());
    await click(0);
    await click(0);
    expect(api.picks).toHaveLength(1);
  });

  it.each([
    ['types on', () => Promise.resolve(type(destination(), 'avalon'))],
    [
      'searches',
      async () => {
        act(() => destination().form?.requestSubmit());
        await pass();
      },
    ],
  ])('drops the answer when the user %s', async (_, act_) => {
    await openApp(true);
    await show(destination(), 'aval');
    await click(0);
    await act_();
    expect(picking().signal?.aborted).toBe(true);
    await picking().answer(picked('Late Mall'));
    expect(text()).not.toContain('Late Mall');
  });

  it('drops the answer when the user chooses another place', async () => {
    await openApp(true);
    await show(destination(), 'aval');
    await click(0);
    await click(2);
    await picking(1).answer(picked('Second Mall'));
    await picking(0).answer(picked('First Mall'));
    expect(chosen('destination')).toBe('Second Mall');
    expect(text()).not.toContain('First Mall');
  });
});

describe('failures and expiry', () => {
  /** A start, a stop and a destination, with their route. */
  async function threePicks(): Promise<void> {
    await openApp(true);
    await pickStart();
    await pickPlace('Search for a destination', 'Avalon Mall');
    await press('Add a stop on the way');
    await press('Gas station');
    const stop = [...document.querySelectorAll<HTMLElement>('.candidates button')].at(-1);
    act(() => stop?.click());
    await pass();
    expectPlaces();
  }
  function expectPlaces(): void {
    expect(chosen('stop')).toBe('Iceberg Fuels');
    expect(chosen('destination')).toBe('Avalon Mall');
    expect(text()).not.toContain('Search results expired');
  }

  it('keeps the other picks when a suggestion has expired on the server', async () => {
    await threePicks();
    await press('Change'); // the start: its field is there again
    await show(start(), 'mem');
    await click(0);
    await picking().answer(refused(404, 'ref_not_found'));
    expect(alertText()).toContain(EXPIRED);
    expect(start().value).toBe('mem');
    expect(list()).toBeNull();
    expectPlaces();
  });

  it('keeps the start, and says nothing, when near is unknown to the server', async () => {
    await threePicks();
    await press('Change destination');
    await ask(destination(), 'aval');
    await suggest().answer(refused(404, 'ref_not_found'));
    expect(alertText()).toBeNull();
    expect(list()).toBeNull();
    expect(document.querySelector('.wf-origin--collapsed')?.textContent).toContain('Memorial');
    expect(text()).not.toContain('Search results expired');
  });

  it('shows a failed pick as a failed search, and Retry searches', async () => {
    await openApp();
    await show(start());
    await click(0);
    await picking().answer(refused(503, 'provider_unavailable'));
    expect(alertText()).toMatch(/Retry$/);
    expect(start().value).toBe('mem');
    await press('Retry');
    expect(searches().map(({ body }) => body)).toEqual([{ query: 'mem' }]);
  });

  it('clears the list 5 minutes after it arrived, however much was typed since', async () => {
    await openApp();
    await show(start());
    await pass(5 * MINUTES - 301);
    await ask(start(), 'memo'); // its answer never comes
    expect(options()).toHaveLength(5);
    await pass(1);
    expect(list()).toBeNull();
    await key(start(), 'ArrowDown');
    expect(list()).toBeNull();
    await key(start(), 'Enter');
    expect(api.picks).toHaveLength(0);
    expect(searches()).toHaveLength(1);
  });

  it.each(['Enter', 'click'])('never picks an expired option with %s', async (how) => {
    await openApp();
    await show(start());
    await key(start(), 'ArrowDown');
    // The timer of a sleeping tab is late; the clock is not.
    vi.setSystemTime(Date.now() + 5 * MINUTES);
    if (how === 'click') await click(0);
    else await key(start(), 'Enter');
    expect(api.picks).toHaveLength(0);
    expect(list()).toBeNull();
    expect(searches()).toHaveLength(how === 'Enter' ? 1 : 0);
    await ask(start(), 'memo');
    expect(api.suggests).toHaveLength(2);
  });
});

describe('the layout', () => {
  const sheet = css('styles/planning.css');

  it('keeps the hidden live region inside the search, so the page does not grow', () => {
    expect(sheet).toMatch(/\n\.wf-place-search \{[^}]*position: relative/);
  });

  it('gives a full line to the text of an open start only: folded, "Change" is beside it', () => {
    expect(sheet).toContain('.wf-origin:not(.wf-origin--collapsed) > p,');
    expect(sheet).not.toMatch(/\n\s*\.wf-origin > p\b/);
  });
});

it("never sends, stores or logs Google's texts", async () => {
  const setItem = vi.spyOn(Storage.prototype, 'setItem');
  const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
    vi.spyOn(console, level),
  );
  await openApp();
  await show(start());
  await click(0);
  await picking().answer(picked('Memorial University'));
  await press('Pick stops yourself');
  await show(destination(), 'aval');
  await click(0);
  await picking().answer(picked('Avalon Mall'));
  await press('Describe your trip');
  await plan('Avalon Mall with a gas stop');
  expect(api.sent('/ai/plan-turn')).toHaveLength(1);
  const SUGGESTION = /(?<![\w-])sg_/;
  expect(JSON.stringify({ ref: 'sg_Ab3xpl_rt_-9Zyx' })).toMatch(SUGGESTION);
  expect(JSON.stringify({ ref: 'pl_Ab3xsg_rt_-9Zyx' })).not.toMatch(SUGGESTION);
  for (const { path, body } of api.bodies) {
    expect(path + body).not.toMatch(/Zyx (Place|Road)/);
    if (!path.endsWith('/suggest/pick')) expect(path + body).not.toMatch(SUGGESTION);
  }
  expect(JSON.stringify(setItem.mock.calls)).not.toContain('Zyx');
  expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain('Zyx');
  for (const log of logs) expect(JSON.stringify(log.mock.calls)).not.toContain('Zyx');
  vi.restoreAllMocks();
});
