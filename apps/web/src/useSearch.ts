// One place search at a time, shared by PlaceSearch and StopPicker. Errors keep the last request
// so Retry repeats it, and results from an earlier `scope` (expired refs, old route) are hidden.
import { useEffect, useRef, useState } from 'react';
import type { Candidate, PlacesSearchInput } from '@wayfinder/shared';
import { searchPlaces, toApiError, type ApiError } from './api';

interface SearchState {
  scope: string;
  loading: boolean;
  candidates: Candidate[] | null;
  error: ApiError | null;
}

export function useSearch(scope: string, onExpired: () => void, onFound?: () => void) {
  const [state, setState] = useState<SearchState | null>(null);
  const latest = useRef(0);
  // An answer from an earlier scope, or after the search has left the page, changes nothing.
  const scopeNow = useRef(scope);
  scopeNow.current = scope;
  useEffect(
    () => () => {
      latest.current += 1;
    },
    [],
  );

  async function run(input: PlacesSearchInput): Promise<void> {
    const request = ++latest.current;
    const late = () => request !== latest.current || scope !== scopeNow.current;
    setState({ scope, loading: true, candidates: null, error: null });
    try {
      const { candidates } = await searchPlaces(input);
      if (late()) return;
      setState({ scope, loading: false, candidates, error: null });
      onFound?.();
    } catch (err) {
      if (late()) return;
      const error = toApiError(err);
      if (error.code === 'ref_not_found') {
        setState(null);
        onExpired();
      } else setState({ scope, loading: false, candidates: null, error });
    }
  }

  function clear(): void {
    latest.current += 1;
    setState(null);
  }

  /** Shows an error that came from elsewhere, in the place of a failed search. */
  function fail(error: ApiError): void {
    latest.current += 1;
    setState({ scope, loading: false, candidates: null, error });
  }

  const current = state?.scope === scope ? state : null;
  return {
    loading: current?.loading ?? false,
    candidates: current?.candidates ?? null,
    error: current?.error ?? null,
    run: (input: PlacesSearchInput) => void run(input),
    clear,
    fail,
  };
}
