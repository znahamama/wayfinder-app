// Asks the server which start the request names, once the user has stopped writing or speaking for a
// moment. Each wording is answered once. A failure is no answer: all is as without it, and the same
// wording is asked about again when the user wants it, never by itself.
import { useEffect, useRef, useState } from 'react';
import type { StartInTextResponse } from '@wayfinder/shared';
import { readStart, toApiError } from './api';
import { startWords } from './lib/startWords';

export const START_DELAY_MS = 600;
/** After this, "Plan trip" no longer waits for it. */
export const START_TIMEOUT_MS = 6_000;

export function useStartInWords(props: {
  text: string;
  /** The field is on screen. Nothing is asked while it is not. */
  active: boolean;
  /** Refs of an earlier epoch are of no use. */
  epoch: number;
  /** Goes up when the user may have saved another place, or none any more. */
  savedVersion: number;
}) {
  const { text, active, epoch, savedVersion } = props;
  /** The text as it was when the user last stopped. */
  const [settled, settle] = useState('');
  const [answers, setAnswers] = useState<ReadonlyMap<string, StartInTextResponse>>(new Map());
  /** The wordings for which the server gave no answer. Each is left alone until the user asks again. */
  const [failures, setFailures] = useState<ReadonlySet<string>>(new Set());
  /** When the server wants to be asked again after a rate limit, which counts for every wording. */
  const notBefore = useRef(0);
  const words = startWords(settled);
  const idOf = (one: ReturnType<typeof startWords>) => one && `${epoch}:${one.key}`;
  const id = idOf(words);
  const answer = id === null ? undefined : answers.get(id);
  const failed = id !== null && failures.has(id);
  const asking = id !== null && answer === undefined && !failed;
  /** The user has changed the words since. */
  const changed = startWords(text)?.key !== words?.key;

  /** Forgets that these words failed, so that they are asked about once more. */
  function retry(of: string): void {
    const key = idOf(startWords(of));
    if (key === null || Date.now() < notBefore.current) return;
    setFailures((all) => (all.has(key) ? new Set([...all].filter((one) => one !== key)) : all));
  }

  /** The words were others for a moment. Written back to what failed, they are asked about again. */
  const wasChanged = useRef(false);
  useEffect(() => {
    if (changed) wasChanged.current = true;
    if (!active || !wasChanged.current) return;
    const timer = window.setTimeout(() => {
      if (!wasChanged.current) return; // "Plan trip" did not wait for this
      wasChanged.current = false;
      settle(text);
      retry(text);
    }, START_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [text, active, changed]);

  // "Home is not saved yet": it may be now. And what was saved may be another place, or gone.
  useEffect(() => {
    const isAboutSaved = ({ kind }: StartInTextResponse) =>
      kind === 'not_saved' || kind === 'saved';
    setAnswers((all) => new Map([...all].filter(([, one]) => !isAboutSaved(one))));
  }, [savedVersion]);

  useEffect(() => {
    if (!active || !asking) return;
    const controller = new AbortController();
    let dropped = false;
    const end = (keep: () => void) => {
      window.clearTimeout(timer);
      if (!dropped) keep();
      dropped = true;
    };
    const fail = () => setFailures((all) => new Set(all).add(id));
    const timer = window.setTimeout(() => {
      end(fail);
      controller.abort();
    }, START_TIMEOUT_MS);
    // Not sent at all: other words may have been refused a moment ago.
    if (Date.now() < notBefore.current) end(fail);
    else {
      readStart({ text: settled.trim() }, controller.signal).then(
        (found) => end(() => setAnswers((all) => new Map(all).set(id, found))),
        (err: unknown) =>
          end(() => {
            const { waitSeconds } = toApiError(err);
            if (waitSeconds) notBefore.current = Date.now() + waitSeconds * 1000;
            fail();
          }),
      );
    }
    return () => {
      dropped = true;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [active, asking, id]);

  return {
    phrase: words?.phrase ?? null,
    answer: answer ?? null,
    asking,
    /** The answer is about words that the user has changed since. */
    changed,
    /** Nothing about the text is open any more. */
    done: !changed && !asking,
    /** There was no answer to the words, and the server may be asked again now. */
    canRetry: () => failed && !changed && Date.now() >= notBefore.current,
    /** Does not wait for the user to stop. Words that failed are asked about again. */
    flush: () => {
      wasChanged.current = false;
      settle(text);
      retry(text);
    },
    /** The user chose these words. Those that are there already change nothing, but may have failed. */
    choose: (chosen: string) => {
      if (startWords(chosen)?.key === words?.key) retry(chosen);
    },
  };
}
