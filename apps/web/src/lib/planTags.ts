// The one word or two at the right of a plan. Everything is compared as it is shown: whole minutes,
// distances at their shown precision, stops exactly. So no tag claims a difference that nobody can
// see.
import { shownMeters, type PlanVariant } from '@wayfinder/shared';
import { DEADLINE_CHIP, DEADLINE_STATUS } from './copy';
import { formatDistance } from './format';
import { minutesText, tripMinutes } from './tripTime';

type Tagged = Pick<PlanVariant, 'timing' | 'route' | 'stops' | 'deadline'>;

/** The words of a deadline that the plan may miss ("At risk", "Late"…), else null. */
export function riskOf({ deadline }: Pick<PlanVariant, 'deadline'>): string | null {
  return deadline && DEADLINE_CHIP[deadline.status] === 'atRisk'
    ? DEADLINE_STATUS[deadline.status]
    : null;
}

export interface PlanTag {
  text: string;
  /** A risk has a colour and comes before anything else. The first plan is the best one. */
  kind?: 'risk' | 'best';
}

/**
 * For the plan at `index` of `plans`, the best one first. Where nothing sets a plan apart it is the
 * distance: the minutes stand beside it, so "4 min longer" says nothing new. A plan without a stop
 * shows its distance already, so there it is the minutes, and null for a tie.
 */
export function planTag(plans: readonly Tagged[], index: number): PlanTag | null {
  const [plan, best] = [plans[index], plans[0]];
  if (!plan || !best) return null;
  const risk = riskOf(plan);
  if (risk) return { text: risk, kind: 'risk' };
  if (index === 0) return { text: 'Best', kind: 'best' };
  const meters = shownMeters(plan.route.distanceMeters);
  const others = plans.filter((_, i) => i !== index);
  if (others.every(({ route }) => meters < shownMeters(route.distanceMeters))) {
    return { text: 'Shortest' };
  }
  if (plan.stops.length > 1) {
    return {
      text:
        plan.stops.length < best.stops.length
          ? 'Fewer stops'
          : formatDistance(plan.route.distanceMeters),
    };
  }
  const longer = tripMinutes(plan.timing) - tripMinutes(best.timing);
  if (longer === 0) return null;
  return { text: `${minutesText(Math.abs(longer))} ${longer > 0 ? 'longer' : 'faster'}` };
}
