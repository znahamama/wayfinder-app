import { describe, expect, it } from 'vitest';
import type { PlanStop } from '@wayfinder/shared';
import {
  ACCESSIBILITY,
  accessStatuses,
  CALCULATED_NOT_GUESSED,
  DEADLINE_STATUS,
  DRIVING_ONLY,
  PHOTO_BY,
  PLAN_AGAIN,
  PLAN_EXPIRED,
  REAL_PLACES,
  RERANKED,
  ROUTE_SOURCE,
  STOP_HOURS,
  VIEW_PHOTO,
  resultsFromGoogle,
  openQuestion,
  type StopStatus,
  visitLength,
} from '../../src/lib/copy';

describe('honesty copy', () => {
  it('words every route source exactly', () => {
    expect(ROUTE_SOURCE).toEqual({
      google_routes_traffic_aware: "Checked with Google's traffic-aware routing",
      google_routes_without_live_traffic: 'Google routing, without live traffic',
      google_routes_estimate: 'Estimated by Google routing',
    });
  });

  it('words hours, accessibility and visit length exactly', () => {
    expect(STOP_HOURS).toEqual({
      open_for_visit: 'Open for your whole visit',
      not_verified: 'Hours not known',
    });
    expect(ACCESSIBILITY).toEqual({
      wheelchair_parking: {
        yes: 'Accessible parking',
        no: 'No accessible parking',
        unknown: 'Accessible parking unknown',
      },
      wheelchair_entrance: {
        yes: 'Accessible entrance',
        no: 'No accessible entrance',
        unknown: 'Accessible entrance unknown',
      },
    });
    expect(visitLength(10, 'user')).toBe('10 min stop (you asked)');
    expect(visitLength(7, 'estimate')).toBe('7 min stop (app estimate)');
    expect(visitLength(7, undefined)).toBe('7 min stop (app estimate)');
  });

  it('keeps the deadline wording', () => {
    expect(DEADLINE_STATUS).toEqual({
      on_time: 'On time',
      at_risk: 'At risk',
      late: 'Late',
      deadline_passed: 'Deadline passed',
      unresolvable_time: 'Not checked',
    });
  });

  it('has the fixed sentences', () => {
    expect([
      DRIVING_ONLY,
      PHOTO_BY,
      VIEW_PHOTO,
      REAL_PLACES,
      resultsFromGoogle(3),
      RERANKED,
      CALCULATED_NOT_GUESSED,
      PLAN_EXPIRED,
      PLAN_AGAIN,
    ]).toEqual([
      'driving only',
      'Photo:',
      'View photo on Google Maps',
      'Only real places from Google',
      '3 results from Google',
      'Reranked instantly, no AI call',
      'Timing and ranking are calculated, not guessed by AI.',
      'This plan changed or expired',
      'Plan again',
    ]);
  });
});

describe('stop status lines', () => {
  const stop = (patch: Partial<PlanStop>): PlanStop => ({
    ref: 'a',
    name: 'A',
    category: 'coffee',
    arrivalIso: '2026-12-19T19:00:00.000Z',
    hours: 'open_for_visit',
    ...patch,
  });
  const entrance = (status: 'yes' | 'no' | 'unknown') => [
    { need: 'wheelchair_entrance' as const, status },
  ];

  it('lists every need with its mark, and nothing about the hours', () => {
    const statuses = accessStatuses(
      stop({ hours: 'not_verified', accessibility: entrance('yes') }),
    );
    expect(statuses).toEqual([{ text: 'Accessible entrance', tone: 'ok' }]);
    expect(accessStatuses(stop({}))).toEqual([]);
  });

  it('puts what is missing before what is unknown, and leaves out what is there', () => {
    const [yes, no, unknown] = (['yes', 'no', 'unknown'] as const).map((status) =>
      accessStatuses(stop({ accessibility: entrance(status) })),
    ) as [StopStatus[], StopStatus[], StopStatus[]];
    expect(openQuestion([...yes, ...unknown, ...no])?.text).toBe('No accessible entrance');
    expect(openQuestion([...yes, ...unknown])?.text).toBe('Accessible entrance unknown');
    expect(openQuestion(yes)).toBeUndefined();
  });
});
