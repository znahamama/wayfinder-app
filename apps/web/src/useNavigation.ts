// State of the navigation view: sends positions, follows the route revisions and runs the actions.
import { useEffect, useRef, useState } from 'react';
import type { NavigationRoute, NavigationStop, NavigationView } from '@wayfinder/shared';
import {
  completeStop,
  endTrip,
  getNavigation,
  markArrived,
  sendLocation,
  startTrip,
  toApiError,
  type ApiError,
} from './api';
import { keyFor } from './confirmation';
import type { MeasuredFix } from './locationSource';

/** 20 samples a minute, below the server's limit of 30. */
export const SAMPLE_INTERVAL_MS = 3_000;
const FOLLOW_UP_MS = 500;
const SENDING_MS = 50;
/** So long without a new position, the view is asked for again: the arrival moves with the clock. */
export const QUIET_MS = 60_000;

export interface NavigationState {
  view: NavigationView | null;
  /** Kept between answers, because the server sends a route only once. */
  route: NavigationRoute | null;
}

/** Something the user asked for that did not work. */
interface Failed {
  action: 'arrive' | 'continue' | 'complete' | 'cancel';
  error: ApiError;
  /** True for a view that has what the user wanted, however it came about. */
  done: (view: NavigationView) => boolean;
  again: () => void;
}

const isOver = ({ status }: NavigationView) => status === 'completed' || status === 'cancelled';
const isPast = (view: NavigationView, seq: number) =>
  isOver(view) || (view.nextStop !== null && view.nextStop.seq > seq);

/** Puts an answer into the state. Older answers that arrive late are dropped. */
export function merge(state: NavigationState, next: NavigationView): NavigationState {
  const { view, route } = state;
  if (view) {
    // In this order: an answer to Continue is newer than a sample that only has a higher number.
    const age = (v: NavigationView) => [v.revision, v.routeRevision, v.lastSeq ?? -1];
    const [now, then] = [age(next), age(view)];
    const changed = now.findIndex((value, i) => value !== then[i]);
    if (changed >= 0 && (now[changed] ?? 0) < (then[changed] ?? 0)) return state;
  }
  const kept = route?.revision === next.routeRevision && !next.waitingForLocation ? route : null;
  let { nextStop } = next;
  // Only some answers look the name up.
  if (nextStop?.name === null && view?.nextStop?.id === nextStop.id) {
    nextStop = { ...nextStop, name: view.nextStop.name };
  }
  return { view: { ...next, nextStop }, route: next.route ?? kept };
}

export function useNavigation(tripId: string) {
  const [state, setState] = useState<NavigationState>({ view: null, route: null });
  /** Of loading, starting and the samples. The next one that works clears it. */
  const [error, setError] = useState<ApiError | null>(null);
  /** Of the user's own action. A sample that works says nothing about it. */
  const [failed, setFailed] = useState<Failed | null>(null);
  /** The server does not know the trip any more. That is final. */
  const [gone, setGone] = useState(false);
  const [busy, setBusy] = useState(false);
  // State changes only with the next render, which is too late for a second click.
  const acting = useRef(false);
  // Timers and answers need the latest values, not those of an old render.
  const live = useRef({
    state,
    seq: 0,
    lastSentAt: -Infinity,
    pending: null as MeasuredFix | null,
    sending: false,
    following: false,
    closed: false,
    /** The trip has ended or no longer exists: nothing is sent and nothing is asked any more. */
    over: false,
    /** Starting failed in a way that only the user can clear. */
    held: false,
    timer: undefined as number | undefined,
    followTimer: undefined as number | undefined,
    quietTimer: undefined as number | undefined,
  });

  /** For good. The position that waits to be sent is dropped too. */
  function stop(): void {
    const now = live.current;
    now.over = true;
    now.pending = null;
    for (const timer of [now.timer, now.followTimer, now.quietTimer]) window.clearTimeout(timer);
  }

  /** What went wrong, for `show`, unless the trip no longer exists. */
  function report(problem: ApiError, show: (problem: ApiError) => void = setError): void {
    if (live.current.closed || live.current.over) return;
    if (problem.code !== 'trip_not_found') return show(problem);
    stop();
    setGone(true);
  }

  function apply(next: NavigationView): void {
    const now = live.current;
    if (now.closed) return;
    now.state = merge(now.state, next);
    now.seq = Math.max(now.seq, next.lastSeq ?? 0);
    setState(now.state);
    const { view } = now.state;
    if (!view) return;
    setFailed((last) => (last?.done(view) ? null : last));
    if (isOver(view)) stop();
    else if (view.rerouting) void follow();
  }

  /** The server answers this one when the new route is there. */
  async function follow(): Promise<void> {
    const now = live.current;
    if (now.closed || now.over || now.following) return;
    now.following = true;
    let again = false;
    try {
      const next = await getNavigation(tripId);
      again = next.rerouting;
      now.following = again;
      apply(next);
    } catch (err) {
      // The next sample or the next question brings the state too.
      const problem = toApiError(err);
      if (problem.code === 'trip_not_found') report(problem);
    }
    now.following = false;
    if (again && !now.closed && !now.over) {
      window.clearTimeout(now.followTimer); // another answer may have set one meanwhile
      now.followTimer = window.setTimeout(() => void follow(), FOLLOW_UP_MS);
    }
  }

  /** Starts again with every new position of the device. */
  function waitQuietly(): void {
    const now = live.current;
    window.clearTimeout(now.quietTimer);
    if (now.over) return;
    now.quietTimer = window.setTimeout(() => {
      if (now.state.view?.status === 'active') void follow();
      waitQuietly();
    }, QUIET_MS);
  }

  async function load(): Promise<void> {
    if (live.current.over) return;
    setError(null);
    try {
      apply(await getNavigation(tripId));
      pump();
    } catch (err) {
      report(toApiError(err));
    }
  }

  /** Sends the newest position, at most one every 3 s and one at a time. */
  function pump(): void {
    const now = live.current;
    const status = now.state.view?.status;
    if (now.closed || now.over || now.sending || now.held || !now.pending) return;
    if (status !== 'confirmed' && status !== 'active') return;
    const wait = now.lastSentAt + SAMPLE_INTERVAL_MS - Date.now();
    window.clearTimeout(now.timer);
    if (wait > 0) {
      now.timer = window.setTimeout(pump, wait);
      return;
    }
    const fix = now.pending;
    now.pending = null;
    now.sending = true;
    now.lastSentAt = Date.now();
    now.seq += 1;
    const { measuredAt, ...position } = fix;
    // Not the time of sending: the server tells a late position by it.
    const recordedAt = new Date(measuredAt).toISOString();
    const sample = { seq: now.seq, ...position, recordedAt };
    const send = async () => {
      if (status === 'confirmed') {
        await startTrip(tripId, sample, keyFor(`${tripId}:start`));
        return getNavigation(tripId);
      }
      return sendLocation(tripId, { ...sample, routeRevision: now.state.route?.revision ?? 0 });
    };
    send()
      .then((view) => {
        apply(view);
        if (!now.closed) setError(null);
      })
      .catch((err: unknown) => {
        if (now.closed || now.over) return;
        const problem = toApiError(err);
        if (status === 'confirmed') {
          now.held = true;
          now.pending ??= fix; // for Retry, when the device reports nothing new
        } else if (problem.code === 'rate_limited') return;
        if (problem.code === 'trip_not_active') void load();
        else report(problem);
      })
      .finally(() => {
        now.sending = false;
        pump();
      });
  }

  async function act(
    action: Failed['action'],
    done: Failed['done'],
    request: () => Promise<NavigationView>,
  ): Promise<void> {
    if (acting.current) return;
    acting.current = true;
    setBusy(true);
    setFailed(null);
    try {
      apply(await request());
    } catch (err) {
      const { view } = live.current.state;
      const problem = toApiError(err);
      // Another stop is next by now. It is shown, and the same request can never work again.
      const isOutdated = problem.code === 'stop_not_next';
      const again = isOutdated ? () => setFailed(null) : () => void act(action, done, request);
      if (!view || !done(view)) {
        report(problem, (error) => setFailed({ action, error, done, again }));
      }
      if (isOutdated) void follow();
    } finally {
      acting.current = false;
      if (!live.current.closed) setBusy(false);
    }
  }

  useEffect(() => {
    const now = live.current;
    now.closed = false;
    void load();
    waitQuietly();
    return () => {
      now.closed = true;
      window.clearTimeout(now.timer);
      window.clearTimeout(now.followTimer);
      window.clearTimeout(now.quietTimer);
    };
    // The panel has `key={tripId}`, so this runs once for each trip.
  }, []);

  return {
    ...state,
    error,
    failed,
    gone,
    busy,
    /** A new position of the device. */
    move: (fix: MeasuredFix) => {
      if (live.current.over) return;
      live.current.pending = fix;
      waitQuietly();
      pump();
    },
    /**
     * How long a new position would wait before it is sent, in milliseconds. While one is on its way
     * nobody knows, so ask again after that time.
     */
    wait: () => {
      const { lastSentAt, sending } = live.current;
      return Math.max(sending ? SENDING_MS : 0, lastSentAt + SAMPLE_INTERVAL_MS - Date.now());
    },
    retry: () => {
      live.current.held = false;
      live.current.lastSentAt = -Infinity;
      void load();
    },
    /** The trip was changed elsewhere on this screen: fetches it, with its new route. */
    refresh: () => void follow(),
    /** The answer to a request about this trip that was sent elsewhere on this screen. */
    show: apply,
    /** Also when it is tried again: for this stop, and not for one that took its number. */
    arrive: (stop: Pick<NavigationStop, 'id' | 'seq'>) =>
      act(
        'arrive',
        (now) => (now.nextStop?.id === stop.id ? now.arrived : isPast(now, stop.seq)),
        () => markArrived(tripId, stop),
      ),
    next: (seq: number) =>
      act(
        'continue',
        (now) => isPast(now, seq),
        () => completeStop(tripId, seq),
      ),
    end: (how: 'complete' | 'cancel') =>
      act(how, isOver, async () => {
        await endTrip(tripId, how, keyFor(`${tripId}:${how}`));
        return getNavigation(tripId);
      }),
  };
}

export type Navigation = ReturnType<typeof useNavigation>;
