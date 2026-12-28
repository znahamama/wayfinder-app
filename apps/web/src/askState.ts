// The state of the Ask panel, without React or the network, so every transition can be tested.
import type {
  Objective,
  PlanStep,
  PlanTurnRequest,
  PlanTurnResponse,
  Selection,
} from '@wayfinder/shared';
import type { ApiError } from './api';
import { NO_FACTS, withStep, type PlanningFacts } from './planning/planningFacts';

/** The server's grounded phrase for the AI-free search. Never the request itself. */
interface Prefill {
  id: string;
  text: string;
}

export interface RerankRequest {
  solveId: string;
  objective: Objective;
}

export interface AskState {
  text: string;
  /** The request whose answer is awaited. An answer to any other request is ignored. */
  pendingId: string | null;
  /** What the server has told about that request so far. Gone with it. */
  facts: PlanningFacts;
  response: PlanTurnResponse | null;
  error: ApiError | null;
  /** What Retry and a choice repeat. */
  lastRequest: PlanTurnRequest | null;
  /** Outlives the answer, so picking a place or asking again does not reset the search box. */
  prefill: Prefill | null;
  /** The answer stays on screen while its plans are ranked again, and when that fails. */
  rerankId: string | null;
  rerankProblem: string | null;
  /** The server's own words, where `rerankProblem` is shorter. For "How we chose". */
  rerankDetails: string | null;
  /** What Retry repeats after a ranking that could not be checked. Null when that is no use. */
  rerankRetry: RerankRequest | null;
  /** The ranking could not be redone because its figures are too old: only planning again helps. */
  rerankStale: boolean;
  /** The plan on screen came from ranking again, not from the assistant. */
  rankedAgain: boolean;
}

export type AskAction =
  | { type: 'edited'; text: string }
  | { type: 'sent'; id: string; request: PlanTurnRequest }
  | { type: 'stepped'; id: string; step: PlanStep }
  | { type: 'answered'; id: string; response: PlanTurnResponse }
  | { type: 'failed'; id: string; error: ApiError }
  | { type: 'reranking'; id: string; request: RerankRequest }
  | { type: 'reranked'; id: string; response: PlanTurnResponse }
  | { type: 'rerankFailed'; id: string; error: ApiError; request: RerankRequest }
  /** The user left the plans: an answer to the ranking still on its way is ignored. */
  | { type: 'rerankAbandoned' }
  | { type: 'cleared' };

/** Nothing is said about the plan on screen: it may have been replaced. */
export const OUTCOME_UNKNOWN =
  'The new ranking may or may not have been saved. If Confirm fails, plan again.';

export const INITIAL: AskState = {
  text: '',
  pendingId: null,
  facts: NO_FACTS,
  response: null,
  error: null,
  lastRequest: null,
  prefill: null,
  rerankId: null,
  rerankProblem: null,
  rerankDetails: null,
  rerankRetry: null,
  rerankStale: false,
  rankedAgain: false,
};

export function askReducer(state: AskState, action: AskAction): AskState {
  const idle = {
    ...state,
    pendingId: null,
    facts: NO_FACTS,
    response: null,
    error: null,
    rerankId: null,
    rerankProblem: null,
    rerankDetails: null,
    rerankRetry: null,
    rerankStale: false,
    rankedAgain: false,
  };
  switch (action.type) {
    case 'edited': {
      // The question changed: an answer or a choice for the old one no longer applies. A finished
      // plan stays, because it is still the trip on the map.
      const { response } = state;
      const kept = response?.kind === 'clarification' ? null : response;
      return { ...idle, text: action.text, response: kept };
    }
    case 'sent':
      return { ...idle, pendingId: action.id, lastRequest: action.request };
    case 'stepped':
      if (action.id !== state.pendingId) return state;
      return { ...state, facts: withStep(state.facts, action.step) };
    case 'answered': {
      if (action.id !== state.pendingId) return state;
      const { response } = action;
      const { prefill } = state;
      const manual = response.kind === 'fallback' || response.kind === 'cannot_plan';
      return {
        ...idle,
        response,
        prefill: manual
          ? response.suggestedQuery
            ? { id: response.trace.traceId, text: response.suggestedQuery }
            : null
          : prefill,
      };
    }
    case 'failed': {
      if (action.id !== state.pendingId) return state;
      const { error } = action;
      const { lastRequest } = state;
      // The choices are dead, so Retry asks the question from the start.
      const retry =
        error.code === 'invalid_selection' && lastRequest
          ? { ...lastRequest, selections: undefined }
          : lastRequest;
      return { ...idle, error, lastRequest: retry };
    }
    case 'reranking':
      return {
        ...state,
        rerankId: action.id,
        rerankProblem: null,
        rerankDetails: null,
        rerankRetry: null,
        rerankStale: false,
      };
    case 'reranked': {
      if (action.id !== state.rerankId) return state;
      const { response } = action;
      if (response.kind === 'plan') return { ...idle, response, rankedAgain: true };
      // Nothing was replaced on the server either, so the answer shown can still be confirmed.
      let problem = 'The plans could not be ranked again, so nothing has changed.';
      let details: string | null = null;
      if (response.kind === 'stale') problem = response.message;
      if (response.kind === 'no_feasible_plan') {
        problem = 'We found no plan for this order, so nothing has changed.';
        details = [response.message, response.hint].filter(Boolean).join(' ');
      }
      return {
        ...state,
        rerankId: null,
        rerankProblem: problem,
        rerankDetails: details,
        rerankStale: response.kind === 'stale',
      };
    }
    case 'rerankFailed': {
      if (action.id !== state.rerankId) return state;
      const { code, message } = action.error;
      if (code === 'rerank_outcome_unknown') {
        return {
          ...state,
          rerankId: null,
          rerankProblem: OUTCOME_UNKNOWN,
          rerankRetry: action.request,
        };
      }
      // These plans are gone for good. Anything else may work the next time.
      return code === 'solve_not_found'
        ? {
            ...state,
            rerankId: null,
            rerankProblem: 'These plans can no longer be ranked again. Nothing has changed.',
            rerankStale: true,
          }
        : {
            ...state,
            rerankId: null,
            rerankProblem: `The order has not changed. ${message}`,
            rerankRetry: action.request,
          };
    }
    case 'rerankAbandoned':
      return { ...state, rerankId: null };
    case 'cleared':
      // The request holds the start, which can be the position of the device.
      return { ...idle, lastRequest: null };
  }
}

/** The same question again, with one more choice. A new choice for an offer replaces the old one. */
export function withSelection(request: PlanTurnRequest, selection: Selection): PlanTurnRequest {
  const others = (request.selections ?? []).filter((s) => s.offerId !== selection.offerId);
  return { ...request, selections: [...others, selection] };
}
