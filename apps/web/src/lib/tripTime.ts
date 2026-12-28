// How long a trip takes, as it is shown: the driving and the time at the stops, in whole minutes.
// The stops are whole minutes in the answer, so only the driving is rounded, and once. The parts
// always add up to the whole, and the whole is the minute that the server ranks by.
import type { PlanVariant } from '@wayfinder/shared';
import { formatDuration } from './format';

type Timing = Pick<PlanVariant['timing'], 'drivingSeconds' | 'stopMinutes'>;

/** Driving and stops, in whole minutes. */
export const tripMinutes = ({ drivingSeconds, stopMinutes }: Timing): number =>
  Math.round(drivingSeconds / 60) + stopMinutes;

/** "16 min", from 60 minutes "1 h 5 min". */
export const minutesText = (minutes: number): string => formatDuration(minutes * 60);

/** The whole trip: "16 min". */
export const tripTime = (timing: Timing): string => minutesText(tripMinutes(timing));
