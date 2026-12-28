import { useEffect, useRef, type ReactNode } from 'react';

/** Asks before something is deleted. `children` says exactly what will be removed. */
export function ConfirmDialog(props: {
  title: string;
  confirmLabel: string;
  /** How the confirm button looks: destructive when it deletes or cancels. */
  confirmTone: 'primary' | 'destructive';
  /** What stays when the answer is no. Needed where "Cancel" could mean the trip. */
  cancelLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    // The modal dialog keeps focus inside it; when it goes, focus goes back where it was.
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    element?.showModal();
    return () => {
      element?.close();
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-labelledby="dialog-title"
      onCancel={(event) => {
        event.preventDefault(); // Escape: the parent removes the dialog
        props.onCancel();
      }}
    >
      <h2 id="dialog-title">{props.title}</h2>
      {props.children}
      <div className="actions">
        <button type="button" onClick={props.onCancel}>
          {props.cancelLabel ?? 'Cancel'}
        </button>
        <button
          type="button"
          className={`wf-button--${props.confirmTone}`}
          onClick={props.onConfirm}
        >
          {props.confirmLabel}
        </button>
      </div>
    </dialog>
  );
}
