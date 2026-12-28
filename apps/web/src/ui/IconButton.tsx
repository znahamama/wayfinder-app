import type { ButtonHTMLAttributes, Ref } from 'react';
import { Icon, type IconName } from './Icon';

/** A 44 px button that shows only an icon. The label is required: it is the button's name. */
export function IconButton({
  icon,
  label,
  className,
  type = 'button',
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label' | 'children'> & {
  icon: IconName;
  label: string;
  ref?: Ref<HTMLButtonElement>;
}) {
  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      className={['wf-button wf-icon-button', className].filter(Boolean).join(' ')}
      {...rest}
    >
      <Icon name={icon} size={20} />
    </button>
  );
}
