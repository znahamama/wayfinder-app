// Suggestions while the user types a place (UX-03), for one search box. Google's texts live here, in
// component memory: only a suggestion's ref and its token are ever sent back. No suggestions is not
// an error, so nothing is said about it.
import { useEffect, useRef, useState } from 'react';
import type { Candidate, Origin, PlaceSuggestion } from '@wayfinder/shared';
import { ApiError, pickSuggestion, suggestPlaces, toApiError } from './api';

export const SUGGEST_DELAY_MS = 300;
/** As long as the server keeps them. */
export const SUGGESTIONS_TTL_MS = 5 * 60_000;
const MIN_INPUT = 3;

interface List {
  items: PlaceSuggestion[];
  /** The one they were asked for with. A pick must name the same one. */
  sessionToken: string;
  arrivedAt: number;
  open: boolean;
  /** The highlighted option. */
  active: number | null;
}

const isExpired = ({ arrivedAt }: List) => Date.now() - arrivedAt >= SUGGESTIONS_TTL_MS;

export function useSuggestions(props: {
  near?: Origin;
  onPicking: () => void;
  onPicked: (candidate: Candidate) => void;
  onFailed: (error: ApiError) => void;
}) {
  const [list, setList] = useState<List | null>(null);
  const [announcement, setAnnouncement] = useState('');
  // Timers and answers must see the props of the latest render, not those of an old one.
  const latestProps = useRef(props);
  latestProps.current = props;
  /** Of one typing session. Null until the user types, and again after a pick or a search. */
  const token = useRef<string | null>(null);
  const latest = useRef(0);
  const delay = useRef<number>(undefined);
  const asking = useRef<AbortController | null>(null);
  const expiry = useRef<number>(undefined);
  const picking = useRef<{ ref: string; controller: AbortController } | null>(null);

  function stopAsking(): void {
    latest.current += 1;
    window.clearTimeout(delay.current);
    asking.current?.abort();
    asking.current = null;
  }

  function dropPick(): void {
    picking.current?.controller.abort();
    picking.current = null;
  }

  function remove(): void {
    window.clearTimeout(expiry.current);
    setList(null);
    setAnnouncement('');
  }

  useEffect(
    () => () => {
      stopAsking();
      dropPick();
      window.clearTimeout(expiry.current);
    },
    [],
  );

  /** Call it from the input's change event only: nothing but typing asks for suggestions. */
  function typed(text: string): void {
    stopAsking();
    dropPick();
    token.current ??= crypto.randomUUID();
    const sessionToken = token.current;
    const input = text.trim();
    if (input.length < MIN_INPUT) return remove();
    // The old list stays until the next answer, so that nothing moves.
    setList((shown) => shown && { ...shown, active: null });
    setAnnouncement('');
    delay.current = window.setTimeout(() => void ask(input, sessionToken), SUGGEST_DELAY_MS);
  }

  async function ask(input: string, sessionToken: string): Promise<void> {
    const request = ++latest.current;
    const controller = new AbortController();
    asking.current = controller;
    const { near } = latestProps.current;
    const items = await suggestPlaces({ input, sessionToken, near }, controller.signal);
    if (request !== latest.current) return;
    remove();
    if (items.length === 0) return;
    setList({ items, sessionToken, arrivedAt: Date.now(), open: true, active: null });
    setAnnouncement(items.length === 1 ? '1 suggestion' : `${items.length} suggestions`);
    expiry.current = window.setTimeout(remove, SUGGESTIONS_TTL_MS);
  }

  /** False when there is nothing to pick any more. */
  function pick(index: number): boolean {
    const item = list?.items[index];
    if (!list || !item) return false;
    if (isExpired(list)) {
      remove();
      return false;
    }
    if (picking.current?.ref !== item.suggestionRef) {
      setList({ ...list, active: index });
      void load(item.suggestionRef, list.sessionToken);
    }
    return true;
  }

  async function load(suggestionRef: string, sessionToken: string): Promise<void> {
    stopAsking();
    dropPick();
    token.current = null;
    const current = { ref: suggestionRef, controller: new AbortController() };
    picking.current = current;
    latestProps.current.onPicking();
    let result: Candidate | ApiError;
    try {
      result = await pickSuggestion({ suggestionRef, sessionToken }, current.controller.signal);
    } catch (err) {
      result = toApiError(err);
    }
    if (picking.current !== current) return;
    picking.current = null;
    remove();
    if (!(result instanceof ApiError)) return latestProps.current.onPicked(result);
    // Only the suggestion is stale here: the user's picks are not, so this is no `onExpired`.
    latestProps.current.onFailed(
      result.code === 'ref_not_found'
        ? new ApiError(result.code, 'That suggestion has expired. Search again.')
        : result,
    );
  }

  /** Moves the highlight around the list, and opens a closed one. False without a list. */
  function move(step: 1 | -1): boolean {
    if (!list || (!list.open && step === -1)) return false;
    if (isExpired(list)) {
      remove();
      return false;
    }
    const { items, open, active } = list;
    const from = (open ? active : null) ?? (step === 1 ? -1 : items.length);
    setList({ ...list, open: true, active: (from + step + items.length) % items.length });
    return true;
  }

  /** Hides the list, and drops one that is still on its way. A pick that is loading goes on. */
  function close(): void {
    stopAsking();
    setList((shown) => shown && { ...shown, open: false, active: null });
  }

  /** The user searches, or has picked a result: this typing session is over. */
  function reset(): void {
    stopAsking();
    dropPick();
    token.current = null;
    remove();
  }

  const shown = list?.open ? list : null;
  return {
    items: shown?.items ?? null,
    active: shown?.active ?? null,
    announcement,
    typed,
    pick,
    move,
    close,
    reset,
  };
}
