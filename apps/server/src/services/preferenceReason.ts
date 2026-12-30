// When nothing fits: did a saved preference that is always required cause it? It is named only for
// what it really did, the places and the destination that it alone rules out.
import type {
  AccessibilityNeed,
  Category,
  PreferenceKey,
  RejectionReason,
} from '@wayfinder/shared';
import { isCategory } from '../ai/stopKind.js';
import { accessibilityOf } from '../solver/candidates.js';
import type { CandidatePool, Constraints } from '../solver/types.js';
import type { Solve } from './solve.js';

export interface PreferenceReason {
  keys: PreferenceKey[];
  /** For the message. */
  text: string;
  /** Without them there is a place for every stop, and the destination is not ruled out. */
  isCertain: boolean;
}

const STOPS: Readonly<Record<Category, string>> = {
  fuel: 'gas stop',
  coffee: 'coffee stop',
  pharmacy: 'pharmacy stop',
  grocery: 'grocery stop',
  restaurant: 'restaurant stop',
  ev_charging: 'charging stop',
  parking: 'parking stop',
  atm: 'ATM stop',
};
const NEEDS: Readonly<Record<AccessibilityNeed, string>> = {
  wheelchair_parking: 'wheelchair-accessible parking',
  wheelchair_entrance: 'wheelchair-accessible entrance',
};

const KEY_OF: Readonly<Partial<Record<RejectionReason, PreferenceKey>>> = {
  accessibility_unknown: 'accessibility_need',
  accessibility_not_available: 'accessibility_need',
  fuel_type_unknown: 'fuel_type',
  fuel_type_not_listed: 'fuel_type',
};

/** The preferences that rule a place out, when nothing else does. Otherwise null. */
function onlyPreferences(
  reasons: readonly RejectionReason[],
  constraints: Constraints,
): Set<PreferenceKey> | null {
  const keys = reasons.map((reason) => KEY_OF[reason]);
  const isSaved = (key: PreferenceKey | undefined) =>
    key === 'fuel_type'
      ? constraints.fuelType?.isPreference === true
      : key === 'accessibility_need' && constraints.accessibility?.isPreference === true;
  return keys.every(isSaved) ? new Set(keys.flatMap((key) => key ?? [])) : null;
}

/** The fewest preferences without which one of these places at least could be used. */
function fewestFor(pool: CandidatePool, constraints: Constraints): Set<PreferenceKey> | null {
  const sets = pool.rejected.flatMap(({ reasons }) => onlyPreferences(reasons, constraints) ?? []);
  return sets.length > 0 ? fewestOf(sets) : null;
}

export function fewestOf(sets: readonly ReadonlySet<PreferenceKey>[]): Set<PreferenceKey> {
  const size = Math.min(...sets.map((set) => set.size));
  return new Set(sets.filter((set) => set.size === size).flatMap((set) => [...set]));
}

export function preferenceReason(
  solve: Pick<Solve, 'constraints' | 'pools' | 'destination'>,
  labels: Readonly<Record<PreferenceKey, string>>,
): PreferenceReason | null {
  const { constraints, pools, destination } = solve;
  const required = pools.filter(({ category }) =>
    constraints.stops.some((stop) => stop.category === category && stop.strength === 'must'),
  );
  const need = constraints.accessibility;
  const noAccess =
    need?.isPreference === true &&
    need.strength === 'must' &&
    accessibilityOf(destination, need.value) === false;
  const without = required.flatMap((pool) => {
    const keys = pool.kept.length === 0 && fewestFor(pool, constraints);
    return keys ? [{ pool, keys }] : [];
  });
  const keys = inOrder([
    ...(noAccess ? (['accessibility_need'] as const) : []),
    ...without.flatMap((one) => [...one.keys]),
  ]);
  if (keys.length > 0) {
    const one = keys.length === 1;
    const facts = [
      ...without.map((stop) => ruledOut(stop.pool, stop.keys, one ? 'It rules' : 'They rule')),
      noAccess &&
        `The destination reports that it has ${one || !need ? 'none' : `no ${NEEDS[need.value]}`}.`,
    ].filter((fact) => fact !== false);
    const text = `The ${one ? 'reason is' : 'reasons are'} ${quoted(keys.map((key) => labels[key]))}. ${facts.join(' ')}`;
    return { keys, text, isCertain: true };
  }

  // Places are left, and no plan with them fits. Whether one of the others would is not known.
  const more = required.flatMap(({ rejected }) =>
    rejected.flatMap(({ reasons }) => {
      const set = onlyPreferences(reasons, constraints);
      return set ? [set] : [];
    }),
  );
  if (more.length === 0) return null;
  const maybe = inOrder(more.flatMap((set) => [...set]));
  const text = `Because of ${quoted(maybe.map((key) => labels[key]))}, ${more.length} more ${more.length === 1 ? 'place was' : 'places were'} not considered.`;
  return { keys: maybe, text, isCertain: false };
}

/** `your saved preference "Fuel: diesel" (always required)` */
export const quoted = (labels: readonly string[]) =>
  `your saved ${labels.length === 1 ? 'preference' : 'preferences'} ${labels.map((label) => `"${label}"`).join(' and ')} (always required)`;

const inOrder = (keys: readonly PreferenceKey[]) =>
  [...new Set(keys)].sort() satisfies PreferenceKey[];

function ruledOut(
  { category, rejected }: CandidatePool,
  keys: ReadonlySet<PreferenceKey>,
  they: string,
): string {
  const all = rejected.length;
  const count = rejected.filter(({ reasons }) =>
    reasons.some((reason) => {
      const key = KEY_OF[reason];
      return key !== undefined && keys.has(key);
    }),
  ).length;
  const places =
    count < all
      ? `${count} of the ${all} places`
      : all === 1
        ? 'the only place'
        : all === 2
          ? 'both places'
          : `all ${all} places`;
  return `${they} out ${places} found for your ${isCategory(category) ? STOPS[category] : 'named stop'}.`;
}
