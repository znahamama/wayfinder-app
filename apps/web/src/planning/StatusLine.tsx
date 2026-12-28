import type { ReactNode } from 'react';
import type { StatusTone } from '../lib/copy';
import { Icon, type IconName } from '../ui/Icon';

const ICON: Record<StatusTone | 'note', IconName> = {
  ok: 'check',
  problem: 'warning',
  notVerified: 'dashed-circle',
  unknown: 'question',
  note: 'info',
};

/** A status as a line of text with its icon: no pill, no background. The words carry the meaning. */
export function StatusLine(props: {
  /** A note is something to know that is neither good nor bad. */
  tone: StatusTone | 'note';
  className?: string;
  hidden?: boolean;
  children: ReactNode;
}) {
  return (
    <p
      className={`wf-status-line wf-status-line--${props.tone} ${props.className ?? ''}`.trim()}
      aria-hidden={props.hidden ? 'true' : undefined}
    >
      <Icon name={ICON[props.tone]} size={16} />
      <span>{props.children}</span>
    </p>
  );
}
