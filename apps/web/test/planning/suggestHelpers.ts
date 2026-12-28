// The planning server with suggestion endpoints that wait for the test, and a manual route.
import { act } from 'react';
import { vi } from 'vitest';
import type { PlanTurnResponse } from '@wayfinder/shared';
import { fuelCafePlan } from '../fixtures/increment2';
import { pass } from '../navigationHelpers';
import { planningApi } from './planningHelpers';

export interface Call {
  body: { input?: string; sessionToken: string; suggestionRef?: string; near?: unknown };
  signal: AbortSignal | null | undefined;
  answer: (response: Response) => Promise<void>;
  fail: () => Promise<void>;
}

const facts = {
  openNow: null,
  accessibility: { wheelchairParking: null, wheelchairEntrance: null },
  fuelTypes: null,
};
export const PICKED = `pl_${'p'.repeat(22)}`;
export const picked = (name: string) => Response.json({ ref: PICKED, name, ...facts });
export const refused = (status: number, code: string) =>
  Response.json({ error: { code, message: 'Refused' } }, { status });

/** The texts of Google in these tests: "Zyx" is in nothing the user types. */
export const suggested = (count: number, tag = 'Zyx') =>
  Response.json({
    suggestions: Array.from({ length: count }, (_, i) => ({
      suggestionRef: `sg_${tag}_${i}`,
      mainText: `${tag} Place ${i}`,
      secondaryText: i === 1 ? null : `${tag} Road ${i}`,
    })),
  });

export function suggestApi(answer: PlanTurnResponse = fuelCafePlan()) {
  const api = planningApi(answer);
  const planningFetch = globalThis.fetch as unknown as (
    path: string,
    init?: RequestInit,
  ) => Promise<Response>;
  const suggests: Call[] = [];
  const picks: Call[] = [];
  const bodies: { path: string; body: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((path: string, init?: RequestInit) => {
      const body = (init?.body as string | undefined) ?? '';
      bodies.push({ path, body });
      const calls = path.endsWith('/places/suggest')
        ? suggests
        : path.endsWith('/places/suggest/pick')
          ? picks
          : null;
      if (path.endsWith('/routes/preview')) {
        return Promise.resolve(Response.json(fuelCafePlan().route));
      }
      if (path.endsWith('/proposals')) {
        const proposalId = '7d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f';
        return Promise.resolve(
          Response.json({
            proposalId,
            planDigest: 'a'.repeat(64),
            expiresAt: '2027-01-01T00:00:00.000Z',
          }),
        );
      }
      if (path.endsWith('/places/search') && body.includes('category')) {
        const stop = { ref: `pl_${'g'.repeat(22)}`, name: 'Iceberg Fuels', ...facts };
        return Promise.resolve(Response.json({ candidates: [stop] }));
      }
      if (!calls) return planningFetch(path, init);
      // It ignores the signal, so a late answer really arrives and has to be dropped.
      return new Promise<Response>((resolve, reject) => {
        calls.push({
          body: JSON.parse(body) as Call['body'],
          signal: init?.signal,
          answer: async (response) => {
            resolve(response);
            await pass();
          },
          fail: async () => {
            reject(new TypeError('Failed to fetch'));
            await pass();
          },
        });
      });
    }),
  );
  return { ...api, suggests, picks, bodies };
}

/** Presses a key. As in a browser, Enter submits the form unless the page handled it. */
export async function key(input: HTMLInputElement, name: string): Promise<void> {
  const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true });
  let untouched = true;
  act(() => {
    untouched = input.dispatchEvent(event);
  });
  if (name === 'Enter' && untouched) act(() => input.form?.requestSubmit());
  await pass();
}
