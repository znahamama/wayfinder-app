import type { HoursLabel as Label, HoursTone } from '../lib/hoursLabel';
import { Icon, type IconName } from '../ui/Icon';

const ICON: Readonly<Record<HoursTone, IconName>> = {
  open: 'check',
  soon: 'clock',
  closed: 'close',
  unknown: 'question',
};

/**
 * "Open" in its colour, then "until 8:00 PM". For the eye only: a screen reader gets `spoken` with the
 * other words about the place.
 */
export function HoursLabel({ label }: { label: Label }) {
  return (
    <p className="wf-hours" aria-hidden="true">
      <span className={`wf-hours-tag wf-hours-tag--${label.tone}`}>
        <Icon name={ICON[label.tone]} size={16} />
        {label.words}
      </span>
      {label.detail && <span>{label.detail}</span>}
    </p>
  );
}
