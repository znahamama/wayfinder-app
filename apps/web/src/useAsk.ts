// One AI planning turn at a time. A clarification is answered by asking the same text again with
// the user's selection. The typed text is never cleared, and a reload of the tab brings it back.
import { useEffect, useReducer, useRef, useState } from 'react';
import type { Objective, PlanTurnRequest, PreferenceKey, Selection } from '@wayfinder/shared';
import { planTurn, rerankPlans, toApiError } from './api';
import { INITIAL, askReducer, withSelection, type RerankRequest } from './askState';
import { keepRequest, keptRequest } from './thisTab';

export function useAsk(onExpired: () => void) {
  const [kept] = useState(keptRequest);
  const [state, dispatch] = useReducer(askReducer, { ...INITIAL, text: kept });
  useEffect(() => keepRequest(state.text), [state.text]);
  const inFlight = useRef<AbortController | null>(null);
  const { lastRequest, rerankRetry } = state;

  function cancel(): void {
    inFlight.current?.abort(); // the server stops working on it too
    inFlight.current = null;
  }

  async function send(request: PlanTurnRequest): Promise<void> {
    cancel();
    const controller = new AbortController();
    inFlight.current = controller;
    const id = crypto.randomUUID();
    dispatch({ type: 'sent', id, request });
    try {
      const response = await planTurn(request, controller.signal, (step) =>
        dispatch({ type: 'stepped', id, step }),
      );
      dispatch({ type: 'answered', id, response });
    } catch (err) {
      if (controller.signal.aborted) return;
      const error = toApiError(err);
      dispatch({ type: 'failed', id, error });
      if (error.code === 'ref_not_found') onExpired();
    }
  }

  async function rerank(request: RerankRequest): Promise<void> {
    cancel();
    const controller = new AbortController();
    inFlight.current = controller;
    const id = crypto.randomUUID();
    dispatch({ type: 'reranking', id, request });
    try {
      const response = await rerankPlans(request.solveId, request.objective, controller.signal);
      dispatch({ type: 'reranked', id, response });
    } catch (err) {
      if (!controller.signal.aborted) {
        dispatch({ type: 'rerankFailed', id, error: toApiError(err), request });
      }
    }
  }

  return {
    text: state.text,
    /** The page was loaded again, and these words are from before. */
    restored: kept !== '',
    response: state.response,
    error: state.error,
    prefill: state.prefill,
    loading: state.pendingId !== null,
    /** What is settled about the request that is being planned. */
    facts: state.facts,
    /** The typed text is no longer the request that was sent. It is trimmed when it is sent. */
    edited: lastRequest !== null && state.text.trim() !== lastRequest.text,
    /** A request was sent, and what is planned by hand is not an answer to it. */
    unmet:
      state.pendingId !== null ||
      state.error !== null ||
      (state.response !== null && state.response.kind !== 'plan'),
    reranking: state.rerankId !== null,
    rerankProblem: state.rerankProblem,
    rerankDetails: state.rerankDetails,
    /** The last ranking was refused as out of date: offer to plan again. */
    rerankStale: state.rerankStale,
    /** The plan shown came from ranking again, without the assistant. */
    rankedAgain: state.rankedAgain,
    rerank: (solveId: string, objective: Objective) => void rerank({ solveId, objective }),
    /** Null unless the last ranking could not be checked and may work now. */
    retryRerank: rerankRetry && (() => void rerank(rerankRetry)),
    setText: (text: string) => {
      cancel();
      dispatch({ type: 'edited', text });
    },
    ask: (origin: PlanTurnRequest['origin'], destinationRef?: string) => {
      keepRequest(state.text); // the same words again, after a trip that was confirmed
      void send({ text: state.text.trim(), origin, destinationRef });
    },
    /** Answer a clarification: the text originally asked, plus every choice made so far. */
    choose: (selection: Selection) =>
      lastRequest && void send(withSelection(lastRequest, selection)),
    retry: () => lastRequest && void send(lastRequest),
    /** The same request without these saved preferences, and without those left out before. */
    planWithout: (keys: PreferenceKey[]) => {
      if (!lastRequest) return;
      const withoutPreferences = [...new Set([...(lastRequest.withoutPreferences ?? []), ...keys])];
      void send({ ...lastRequest, withoutPreferences });
    },
    /** Leave the plans: a ranking still on its way is stopped and its answer ignored. */
    abandonRerank: () => {
      if (state.rerankId === null) return;
      cancel();
      dispatch({ type: 'rerankAbandoned' });
    },
    /** Forget the answer, and ignore one still on its way. The typed text stays. */
    clear: () => {
      cancel();
      dispatch({ type: 'cleared' });
    },
  };
}

export type Ask = ReturnType<typeof useAsk>;
