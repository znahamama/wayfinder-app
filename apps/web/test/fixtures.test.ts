// The increment 2 fixtures are what the server may send: each parses with its shared schema.
import { describe, expect, it } from 'vitest';
import {
  NavigationView,
  PhotoCredit,
  PhotoCreditWithImage,
  PlanTurnResponse,
  photoEligible,
  type PlanVariant,
} from '@wayfinder/shared';
import * as fixtures from './fixtures/increment2';

const plans = {
  fuelCafePlan: fixtures.fuelCafePlan(),
  uncertainPlan: fixtures.uncertainPlan(),
  winnerWithAlternatives: fixtures.winnerWithAlternatives(),
  noFeasiblePlan: fixtures.noFeasiblePlan(),
  mallClarification: fixtures.mallClarification(),
  mappedPlan: fixtures.mappedPlan(),
  mappedAlternatives: fixtures.mappedAlternatives(),
  locatedClarification: fixtures.locatedClarification(),
  photosOffPlan: fixtures.photosOffPlan(),
  photosOffClarification: fixtures.photosOffClarification(),
};

const variantsOf = (answer: PlanTurnResponse): PlanVariant[] =>
  answer.kind === 'plan'
    ? [answer, ...answer.alternatives]
    : answer.kind === 'no_feasible_plan'
      ? answer.options
      : [];

describe('increment 2 fixtures', () => {
  it.each(Object.entries(plans))('%s parses as a planning answer', (_, answer) => {
    expect(PlanTurnResponse.parse(answer)).toEqual(answer);
  });

  it('have times that add up from the departure, the legs and the visits', () => {
    for (const answer of Object.values(plans)) {
      for (const plan of variantsOf(answer)) {
        let ms = Date.parse(plan.timing.departIso);
        plan.stops.slice(0, -1).forEach((stop, i) => {
          ms += (plan.route.legs[i]?.durationSeconds ?? NaN) * 1000;
          expect(stop.arrivalIso).toBe(new Date(ms).toISOString());
          ms += (stop.stopMinutes ?? NaN) * 60_000;
          expect(stop.leaveIso).toBe(new Date(ms).toISOString());
        });
        expect(plan.stops.at(-1)?.arrivalIso).toBe(plan.timing.arrivalIso);
      }
    }
  });

  it('mark photos only where the shared rule allows, and nowhere when switched off', () => {
    for (const answer of Object.values(plans)) {
      for (const stop of variantsOf(answer).flatMap((plan) => plan.stops)) {
        if (stop.hasPhoto !== undefined) expect(photoEligible(stop.category)).toBe(true);
      }
    }
    expect(JSON.stringify([plans.photosOffPlan, plans.photosOffClarification])).not.toMatch(
      /hasPhoto/,
    );
  });

  it('have an alternative with another stop, by its ref', () => {
    const { stops, alternatives } = plans.winnerWithAlternatives;
    const refs = (list: { ref: string }[]) => list.map(({ ref }) => ref).join();
    expect(alternatives.map((plan) => refs(plan.stops) === refs(stops))).toEqual([true, false]);
  });

  it('parse as credits: with an image from one photo, or the credit alone', () => {
    for (const credit of [
      fixtures.cafeLargeCredit(),
      fixtures.mallLargeCredit(),
      fixtures.candidateThumbCredit(),
    ]) {
      expect(PhotoCreditWithImage.strict().parse(credit)).toEqual(credit);
    }
    expect(fixtures.mallLargeCredit().authors).toHaveLength(2);
    const alone = fixtures.mallCreditOnly();
    expect(PhotoCredit.strict().parse(alone)).toEqual(alone);
    expect(alone).not.toHaveProperty('imageUri');
  });

  it('refuse an image from another host', () => {
    const elsewhere = { ...fixtures.cafeLargeCredit(), imageUri: 'https://images.example.com/x' };
    expect(PhotoCreditWithImage.safeParse(elsewhere).success).toBe(false);
  });

  it.each([
    ['tripViewArrived', fixtures.tripViewArrived()],
    ['tripViewDone', fixtures.tripViewDone()],
  ])('%s parses as a trip view', (_, view) => {
    expect(NavigationView.parse(view)).toEqual(view);
  });
});
