// What is settled about the request that is being planned, put together from the server's steps. The
// rules are those of `PlanStep` in the shared schemas. For the screen only: it is gone with the
// answer, and never stored or logged.
import type { PlanStep } from '@wayfinder/shared';

type Step<K extends PlanStep['kind']> = Extract<PlanStep, { kind: K }>;

export type FoundPlace = Step<'destination'>['places'][number];
export type StopPlace = Step<'stop_places'>['places'][number];

export interface PlanningFacts {
  understood: Step<'understood'> | null;
  /** What can be the destination. One place: it is settled. Null: none was found yet. */
  places: readonly FoundPlace[] | null;
  /** The road from the start to the destination, encoded. */
  road: string | null;
  stops: readonly StopPlace[] | null;
  comparing: boolean;
}

export const NO_FACTS: PlanningFacts = {
  understood: null,
  places: null,
  road: null,
  stops: null,
  comparing: false,
};

/**
 * The facts after one more step. A later step of one kind replaces the earlier one. `understood`
 * clears everything after it. `destination` clears the road and the stops, and with them the
 * comparison: it was one of plans to the earlier destination.
 */
export function withStep(facts: PlanningFacts, step: PlanStep): PlanningFacts {
  switch (step.kind) {
    case 'understood':
      return { ...NO_FACTS, understood: step };
    case 'destination':
      return { ...NO_FACTS, understood: facts.understood, places: step.places };
    case 'direct_route':
      return { ...facts, road: step.encodedPolyline };
    case 'stop_places':
      return { ...facts, stops: step.places };
    case 'comparing':
      return { ...facts, comparing: true };
  }
}

/** The one place that is the destination. Null while there is none, or more than one. */
export const settledPlace = ({ places }: PlanningFacts): FoundPlace | null =>
  places?.length === 1 ? (places[0] ?? null) : null;
