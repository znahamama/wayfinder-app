// The slim lines under the card of a trip. Every part of the trip says its own messages where it
// knows of them, and they all come out here, the most serious first.
import { createContext, useContext, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { BannerTone } from '../ui/Banner';

/** From the most serious on. The order in the page is the order on the screen. */
const TONES: readonly BannerTone[] = ['error', 'warning', 'info'];

/** Undefined where there are no lines: the message stays where it is written. */
const Places = createContext<HTMLElement | null | undefined>(undefined);

/** Holds the lines. Give `box` to the element that `TripMessages` draws. */
export function TripMessagesProvider(props: {
  children: (lines: ReactNode) => ReactNode;
}): ReactNode {
  const [box, setBox] = useState<HTMLElement | null>(null);
  return (
    <Places value={box}>
      {props.children(
        <div ref={setBox} className="wf-trip-messages">
          {TONES.map((tone) => (
            <div key={tone} />
          ))}
        </div>,
      )}
    </Places>
  );
}

/** One message with its own words, role and button. */
export function MessageLine({ tone, children }: { tone: BannerTone; children: ReactNode }) {
  const box = useContext(Places);
  if (box === undefined) return children;
  const place = box?.children[TONES.indexOf(tone)];
  return place ? createPortal(children, place) : null;
}
