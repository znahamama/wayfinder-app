// What can be done about the preferences of the answer on screen. Handed down as a context, so that
// the plan screens in between need to know nothing about it.
import { createContext, use } from 'react';
import type { PreferenceInput, PreferenceKey } from '@wayfinder/shared';

export interface PreferenceActions {
  /** Asks the same request again and leaves these out. They stay saved. */
  planWithout: (keys: PreferenceKey[]) => void;
  /** With no plan: the ones that are the reason. */
  blockedBy: readonly PreferenceKey[];
  /** Named in the request and not saved. */
  canRemember: readonly PreferenceInput[];
}

export const PreferenceActionsContext = createContext<PreferenceActions | null>(null);
export const usePreferenceActions = () => use(PreferenceActionsContext);
