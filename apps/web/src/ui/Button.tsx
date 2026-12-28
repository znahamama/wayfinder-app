import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

export type ButtonVariant = 'primary' | 'secondary' | 'destructive';

/** The class of a button of that variant. Also used on existing buttons that are not this component. */
export function buttonClass(variant: ButtonVariant = 'secondary'): string {
  return variant === 'secondary' ? 'wf-button' : `wf-button wf-button--${variant}`;
}

/**
 * A 48 px button. By convention a view has at most one primary button. Destructive is for
 * deleting or cancelling only.
 */
export function Button({
  variant = 'secondary',
  icon,
  className,
  type = 'button',
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  /** A leading icon. It is decorative: the words say what the button does. */
  icon?: IconName;
  children: ReactNode;
}) {
  return (
    <button
      type={type}
      className={[buttonClass(variant), className].filter(Boolean).join(' ')}
      {...rest}
    >
      {icon && <Icon name={icon} size={20} />}
      {children}
    </button>
  );
}
