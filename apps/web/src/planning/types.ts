import type { PlanTurnResponse, PlanVariant } from '@wayfinder/shared';

export type PlanAnswer = Extract<PlanTurnResponse, { kind: 'plan' }>;
export type NoPlanAnswer = Extract<PlanTurnResponse, { kind: 'no_feasible_plan' }>;
export type Solved = PlanAnswer | NoPlanAnswer;

/** One plan as the Plans layout shows it: the winner, an alternative or an option. */
export interface ShownPlan {
  variant: PlanVariant;
  kind: 'winner' | 'alternative' | 'option';
  /** The names of its stops, or the option's title: for screen readers and the map. */
  label: string;
}
