// @vitest-environment jsdom
// [UX-07] After an answer without a plan: nothing is guessed, nothing typed or picked is lost, the
// explanation has the focus, and there is a way on. With the real App and the real style sheets.
import type { ReactNode } from 'react';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PlanTurnResponse } from '@wayfinder/shared';
import { fuelCafePlan, trace } from '../fixtures/increment2';
import {
  addStyles,
  hasButton,
  mountApp,
  pass,
  press,
  text,
  unmountApp,
} from '../navigationHelpers';
import {
  chosen,
  composer,
  destination,
  MALL,
  pickPlace,
  pickStart,
  plan,
  planningApi,
  START,
  type,
} from './planningHelpers';

vi.mock('@vis.gl/react-google-maps', () => ({
  __resetModuleState: () => undefined,
  APIProvider: (props: { children: ReactNode }) => props.children,
  Map: () => null,
  useMap: () => null,
  useMapsLibrary: () => null,
}));
afterEach(unmountApp);

const REQUEST = 'Take me to the big mall and stop for coffee';
const TIMEOUT = 'Planning took too long. Your request is still here.';
const SERVER = 'The assistant took too long. You can still search for your destination below.';
const REFUSED = 'I could not confirm a place. Check the name, or use Pick stops yourself.';

let turn = 0;
/** Every answer has its own trace, as from the server. */
const newTrace = () => {
  turn += 1;
  return { ...trace(), traceId: `0b8f6a52-5d0c-4c53-9f0e-${String(turn).padStart(12, '0')}` };
};
const fallback = (extra: object = {}): PlanTurnResponse => ({
  kind: 'fallback',
  reason: 'ai_timeout',
  message: SERVER,
  preservedText: REQUEST,
  trace: newTrace(),
  ...extra,
});
const cannotPlan = (extra: object = {}): PlanTurnResponse => ({
  kind: 'cannot_plan',
  reason: 'no_verified_place',
  message: REFUSED,
  trace: newTrace(),
  ...extra,
});
const BOTH = [
  ['fallback', fallback],
  ['cannot_plan', cannotPlan],
] as const;

const panel = () => document.querySelector<HTMLElement>('.wf-answer-panel');
/** Neither it nor any element around it computes to display none. */
function shown(element: Element | null): boolean {
  for (let el = element; el; el = el.parentElement) {
    if (getComputedStyle(el).display === 'none') return false;
  }
  return element !== null;
}

async function open(answer: PlanTurnResponse) {
  const api = planningApi(answer);
  mountApp();
  addStyles();
  await pickStart();
  return api;
}
async function asked(answer: PlanTurnResponse, request = REQUEST) {
  const api = await open(answer);
  await plan(request);
  return api;
}

describe.each(BOTH)('after %s', (_kind, answer) => {
  it('leaves Destination blank, or gives it the grounded suggestion', async () => {
    const api = await asked(answer());
    expect(destination().value).toBe('');
    expect(composer()?.value).toBe(REQUEST);
    api.answer = () => Response.json(answer({ suggestedQuery: 'big mall' }));
    await press('Describe your trip');
    await press('Plan trip');
    expect(destination().value).toBe('big mall');
    // The next answer has no suggestion: the old one does not stay as if it belonged to it.
    api.answer = () => Response.json(answer());
    await press('Describe your trip');
    await press('Plan trip');
    expect(destination().value).toBe('');
  });

  it('keeps what was typed into Destination by hand', async () => {
    await open(answer());
    type(destination(), 'Signal Hill');
    await plan(REQUEST);
    expect(panel()).not.toBeNull();
    expect(destination().value).toBe('Signal Hill');
  });

  it('keeps a destination that was picked', async () => {
    const api = await open(answer({ suggestedQuery: 'big mall' }));
    await pickPlace('Search for a destination', 'Avalon Mall');
    await plan(REQUEST);
    expect(chosen('destination')).toBe('Avalon Mall');
    await press('Describe your trip');
    await press('Plan trip');
    expect(api.sent('/plan-turn')[1]?.body).toMatchObject({ destinationRef: MALL });
  });

  it('moves focus to the message, which no live region repeats', async () => {
    await asked(answer());
    expect(document.activeElement).toBe(panel());
    expect(shown(panel())).toBe(true);
    const name = document.getElementById(panel()?.getAttribute('aria-labelledby') ?? '');
    expect(name?.textContent).toBe(answer().kind === 'fallback' ? TIMEOUT : REFUSED);
    expect(panel()?.closest('[role=status], [role=alert], [aria-live]')).toBeNull();
    expect(panel()?.querySelector('[role=status], [role=alert], [aria-live]')).toBeNull();
    expect(document.getElementById('wf-announce')?.textContent).toBe('');
  });

  it('takes no focus while History is open, nor when it is closed again', async () => {
    const api = await open(answer());
    let arrive = (_: Response) => undefined as void;
    api.answer = () => new Promise((done) => (arrive = done));
    await plan(REQUEST);
    await press('History');
    // Hidden elements refuse focus anyway, so the call itself is what is checked.
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    act(() => arrive(Response.json(answer())));
    await pass();
    expect(panel()).not.toBeNull();
    await press('Back to planning');
    expect(shown(panel())).toBe(true);
    expect(focus.mock.contexts).not.toContain(panel());
    expect(document.activeElement).not.toBe(panel());
    focus.mockRestore();
  });
});

describe('a fallback', () => {
  it('has its own words for a timeout only, and quotes the request above the manual form', async () => {
    const api = await asked(fallback());
    expect(panel()?.textContent).toContain(TIMEOUT);
    expect(text()).not.toContain(SERVER);
    expect(shown(destination())).toBe(true);
    expect(shown(composer())).toBe(false);
    expect(panel()?.querySelector('.wf-answer-quote')?.textContent).toBe(REQUEST);
    expect(
      (panel()?.compareDocumentPosition(destination()) ?? 0) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const message = 'The assistant is unavailable right now. You can still search below.';
    api.answer = () => Response.json(fallback({ reason: 'ai_unavailable', message }));
    await press('Try AI again');
    expect(panel()?.querySelector('p')?.textContent).toBe(message);
  });

  it('sends the same request with "Try AI again", and shows progress and then the plan', async () => {
    const api = await asked(fallback());
    let finish = (_: Response) => undefined as void;
    api.answer = () => new Promise((done) => (finish = done));
    await press('Try AI again');
    expect(text()).toContain('Planning your trip');
    expect(panel()).toBeNull();
    const [first, second] = api.sent('/plan-turn');
    expect(second?.body).toEqual(first?.body);
    expect(second?.body).toEqual({ text: REQUEST, origin: { kind: 'place', ref: START } });
    act(() => finish(Response.json(fuelCafePlan())));
    await pass();
    expect(shown(document.querySelector('.wf-plans'))).toBe(true);
  });

  it('still shows when the request was typed with a space and a newline at the end', async () => {
    await asked(fallback(), `${REQUEST} \n`);
    expect(shown(panel())).toBe(true);
    expect(hasButton('Try AI again')).toBe(true);
    expect(document.activeElement).toBe(panel());
  });

  it('goes once the request is edited, and does not repeat the request in "Describe"', async () => {
    await asked(fallback());
    await press('Describe your trip');
    expect(shown(composer())).toBe(true);
    expect(panel()?.querySelector('.wf-answer-quote')).toBeNull();
    type(composer(), 'Signal Hill');
    expect(panel()).toBeNull();
  });
});

describe('a request that cannot be planned', () => {
  it('stays in "Describe" with one button, which opens the manual panels', async () => {
    await asked(cannotPlan());
    expect(shown(composer())).toBe(true);
    expect(shown(destination())).toBe(false);
    const buttons = [...(panel()?.querySelectorAll('button') ?? [])];
    expect(buttons.map((b) => b.textContent)).toEqual(['Pick stops yourself']);
    expect(panel()?.querySelector('.wf-answer-quote')).toBeNull();

    act(() => buttons[0]?.click());
    expect(shown(destination())).toBe(true);
    expect(composer()?.value).toBe(REQUEST);
    expect(text()).toContain('Starting from');
    expect(document.activeElement?.tagName).toBe('H2');
    expect(document.activeElement?.textContent).toBe('Destination');
    expect(panel()?.textContent).toBe(REFUSED);
  });

  it('sends the request as edited with "Plan trip"', async () => {
    const api = await asked(cannotPlan());
    type(composer(), 'Signal Hill');
    expect(panel()).not.toBeNull();
    await press('Plan trip');
    expect(api.sent('/plan-turn')[1]?.body).toMatchObject({ text: 'Signal Hill' });
  });
});
