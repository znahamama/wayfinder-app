// Deciding about a way round a closed road. The server finds it by itself and tells of it in every
// view, so this only waits for a search, and sends what the user decided.
import { useEffect, useRef, useState } from 'react';
import type { ProposalRef, RoadClosure } from '@wayfinder/shared';
import { confirmDetour, rejectProposal, searchDetour, toApiError, type ApiError } from '../api';
import { confirmWith } from '../confirmation';
import type { Navigation } from '../useNavigation';

/** While the server looks. Positions bring the answer too, but a car may stand still. */
export const LOOK_EVERY_MS = 1_000;

export function useClosure(
  tripId: string,
  closure: RoadClosure | null,
  { show, refresh }: Pick<Navigation, 'show' | 'refresh'>,
  onDecided: (how: 'taken' | 'kept') => void,
) {
  const [busy, setBusy] = useState<false | 'taking' | 'keeping' | 'looking'>(false);
  const [failed, setFailed] = useState<{ error: ApiError; again: () => void } | null>(null);
  /** Why the way round was not taken, when no new figures say it. */
  const [notTaken, setNotTaken] = useState<string | null>(null);
  // State changes only with the next render, which is too late for a second click.
  const acting = useRef(false);

  const searching = closure?.state === 'searching';
  useEffect(() => {
    if (!searching) return;
    const timer = window.setInterval(refresh, LOOK_EVERY_MS);
    return () => window.clearInterval(timer);
  }, [searching]);

  // Another card is another question.
  const proposalId = closure?.offer?.proposal.proposalId;
  useEffect(() => {
    setFailed(null);
    if (proposalId) setNotTaken(null);
  }, [closure?.id, proposalId]);

  async function act(what: Exclude<typeof busy, false>, request: () => Promise<void>) {
    if (acting.current) return;
    acting.current = true;
    setBusy(what);
    setFailed(null);
    setNotTaken(null);
    try {
      await request();
    } catch (err) {
      setFailed({ error: toApiError(err), again: () => void act(what, request) });
      refresh(); // the trip or the offer may be another one by now
    } finally {
      acting.current = false;
      setBusy(false);
    }
  }

  return {
    busy,
    failed,
    notTaken,
    take: (proposal: ProposalRef) =>
      act('taking', async () => {
        const answer = await confirmWith(proposal, (ref, key) => confirmDetour(tripId, ref, key));
        if ('kind' in answer) setNotTaken(answer.message);
        else onDecided('taken');
        refresh();
      }),
    keep: ({ proposalId: id }: ProposalRef) =>
      act('keeping', async () => {
        await rejectProposal(id);
        onDecided('kept');
        refresh();
      }),
    look: () => act('looking', async () => show(await searchDetour(tripId))),
  };
}
