import { useState } from 'react';
import type { ProposalRef } from '@wayfinder/shared';

/** Saving one plan of an answer replaces the others, so they can no longer be confirmed. */
export function useSaving() {
  const [savedId, setSavedId] = useState<string | null>(null);
  return {
    anySaved: savedId !== null,
    canConfirm: ({ proposalId }: ProposalRef) => savedId === null || savedId === proposalId,
    saved: ({ proposalId }: ProposalRef) => setSavedId(proposalId),
  };
}

export type Saving = ReturnType<typeof useSaving>;
