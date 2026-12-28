// Confirming a proposal, without React, so that keys, retries and messages can be tested.
import type { ConfirmProposalResponse, ProposalRef } from '@wayfinder/shared';
import { confirmProposal, toApiError, type ApiErrorCode } from './api';
import { forgetRequest } from './thisTab';

const RETRIES = 3;
const RETRY_DELAY_MS = 400;

const keys = new Map<string, string>();

/** One Idempotency-Key per proposal or other action, also after an error or when its view is drawn again. */
export function keyFor(action: string): string {
  let key = keys.get(action);
  if (!key) keys.set(action, (key = crypto.randomUUID()));
  return key;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * `proposal` is the one that came with the plan on screen. While the same request is still being
 * processed, for example after a double click, this waits for its answer instead of failing.
 */
export async function confirmTrip(
  proposal: ProposalRef,
  send: (proposal: ProposalRef, key: string) => Promise<ConfirmProposalResponse> = confirmProposal,
  sleep?: (ms: number) => Promise<void>,
): Promise<ConfirmProposalResponse> {
  const saved = await confirmWith(proposal, send, sleep);
  forgetRequest(); // the words were for this trip
  return saved;
}

/** The same for any proposal, whatever its confirmation answers. */
export async function confirmWith<T>(
  proposal: ProposalRef,
  send: (proposal: ProposalRef, key: string) => Promise<T>,
  sleep: (ms: number) => Promise<void> = wait,
): Promise<T> {
  for (let retries = 0; ; retries++) {
    try {
      return await send(proposal, keyFor(proposal.proposalId));
    } catch (err) {
      const busy = toApiError(err).code === 'idempotency_in_progress';
      if (!busy || retries === RETRIES) throw err;
      await sleep(RETRY_DELAY_MS);
    }
  }
}

/** Set when this plan can never be confirmed, so trying again is pointless. */
export function finalProblem(code: ApiErrorCode): string | null {
  switch (code) {
    case 'proposal_consumed':
      return 'This plan was already saved. You can find it in History.';
    case 'proposal_not_found':
    case 'proposal_superseded':
    case 'proposal_rejected':
    case 'proposal_expired':
    case 'plan_mismatch':
    case 'idempotency_key_reused':
      return 'This plan changed or expired, please plan again.';
    default:
      return null;
  }
}

/** The plan changed or expired on the server: only planning again helps. */
export function isPlanGone(code: ApiErrorCode): boolean {
  return finalProblem(code) !== null && code !== 'proposal_consumed';
}
