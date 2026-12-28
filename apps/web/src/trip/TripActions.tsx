import { useRef, useState, type ReactNode } from 'react';
import { Button } from '../ui/Button';
import { TripMenu, type MenuChoice } from './TripMenu';

/**
 * "Add a stop" and the ⋯ menu with the rest. "Mark as arrived" is the first entry of the menu, and a
 * button here in place of that while it is likely to be needed. Its room is always kept free, so that
 * nothing in the bar moves when it comes or goes.
 */
export function TripActions(props: {
  /** The place of "Add a stop". */
  children?: ReactNode;
  canMarkArrived: boolean;
  /** The user may be there already: "Mark as arrived" is one press away. */
  arrivalLikely: boolean;
  atDestination: boolean;
  /** For the menu. */
  notes: readonly string[];
  busy: boolean;
  /** Which of these is waiting for its answer. */
  waiting?: 'arrive' | 'menu' | null;
  onChoose: (choice: MenuChoice) => void;
}) {
  const { canMarkArrived, waiting } = props;
  const [menuOpen, setMenuOpen] = useState(false);
  const place = useRef<HTMLSpanElement>(null);
  const inBar = useRef(props.arrivalLikely);
  // Not under a finger or the keyboard: it changes its place only when nobody is at either of them.
  const isUsed = menuOpen || (place.current?.contains(document.activeElement) ?? false);
  if (!isUsed) inBar.current = props.arrivalLikely;
  const button = canMarkArrived && inBar.current;
  return (
    <div className="wf-trip-actions">
      {canMarkArrived && (
        <span ref={place} className="wf-mark-place">
          {button && (
            <Button
              disabled={props.busy}
              aria-busy={waiting === 'arrive' || undefined}
              onClick={() => props.onChoose('arrive')}
            >
              Mark as arrived
            </Button>
          )}
        </span>
      )}
      {props.children}
      <TripMenu
        canMarkArrived={canMarkArrived && !button}
        atDestination={props.atDestination}
        notes={props.notes}
        disabled={props.busy}
        waiting={waiting === 'menu' || (waiting === 'arrive' && !button)}
        onOpen={setMenuOpen}
        onChoose={props.onChoose}
      />
    </div>
  );
}
