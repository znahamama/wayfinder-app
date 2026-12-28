// @vitest-environment jsdom
// "Plan trip" pressed too early: it sends nothing, goes to what is missing and says so in one line.
import type { ReactNode } from 'react';
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fuelCafePlan } from '../fixtures/increment2';
import { addStyles, hasButton, mountApp, pass, press, unmountApp } from '../navigationHelpers';
import { composer, field, pickStart, planningApi, type } from './planningHelpers';

vi.mock('@vis.gl/react-google-maps', () => ({
  __resetModuleState: () => undefined,
  APIProvider: (props: { children: ReactNode }) => props.children,
  Map: () => null,
  useMap: () => null,
  useMapsLibrary: () => null,
}));

const REQUEST = 'Avalon Mall with a gas stop';
const NO_REQUEST = 'Say where you want to go.';
const NO_START = 'Add where you are starting from.';

let api: ReturnType<typeof planningApi>;
beforeEach(async () => {
  api = planningApi(fuelCafePlan());
  mountApp();
  addStyles();
  await pass();
});
afterEach(() => {
  unmountApp();
  vi.unstubAllGlobals();
});

const lines = () => [...document.querySelectorAll('.wf-missing')].map((line) => line.textContent);
const turns = () => api.sent('/ai/plan-turn').length;
const start = () => field('Search for a starting place');
/** The field is described by the line, so that a screen reader says it with the focus. */
const described = (target: Element | null) =>
  (target?.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent)
    .join(' ');

it('asks for the request first', async () => {
  await press('Plan trip');
  expect(lines()).toEqual([NO_REQUEST]);
  expect(document.activeElement).toBe(composer());
  expect(described(composer())).toContain(NO_REQUEST);
  expect(turns()).toBe(0);
  type(composer(), REQUEST);
  expect(lines()).toEqual([]);
});

it('asks for the request with a start too, and spaces are no request', async () => {
  await pickStart();
  type(composer(), '   ');
  await press('Plan trip');
  expect(lines()).toEqual([NO_REQUEST]);
  expect(document.activeElement).toBe(composer());
  expect(turns()).toBe(0);
});

it('then asks for the start, and goes on once it is there', async () => {
  type(composer(), REQUEST);
  await press('Plan trip');
  expect(lines()).toEqual([NO_START]);
  expect(document.activeElement).toBe(start());
  expect(described(start())).toContain(NO_START);
  expect(turns()).toBe(0);

  await pickStart();
  expect(lines()).toEqual([]);
  expect(turns()).toBe(0); // a start alone sends nothing
  await press('Plan trip');
  expect(turns()).toBe(1);
  expect(hasButton('Review trip')).toBe(true);
});

it('sends nothing when the form is submitted in another way', async () => {
  const submit = () => act(() => composer()?.closest('form')?.requestSubmit());
  submit();
  type(composer(), REQUEST);
  submit();
  await pass();
  expect(lines()).toEqual([NO_START]);
  expect(turns()).toBe(0);
});
