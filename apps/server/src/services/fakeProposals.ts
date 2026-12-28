// ProposalCreator for tests and evals that have no database. It builds the real payload and digest,
// so a plan that could not be stored fails here too.
import { randomUUID } from 'node:crypto';
import type { ProposalRef } from '@wayfinder/shared';
import type { Clock } from '../clock.js';
import type { RefStore } from '../refs/refStore.js';
import type { CallGuard } from './navigation.js';
import {
  buildProposal,
  proposalExpiry,
  proposalRef,
  type ProposalCreator,
  type ProposalInput,
  type ProposalPayload,
} from './proposals.js';

export class FakeProposals implements ProposalCreator {
  readonly created: ProposalPayload[] = [];

  constructor(private readonly deps: { refs: RefStore; clock: Clock; timeZone: string }) {}

  async createFromRoute(input: ProposalInput, guard?: CallGuard): Promise<ProposalRef> {
    const [created] = await this.createGroup(input, [input], guard);
    if (!created) throw new Error('no proposal was created');
    return created;
  }

  createGroup(
    { userId, sessionId }: { userId: string; sessionId: string },
    plans: readonly Omit<ProposalInput, 'userId' | 'sessionId'>[],
    guard?: CallGuard,
  ): Promise<ProposalRef[]> {
    const { refs, clock, timeZone } = this.deps;
    const built = plans.map((plan) =>
      buildProposal(refs, timeZone, { ...plan, userId, sessionId }),
    );
    if (guard?.decide) guard.decide();
    else guard?.assertActive();
    this.created.push(...built.map(({ payload }) => payload));
    const expiresAt = proposalExpiry(clock());
    return Promise.resolve(built.map((proposal) => proposalRef(randomUUID(), proposal, expiresAt)));
  }
}
