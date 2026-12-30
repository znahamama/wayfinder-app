// What the solver works on. The solver is pure: no network, no database, no clock of its own.
// Everything it knows comes in as data, and every decision goes out with a reason code.
import type {
  AccessibilityNeed,
  FuelType,
  Objective,
  RejectionReason,
  Strength,
  UnsupportedConstraint,
} from '@wayfinder/shared';
import type { Deadline, DeadlineResult } from '../ai/deadlineCheck.js';
import type { Visit } from '../ai/stopDuration.js';
import type { StopKind } from '../ai/stopKind.js';
import type { VisitHours } from '../maps/hours.js';
import type { Place } from '../maps/types.js';

export const MAX_STOPS = 3;
export const CANDIDATES_PER_STOP = 3;
/**
 * At most 226 plans exist, when all three stops are optional and each has three candidates:
 * 3 stops 27 x 6, 2 stops 3 x 9 x 2, 1 stop 3 x 3, and the direct drive 1.
 */
export const MAX_PLANS = 256;
export const MAX_MATRIX_ELEMENTS = 100;
export const FIRST_VERIFICATIONS = 3;
export const MAX_VERIFICATIONS = 5;

export interface Wish<T> {
  value: T;
  strength: Strength;
  /** The user's words do not show it. Every plan has to say so. */
  notInRequest?: true;
  /** It is a saved preference and not part of the request. Every plan has to say so. */
  isPreference?: true;
}

export interface WantedStop {
  /** A kind on the list, or the key of this one stop when only its name is known (stopKind.ts). */
  category: StopKind;
  strength: Strength;
  /** The user's words do not show it. Every plan has to say so. */
  notInRequest?: true;
  /** How long the user wants to stay. Absent or null when they did not say. */
  dwellMinutes?: number | null;
  /** Rank in the order the user named the stops; by default the position. A later optional stop has a lower priority. */
  mention?: number;
  /** The particular place the user named. Absent for any of the kind. */
  query?: string;
  /** That name exactly as the user typed it, for a sentence. */
  typed?: string;
}

export interface Constraints {
  /** In the order of travel when `orderFixed`. */
  stops: readonly WantedStop[];
  orderFixed: boolean;
  deadline: Wish<Deadline> | null;
  accessibility: Wish<AccessibilityNeed> | null;
  fuelType: Wish<FuelType> | null;
  maxDetourMinutes: Wish<number> | null;
  /** Asked of the provider with every route. It rules nothing out, so it is never a must. */
  avoidTolls?: Wish<true> | null;
  /** The user's own word, when the destination is one that they saved under it. */
  usualDestination?: string;
  unsupported: readonly UnsupportedConstraint[];
}

export interface StopCandidate {
  /** Of the stop it was found for. What the place itself is: `categoryOfPlace`. */
  category: StopKind;
  /** A, B, C in provider order among everything found for the category. */
  letter: string;
  /** Position in provider order. */
  rank: number;
  place: Place;
  /** Its reported hours rule out the visit at every plausible arrival. Never set when in doubt. */
  cannotBeOpen?: true;
  /** It is compared before places that were found earlier, because it meets what the user prefers. */
  broughtForward?: true;
}

/** When a stop may be reached, as far as is known before any route through it. */
export interface ArrivalWindow {
  firstMs: number;
  lastMs: number;
  timeZone: string;
}

export interface Rejected {
  candidate: StopCandidate;
  reasons: RejectionReason[];
}

/** The candidates for one kind of stop, or for one named stop, after the requirements were applied. */
export interface CandidatePool {
  category: StopKind;
  /** The ones plans are made of. */
  kept: StopCandidate[];
  /** They meet the requirements too, but came after the limit. Closed ones are there last. */
  surplus: StopCandidate[];
  rejected: Rejected[];
}

export interface PlanStopChoice {
  /** Index in Constraints.stops. */
  slot: number;
  candidate: StopCandidate;
  /** How long the user wants to stay, when they said so. */
  dwellMinutes?: number | null;
}

/** Which places, in which order. */
export interface PlanShape {
  /** The same for the same places in the same roles and order. */
  key: string;
  stops: readonly PlanStopChoice[];
  /** Optional stops that could have been made but are left out. */
  omitted: readonly number[];
  /** The last tie-break. */
  index: number;
}

export interface Leg {
  distanceMeters: number;
  durationSeconds: number;
}

/** Requirements a plan can break. `no_route` means that some leg cannot be driven. */
export type Violation = 'no_route' | 'deadline' | 'opening_hours' | 'max_detour' | 'accessibility';

/** How a plan does, on estimated or on verified legs. The same rules apply to both. */
export interface Evaluation {
  drivingSeconds: number;
  distanceMeters: number;
  stopMinutes: number;
  /** The time at each stop, in travel order. */
  visits: Visit[];
  /** Driving plus time at stops. */
  totalSeconds: number;
  arrivalMs: number;
  /** Opening hours at each stop, in travel order. */
  hours: VisitHours[];
  destinationHours: VisitHours;
  /** Extra driving compared with the direct route. */
  detourSeconds: number;
  deadline: DeadlineResult | null;
  /** Stops that report the accessibility feature asked for, or an accessible entrance. */
  accessibleStops: number;
  /** Fuel stops that list the fuel asked for. */
  fuelMatches: number;
  violations: Violation[];
}

export interface EvaluatedPlan {
  shape: PlanShape;
  /** False when the provider said that a leg cannot be driven. */
  routable: boolean;
  /** From the matrix. For ranking only, never shown. Null when a leg has no estimate. */
  estimate: Evaluation | null;
  /** From a real route that is still fresh, as is everything it was compared with. */
  verified: Evaluation | null;
}

export interface TripFacts {
  constraints: Constraints;
  destination: Place;
  departMs: number;
  timeZone: string;
}

export type { Objective };
