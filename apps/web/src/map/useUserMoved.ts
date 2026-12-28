// Whether the user has moved or zoomed the planning map since it was last fitted. Then the map is
// theirs: a panel or a window that changes its size does not fit it again.
import { useEffect, useMemo, useRef } from 'react';

/** Google moves the map with these when it has the focus. */
const MOVE_KEYS = /^(Arrow(Up|Down|Left|Right)|Page(Up|Down)|Home|End|[-+=_])$/;
/** The map says it is idle after a move of ours, except when that changed nothing. */
const OURS_MS = 1000;

export function useUserMoved(map: google.maps.Map | null, flying: boolean) {
  const state = useRef({ moved: false, ours: false, flying: false, timer: 0 });

  const moves = useMemo(() => {
    const done = () => {
      state.current.ours = false;
      window.clearTimeout(state.current.timer);
    };
    /** What moves now is ours. */
    const ours = () => {
      done();
      state.current.ours = true;
      state.current.timer = window.setTimeout(done, OURS_MS);
    };
    return {
      done,
      ours,
      /** The map is fitted now, so it is ours again. */
      fitted: () => {
        state.current.moved = false;
        ours();
      },
      byUser: () => state.current.moved,
    };
  }, []);

  useEffect(() => {
    if (!map) return;
    const mine = () => {
      state.current.moved = true;
    };
    const onKey = ({ key }: KeyboardEvent) => {
      if (MOVE_KEYS.test(key)) mine();
    };
    const listeners = [
      map.addListener('dragstart', mine),
      map.addListener('idle', moves.done),
      map.addListener('zoom_changed', () => {
        if (!state.current.ours && !state.current.flying) mine();
      }),
    ];
    const frame = map.getDiv();
    frame.addEventListener('wheel', mine, { capture: true, passive: true });
    frame.addEventListener('keydown', onKey, true);
    return () => {
      for (const listener of listeners) listener.remove();
      frame.removeEventListener('wheel', mine, true);
      frame.removeEventListener('keydown', onKey, true);
      moves.done();
    };
  }, [map]);

  // In an effect: the preview puts the view from before back when it is cleaned up, which is earlier.
  useEffect(() => {
    if (state.current.flying && !flying) moves.ours();
    state.current.flying = flying;
  }, [flying]);

  return moves;
}
