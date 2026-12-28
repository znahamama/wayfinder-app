// The proposal and trip endpoints as a client uses them.
import { randomUUID } from 'node:crypto';
import { ErrorEnvelope, MeResponse, ProposalRef } from '@wayfinder/shared';
import { previewTo, type TestSession } from './helpers.js';

/** A pending proposal from the AI-free path. */
export async function proposeTo(session: TestSession, ...queries: string[]): Promise<ProposalRef> {
  const { routeRef } = await previewTo(session, ...queries);
  const res = await session.post('/proposals', { routeRef });
  if (res.status !== 201) throw new Error(`no proposal: ${JSON.stringify(res.body)}`);
  return ProposalRef.parse(res.body);
}

/** Sends at once, so that several can be in flight together. */
export function confirm(
  session: TestSession,
  { proposalId, planDigest }: ProposalRef,
  key: string = randomUUID(),
) {
  return session
    .post(`/proposals/${proposalId}/confirm`, { planDigest })
    .set('Idempotency-Key', key)
    .then((res) => res);
}

/** Saves a trip and returns its id. */
export async function saveTrip(session: TestSession, ...queries: string[]): Promise<string> {
  const res = await confirm(session, await proposeTo(session, ...queries));
  if (res.status !== 201) throw new Error(`not saved: ${JSON.stringify(res.body)}`);
  return (res.body as { tripId: string }).tripId;
}

export async function userIdOf(session: TestSession): Promise<string> {
  return MeResponse.parse((await session.get('/me')).body).userId;
}

/** "409 proposal_consumed", or "201" for a success. */
export function outcome(res: { status: number; body: unknown }): string {
  const error = ErrorEnvelope.safeParse(res.body);
  return error.success ? `${res.status} ${error.data.error.code}` : String(res.status);
}
