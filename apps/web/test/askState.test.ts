// [F14] Only the answer to the current question may be shown or acted on.
import { describe, expect, it } from 'vitest';
import type { PlanTurnRequest, PlanTurnResponse } from '@wayfinder/shared';
import { ApiError } from '../src/api';
import { INITIAL, askReducer, withSelection, type AskAction, type AskState } from '../src/askState';

const request: PlanTurnRequest = {
  text: 'to A',
  origin: { kind: 'place', ref: 'o' },
  selections: [{ offerId: 'of_1', slot: 'destination', ref: 'a' }],
};
const response = (kind: string, extra = {}) =>
  ({ kind, trace: { traceId: 't' }, ...extra }) as unknown as PlanTurnResponse;
const after = (...actions: AskAction[]): AskState => actions.reduce(askReducer, INITIAL);
const sent = (id: string): AskAction => ({ type: 'sent', id, request });

describe('askReducer', () => {
  it('ignores the answer to an older request', () => {
    const late: AskAction = { type: 'answered', id: '1', response: response('plan') };
    expect(after(sent('1'), sent('2'), late)).toMatchObject({ pendingId: '2', response: null });
    const lateError: AskAction = { type: 'failed', id: '1', error: new ApiError('no_route', '') };
    expect(after(sent('1'), sent('2'), lateError).error).toBeNull();
  });

  it('cancels a pending request and an open clarification when the text changes', () => {
    const edited: AskAction = { type: 'edited', text: 'to B' };
    const answer: AskAction = { type: 'answered', id: '1', response: response('clarification') };
    expect(after(sent('1'), edited, answer)).toMatchObject({ text: 'to B', response: null });
    expect(after(sent('1'), answer).response).not.toBeNull();
    expect(after(sent('1'), answer, edited).response).toBeNull();
    const plan: AskAction = { type: 'answered', id: '1', response: response('plan') };
    expect(after(sent('1'), plan, edited).response?.kind).toBe('plan'); // still the trip shown
  });

  it('prefills only a grounded suggestion, never the request itself', () => {
    const answered = (extra: object) =>
      after(sent('1'), { type: 'answered', id: '1', response: response('fallback', extra) });
    expect(answered({}).prefill).toBeNull();
    expect(answered({ suggestedQuery: 'A' }).prefill?.text).toBe('A');
  });

  it('keeps the plan while and after its plans are ranked again, until a new one arrives', () => {
    const plan = response('plan', { solveId: 'sv_1' });
    const shown = [sent('1'), { type: 'answered', id: '1', response: plan }] as AskAction[];
    const request = { solveId: 'sv_1', objective: 'fastest' } as const;
    const started: AskAction = { type: 'reranking', id: '2', request };
    expect(after(...shown, started)).toMatchObject({ response: plan, rerankId: '2' });

    const failed: AskAction = {
      type: 'rerankFailed',
      id: '2',
      error: new ApiError('provider_timeout', 'x'),
      request,
    };
    expect(after(...shown, started, failed)).toMatchObject({
      response: plan,
      rerankProblem: 'The order has not changed. x',
      rerankRetry: request,
    });
    const unknown = { ...failed, error: new ApiError('rerank_outcome_unknown', 'x') };
    expect(after(...shown, started, unknown)).toMatchObject({
      response: plan,
      rerankProblem:
        'The new ranking may or may not have been saved. If Confirm fails, plan again.',
      rerankRetry: request,
    });
    const gone = { ...failed, error: new ApiError('solve_not_found', 'x') };
    expect(after(...shown, started, gone)).toMatchObject({
      response: plan,
      rerankProblem: 'These plans can no longer be ranked again. Nothing has changed.',
      rerankRetry: null,
      rerankStale: true, // planning again is all that helps
    });

    const message = 'Times are out of date. Plan again to recheck.';
    const stale: AskAction = {
      type: 'reranked',
      id: '2',
      response: response('stale', { message }),
    };
    expect(after(...shown, started, stale)).toMatchObject({
      response: plan,
      rerankId: null,
      rerankProblem: message,
      rerankRetry: null,
    });

    const nothing = response('no_feasible_plan', { message: 'None fits.', hint: 'Plan again.' });
    const none: AskAction = { type: 'reranked', id: '2', response: nothing };
    expect(after(...shown, started, none)).toMatchObject({
      response: plan,
      rerankId: null,
      rerankProblem: 'We found no plan for this order, so nothing has changed.',
      rerankDetails: 'None fits. Plan again.', // word for word, for "How we chose"
    });

    const better = response('plan', { solveId: 'sv_1', objective: 'accessible_first' });
    const done: AskAction = { type: 'reranked', id: '2', response: better };
    expect(after(...shown, started, done)).toMatchObject({ response: better, rerankId: null });
    // Too late: the user has asked something else in the meantime.
    expect(after(...shown, started, sent('3'), done).response).toBeNull();
  });

  it('drops refused choices, so Retry asks from the start', () => {
    const refused = new ApiError('invalid_selection', 'x');
    const state = after(sent('1'), { type: 'failed', id: '1', error: refused });
    expect(state.lastRequest).toEqual({ text: request.text, origin: request.origin });
  });

  it('keeps one choice per offer', () => {
    const again = withSelection(request, { offerId: 'of_1', slot: 'destination', ref: 'b' });
    expect(again.selections).toEqual([{ offerId: 'of_1', slot: 'destination', ref: 'b' }]);
    const stop = withSelection(request, { offerId: 'of_2', slot: 'stop', ref: 's' });
    expect(stop.selections).toHaveLength(2);
  });

  it('drops a ranking still on its way once the plans are left, and keeps the plan', () => {
    const plan = response('plan', { solveId: 'sv_1' });
    const newer = response('plan', { solveId: 'sv_1', proposalId: 'new' });
    const request = { solveId: 'sv_1', objective: 'fastest' } as const;
    const left = after(
      sent('1'),
      { type: 'answered', id: '1', response: plan },
      { type: 'reranking', id: '2', request },
      { type: 'rerankAbandoned' },
    );
    expect(left).toMatchObject({ response: plan, rerankId: null });
    const late: AskAction = { type: 'reranked', id: '2', response: newer };
    expect(askReducer(left, late).response).toBe(plan);
    const lateError: AskAction = {
      type: 'rerankFailed',
      id: '2',
      error: new ApiError('rate_limited', 'x'),
      request,
    };
    expect(askReducer(left, lateError).rerankProblem).toBeNull();
  });

  it('says when a ranking was refused as out of date, and when a plan came from ranking', () => {
    const plan = response('plan', { solveId: 'sv_1' });
    const request = { solveId: 'sv_1', objective: 'shortest_distance' } as const;
    const shown: AskAction[] = [
      sent('1'),
      { type: 'answered', id: '1', response: plan },
      { type: 'reranking', id: '2', request },
    ];
    expect(after(...shown.slice(0, 2)).rankedAgain).toBe(false);
    const stale = response('stale', { message: 'Plan again.' });
    expect(after(...shown, { type: 'reranked', id: '2', response: stale })).toMatchObject({
      response: plan,
      rerankStale: true,
      rerankProblem: 'Plan again.',
    });
    const ranked = response('plan', { solveId: 'sv_1' });
    expect(after(...shown, { type: 'reranked', id: '2', response: ranked })).toMatchObject({
      response: ranked,
      rankedAgain: true,
      rerankStale: false,
    });
  });
});
