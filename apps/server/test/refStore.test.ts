import { describe, expect, it } from 'vitest';
import { FAKE_PLACES } from '../src/maps/fake.js';
import type { Place } from '../src/maps/types.js';
import { RefStore } from '../src/refs/refStore.js';
import { fakeClock } from './helpers.js';

const place = FAKE_PLACES[0] as Place;
const route = {
  distanceMeters: 1,
  durationSeconds: 1,
  legs: [{ distanceMeters: 1, durationSeconds: 1 }],
  encodedPolyline: 'x',
  source: 'google_routes_traffic_aware',
} as const;
const NOT_FOUND = expect.objectContaining({ status: 404, code: 'ref_not_found' }) as Error;

describe('RefStore', () => {
  it('issues opaque 128-bit refs and resolves them for the issuing session', () => {
    const refs = new RefStore();
    const ref = refs.issuePlace(place, 'a');
    expect(ref).toMatch(/^pl_[A-Za-z0-9_-]{22}$/);
    expect(refs.issueRoute({ ...route, legs: [...route.legs] }, 'a')).toMatch(
      /^rt_[A-Za-z0-9_-]{22}$/,
    );
    expect(refs.resolvePlace(ref, 'a')).toEqual(place);
  });

  it('gives the same error for foreign, unknown and wrong-kind refs', () => {
    const refs = new RefStore();
    const ref = refs.issuePlace(place, 'a');
    const errorOf = (fn: () => unknown): unknown => {
      try {
        fn();
      } catch (err) {
        return err;
      }
      throw new Error('expected a failure');
    };
    const foreign = errorOf(() => refs.resolvePlace(ref, 'b'));
    expect(foreign).toEqual(NOT_FOUND);
    expect(errorOf(() => refs.resolvePlace('pl_unknown', 'a'))).toEqual(foreign);
    expect(errorOf(() => refs.resolveRoute(ref, 'a'))).toEqual(foreign);
  });

  it('expires after 30 minutes and sweeps expired entries', () => {
    const clock = fakeClock();
    const refs = new RefStore({ clock });
    const ref = refs.issuePlace(place, 'a');
    clock.advance(30 * 60_000 - 1);
    expect(refs.resolvePlace(ref, 'a')).toEqual(place);
    clock.advance(1);
    expect(() => refs.resolvePlace(ref, 'a')).toThrow(NOT_FOUND);
    expect(refs.size).toBe(1);
    refs.sweep();
    expect(refs.size).toBe(0);
  });

  it('evicts the oldest entry of a session at its cap, leaving other sessions alone', () => {
    const refs = new RefStore({ maxPerSession: 2 });
    const other = refs.issuePlace(place, 'b');
    const [first, second, third] = [1, 2, 3].map(() => refs.issuePlace(place, 'a'));
    expect(() => refs.resolvePlace(first ?? '', 'a')).toThrow(NOT_FOUND);
    expect(refs.resolvePlace(second ?? '', 'a')).toEqual(place);
    expect(refs.resolvePlace(third ?? '', 'a')).toEqual(place);
    expect(refs.resolvePlace(other, 'b')).toEqual(place);
  });

  it('evicts the oldest entry across all sessions at the global cap', () => {
    const refs = new RefStore({ maxTotal: 3 });
    const oldest = refs.issuePlace(place, 'a');
    const second = refs.issuePlace(place, 'b');
    refs.issuePlace(place, 'c');
    const newest = refs.issueRoute({ ...route, legs: [...route.legs] }, 'd');
    expect(refs.size).toBe(3);
    expect(() => refs.resolvePlace(oldest, 'a')).toThrow(NOT_FOUND);
    expect(refs.resolvePlace(second, 'b')).toEqual(place);
    expect(refs.resolveRoute(newest, 'd')).toEqual(route);
  });
});
