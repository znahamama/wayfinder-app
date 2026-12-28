// @vitest-environment jsdom
// Saved preferences in the real App: the page, what a plan shows of them, planning again without
// them, and "Remember this". Nothing is saved without a tap.
import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConstraintSummary, PlanTurnResponse, Preference } from '@wayfinder/shared';
import { PRIVATE, STORED } from '../../src/preferences/copy';
import { fuelCafePlan, noFeasiblePlan } from '../fixtures/increment2';
import {
  fakeDevice,
  hasButton,
  mountApp,
  pass,
  press,
  text,
  unmountApp,
} from '../navigationHelpers';
import { pickStart, plan, planningApi } from '../planning/planningHelpers';

vi.hoisted(() => {
  vi.stubEnv('VITE_ENABLE_GPS_SIM', 'false');
});
vi.mock('@vis.gl/react-google-maps', () => ({
  __resetModuleState: () => undefined,
  APIProvider: (props: { children: ReactNode }) => props.children,
  Map: () => null,
  useMap: () => null,
  useMapsLibrary: () => null,
}));

const REQUEST = 'Avalon Mall with a gas stop';
const DIESEL_LINE: ConstraintSummary = {
  kind: 'fuel_type',
  strength: 'must',
  status: 'satisfied',
  label: 'Fuel: diesel',
  preference: 'fuel_type',
};
const ENTRANCE_LINE: ConstraintSummary = {
  kind: 'accessibility',
  strength: 'prefer',
  status: 'unknown',
  label: 'Wheelchair-accessible entrance',
  note: 'Not reported for: Stop 1.',
  preference: 'accessibility_need',
};
const saved = (patch: Partial<Preference> = {}): Preference =>
  ({
    id: '5d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f',
    updatedAt: '2026-12-25T12:00:00.000Z',
    key: 'fuel_type',
    value: 'diesel',
    strength: 'must',
    ...patch,
  }) as Preference;

/** The planning server of the other tests, and the saved preferences beside it. */
function server(answer: PlanTurnResponse, stored: Preference[] = []) {
  const api = planningApi(answer);
  const planning = globalThis.fetch as unknown as (p: string, i?: RequestInit) => Promise<Response>;
  const store = { rows: stored, calls: [] as string[], refuse: null as Response | null };
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
    if (!path.startsWith('/api/v1/preferences')) return planning(path, init);
    const method = init?.method ?? 'GET';
    const body = init?.body ? (JSON.parse(init.body as string) as Partial<Preference>) : {};
    store.calls.push(`${method} ${JSON.stringify(body)}`);
    if (method !== 'GET' && store.refuse) return Promise.resolve(store.refuse);
    const id = path.split('/')[4];
    const respond = () => {
      if (method === 'GET') return Response.json({ preferences: store.rows });
      if (method === 'DELETE') {
        store.rows = store.rows.filter((row) => row.id !== id);
        return new Response(null, { status: 204 });
      }
      const old = store.rows.find((row) => row.id === id);
      const row = old ? ({ ...old, ...body } as Preference) : saved(body);
      store.rows = [...store.rows.filter(({ key }) => key !== row.key), row];
      return Response.json(row, { status: method === 'POST' ? 201 : 200 });
    };
    return Promise.resolve(respond());
  });
  return { api, store };
}

const card = (title: string): HTMLElement => {
  const found = [...document.querySelectorAll<HTMLElement>('.wf-preference')].find((c) =>
    c.querySelector('h3')?.textContent.startsWith(title),
  );
  if (!found) throw new Error(`no card ${title}`);
  return found;
};
const buttonIn = (within: ParentNode, label: string) =>
  [...within.querySelectorAll('button')].find((b) => b.textContent === label);
async function tap(within: ParentNode, label: string): Promise<void> {
  const button = buttonIn(within, label);
  if (!button) throw new Error(`no button ${label}`);
  act(() => button.click());
  await pass();
}
function choose(within: ParentNode, value: string): void {
  const select = within.querySelector('select');
  if (!select) throw new Error('no select');
  act(() => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}
const check = (within: ParentNode, value: string) =>
  act(() => within.querySelector<HTMLInputElement>(`input[value=${value}]`)?.click());
const block = () => document.querySelector<HTMLElement>('.wf-from-preferences');

beforeEach(() => void fakeDevice());
afterEach(unmountApp);

async function planned(answer: PlanTurnResponse, stored?: Preference[]) {
  const env = server(answer, stored);
  mountApp();
  await pickStart();
  await plan(REQUEST);
  await pass();
  return env;
}

describe('the page', () => {
  const HOME: Preference = {
    id: '8f4f2c61-93f1-4f0c-9a57-4f1f3f4f7a10',
    updatedAt: '2026-12-25T12:00:00.000Z',
    key: 'usual_destination',
    name: 'home',
    place: { name: 'Codfish College', shortAddress: '1 Example Road' },
  };

  it('lists the usual destinations with their word and place, and renames and deletes one', async () => {
    const { store } = server(fuelCafePlan(), [HOME]);
    mountApp();
    await press('Preferences');
    await pass();
    const places = card('Usual destinations');
    expect(places.textContent).toContain('Codfish College, 1 Example Road');
    await tap(places, 'Change');
    expect(buttonIn(places, 'Save change')?.disabled).toBe(true);
    const word = places.querySelector<HTMLInputElement>('input[placeholder=home]');
    if (!word) throw new Error('no field for the word');
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(word, 'flat');
      word.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await tap(places, 'Save change');
    expect(store.calls.at(-1)).toBe('PUT {"key":"usual_destination","name":"flat"}');
    expect(places.querySelector('strong')?.textContent).toBe('flat');
    await tap(places, 'Delete');
    expect(store.calls.at(-1)).toBe('DELETE {}');
    expect(places.querySelector('li')).toBeNull();
    expect(document.activeElement?.textContent).toBe('Usual destinations');
  });

  it('a place cannot be saved before one was picked from the search', async () => {
    server(fuelCafePlan());
    mountApp();
    await press('Preferences');
    await pass();
    const places = card('Usual destinations');
    await tap(places, 'Add a place');
    expect(buttonIn(places, 'Save place')?.disabled).toBe(true);
    await tap(places, 'Cancel');
    expect(buttonIn(places, 'Add a place')).toBeDefined();
  });

  it('offers to avoid tolls as one tap, without "always required", and promises nothing', async () => {
    const { store } = server(fuelCafePlan());
    mountApp();
    await press('Preferences');
    await pass();
    const tolls = card('Avoid tolls');
    expect(tolls.textContent).toContain('It does not promise a route without them');
    expect(tolls.querySelector('select, input')).toBeNull();
    await tap(tolls, 'Save');
    expect(store.calls.at(-1)).toBe(
      `POST ${JSON.stringify({ key: 'avoid_tolls', value: true, strength: 'prefer' })}`,
    );
    expect(tolls.textContent).toContain('Saved: Avoid toll roads');
    expect(buttonIn(tolls, 'Save change')).toBeUndefined();
    await tap(tolls, 'Delete');
    expect(tolls.textContent).toContain('Not saved');
    expect(buttonIn(tolls, 'Save')?.disabled).toBe(false);
  });

  it('stands next to History, says what is stored and for how long, and leads back', async () => {
    server(fuelCafePlan());
    mountApp();
    const links = [...document.querySelectorAll('.wf-panel-header button')].map(
      (b) => b.textContent,
    );
    expect(links.slice(-2)).toEqual(['Preferences', 'History']);
    await press('Preferences');
    expect(document.querySelector('.wf-preferences h2')?.textContent).toBe('Preferences');
    expect(text()).toContain(STORED);
    expect(STORED).toMatch(
      /for a place only its Google ID and your word for it, until you delete it or until your session in this browser ends, 30 days/,
    );
    await press('Back to planning');
    expect(document.querySelector('.wf-preferences')).toBeNull();
  });

  it('says truthfully what the assistant gets, and that it is not what was saved', async () => {
    server(fuelCafePlan());
    mountApp();
    await press('Preferences');
    const shown = text();
    expect(shown).toContain('what you saved is not sent to the AI assistant');
    // What forModel and describeRequest on the server send.
    for (const sent of ['your request', 'names', 'short addresses', 'local time', 'open now']) {
      expect(PRIVATE).toContain(sent);
    }
    expect(shown).toContain(PRIVATE);
    expect(shown).not.toContain('only the words of your request');
  });

  it('says what "always required" means for a stop and for the destination', async () => {
    server(fuelCafePlan());
    mountApp();
    await press('Preferences');
    const need = card('Accessibility need').textContent;
    expect(need).toContain('every stop must report it');
    expect(need).toContain('A destination that does not report it is still used, with a warning');
    expect(text()).not.toContain('Only places that report it are used');
  });

  it('saves only with a tap, as "prefer" unless the user chooses otherwise', async () => {
    const { store } = server(fuelCafePlan());
    mountApp();
    await press('Preferences');
    const fuel = card('Fuel type');
    expect(buttonIn(fuel, 'Save')?.disabled).toBe(true);
    expect(buttonIn(fuel, 'Delete')).toBeUndefined();
    choose(fuel, 'diesel');
    expect(fuel.querySelector<HTMLInputElement>('input[value=prefer]')?.checked).toBe(true);
    expect(store.calls).toEqual(['GET {}']);
    await tap(fuel, 'Save');
    expect(store.rows).toMatchObject([{ key: 'fuel_type', value: 'diesel', strength: 'prefer' }]);
    expect(fuel.textContent).toContain('Saved: Diesel, preferred');
  });

  it('changes and deletes what is saved, and says so', async () => {
    const { store } = server(fuelCafePlan(), [saved()]);
    mountApp();
    await press('Preferences');
    const fuel = card('Fuel type');
    expect(fuel.textContent).toContain('Saved: Diesel, always required');
    expect(buttonIn(fuel, 'Save change')?.disabled).toBe(true);
    check(fuel, 'prefer');
    await tap(fuel, 'Save change');
    expect(store.rows).toMatchObject([{ value: 'diesel', strength: 'prefer' }]);
    await tap(fuel, 'Delete');
    expect(store.rows).toEqual([]);
    expect(fuel.textContent).toContain('Not saved');
    expect(document.activeElement).toBe(fuel.querySelector('h3'));
  });

  it('shows why something was not saved, and keeps what was chosen', async () => {
    const { store } = server(fuelCafePlan());
    mountApp();
    await press('Preferences');
    const need = card('Accessibility need');
    choose(need, 'wheelchair_entrance');
    const message = 'You have already saved one of this kind. Change it under Preferences';
    store.refuse = Response.json(
      { error: { code: 'preference_exists', message } },
      { status: 409 },
    );
    await tap(need, 'Save');
    // First what is wrong, then why.
    expect(need.querySelector('[role=alert]')?.textContent).toBe(`Not saved. ${message}.`);
    expect(need.querySelector('[role=alert] svg')).not.toBeNull();
    expect(need.querySelector('select')?.value).toBe('wheelchair_entrance');
  });
});

describe('a plan', () => {
  const withThem = () => {
    const answer = fuelCafePlan();
    answer.constraintSummary = [...answer.constraintSummary, DIESEL_LINE];
    return answer;
  };

  it('shows what it used, also when every requirement is met and summed up', async () => {
    await planned(withThem());
    expect(document.querySelectorAll('.wf-met-line')).toHaveLength(1);
    expect(text()).toContain('Your 2 requirements are met'); // the request alone
    expect(block()?.closest('.wf-plan-end')).not.toBeNull();
    expect(block()?.textContent).toContain('From your preferences');
    expect(block()?.textContent).toContain('Fuel: diesel (required): Met');
    await press('Review trip');
    // In plain words there, with a check, and still under its own heading.
    expect(block()?.textContent).toBe('From your preferencesFuel: diesel, required');
    expect(block()?.querySelector('.wf-status-line--ok')).not.toBeNull();
    expect(hasButton('Plan again without it')).toBe(false);
  });

  it('says what a preferred one costs, also when it was asked for in the request', async () => {
    const note = '2 min longer than the fastest alternative, because you prefer diesel.';
    const line = { ...DIESEL_LINE, strength: 'prefer' as const, note };
    const inRequest: ConstraintSummary = { ...line };
    delete inRequest.preference;
    for (const shown of [line, inRequest]) {
      const answer = fuelCafePlan();
      answer.constraintSummary = [...answer.constraintSummary, shown];
      await planned(answer);
      expect(text()).toContain(`Fuel: diesel (preferred): Met ${note}`);
      unmountApp();
    }
  });

  it('is made again without them with one tap: the same request, and nothing is deleted', async () => {
    const answer = withThem();
    answer.constraintSummary.push(ENTRANCE_LINE);
    const { api, store } = await planned(answer, [saved()]);
    const [first] = api.sent('/ai/plan-turn');
    await press('Plan again without them');
    const turns = api.sent('/ai/plan-turn');
    expect(turns).toHaveLength(2);
    expect(turns[1]?.body).toEqual({
      ...(first?.body as object),
      withoutPreferences: ['fuel_type', 'accessibility_need'],
    });
    expect(store.rows).toHaveLength(1);
  });

  it('shows nothing of the kind when none was used', async () => {
    await planned(fuelCafePlan());
    expect(block()).toBeNull();
    expect(text()).not.toContain('From your preferences');
  });

  it('that a required one made impossible is offered without that one alone', async () => {
    const answer = {
      ...noFeasiblePlan(),
      options: [],
      message: 'The reason is your saved preference "Fuel: diesel" (always required).',
      blockedBy: ['fuel_type' as const],
      constraintSummary: [{ ...DIESEL_LINE, status: 'not_satisfied' as const }, ENTRANCE_LINE],
    };
    const { api } = await planned(answer);
    // Said in view, beside the preference. The server's sentence is in "How we chose".
    expect(block()?.textContent).toContain('Fuel: diesel, required. This is the reason.');
    expect(block()?.textContent.split('This is the reason.')).toHaveLength(2);
    expect(document.querySelector('.wf-how')?.textContent).toContain(answer.message);
    // Other words would not help, so there is one main button.
    expect(text()).not.toContain('Change your request');
    expect(block()?.querySelector('button')?.className).toContain('primary');
    await press('Plan again without "Fuel: diesel"');
    expect(api.sent('/ai/plan-turn')[1]?.body).toMatchObject({
      text: REQUEST,
      withoutPreferences: ['fuel_type'],
    });
  });
});

it('does not call a preference the reason when it only left places out', async () => {
  await planned({
    ...noFeasiblePlan(),
    options: [],
    message:
      'None fits. Because of your saved preference "Fuel: diesel" (always required), 2 more places were not considered.',
    blockedBy: ['fuel_type'],
    constraintSummary: [{ ...DIESEL_LINE, status: 'not_applied' }],
  });
  const own = document.querySelector('.wf-from-preferences')?.textContent;
  expect(own).toContain('Fuel: diesel, required. Some places were left out because of it.');
  expect(own).not.toContain('This is the reason.');
  expect(text()).toContain('Change your request');
});

describe('"Remember this"', () => {
  const offering = () => ({
    ...fuelCafePlan(),
    canRemember: [
      { key: 'fuel_type' as const, value: 'diesel' as const, strength: 'prefer' as const },
    ],
  });

  it('saves only after the tap, and says where to change it', async () => {
    const { store } = await planned(offering());
    expect(text()).toContain('Use “Diesel” for later trips too?');
    expect(store.calls).toEqual([]);
    await press('Remember this');
    expect(store.rows).toMatchObject([{ key: 'fuel_type', value: 'diesel', strength: 'prefer' }]);
    expect(text()).toContain(
      'Saved for later trips: Diesel, preferred. Change or delete it under Preferences.',
    );
    expect(hasButton('Remember this')).toBe(false);
  });

  it('is not there without an offer of the server', async () => {
    await planned(fuelCafePlan());
    expect(hasButton('Remember this')).toBe(false);
  });
});
