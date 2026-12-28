// What a plan is called, everywhere: its stops by name, "Irving Oil + Costa". Two plans can have the
// same names. The street of the first stop that differs tells them apart, or else the way to it, or
// else their place in the list. Names and streets are Google's, so they are always text.
import type { PlanVariant } from '@wayfinder/shared';
import { WITHOUT_STOP } from './copy';
import { formatDistance } from './format';
import { streetOf } from './street';

type Named = {
  stops: readonly Pick<PlanVariant['stops'][number], 'ref' | 'name' | 'shortAddress'>[];
} & {
  route: Pick<PlanVariant['route'], 'legs'>;
};

/** The stops before the destination. */
const before = ({ stops }: Named) => stops.slice(0, -1);
const nameOf = (plan: Named) =>
  before(plan)
    .map(({ name }) => name)
    .join(' + ') || WITHOUT_STOP;

/** How far along the way the stop at `index` is, as shown. */
const wayTo = ({ route }: Named, index: number) =>
  formatDistance(
    route.legs.slice(0, index + 1).reduce((sum, { distanceMeters }) => sum + distanceMeters, 0),
  );

export interface PlanName {
  name: string;
  /** Only where another plan has the same name: "52 Kenmount Rd", or "2.6 km away". */
  apart: string | null;
}

export function planNames(plans: readonly Named[]): PlanName[] {
  const names = plans.map(nameOf);
  return plans.map((plan, i) => {
    const name = names[i] ?? '';
    const same = plans.filter((_, k) => names[k] === name);
    if (same.length < 2) return { name, apart: null };
    const differs = before(plan).findIndex((stop, at) =>
      same.some((other) => other.stops[at]?.ref !== stop.ref),
    );
    /** What this plan alone says about that stop, or null. */
    const alone = (say: (of: Named) => string | null) => {
      const mine = differs < 0 ? null : say(plan);
      return same.filter((other) => say(other) === mine).length === 1 ? mine : null;
    };
    const street = alone((of) => streetOf(of.stops[differs] ?? {}));
    const way = alone((of) => wayTo(of, differs));
    return { name, apart: street ?? (way ? `${way} away` : `plan ${i + 1}`) };
  });
}

export const fullName = ({ name, apart }: PlanName): string =>
  apart === null ? name : `${name}, ${apart}`;
