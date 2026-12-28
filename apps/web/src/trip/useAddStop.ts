// Adding one stop to a trip under way: the question, the proposal and the decision. Navigation does
// not wait for any of it. The text stays in the field until a stop is added, and is kept nowhere.
// The answer to a spoken question is also said out loud.
import { useEffect, useRef, useState } from 'react';
import type { TripChange, TripChangeRequest, TripChangeResponse } from '@wayfinder/shared';
import {
  confirmTripChange,
  proposeTripChange,
  rejectProposal,
  toApiError,
  type ApiError,
} from '../api';
import { confirmWith } from '../confirmation';
import { ALOUD } from '../lib/copy';
import { answerAloud } from '../voice/answerAloud';

export type Proposed = Extract<TripChangeResponse, { kind: 'proposal' }>;

export function useAddStop(
  tripId: string,
  /**
   * The user is at a stop, where none can be added. How many stops the trip has. `revision` goes up
   * when one is added, reached or left, and not when only the route changes.
   */
  { arrived, stopCount, revision }: { arrived: boolean; stopCount: number; revision: number },
  onAdded: (change: TripChange) => void,
  /** Says these sentences, unless the user is at a stop by then. */
  speak: (sentences: readonly string[]) => void,
) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [answer, setAnswer] = useState<TripChangeResponse | null>(null);
  const [failed, setFailed] = useState<{ error: ApiError; again?: () => void } | null>(null);
  // `again` is missing when only a new question can help.
  const [busy, setBusy] = useState<false | 'asking' | 'saving' | 'checking'>(false);
  /** The user arrived, or the stops changed, before this one was added. Kept until they ask again. */
  const [missed, setMissed] = useState<false | 'trip_same' | 'trip_changed' | 'stops_changed'>(
    false,
  );
  /** "Add this stop" was tapped and no answer came: the stop may be saved. Until that is decided. */
  const [unknown, setUnknown] = useState(false);
  /** The user did not want the stop any more, and it was saved already. */
  const [already, setAlready] = useState(false);
  /** The proposal that is too old to be confirmed. */
  const [overId, setOverId] = useState<string | null>(null);
  /** When the one on the card gets too old, by this device's clock. */
  const goodUntil = useRef(0);
  /** More stops than this do not say whose they are: another tab may have added one. */
  const stopsWhenAsked = useRef(stopCount);
  /** What "without your preferences" repeats. In memory only, like the text. */
  const lastRequest = useRef<TripChangeRequest | null>(null);
  /** The words that were sent last. Only these are cleared when a stop is added. */
  const sentText = useRef('');
  /** The words that came from the microphone. Empty once the user types. */
  const spokenText = useRef('');
  /** The last question was spoken, so what comes of it is too. */
  const aloud = useRef(false);
  /** The proposal whose lost answer was asked for at a stop. By itself the app does that once. */
  const checked = useRef<string | null>(null);
  /** The question under way. An answer to another one is dropped. */
  const asking = useRef<AbortController | null>(null);
  // State changes only with the next render, which is too late for a second click.
  const saving = useRef(false);
  /** For what comes after an answer: the user may be somewhere else by then. */
  const now = useRef({ arrived, unknown, left: false });
  now.current = { ...now.current, arrived, unknown };

  useEffect(() => {
    now.current.left = false;
    return () => {
      now.current.left = true;
      asking.current?.abort();
    };
  }, []);

  // An answer that was made for other stops is wrong about the order and the times. The server would
  // refuse it too. Not while the change can be this very stop.
  useEffect(() => {
    if (arrived || unknown || (busy !== 'asking' && (busy || answer?.kind !== 'proposal'))) return;
    stopAsking();
    clear();
    setMissed('stops_changed');
    say([ALOUD.stopsChanged]);
  }, [revision]);

  // The server refuses the proposal from then on.
  useEffect(() => {
    if (answer?.kind !== 'proposal') return;
    const { proposalId } = answer.proposal;
    const timer = window.setTimeout(() => setOverId(proposalId), goodUntil.current - Date.now());
    return () => window.clearTimeout(timer);
  }, [answer]);

  // The server refuses the proposal from now on. A confirmation under way is answered first.
  useEffect(() => {
    if (!arrived || busy === 'saving' || busy === 'checking') return;
    if (answer?.kind === 'proposal' && failed && !again) {
      // The user tapped "Add this stop", and the answer may be lost. The same key gives it again.
      // If nothing was saved, the server refuses, because the user is at a stop.
      if (checked.current === answer.proposal.proposalId) return;
      checked.current = answer.proposal.proposalId;
      void add(answer);
      return;
    }
    const refused = failed !== null && !failed.again;
    if (answer?.kind !== 'proposal' && !refused && busy !== 'asking') return;
    stopAsking();
    clear();
    setMissed(stopCount === stopsWhenAsked.current ? 'trip_same' : 'trip_changed');
  }, [arrived, busy, answer, failed]);

  async function ask(request: TripChangeRequest): Promise<void> {
    if (saving.current) return;
    asking.current?.abort();
    const mine = (asking.current = new AbortController());
    stopsWhenAsked.current = stopCount;
    lastRequest.current = request;
    if ('text' in request) sentText.current = request.text;
    aloud.current = 'text' in request && request.text === spokenText.current;
    setBusy('asking');
    setMissed(false);
    setAlready(false);
    setAnswer(null);
    setFailed(null);
    const askedAt = Date.now();
    try {
      const next = await proposeTripChange(tripId, request, mine.signal);
      if (!mine.signal.aborted) show(next, askedAt);
    } catch (err) {
      if (!mine.signal.aborted) {
        const error = toApiError(err);
        setFailed({ error, again: () => void ask(request) });
        say([error.message]);
      }
    } finally {
      if (asking.current === mine) {
        asking.current = null;
        setBusy(false);
      }
    }
  }

  /** Shows an answer and says it. `askedAt`: its request left then, so its figures are not older. */
  function show(next: TripChangeResponse, askedAt: number): void {
    if (next.kind === 'proposal') {
      // Both times are the server's. The clock of this device can be wrong.
      const { proposal, change } = next;
      const lasts = Date.parse(proposal.expiresAt) - Date.parse(change.asOfIso);
      goodUntil.current = askedAt + lasts;
    }
    setUnknown(false);
    setOverId(null);
    setAnswer(next);
    say(answerAloud(next));
  }

  /** The stop is part of the trip now. */
  function wasAdded(change: TripChange): void {
    setUnknown(false);
    setAnswer(null);
    setText((words) => (words === sentText.current ? '' : words));
    onAdded(change);
    say([ALOUD.added]);
  }

  async function add({ proposal, change }: Proposed): Promise<void> {
    if (saving.current) return;
    const askedAt = Date.now();
    // Also when the device slept and the timer has not run. To find out, it is asked in any case.
    if (!now.current.unknown && askedAt >= goodUntil.current) {
      setOverId(proposal.proposalId);
      return;
    }
    saving.current = true;
    setBusy('saving');
    setFailed(null);
    try {
      const confirmed = await confirmWith(proposal, (ref, key) =>
        confirmTripChange(tripId, ref, key),
      );
      if ('kind' in confirmed) {
        // Nothing was saved: the new figures are for the user to decide on, like the first ones.
        show(confirmed, askedAt);
        return;
      }
      setOpen(false);
      wasAdded(change);
    } catch (err) {
      const error = toApiError(err);
      if (error.code === 'proposal_consumed') {
        setOpen(false);
        wasAdded(change);
        return;
      }
      // Another try can work only for the same proposal, and only when it is still good.
      const canRepeat = !GONE.has(error.code);
      if (!canRepeat) setAnswer(null);
      // Once it is not known, only an answer about this proposal decides it.
      const lost = canRepeat && (now.current.unknown || MAYBE_SAVED.has(error.code));
      setUnknown(lost);
      const again = () => void add({ kind: 'proposal', proposal, change });
      setFailed(canRepeat ? { error, again } : { error });
      say(lost ? [error.message, ALOUD.unknown] : [error.message]);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  function say(sentences: readonly string[]): void {
    if (aloud.current) speak(sentences);
  }

  /**
   * Gives the proposal back, then `goOn`. The server forgets it by itself too, so nobody waits for
   * this, unless the stop may be saved: a proposal that is given back can never be saved, and one
   * that was saved cannot be given back. So the answer decides it, and nothing is added by asking.
   */
  async function drop(proposed: Proposed, goOn: () => void, onSaved?: () => void): Promise<void> {
    const { proposal, change } = proposed;
    if (!now.current.unknown) {
      void rejectProposal(proposal.proposalId).catch(() => undefined);
      goOn();
      return;
    }
    if (saving.current) return;
    saving.current = true;
    setBusy('checking');
    setFailed(null);
    try {
      const code = await rejectProposal(proposal.proposalId).then(
        () => null,
        (err: unknown) => {
          const error = toApiError(err);
          if (!GONE.has(error.code)) throw error;
          return error.code;
        },
      );
      if (now.current.left) return;
      if (code === 'proposal_consumed') {
        wasAdded(change);
        setAlready(true);
        onSaved?.();
        return;
      }
      setUnknown(false);
      goOn();
    } catch (err) {
      const again = () => void drop(proposed, goOn, onSaved);
      setFailed({ error: toApiError(err), again });
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  /** "Keep my trip". */
  function keep(proposed: Proposed): void {
    void drop(proposed, close, () => setOpen(false));
  }

  /** "Ask for something else". The words of the old question stay until there are new ones. */
  function askElse(proposed: Proposed, listen: () => void): void {
    void drop(proposed, () => {
      clear();
      if (!now.current.arrived) listen();
    });
  }

  /** Other words are another question: the answer to the last one goes, also to one from a button. */
  function edit(words: string, spoken = false): void {
    setText(words);
    spokenText.current = spoken ? words : '';
    clear();
    stopAsking();
  }

  function stopAsking(): void {
    asking.current?.abort();
    asking.current = null;
    setBusy(false);
  }

  function clear(): void {
    setAnswer(null);
    setFailed(null);
  }

  function close(): void {
    stopAsking();
    clear();
    setMissed(false);
    setOpen(false);
  }

  const over = answer?.kind === 'proposal' && answer.proposal.proposalId === overId;
  /** The same question, for new figures. Not while the stop may be saved. */
  const again =
    over && !unknown
      ? () => {
          if (lastRequest.current) void ask(lastRequest.current);
        }
      : null;
  const blockedBy = answer?.kind === 'cannot_change' ? answer.blockedBy : undefined;
  /** The saved preferences ruled every place out: the same question without them. */
  const lookWithout =
    blockedBy &&
    (() => {
      const request = lastRequest.current;
      if (!request) return;
      const without = new Set([...(request.withoutPreferences ?? []), ...blockedBy]);
      void ask({ ...request, withoutPreferences: [...without] });
    });

  return {
    lookWithout,
    open,
    text,
    /** These words were a question already. */
    asked: text !== '' && text === sentText.current,
    answer,
    failed,
    busy,
    missed,
    unknown,
    already,
    /** The card is too old to add its stop. */
    over,
    again,
    setText: edit,
    show: () => {
      setAlready(false);
      setOpen(true);
    },
    close,
    ask: (request: TripChangeRequest) => void ask(request),
    /** Its answer is not wanted any more. */
    stopAsking,
    askElse,
    add: (proposed: Proposed) => void add(proposed),
    keep,
  };
}

/** No answer about the stop itself: it may be saved. Any other answer says that it is not. */
const MAYBE_SAVED: ReadonlySet<string> = new Set([
  'unreachable',
  'internal_error',
  'db_unavailable',
  'idempotency_in_progress',
]);

/** After these the proposal can never be confirmed. */
const GONE: ReadonlySet<string> = new Set([
  'trip_changed',
  'trip_not_found',
  'proposal_not_found',
  'proposal_consumed',
  'proposal_superseded',
  'proposal_rejected',
  'proposal_expired',
  'plan_mismatch',
  'idempotency_key_reused',
]);
