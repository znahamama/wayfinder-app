// A street name for a GPS start (UX-02). It is for display only and lives here, in component memory:
// it is never sent, stored or logged. No label is not an error, so nothing is said about one.
import { useEffect, useRef, useState } from 'react';
import type { LocationLabelRequest } from '@wayfinder/shared';
import { getLocationLabel } from './api';

export const LABEL_TIMEOUT_MS = 4_000;

export function useStartLabel() {
  const [label, setLabel] = useState<string | null>(null);
  /** The name of the current fix is on its way. */
  const [finding, setFinding] = useState(false);
  /** The request of the current fix. It stands for the fix: a new start replaces or drops it. */
  const current = useRef<AbortController | null>(null);

  useEffect(() => () => current.current?.abort(), []);

  /** The start changed: its label goes, and an answer still on its way is ignored. */
  function drop(): void {
    current.current?.abort();
    current.current = null;
    setLabel(null);
    setFinding(false);
  }

  /** Call it once for each fix, from the code that handles the fix. */
  async function request(fix: LocationLabelRequest): Promise<void> {
    drop();
    const controller = new AbortController();
    current.current = controller;
    setFinding(true);
    /** Only once, and only for the current fix: with a name, or without one. */
    const settle = (found: string | null) => {
      window.clearTimeout(timer);
      if (current.current !== controller) return;
      current.current = null;
      setLabel(found);
      setFinding(false);
    };
    const timer = window.setTimeout(() => {
      controller.abort();
      settle(null);
    }, LABEL_TIMEOUT_MS);
    settle(await getLocationLabel(fix, controller.signal));
  }

  return { label, finding, drop, request: (fix: LocationLabelRequest) => void request(fix) };
}
