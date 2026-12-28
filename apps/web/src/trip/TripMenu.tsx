import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { IconButton } from '../ui/IconButton';

export type MenuChoice = 'arrive' | 'complete' | 'cancel';

export const PRIVACY_NOTE =
  'Your position is used for this trip only. It is not stored, and it is forgotten when the trip ends.';

const LABELS: Record<MenuChoice, string> = {
  arrive: 'Mark as arrived',
  complete: 'Complete trip',
  cancel: 'Cancel trip',
};

/** The trip's less frequent actions. Each one opens its existing confirmation. */
export function TripMenu(props: {
  /** False at a stop, and while the bar has the button for it. */
  canMarkArrived?: boolean;
  atDestination: boolean;
  /** The full sentences behind the short ones of the bar. */
  notes?: readonly string[];
  disabled?: boolean;
  /** What was chosen here is waiting for its answer. */
  waiting?: boolean;
  onOpen?: (open: boolean) => void;
  onChoose: (choice: MenuChoice) => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  /** The choices, with the notes below them. */
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  // Before the destination: complete early or cancel. At the destination, Finish trip is the
  // arrival view's primary, so only Cancel is here.
  const choices: MenuChoice[] = [
    ...(props.canMarkArrived ? (['arrive'] as const) : []),
    ...(props.atDestination ? [] : (['complete'] as const)),
    'cancel',
  ];

  const items = () => [...(menu.current?.querySelectorAll<HTMLElement>('[role=menuitem]') ?? [])];

  function close(returnFocus = true): void {
    setOpen(false);
    if (returnFocus) trigger.current?.focus();
  }

  useEffect(() => props.onOpen?.(open), [open]);

  useEffect(() => {
    if (!open) return;
    items()[0]?.focus();
    const away = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !trigger.current?.contains(target)) close(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);

  // On a phone the menu reaches above the bar, and the map ends above the menu (trip.css).
  useLayoutEffect(() => {
    const [box, trip] = [menu.current, menu.current?.closest<HTMLElement>('.wf-trip')];
    if (!open || !box || !trip) return;
    // From the top of the bar, and without the movement with which the menu comes up.
    trip.style.setProperty('--wf-trip-menu', `${Math.max(0, -box.offsetTop)}px`);
    return () => void trip.style.removeProperty('--wf-trip-menu');
  }, [open]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLElement);
    const move = (to: number) => all[(to + all.length) % all.length]?.focus();
    switch (event.key) {
      case 'ArrowDown':
        return void (event.preventDefault(), move(at + 1));
      case 'ArrowUp':
        return void (event.preventDefault(), move(at - 1));
      case 'Home':
        return void (event.preventDefault(), move(0));
      case 'End':
        return void (event.preventDefault(), move(all.length - 1));
      case 'Escape':
        return void (event.preventDefault(), close());
      case 'Tab':
        return close(false);
    }
  }

  function choose(choice: MenuChoice): void {
    // Focus goes back to the button first, so the dialog returns it there when it closes.
    close();
    props.onChoose(choice);
  }

  return (
    <div className="wf-menu-anchor">
      <IconButton
        ref={trigger}
        icon="more"
        label="More trip actions"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        disabled={props.disabled}
        aria-busy={props.waiting || undefined}
        onClick={() => (open ? close() : setOpen(true))}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            setOpen(true);
          }
        }}
      />
      {open && (
        <div ref={menu} className="wf-menu">
          <div
            id={id}
            role="menu"
            aria-label="Trip actions"
            aria-describedby={`${id}-notes`}
            onKeyDown={onKeyDown}
          >
            {choices.map((choice) => (
              <button
                key={choice}
                type="button"
                role="menuitem"
                tabIndex={-1}
                className={
                  choice === 'cancel' ? 'wf-menu-item wf-menu-item--destructive' : 'wf-menu-item'
                }
                onClick={() => choose(choice)}
              >
                {LABELS[choice]}
              </button>
            ))}
          </div>
          <div id={`${id}-notes`} className="wf-menu-notes">
            {props.notes?.map((note) => (
              <p key={note} className="wf-menu-note">
                {note}
              </p>
            ))}
            <p className="wf-menu-note">{PRIVACY_NOTE}</p>
          </div>
        </div>
      )}
    </div>
  );
}
