import type { ReactNode, Ref } from 'react';
import { Icon } from './Icon';

/**
 * The top of the panel on every stage: the wordmark, and a quiet link on the right. The wordmark is
 * a button only where it leads somewhere. A stage with a way back has it there instead (BackSlot.tsx).
 */
export function PanelHeader(props: {
  link?: ReactNode;
  onHome?: (() => void) | null;
  backSlot?: Ref<HTMLDivElement>;
}) {
  const { link, onHome } = props;
  const mark = (
    <>
      <Icon name="compass" size={20} />
      <span>wayfinder</span>
    </>
  );
  return (
    <div className="wf-panel-header">
      <div ref={props.backSlot} className="wf-back-slot" />
      {onHome ? (
        <button
          type="button"
          className="wf-wordmark wf-wordmark--home"
          aria-label="Wayfinder, back to start"
          onClick={onHome}
        >
          {mark}
        </button>
      ) : (
        <p className="wf-wordmark">{mark}</p>
      )}
      {link}
    </div>
  );
}
