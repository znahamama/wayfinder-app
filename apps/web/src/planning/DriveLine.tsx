// One drive between two places, as a quiet line: a car on the dotted line that joins them, then
// "3 min drive · 1.2 km". It is for the eye only. A screen reader hears the drive with the place that
// it leads to.
import type { HTMLAttributes } from 'react';
import type { PlanVariant } from '@wayfinder/shared';
import { driveOf } from '../lib/copy';
import { formatDistance, formatDuration } from '../lib/format';
import { Icon } from '../ui/Icon';

export type Leg = PlanVariant['route']['legs'][number];

export function DriveLine({
  leg,
  ...rest
}: { leg: Leg | undefined } & Pick<HTMLAttributes<HTMLElement>, 'onMouseMove' | 'onMouseLeave'>) {
  if (!leg) return null;
  return (
    <p className="wf-leg" aria-hidden="true" {...rest}>
      <Icon name="car" size={16} />
      <span>
        {driveOf(formatDuration(leg.durationSeconds))} · {formatDistance(leg.distanceMeters)}
      </span>
    </p>
  );
}
