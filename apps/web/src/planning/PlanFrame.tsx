// What stays where it is from the first step of planning to the saved trip: the request in the bar
// at the top, and one card at the left of the map. Only what is in the card changes, and from Review on
// the bar is gone: the request is settled, and Review has its own way back. The stage's
// action stands at the bottom of the card, always in view, and on a phone in the bar of the shell.
import { useContext, useState, type ReactNode } from 'react';
import { useMapInsets } from '../map/useMapFrame';
import { ActionSlotContext } from '../ui/ActionSlot';
import { RequestBar } from './RequestBar';

export function PlanFrame(props: {
  text: string;
  /** False from Review on. */
  bar?: boolean;
  onEdit?: (() => void) | undefined;
  /** In the bar, after the request: the seconds while planning. */
  working?: ReactNode;
  /** Under the bar. */
  understood?: ReactNode;
  children: ReactNode;
}) {
  const { band } = useMapInsets();
  const shellSlot = useContext(ActionSlotContext);
  const [foot, setFoot] = useState<HTMLElement | null>(null);
  return (
    <div className="wf-planning-live">
      {props.bar !== false && (
        <div className="wf-planning-head">
          <RequestBar text={props.text} onEdit={props.onEdit}>
            {props.working}
          </RequestBar>
          {props.understood}
        </div>
      )}
      <div className="wf-planning-card">
        <div className="wf-planning-body">
          <ActionSlotContext value={band === 'phone' ? shellSlot : foot}>
            {props.children}
          </ActionSlotContext>
        </div>
        <div ref={setFoot} className="wf-planning-foot" />
      </div>
    </div>
  );
}
