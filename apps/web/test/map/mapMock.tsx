// Google's map for the tests that click it. A marker behaves as the real one does: with onClick it
// is a focusable button named by its title, and without it no click reaches its content. A line
// takes a click only with onClick.
import type { MouseEvent, ReactNode } from 'react';
import { COLOR } from '../../src/ui/tokens';

interface MarkerProps {
  position?: { lat: number; lng: number };
  title?: string;
  zIndex?: number;
  onClick?: () => void;
  children?: ReactNode;
}

function AdvancedMarker({ position, title, zIndex, onClick, children }: MarkerProps) {
  if (!onClick) {
    // pointer-events: none on the content, as the library sets it.
    const blocked = (event: MouseEvent) => event.stopPropagation();
    return (
      <div
        data-marker={title ?? ''}
        data-at={position && `${position.lat},${position.lng}`}
        data-z={zIndex}
        onClickCapture={blocked}
      >
        {children}
      </div>
    );
  }
  return (
    <div
      data-clickable
      data-at={position && `${position.lat},${position.lng}`}
      role="button"
      tabIndex={0}
      title={title}
      aria-label={title}
      data-z={zIndex}
      onClick={onClick}
    >
      {children}
    </div>
  );
}

export const mapMock = (
  onMap: (props: Record<string, unknown>) => void = () => undefined,
  /** What useMap gives. Without it nothing is framed or moved. */
  map: () => unknown = () => null,
) => ({
  __resetModuleState: () => undefined,
  APIProvider: (props: { children: ReactNode }) => props.children,
  Map: (props: Record<string, unknown> & { children: ReactNode }) => {
    onMap(props);
    return <div data-map>{props.children}</div>;
  },
  AdvancedMarker,
  Polyline: (props: {
    path: unknown[];
    strokeColor: string;
    zIndex: number;
    strokeWeight: number;
    strokeOpacity: number;
    onClick?: () => void;
    clickable?: boolean;
    icons?: unknown[];
  }) => (
    <i
      // A line drawn with symbols is not one of the routes.
      {...(props.icons
        ? { 'data-dotted': JSON.stringify(props.path), 'data-takes-clicks': props.clickable }
        : props.strokeColor === COLOR['route-edge']
          ? { 'data-edge': props.path.length, 'data-takes-clicks': props.clickable }
          : { 'data-line': props.path.length })}
      data-color={props.strokeColor}
      data-z={props.zIndex}
      data-weight={props.strokeWeight}
      data-opacity={props.strokeOpacity}
      data-clickable-line={props.onClick ? '' : undefined}
      onClick={props.onClick}
    />
  ),
  useMap: map,
  useMapsLibrary: () => null,
});

/** Every marker a user can click, in the order they are drawn. */
export const clickableMarkers = () => [
  ...document.querySelectorAll<HTMLElement>('[data-clickable]'),
];

/** The bubbles with the minutes only, in the order of the plans. */
export const bubbles = () => clickableMarkers().filter((m) => m.querySelector('.wf-bubble'));

/** The marker with this start of its title, clickable or not. */
export function marker(title: string): HTMLElement {
  const all = [...document.querySelectorAll<HTMLElement>('[data-clickable], [data-marker]')];
  const found = all.find((m) => (m.dataset.marker ?? m.title).startsWith(title));
  if (!found) throw new Error(`No marker "${title}"`);
  return found;
}

/** The routes on the map, in the order of the plans, and those of them that take a click. */
export const lines = () => [...document.querySelectorAll<HTMLElement>('[data-line]')];
/** The soft edge under the chosen route. */
export const edges = () => [...document.querySelectorAll<HTMLElement>('[data-edge]')];
/** The dotted lines between a place and the road. */
export const dottedLines = () => [...document.querySelectorAll<HTMLElement>('[data-dotted]')];
export const clickableLines = () => [
  ...document.querySelectorAll<HTMLElement>('[data-clickable-line]'),
];
