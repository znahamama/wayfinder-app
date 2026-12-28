import { useEffect, useRef, useState } from 'react';
import { formatClock, type ProposalRef } from '@wayfinder/shared';
import { toApiError, type ApiError } from './api';
import { confirmTrip, finalProblem } from './confirmation';
import { ErrorNotice } from './ErrorNotice';
import { useOpenTrip } from './openTrip';
import { useTripsOver } from './tripsOver';
import { StatusLine } from './planning/StatusLine';
import { rememberNames, type ConfirmedStop } from './trip/confirmedNames';
import { ActionSlot } from './ui/ActionSlot';
import { buttonClass } from './ui/Button';

/**
 * Saves the route it is shown with. What to check first stands in the summary, the button and what
 * follows it in the action slot. Give it `key={proposal.proposalId}`.
 */
export function ConfirmTrip(props: {
  proposal: ProposalRef;
  timeZone: string;
  onOpenHistory: () => void;
  /** The trip saved here has ended or was deleted. */
  onTripOver?: () => void;
  /** The names of the stops shown with this plan, in travel order, for the trip screens. */
  names?: readonly ConfirmedStop[];
}) {
  const { proposal } = props;
  const openTrip = useOpenTrip();
  const tripsOver = useTripsOver();
  const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [tripId, setTripId] = useState<string | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  // State changes only with the next render, which is too late for the second half of a double click.
  const busy = useRef(false);

  const over = tripId !== null && tripsOver.ids.has(tripId);
  useEffect(() => {
    if (over) props.onTripOver?.();
  }, [over]);

  async function confirm(): Promise<void> {
    if (busy.current) return;
    busy.current = true;
    setState('saving');
    setError(null);
    try {
      const saved = (await confirmTrip(proposal)).tripId;
      if (props.names) rememberNames(saved, props.names);
      setTripId(saved);
      setState('saved');
    } catch (err) {
      setError(toApiError(err));
      setState('idle');
    } finally {
      busy.current = false;
    }
  }

  if (state === 'saved') {
    if (over) return null; // ended: there is nothing to start
    return (
      <ActionSlot>
        <p role="status" className="wf-saved-line">
          Trip saved.
        </p>
        {tripId && (
          <button type="button" className={buttonClass('primary')} onClick={() => openTrip(tripId)}>
            Start trip
          </button>
        )}
        <button type="button" className={buttonClass()} onClick={props.onOpenHistory}>
          Open History
        </button>
      </ActionSlot>
    );
  }
  const problem = error && finalProblem(error.code);
  if (problem) {
    return (
      <ActionSlot>
        <p role="alert" className="notice notice-warning">
          {problem}
        </p>
      </ActionSlot>
    );
  }
  return (
    <>
      {proposal.checkBeforeConfirm?.map((note) => (
        <StatusLine key={note} tone="problem">
          {note}
        </StatusLine>
      ))}
      <ActionSlot>
        <button
          type="button"
          className={buttonClass('primary')}
          onClick={() => void confirm()}
          disabled={state === 'saving'}
          aria-busy={state === 'saving' || undefined}
        >
          {state === 'saving' ? 'Saving…' : 'Confirm trip'}
        </button>
        <p className="hint">
          Valid for 15 minutes, until {formatClock(proposal.expiresAt, props.timeZone)}. Nothing is
          saved until you confirm.
        </p>
        {error && <ErrorNotice error={error} onRetry={() => void confirm()} />}
      </ActionSlot>
    </>
  );
}
