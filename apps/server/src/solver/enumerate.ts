// Every plan within the limits: each combination of candidates, in each allowed order, with each
// choice of optional stops to leave out.
import {
  CANDIDATES_PER_STOP,
  MAX_PLANS,
  MAX_STOPS,
  type CandidatePool,
  type Constraints,
  type PlanShape,
  type PlanStopChoice,
} from './types.js';

/**
 * Empty when a required stop has no candidate. An optional stop without one is left out of every
 * plan, and that does not count as an omission.
 */
export function enumeratePlans(
  { stops, orderFixed }: Pick<Constraints, 'stops' | 'orderFixed'>,
  pools: readonly CandidatePool[],
): PlanShape[] {
  const slots = stops.slice(0, MAX_STOPS).map(({ category, strength, dwellMinutes }, slot) => ({
    slot,
    strength,
    dwellMinutes,
    candidates: (pools.find((pool) => pool.category === category)?.kept ?? []).slice(
      0,
      CANDIDATES_PER_STOP,
    ),
  }));
  if (slots.some((s) => s.strength === 'must' && s.candidates.length === 0)) return [];

  const usable = slots.filter((s) => s.candidates.length > 0);
  const optional = usable.filter((s) => s.strength === 'prefer').map((s) => s.slot);
  const plans = new Map<string, PlanShape>();
  for (const omitted of subsets(optional)) {
    const included = usable.filter((s) => !omitted.includes(s.slot));
    const choices = included.map((s) =>
      s.candidates.map((candidate): PlanStopChoice => ({
        slot: s.slot,
        candidate,
        dwellMinutes: s.dwellMinutes,
      })),
    );
    for (const combination of product(choices)) {
      const places = new Set(combination.map(({ candidate }) => candidate.place.placeId));
      if (places.size < combination.length) continue; // each place once
      for (const order of orderFixed ? [combination] : permutations(combination)) {
        const key = keyOf(order);
        // Two stops of one kind give the same plan twice.
        if (!plans.has(key)) plans.set(key, { key, stops: order, omitted, index: plans.size });
      }
    }
  }
  if (plans.size > MAX_PLANS) throw new Error('the plan limit was exceeded');
  return [...plans.values()];
}

/**
 * The fewest stops that need more different places than were found for them, as positions in
 * `stops`. Empty when there are enough. Stops without any place are another matter.
 */
export function stopsShortOfPlaces(
  { stops }: Pick<Constraints, 'stops'>,
  pools: readonly CandidatePool[],
): { slots: number[]; places: number } {
  const placesOf = (slot: number) =>
    (pools.find(({ category }) => category === stops[slot]?.category)?.kept ?? []).map(
      ({ place }) => place.placeId,
    );
  const usable = stops.map((_, slot) => slot).filter((slot) => placesOf(slot).length > 0);
  for (const slots of subsets(usable).sort((a, b) => a.length - b.length)) {
    const places = new Set(slots.flatMap(placesOf)).size;
    if (places < slots.length) return { slots, places };
  }
  return { slots: [], places: 0 };
}

export function keyOf(stops: readonly PlanStopChoice[]): string {
  // Two coffee stops of different lengths are different plans when exchanged.
  return stops
    .map(({ candidate: c, dwellMinutes }) =>
      [c.category, c.place.placeId, ...(dwellMinutes ? [dwellMinutes] : [])].join(':'),
    )
    .join('>');
}

/** The empty one first. */
function subsets<T>(items: readonly T[]): T[][] {
  return items.reduce<T[][]>((all, item) => [...all, ...all.map((set) => [...set, item])], [[]]);
}

function product<T>(lists: readonly (readonly T[])[]): T[][] {
  return lists.reduce<T[][]>(
    (rows, list) => rows.flatMap((row) => list.map((item) => [...row, item])),
    [[]],
  );
}

/** The given order first. */
function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, i) =>
    permutations(items.filter((_, other) => other !== i)).map((rest) => [item, ...rest]),
  );
}
