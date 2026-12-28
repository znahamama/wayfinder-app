import type { ReactNode } from 'react';

/**
 * A surface with a hairline border. With `onClick` the whole card is a button: focusable, with the
 * focus ring and a hover border.
 */
export function Card(props: { children: ReactNode; onClick?: () => void; className?: string }) {
  const className = ['wf-card', props.className].filter(Boolean).join(' ');
  if (props.onClick) {
    return (
      <button type="button" className={`${className} wf-card--interactive`} onClick={props.onClick}>
        {props.children}
      </button>
    );
  }
  return <div className={className}>{props.children}</div>;
}
