// Applies the requirements that concern a single place, then keeps the first few in provider order,
// with places that cannot be open for the visit behind the others.
import type { AccessibilityNeed, RejectionReason } from '@wayfinder/shared';
import { visitOf } from '../ai/stopDuration.js';
import { categoryOfPlace, type StopKind } from '../ai/stopKind.js';
import { neverOpenDuring } from '../maps/hours.js';
import type { Place } from '../maps/types.js';
import { concerns, placeMeets, preferredKinds, type PreferredKind } from './preferred.js';
import {
  CANDIDATES_PER_STOP,
  type ArrivalWindow,
  type CandidatePool,
  type Constraints,
  type StopCandidate,
} from './types.js';

/** What the provider says about one feature. Null when it says nothing. */
export function accessibilityOf(place: Place, need: AccessibilityNeed): boolean | null {
  const { wheelchairParking, wheelchairEntrance } = place.accessibility;
  return need === 'wheelchair_parking' ? wheelchairParking : wheelchairEntrance;
}

/** Detours, traffic and a late start, on top of twice the direct drive. */
const WINDOW_SLACK_MS = 60 * 60_000;

/**
 * Every arrival at a stop that is plausible, from what is known before the matrix: from the
 * departure until twice the direct drive, every visit and an hour later. A required deadline ends
 * it sooner, but never before the direct drive with every visit: a deadline that cannot be met
 * says nothing about when the stops are reached.
 */
export function arrivalWindow(
  { stops, deadline }: Pick<Constraints, 'stops' | 'deadline'>,
  departMs: number,
  directSeconds: number,
  timeZone: string,
): ArrivalWindow {
  const visitsMs = stops.reduce(
    (sum, { category, dwellMinutes }) => sum + visitOf(category, dwellMinutes).minutes * 60_000,
    0,
  );
  const soonestEndMs = departMs + directSeconds * 1000 + visitsMs;
  const latestMs = soonestEndMs + directSeconds * 1000 + WINDOW_SLACK_MS;
  const dueMs = deadline?.strength === 'must' ? deadline.value.instantMs : null;
  const lastMs = dueMs === null ? latestMs : Math.min(latestMs, Math.max(dueMs, soonestEndMs));
  return { firstMs: departMs, lastMs, timeZone };
}

/**
 * `places` are verified members of the category in provider order. The requirements come before
 * the limit: otherwise the fourth place could be the only one that fits and never be looked at.
 * For the same reason places that cannot be open in the `window` come last. They are not rejected:
 * the real arrival time decides. Letters and ranks stay those of the provider order.
 */
export function buildPool(
  category: StopKind,
  places: readonly Place[],
  constraints: Constraints,
  window?: ArrivalWindow,
): CandidatePool {
  const pool: CandidatePool = { category, kept: [], surplus: [], rejected: [] };
  const usable: StopCandidate[] = [];
  const closed: StopCandidate[] = [];
  // Two stops of one kind share the pool, so the shortest visit counts.
  const visits = constraints.stops.filter((stop) => stop.category === category);
  places.forEach((place, rank) => {
    const candidate: StopCandidate = { category, letter: letterOf(rank), rank, place };
    const reasons = problems(place, category, constraints);
    const kind = categoryOfPlace(category, place);
    const minutes = Math.min(...visits.map((s) => visitOf(kind, s.dwellMinutes).minutes));
    if (reasons.length > 0) pool.rejected.push({ candidate, reasons });
    else if (window && cannotBeOpen(place, minutes, window)) {
      closed.push({ ...candidate, cannotBeOpen: true });
    } else usable.push(candidate);
  });
  const ordered = [...withPreferred(usable, category, constraints), ...closed];
  pool.kept = ordered.slice(0, CANDIDATES_PER_STOP);
  pool.surplus = ordered.slice(CANDIDATES_PER_STOP);
  return pool;
}

/**
 * When none of the first few meets a wish and a later one does, that one takes the last place among
 * them. Otherwise the wish could never count. The first one always stays.
 */
function withPreferred(
  usable: readonly StopCandidate[],
  category: StopKind,
  constraints: Constraints,
): StopCandidate[] {
  const kept = usable.slice(0, CANDIDATES_PER_STOP);
  const later = usable.slice(CANDIDATES_PER_STOP);
  const kinds = preferredKinds(constraints).filter((kind) =>
    usable.some(({ place }) => concerns(kind, categoryOfPlace(category, place))),
  );
  const meets = (kind: PreferredKind, { place }: StopCandidate) =>
    placeMeets(kind, place, constraints) === true;
  const needed = new Set<StopCandidate>();
  for (const kind of kinds) {
    const known = kept.find((candidate) => meets(kind, candidate));
    const metBy = (candidate: StopCandidate) => kinds.filter((k) => meets(k, candidate)).length;
    const [found] = known
      ? [known]
      : later.filter((c) => meets(kind, c)).toSorted((a, b) => metBy(b) - metBy(a));
    if (!found) continue;
    if (known) needed.add(known);
    else {
      const forward: StopCandidate = { ...found, broughtForward: true };
      const [out] = kept.splice(
        kept.findLastIndex((candidate) => !needed.has(candidate)),
        1,
        forward,
      );
      later.splice(later.indexOf(found), 1, ...(out ? [out] : []));
      needed.add(forward);
    }
  }
  const byRank = (a: StopCandidate, b: StopCandidate) => a.rank - b.rank;
  return [...kept.sort(byRank), ...later.sort(byRank)];
}

/** What the place itself is, for a stop that is known by its name alone too. */
export const categoryOf = ({ category, place }: StopCandidate) => categoryOfPlace(category, place);

const cannotBeOpen = (
  place: Place,
  minutes: number,
  { firstMs, lastMs, timeZone }: ArrivalWindow,
) => neverOpenDuring(place.openingHours, firstMs, lastMs, minutes, timeZone);

function problems(
  place: Place,
  category: StopKind,
  { accessibility, fuelType }: Constraints,
): RejectionReason[] {
  const reasons: RejectionReason[] = [];
  if (accessibility?.strength === 'must') {
    const reported = accessibilityOf(place, accessibility.value);
    if (reported === null) reasons.push('accessibility_unknown');
    if (reported === false) reasons.push('accessibility_not_available');
  }
  if (fuelType?.strength === 'must' && categoryOfPlace(category, place) === 'fuel') {
    if (place.fuelTypes === null) reasons.push('fuel_type_unknown');
    else if (!place.fuelTypes.includes(fuelType.value)) reasons.push('fuel_type_not_listed');
  }
  return reasons;
}

/** A to Z, then A2, B2 and so on. A search returns 20 places at most. */
function letterOf(rank: number): string {
  const round = Math.floor(rank / 26);
  return String.fromCharCode(65 + (rank % 26)) + (round > 0 ? String(round + 1) : '');
}
