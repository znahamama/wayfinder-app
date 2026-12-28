// Confirming the plan under review: the same confirmTrip as before, with its one Idempotency-Key per
// proposal, retries while the same request is in progress, and a guard against a double click.
import { useRef, useState } from 'react';
import type { PlanVariant } from '@wayfinder/shared';
import { toApiError, type ApiError } from '../api';
import { confirmTrip } from '../confirmation';

/** What the user asked for: save the trip and open it, or only save it. */
export type Choice = 'start' | 'save';

/** `onSaved` runs once, as soon as the plan is saved and before the next render. */
export function useConfirm(onSaved: (tripId: string, plan: PlanVariant, choice: Choice) => void) {
  const [saving, setSaving] = useState<false | Choice>(false);
  const [tripId, setTripId] = useState<string | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  // State changes only with the next render, which is too late for the second half of a double click.
  const busy = useRef(false);
  const lastChoice = useRef<Choice>('save');

  async function confirm(plan: PlanVariant, wanted?: Choice): Promise<void> {
    if (busy.current || tripId) return;
    busy.current = true;
    // Only now: a second press that is ignored must not change what the first one asked for.
    const choice = wanted ?? lastChoice.current;
    lastChoice.current = choice;
    setSaving(choice);
    setError(null);
    try {
      const saved = (await confirmTrip(plan)).tripId;
      setTripId(saved);
      onSaved(saved, plan, choice);
    } catch (err) {
      setError(toApiError(err));
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  return {
    /** The choice that is being saved, or false. */
    saving,
    /** Set once a plan of this answer is saved: nothing else of it can be confirmed. */
    tripId,
    error,
    /** Without a choice, as for Retry, the last one is repeated. */
    confirm: (plan: PlanVariant, choice?: Choice): void => {
      void confirm(plan, choice);
    },
    clearError: () => setError(null),
  };
}

export type Confirming = ReturnType<typeof useConfirm>;
