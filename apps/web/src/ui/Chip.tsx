import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

export type ChipStatus = 'onTime' | 'atRisk' | 'late' | 'notVerified' | 'unknown';

/** Colour means feasibility, shape means verification. Never colour alone: words come too. */
const STATUS: Record<ChipStatus, { icon: IconName; className: string }> = {
  onTime: { icon: 'check', className: 'wf-chip wf-chip--on-time' },
  atRisk: { icon: 'warning', className: 'wf-chip wf-chip--at-risk' },
  late: { icon: 'warning', className: 'wf-chip wf-chip--late' },
  notVerified: { icon: 'dashed-circle', className: 'wf-chip wf-chip--not-verified' },
  unknown: { icon: 'question', className: 'wf-chip wf-chip--unknown' },
};

/** A pill. Neutral by default; a status chip always pairs its icon with the words given. */
export function Chip(props: { status?: ChipStatus; children: ReactNode }) {
  const status = props.status ? STATUS[props.status] : null;
  return (
    <span className={status?.className ?? 'wf-chip'}>
      {status && <Icon name={status.icon} size={16} />}
      {props.children}
    </span>
  );
}
