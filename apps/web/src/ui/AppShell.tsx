import { useEffect, useRef, type ReactNode } from 'react';
import { MapFrameContext, useMapFrame, type ShellLayout } from '../map/useMapFrame';

/**
 * The layout: a status line on top, and from 768 px the panel beside the map, or floating over a map
 * that fills the window. On Start the composer floats in the middle of that map, and from planning to
 * the saved trip a card at its left (PlanFrame.tsx). Below that one column with the map first. The
 * optional action slot sits at the bottom of the panel beside the map, or of the screen on a phone.
 * The panel is the page's main landmark; the map is a region named "Map", and knows what floats over
 * it (useMapInsets). During a preview of the route the map has all of the window: the panel slides
 * away and cannot be reached, but stays as it is, with its place in what scrolls.
 */
export function AppShell(props: {
  header?: ReactNode;
  panel: ReactNode;
  map: ReactNode;
  /** The view's primary action, kept in reach. */
  action?: ReactNode;
  layout?: ShellLayout;
  /** The camera follows a route, and the panel is away. */
  previewing?: boolean;
  /** What a screen reader hears, wherever the panel is. */
  status?: ReactNode;
}) {
  const { layout = 'beside', previewing = false } = props;
  const hasAction = props.action !== undefined && props.action !== null && props.action !== false;
  const bar = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const map = useRef<HTMLElement>(null);
  const frame = useMapFrame(layout, panel, map);
  // Notes and a second row make the bar taller, so on a phone the page leaves room for what it
  // measures (base.css): the whole border box, with the safe area in its padding.
  useEffect(() => {
    if (!hasAction || !bar.current || typeof ResizeObserver === 'undefined') return;
    const element = bar.current;
    const root = document.documentElement.style;
    const observer = new ResizeObserver(() => {
      root.setProperty('--wf-action-height', `${element.getBoundingClientRect().height}px`);
    });
    observer.observe(element, { box: 'border-box' });
    return () => {
      observer.disconnect();
      root.removeProperty('--wf-action-height');
    };
  }, [hasAction]);
  const className = [
    'wf-shell',
    hasAction && 'wf-shell--with-action',
    layout !== 'beside' && `wf-shell--${layout}`,
    // The same layer over the map as on Start, with the links on it.
    (layout === 'planning' || layout === 'trip') && 'wf-shell--start',
    previewing && 'wf-shell--preview',
  ];
  return (
    <MapFrameContext value={frame}>
      <div className={className.filter(Boolean).join(' ')}>
        {props.status}
        {props.header && <div className="wf-shell-header">{props.header}</div>}
        <main ref={panel} className="wf-shell-panel" inert={previewing}>
          <div className="wf-shell-panel-body">{props.panel}</div>
          {hasAction && (
            <div ref={bar} className="wf-shell-action">
              {props.action}
            </div>
          )}
        </main>
        <section ref={map} className="wf-shell-map" aria-label="Map">
          {props.map}
        </section>
      </div>
    </MapFrameContext>
  );
}
