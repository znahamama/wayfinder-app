// A device whose position the test controls, and a label endpoint the test answers.
import { act } from 'react';
import { vi } from 'vitest';
import type { PlanTurnResponse } from '@wayfinder/shared';
import { pass } from '../navigationHelpers';
import { planningApi } from './planningHelpers';

export interface LabelCall {
  body: unknown;
  signal: AbortSignal | null | undefined;
  answer: (response: Response) => Promise<void>;
  fail: () => Promise<void>;
}

/** The planning server, with a label endpoint that waits for the test. `bodies` has every request. */
export function labelApi(answer: PlanTurnResponse) {
  const api = planningApi(answer);
  const planningFetch = globalThis.fetch as unknown as (
    path: string,
    init?: RequestInit,
  ) => Promise<Response>;
  const labels: LabelCall[] = [];
  const bodies: { path: string; body: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((path: string, init?: RequestInit) => {
      bodies.push({ path, body: (init?.body as string | undefined) ?? '' });
      if (!path.endsWith('/location/label')) return planningFetch(path, init);
      // It ignores the signal, so a late answer really arrives and has to be dropped.
      return new Promise<Response>((resolve, reject) => {
        labels.push({
          body: JSON.parse(init?.body as string) as unknown,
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
  return { ...api, labels, bodies };
}

export const labelled = (label: string | null) => Response.json({ label });

/** Every "Use my location" gives the next of these positions, or the denied error. */
export function fakePosition() {
  const device = { lat: 47.5738, accuracy: 12.4, denied: false };
  const geolocation = {
    getCurrentPosition: (ok: PositionCallback, bad: PositionErrorCallback) => {
      if (device.denied) {
        const error = { code: 1, PERMISSION_DENIED: 1, TIMEOUT: 3 };
        act(() => bad(error as GeolocationPositionError));
      } else {
        const coords = { latitude: device.lat, longitude: -52.7353, accuracy: device.accuracy };
        ok({ coords } as GeolocationPosition);
      }
    },
  };
  Object.defineProperty(navigator, 'geolocation', { value: geolocation, configurable: true });
  return device;
}
