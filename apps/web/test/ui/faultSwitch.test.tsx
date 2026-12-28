// @vitest-environment jsdom
// Development only: "maps fail once" and what the bar says after the turn it was used up in.
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlanTurnResponse } from '@wayfinder/shared';
import FaultSwitch, { whatHappened, type PlanningTurn } from '../../src/FaultSwitch';
import { createRoot, type Root } from 'react-dom/client';

type Call = PlanTurnResponse['trace']['toolCalls'][number];
const ok = (name: string): Call => ({ name, ok: true, latencyMs: 5 });
const down = (name: string): Call => ({
  ...ok(name),
  ok: false,
  errorCode: 'provider_unavailable',
});
/** Only what the bar reads. */
const answer = (kind: PlanTurnResponse['kind'], ...toolCalls: Call[]) =>
  ({ kind, trace: { toolCalls } }) as unknown as PlanTurnResponse;

const RECOVERED = 'Google failed once. The assistant tried again and recovered.';
const NOT = 'Google failed once. The assistant did not recover.';

describe('what happened, from the trace', () => {
  it.each([
    ['plan', [ok('record_intent'), down('search_places'), ok('search_places')], RECOVERED],
    ['clarification', [down('search_places'), ok('search_places')], RECOVERED],
    ['plan', [ok('search_places'), down('solve_constraints'), ok('solve_constraints')], RECOVERED],
    ['cannot_plan', [ok('record_intent'), down('search_places'), ok('cannot_plan')], NOT],
    ['cannot_plan', [down('search_places'), down('search_places')], NOT],
    ['fallback', [down('search_places'), ok('search_places')], NOT],
    ['fallback', [], NOT],
  ] as const)('%s after %j', (kind, calls, said) => {
    expect(whatHappened(answer(kind, ...calls))).toBe(said);
  });
  it('a turn without an answer did not recover', () => {
    expect(whatHappened(null)).toBe(NOT);
  });
});

describe('the bar', () => {
  let root: Root;
  let onServer: string | null;
  const show = async (turn: PlanningTurn) => {
    act(() => root.render(<FaultSwitch turn={turn} />));
    await act(async () => Promise.resolve());
    await act(async () => Promise.resolve());
  };
  const said = () => document.querySelector('[data-testid=fault-outcome]')?.textContent?.trim();
  const badge = () => document.querySelector('.badge')?.textContent;
  const choose = async (value: string) => {
    const menu = document.querySelector('select');
    if (!menu) throw new Error('no menu');
    menu.value = value;
    act(() => void menu.dispatchEvent(new Event('change', { bubbles: true })));
    await act(async () => Promise.resolve());
    await act(async () => Promise.resolve());
  };

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    onServer = null;
    vi.stubGlobal('fetch', (_: string, init?: RequestInit) => {
      if (init?.body) onServer = (JSON.parse(init.body as string) as { fault: string }).fault;
      return Promise.resolve(Response.json({ fault: onServer }));
    });
    const container = document.createElement('div');
    document.body.replaceChildren(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });
  const idle = { running: false, answer: null };

  it('has "maps fail once" in the menu, and tells the outcome once the fault is used up', async () => {
    await show(idle);
    const names = [...document.querySelectorAll('option')].map((o) => o.textContent.trim());
    expect(names).toContain('maps fail once');
    await choose('maps_fail_once');
    expect(badge()).toBe('Simulated fault: maps fail once');
    await show({ running: true, answer: null });
    onServer = null; // it turned itself off
    const plan = answer('plan', down('search_places'), ok('search_places'));
    await show({ running: false, answer: plan });
    expect(badge()).toBeUndefined();
    expect(document.querySelector('select')?.value).toBe('');
    expect(said()).toBe(RECOVERED);
    await show({ running: true, answer: null }); // the next turn
    expect(said()).toBeUndefined();
    await show({ running: false, answer: plan });
    expect(said()).toBeUndefined();
  });

  it('says nothing while the fault is still on, or after a turn with another fault', async () => {
    await show(idle);
    await choose('maps_fail_once');
    await show({ running: true, answer: null });
    await show({ running: false, answer: answer('cannot_plan', ok('cannot_plan')) });
    expect(badge()).toBe('Simulated fault: maps fail once');
    expect(said()).toBeUndefined();
    await choose('places_down');
    await show({ running: true, answer: null });
    await show({ running: false, answer: answer('cannot_plan', down('search_places')) });
    expect(said()).toBeUndefined();
  });
});
