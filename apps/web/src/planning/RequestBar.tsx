// The request in a bar at the top of the map, from the moment it is sent until a trip is saved. It
// is one line. One that does not fit opens in full when it is pressed, over the map, so nothing
// below it moves and the map is not fitted again.
import { useEffect, useState, type ReactNode } from 'react';
import { useMapInsets } from '../map/useMapFrame';
import { Icon } from '../ui/Icon';

/** Whether the words are wider than their line. Null: they are shown in full, so it is not known. */
function useCut(words: HTMLElement | null, open: boolean): boolean {
  const [cut, setCut] = useState(false);
  useEffect(() => {
    if (!words || open) return;
    const measure = () => setCut(words.scrollWidth > words.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(words);
    return () => observer.disconnect();
  }, [words, open]);
  return cut;
}

export function RequestBar(props: {
  text: string;
  /** Absent during planning. */
  onEdit?: (() => void) | undefined;
  /** After the request. With neither, a phone leaves the bar out: it would push the page down. */
  children?: ReactNode;
}) {
  const { text } = props;
  const { topBar } = useMapInsets();
  const [words, setWords] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const cut = useCut(words, open);
  const line = (
    <span ref={setWords} className="wf-top-bar-text">
      {text}
    </span>
  );
  return (
    <section
      ref={topBar}
      className={`wf-top-bar-place${props.onEdit || props.children ? '' : ' wf-top-bar-place--quiet'}`}
      aria-label="Your request"
    >
      <div className={open ? 'wf-top-bar wf-top-bar--open' : 'wf-top-bar'}>
        <Icon name="sparkle" size={20} />
        {cut || open ? (
          <button
            type="button"
            className="wf-top-bar-words"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {line}
          </button>
        ) : (
          <p className="wf-top-bar-words">{line}</p>
        )}
        {props.onEdit && (
          <button type="button" className="wf-text-button wf-top-bar-edit" onClick={props.onEdit}>
            Edit
          </button>
        )}
        {props.children}
      </div>
    </section>
  );
}
