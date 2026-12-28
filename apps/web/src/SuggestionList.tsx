import { useLayoutEffect, useRef } from 'react';
import type { PlaceSuggestion } from '@wayfinder/shared';
import { GoogleMapsLogo } from './photos/GoogleMapsLogo';

export const optionId = (listId: string, index: number) => `${listId}-${index}`;

/** From the field to the list. */
const GAP_PX = 6;
/** Enough for a name and its address. The field of the start is narrower. */
const MIN_WIDTH_PX = 340;

/** So many places are enough to choose from without the rest in view. The list scrolls. */
const ROWS_IN_VIEW = 3;

/** How high the list is with only its first rows in view, and the logo below them. */
function leastHeight(list: HTMLElement): number {
  const rows = list.querySelectorAll('[role=option]');
  const [last, enough] = [rows[rows.length - 1], rows[ROWS_IN_VIEW - 1]];
  if (!last || !enough) return list.offsetHeight;
  return (
    list.offsetHeight -
    (last.getBoundingClientRect().bottom - enough.getBoundingClientRect().bottom)
  );
}

/**
 * Puts the list over the page: under its field whenever about three rows fit there, so that it does
 * not cover the request. Otherwise above it, or on the larger side when neither has that room. What
 * does not fit scrolls inside. It is placed from the window, because the card scrolls and would cut
 * it off. The panel ends above Google's logo and terms, and so does the list.
 */
function placeOver(list: HTMLElement): void {
  const field = list.parentElement?.getBoundingClientRect();
  const end = list.closest('.wf-shell-panel')?.getBoundingClientRect().bottom;
  if (!field || end === undefined) return;
  const below = end - field.bottom - GAP_PX;
  const above = field.top - 2 * GAP_PX;
  const width = Math.max(field.width, MIN_WIDTH_PX);
  // Its own height, at the width that it gets.
  Object.assign(list.style, { width: `${width}px`, maxHeight: 'none' });
  const under = below >= Math.min(leastHeight(list), above);
  Object.assign(list.style, {
    left: `${Math.min(field.left, window.innerWidth - width - GAP_PX)}px`,
    top: under ? `${field.bottom + GAP_PX}px` : 'auto',
    bottom: under ? 'auto' : `${window.innerHeight - field.top + GAP_PX}px`,
    maxHeight: `${Math.max(0, under ? below : above)}px`,
  });
}

/**
 * The popup of the search combobox. On a phone it stands in the flow of the page, so nothing can
 * clip it. With `floats` it lies over the page, and nothing moves.
 */
export function SuggestionList(props: {
  floats?: boolean | undefined;
  id: string;
  label: string;
  items: PlaceSuggestion[];
  active: number | null;
  onPick: (index: number) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const { floats } = props;
  useLayoutEffect(() => {
    if (!floats) return;
    const place = () => list.current && placeOver(list.current);
    place();
    // The card scrolls, not the page. The list itself scrolls too, and that moves nothing.
    const onScroll = ({ target }: Event) => {
      if (!(target instanceof Node && list.current?.contains(target))) place();
    };
    window.addEventListener('resize', place);
    document.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('resize', place);
      document.removeEventListener('scroll', onScroll, true);
    };
  }, [floats, props.items]);
  return (
    // The input keeps the focus, and a phone its keyboard.
    <div
      // Another place in the page, and none of its styles left over.
      key={floats ? 'over' : 'in'}
      ref={list}
      className="wf-suggestions"
      data-floats={floats || undefined}
      onMouseDown={(event) => event.preventDefault()}
    >
      <ul id={props.id} role="listbox" aria-label={props.label}>
        {props.items.map(({ suggestionRef, mainText, secondaryText }, index) => (
          <li
            key={suggestionRef}
            id={optionId(props.id, index)}
            role="option"
            aria-selected={index === props.active}
            className="wf-suggestion"
            onClick={() => props.onPick(index)}
          >
            <span>{mainText}</span>
            {secondaryText && <span className="wf-suggestion-detail">{secondaryText}</span>}
          </li>
        ))}
      </ul>
      <GoogleMapsLogo />
    </div>
  );
}
