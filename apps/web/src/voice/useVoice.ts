// Speaking the request instead of typing it. The words go into the field, after what is there, and
// nothing is sent from here. The browser ends at a pause; speaking again adds more.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { VOICE_CUT, VOICE_NOTHING_HEARD, voiceProblem } from '../lib/copy';
import { append, heard, speechApi, type Recognition } from './speech';

/** The longest time for one go. */
export const LISTEN_MS = 15_000;
/** A browser that was told to stop and does not say that it did. */
export const STOP_MS = 2_000;

/** asking: how it works is on screen. starting: the browser may be asking for the microphone. */
export type VoiceState = 'off' | 'asking' | 'starting' | 'listening';

interface Session {
  recognition: Recognition;
  /** The text of the field when it began. It is there again when no words come. */
  original: string;
  /** What the new words come after. */
  before: string;
  settled: string;
  all: string;
  /** Words of this session are in the field. */
  wrote: boolean;
  /** It ended at a time limit, not at a pause of the user. */
  cutShort: boolean;
  problem: string | null;
  timer: number | undefined;
}

export function useVoice(props: {
  text: string;
  /** `spoken`: false when no words were left and the text from before is back. */
  setText: (text: string, spoken: boolean) => void;
  /** The most characters that the field takes. */
  limit: number;
  /** False while the field is not on screen. */
  active: boolean;
  announce: (message: string) => void;
  /** The text in the field is an old question: new words take its place. */
  replaces?: boolean;
  /** The line for words that may not be all that was said. */
  unsure?: string;
  /**
   * Listening is over, and the words are in the field. `whole`: there are words, all of them are
   * settled, and nothing went wrong or was cut off. Nor in the words from before that are still in
   * the field, until the user has sent them. Not after `end`.
   */
  onDone: (whole: boolean) => void;
}) {
  const { text, limit, active, announce } = props;
  const [state, setState] = useState<VoiceState>('off');
  const [message, setMessage] = useState<string | null>(null);
  const [done, setDone] = useState(0);
  /** In memory only: after a reload it is asked again. */
  const agreed = useRef(false);
  const session = useRef<Session | null>(null);
  const whole = useRef(false);
  /** The field holds spoken words that may be wrong or cut off, and the user has not sent them. */
  const unsure = useRef(false);
  if (text === '') unsure.current = false;
  const shown = useRef(text);
  shown.current = text;

  /** From here on, whatever the browser still reports is ignored. */
  function release(): void {
    const old = session.current;
    if (!old) return;
    session.current = null;
    window.clearTimeout(old.timer);
    const { recognition } = old;
    recognition.onstart = recognition.onresult = recognition.onerror = recognition.onend = null;
    recognition.abort();
  }

  /** The user goes on in another way. The text stays as it is on screen. */
  function end(): void {
    if (session.current) isSure(session.current, false);
    release();
    setState('off');
    setMessage(null);
  }

  /** Whether all that is in the field now is what the user said or typed. */
  function isSure({ wrote, before }: Session, certain: boolean): boolean {
    if (wrote) unsure.current = !certain || (before !== '' && unsure.current);
    return !unsure.current;
  }

  function finish(problem: string | null, certain = false): void {
    const now = session.current;
    const isWhole = now !== null && isSure(now, problem === null && certain);
    release();
    setState('off');
    whole.current = problem === null && isWhole;
    const line = problem ?? (isWhole ? null : props.unsure);
    if (line) {
      setMessage(line);
      announce(line);
    }
    setDone((n) => n + 1);
  }

  function listen(): void {
    const Api = speechApi();
    if (!Api) return;
    release();
    setMessage(null);
    // Emptied first, or the same words would not be announced again.
    announce('');
    const recognition = new Api();
    const now: Session = {
      recognition,
      original: text,
      before: props.replaces ? '' : text,
      settled: '',
      all: '',
      wrote: false,
      cutShort: false,
      problem: null,
      timer: undefined,
    };
    session.current = now;
    let cut = false;
    const write = (words: string) => {
      const spoken = words.trim() !== '';
      now.wrote = spoken;
      const full = spoken ? append(now.before, words) : now.original;
      cut = full.length > limit;
      setMessage(cut ? VOICE_CUT : null);
      const next = full.slice(0, limit);
      // Setting a text is an edit, which drops an answer: only for a real change.
      if (next !== shown.current) {
        shown.current = next;
        props.setText(next, spoken);
      }
    };

    recognition.lang = navigator.language || 'en-US';
    recognition.interimResults = true;
    recognition.continuous = false;
    // Also for an event that was on its way when it was let go.
    const current = () => session.current === now;
    recognition.onstart = () => {
      if (!current()) return;
      setState('listening');
      now.timer = window.setTimeout(() => {
        now.cutShort = true;
        stop();
      }, LISTEN_MS);
    };
    recognition.onresult = (event) => {
      if (!current()) return;
      const { settled, all } = heard(event);
      now.settled = settled;
      now.all = all;
      write(all);
    };
    recognition.onerror = ({ error }) => {
      if (!current()) return;
      now.problem = voiceProblem(error);
      // Words that were not settled may be wrong. The others, and what was typed, stay.
      write(now.settled);
      expectEnd(now);
    };
    recognition.onend = () => {
      if (!current()) return;
      const [settled, all] = [now.settled.trim(), now.all.trim()];
      const problem = now.problem ?? (cut ? VOICE_CUT : all === '' ? VOICE_NOTHING_HEARD : null);
      finish(problem, !now.cutShort && settled === all);
    };
    setState('starting');
    try {
      recognition.start();
    } catch {
      finish(voiceProblem(null));
    }
  }

  /** It has to end now, also when the browser does not say so. */
  function expectEnd(now: Session): void {
    window.clearTimeout(now.timer);
    now.timer = window.setTimeout(() => {
      now.cutShort = true;
      now.recognition.onend?.();
    }, STOP_MS);
  }

  function stop(): void {
    const now = session.current;
    if (!now) return;
    expectEnd(now);
    now.recognition.stop();
  }

  // Before the next event of the browser can come in.
  useLayoutEffect(() => {
    if (!active) end();
  }, [active]);
  useEffect(() => release, []);
  // Once the last words are in the field.
  useEffect(() => {
    if (done > 0) props.onDone(whole.current);
  }, [done]);

  return {
    state,
    message,
    supported: speechApi() !== null,
    /** The next press shows how it works first. */
    willAsk: !agreed.current,
    /** The microphone button. */
    press: () => {
      if (state === 'listening') stop();
      else if (state !== 'off') end();
      else if (agreed.current) listen();
      else {
        setMessage(null);
        setState('asking');
      }
    },
    agree: () => {
      agreed.current = true;
      listen();
    },
    end,
    /** The user has read the words in the field and sent them. */
    checked: () => {
      unsure.current = false;
    },
  };
}

export type Voice = ReturnType<typeof useVoice>;
