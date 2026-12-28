import { createContext, useContext } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icon';

/** The place of the wordmark in the panel's header, once it is on the page. */
export const BackSlotContext = createContext<HTMLElement | null>(null);

/** The way back of a stage, in the place of the wordmark. In a view rendered alone, in place. */
export function BackPill(props: { label: string; disabled?: boolean; onClick: () => void }) {
  const target = useContext(BackSlotContext);
  const button = (
    <button
      type="button"
      className="wf-back"
      disabled={props.disabled ?? false}
      onClick={props.onClick}
    >
      <Icon name="arrow" size={20} />
      {props.label}
    </button>
  );
  return target ? createPortal(button, target) : button;
}
