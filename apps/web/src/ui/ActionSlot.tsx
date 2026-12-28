import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** The element of the shell's sticky action slot, once it is on the page. */
export const ActionSlotContext = createContext<HTMLElement | null>(null);

/**
 * The view's one primary action, and what belongs beside it. It is drawn in the shell's sticky
 * action slot; without one (a view rendered alone), in place.
 */
export function ActionSlot({ children }: { children: ReactNode }) {
  const target = useContext(ActionSlotContext);
  const group = <div className="wf-action-group">{children}</div>;
  return target ? createPortal(group, target) : group;
}
