import { useEffect, useRef, type RefObject } from 'react';

/**
 * The focus in a row of the trip that is a search until a place is chosen. The control that was used
 * has gone, so the focus goes to what stands in its place: "Change" after a choice, and the search
 * after "Change". Call what it returns when "Change" is pressed.
 */
export function useChangeFocus(
  chosen: boolean,
  change: RefObject<HTMLElement | null>,
  field: RefObject<HTMLElement | null>,
): () => void {
  const wasChosen = useRef(chosen);
  const changing = useRef(false);
  useEffect(() => {
    if (chosen && !wasChosen.current && document.activeElement === document.body) {
      change.current?.focus();
    }
    if (!chosen && changing.current) field.current?.focus();
    changing.current = false;
    wasChosen.current = chosen;
  }, [chosen]);
  return () => {
    changing.current = true;
  };
}
