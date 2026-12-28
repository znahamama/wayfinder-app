// Journey state: what the user picked, and the route computed for it.
// A failed preview never discards picks or the last route; the route is only marked out of date.
import { useRef, useState } from 'react';
import type { Candidate, Origin, ProposalRef, RoutePreviewResponse } from '@wayfinder/shared';
import { createProposal, previewRoute, toApiError, type ApiError } from './api';

export type JourneyOrigin = (
  { kind: 'gps'; lat: number; lng: number; accuracyM: number } | { kind: 'place'; place: Candidate }
) & {
  /** The words of the request that name it. Absent when it was picked by hand. */
  fromWords?: string;
  /** The user has saved it under these words. It goes with what is saved. */
  isSaved?: true;
};

interface Picks {
  origin: JourneyOrigin | null;
  stop: Candidate | null;
  destination: Candidate | null;
}

interface Preview {
  route: RoutePreviewResponse | null;
  /** The stored copy of exactly this route. Null until the server has it. */
  proposal: ProposalRef | null;
  /** The route shown does not match the current picks. */
  stale: boolean;
  loading: boolean;
  error: ApiError | null;
}

const NO_PREVIEW: Preview = {
  route: null,
  proposal: null,
  stale: false,
  loading: false,
  error: null,
};

export function toApiOrigin(origin: JourneyOrigin): Origin {
  return origin.kind === 'gps'
    ? { kind: 'coords', lat: origin.lat, lng: origin.lng, accuracyM: origin.accuracyM }
    : { kind: 'place', ref: origin.place.ref };
}

/** `onChange` runs whenever the user's own picks change or expire. */
export function useJourney(onChange: () => void) {
  const [picks, setPicks] = useState<Picks>({ origin: null, stop: null, destination: null });
  const [preview, setPreview] = useState<Preview>(NO_PREVIEW);
  /** Bumped when server refs expire: candidate lists from earlier epochs are unusable. */
  const [epoch, setEpoch] = useState(0);
  /** From an expiry until the user has chosen or found something again. */
  const [expired, setExpired] = useState(false);
  // Async callbacks (GPS, searches) must see the latest picks, not those of an old render.
  const latestPicks = useRef(picks);
  const latestRequest = useRef(0);
  /** The route on screen begins where the device was. */
  const fromDevice = useRef(false);

  function updatePicks(patch: Partial<Picks>): Picks {
    latestPicks.current = { ...latestPicks.current, ...patch };
    setPicks(latestPicks.current);
    return latestPicks.current;
  }

  async function recalculate(): Promise<void> {
    const request = ++latestRequest.current; // supersedes any preview still in flight
    const { origin, stop, destination } = latestPicks.current;
    if (!origin || !destination) {
      setPreview((p) => ({ ...p, stale: p.route !== null, loading: false, error: null }));
      return;
    }
    setPreview((p) => ({ ...p, stale: p.route !== null, loading: true, error: null }));
    try {
      const stops = stop ? [stop.ref, destination.ref] : [destination.ref];
      const route = await previewRoute({ origin: toApiOrigin(origin), stops });
      if (request !== latestRequest.current) return;
      fromDevice.current = origin.kind === 'gps';
      setPreview({ ...NO_PREVIEW, route });
      await propose(route, request);
    } catch (err) {
      fail(err, request);
    }
  }

  async function propose(route: RoutePreviewResponse, request: number): Promise<void> {
    const proposal = await createProposal(route.routeRef);
    if (request === latestRequest.current) setPreview({ ...NO_PREVIEW, route, proposal });
  }

  function fail(err: unknown, request: number): void {
    if (request !== latestRequest.current) return;
    const error = toApiError(err);
    if (error.code === 'ref_not_found') expire();
    else setPreview((p) => ({ ...p, loading: false, error }));
  }

  /** The same route with a new proposal. An AI answer may have replaced the old one. */
  function renew(): void {
    const { route, stale, loading } = preview;
    if (!route || stale || loading) return; // a new route brings its own
    const request = ++latestRequest.current;
    setPreview({ ...NO_PREVIEW, route });
    propose(route, request).catch((err: unknown) => fail(err, request));
  }

  function pick(patch: Partial<Picks>): void {
    updatePicks(patch);
    setExpired(false);
    onChange();
    void recalculate();
  }

  /** Also ignores a route or a proposal that is still on its way. */
  function dropRoute(): void {
    latestRequest.current += 1;
    fromDevice.current = false;
    setPreview(NO_PREVIEW);
  }

  /** Forget the route made by hand, and the places it was made of. The start stays. */
  function clearRoute(): void {
    updatePicks({ stop: null, destination: null });
    dropRoute();
  }

  /**
   * The user takes the start back. The route from it goes too, and an answer that is still on its way
   * is ignored. The destination stays, for the next start.
   */
  function dropStart(): void {
    updatePicks({ origin: null });
    dropRoute();
    onChange();
  }

  /**
   * The user takes the destination back. The route to it goes too, with the stop that was found along
   * that route, and an answer that is still on its way is ignored. The start stays.
   */
  function dropDestination(): void {
    clearRoute();
    onChange();
  }

  /**
   * The device has moved since: forget the start that came from it, and the route from there. A
   * start that the user typed stays. True when the start was forgotten.
   */
  function forgetDeviceStart(): boolean {
    if (latestPicks.current.origin?.kind === 'gps') {
      updatePicks({ origin: null });
      dropRoute();
      return true;
    }
    if (fromDevice.current) {
      // The last route from there, kept as out of date while the one from the new start is missing.
      fromDevice.current = false;
      setPreview((p) => ({ ...p, route: null, proposal: null, stale: false }));
    }
    return false;
  }

  /** The server no longer knows our refs. Device location and typed text stay valid. */
  function expire(): void {
    latestRequest.current += 1;
    const { origin } = latestPicks.current;
    updatePicks({ origin: origin?.kind === 'gps' ? origin : null, stop: null, destination: null });
    setPreview((p) => ({ ...p, stale: p.route !== null, loading: false, error: null }));
    setEpoch((e) => e + 1);
    setExpired(true);
    onChange();
  }

  return {
    picks,
    preview,
    epoch,
    expired,
    /** A search worked, so the notice about expired results no longer applies. */
    found: () => setExpired(false),
    pick,
    expire,
    renew,
    clearRoute,
    dropStart,
    dropDestination,
    forgetDeviceStart,
    recalculate: () => {
      onChange();
      void recalculate();
    },
  };
}

export type Journey = ReturnType<typeof useJourney>;
