import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

export type BannerTone = 'info' | 'warning' | 'error';

const ICON: Record<BannerTone, IconName> = { info: 'info', warning: 'warning', error: 'warning' };

/**
 * One sentence with an icon and at most one action. Info and warning are polite status messages.
 * Error is an alert, and red is only for real errors.
 */
export function Banner(props: {
  tone: BannerTone;
  children: ReactNode;
  /** At most one action, such as a Button. */
  action?: ReactNode;
  /** Only where a message keeps a role it had before: a warning that is an alert. */
  role?: 'status' | 'alert';
}) {
  return (
    <div
      role={props.role ?? (props.tone === 'error' ? 'alert' : 'status')}
      className={`wf-banner wf-banner--${props.tone}`}
    >
      <Icon name={ICON[props.tone]} size={20} />
      <p className="wf-banner-text">{props.children}</p>
      {props.action}
    </div>
  );
}
