// The planning screens in the real App: a small fake server, and the steps of a user.
import { act } from 'react';
import { vi } from 'vitest';
import { PlacesSearchResponse, type PlanTurnResponse } from '@wayfinder/shared';
import { pass, press } from '../navigationHelpers';

export const START = `pl_${'s'.repeat(22)}`;
export const MALL = `pl_${'m'.repeat(22)}`;

const candidate = (ref: string, name: string) => ({
  ref,
  name,
  openNow: null,
  accessibility: { wheelchairParking: null, wheelchairEntrance: null },
  fuelTypes: null,
});

/** Records every request. `answer` is what the next planning turn gets; a test replaces it. */
export function planningApi(
  answer: PlanTurnResponse,
  /** The position of the starting place, when the server still has it. */
  startLocation?: { lat: number; lng: number },
) {
  const api = {
    answer: () => Response.json(answer) as Response | Promise<Response>,
    calls: [] as { path: string; body: unknown }[],
    sent: (end: string) => api.calls.filter(({ path }) => path.endsWith(end)),
  };
  const respond = (path: string, body: { query?: string }): Response | Promise<Response> => {
    if (path.endsWith('/places/search')) {
      const start = body.query === 'Memorial University';
      const found = start
        ? {
            ...candidate(START, 'Memorial University'),
            ...(startLocation && { location: startLocation }),
          }
        : candidate(MALL, 'Avalon Mall');
      return Response.json(PlacesSearchResponse.parse({ candidates: [found] }));
    }
    if (path.endsWith('/ai/plan-turn')) return api.answer();
    if (path.endsWith('/confirm')) {
      const tripId = '7d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f';
      return Response.json({ tripId, revision: 1, status: 'confirmed' }, { status: 201 });
    }
    return Response.json({}, { status: 503 });
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init?: RequestInit) => {
      const body = JSON.parse((init?.body as string | undefined) ?? '{}') as { query?: string };
      api.calls.push({ path, body });
      return respond(path, body);
    }),
  );
  return api;
}

export const composer = () => document.querySelector('textarea');
export function field(label: string): HTMLInputElement {
  const box = [...document.querySelectorAll('label')].find((l) => l.textContent.startsWith(label));
  const input = box?.querySelector('input');
  if (!input) throw new Error(`no field ${label}`);
  return input;
}
export const destination = () => field('Search for a destination');
/** The name in the row of the stop or the destination. Null while none is chosen. */
export const chosen = (row: 'stop' | 'destination') =>
  document.querySelector(`.wf-${row} [role=status] q`)?.textContent ?? null;

export function type(target: HTMLInputElement | HTMLTextAreaElement | null, value: string): void {
  if (!target) throw new Error('no field');
  const prototype = Object.getPrototypeOf(target) as object;
  act(() => {
    // The browser's own setter: React replaces the one of the field and would miss the change.
    Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(target, value);
    target.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

export async function pickPlace(label: string, name: string): Promise<void> {
  const input = field(label);
  type(input, name);
  act(() => input.closest('form')?.requestSubmit());
  await pass();
  await press(
    [...document.querySelectorAll('button')].find((b) => b.textContent.startsWith(name))
      ?.textContent ?? name,
  );
}
export const pickStart = () => pickPlace('Search for a starting place', 'Memorial University');

export async function plan(request: string): Promise<void> {
  type(composer(), request);
  await press('Plan trip');
}
