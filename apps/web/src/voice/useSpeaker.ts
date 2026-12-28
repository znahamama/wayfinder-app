// Reading an answer out loud, with a voice that is on this device: names of places do not leave it.
// The answer is always on the screen as well, so without such a voice nothing is lost.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { NO_OWN_VOICE, SPEECH_FAILED } from '../lib/copy';

/** Chromium had its voices after 1.6 s. An answer waits this long for them, and looks this often. */
export const VOICES_MS = 3_000;
const LOOK_MS = 100;
export const SPEAK_KEY = 'wayfinder.speakAnswers';

/** Any of these is the user going on. */
const CONTROLS = 'button, a, input, select, summary';

const synthesis = (): SpeechSynthesis | null =>
  (window as { speechSynthesis?: SpeechSynthesis }).speechSynthesis ?? null;

/** The sentences are English. `localService` is false for a voice that sends the text away. */
export function pickVoice(
  voices: readonly SpeechSynthesisVoice[],
  language: string,
): SpeechSynthesisVoice | null {
  const tag = (lang: string) => lang.replace('_', '-').toLowerCase();
  // Compared with true: a browser that does not say so is not trusted.
  const own = voices.filter((v) => v.localService === true && /^en(-|$)/.test(tag(v.lang)));
  return (
    own.find((voice) => voice.default) ??
    own.find((voice) => tag(voice.lang) === tag(language)) ??
    own[0] ??
    null
  );
}

/** On, unless it was turned off on this device. Storage can be blocked. */
function readSetting(): boolean {
  try {
    return localStorage.getItem(SPEAK_KEY) !== 'off';
  } catch {
    return true;
  }
}
function storeSetting(on: boolean): void {
  try {
    if (on) localStorage.removeItem(SPEAK_KEY);
    else localStorage.setItem(SPEAK_KEY, 'off');
  } catch {
    // It holds until the page is loaded again.
  }
}

/** `active`: false silences it, and nothing is said until it is true again. */
export function useSpeaker({ active }: { active: boolean }) {
  const [on, setOn] = useState(readSetting);
  /** Why nothing is heard. Shown with one answer, and not again. */
  const [note, setNote] = useState<string | null>(null);
  const told = useRef(false);
  // An answer comes later than the render that asked for it.
  const now = useRef({ active, on });
  now.current = { active, on };
  /** What is being said. Also held here because a browser can lose one that nothing refers to. */
  const saying = useRef<SpeechSynthesisUtterance[]>([]);
  const waiting = useRef<number | undefined>(undefined);
  /** The user left the trip. An answer that is still on its way is not said any more. */
  const gone = useRef(false);

  function silence(): void {
    window.clearTimeout(waiting.current);
    if (saying.current.length === 0) return;
    saying.current = [];
    synthesis()?.cancel();
  }

  function tell(why: string): void {
    if (told.current) return;
    told.current = true;
    setNote(why);
  }

  function speak(sentences: readonly string[], waitedMs = 0): void {
    silence();
    setNote(null);
    // The setting is read again: another tab may have changed it while this one was asleep.
    if (gone.current || !now.current.active || !now.current.on || !readSetting()) return;
    const synth = synthesis();
    const voices = synth?.getVoices() ?? [];
    if (synth && voices.length === 0 && waitedMs < VOICES_MS) {
      const again = () => speak(sentences, waitedMs + LOOK_MS);
      waiting.current = window.setTimeout(again, LOOK_MS);
      return;
    }
    const voice = pickVoice(voices, navigator.language);
    if (!synth || !voice) {
      tell(NO_OWN_VOICE);
      return;
    }
    // One for each sentence: some browsers stop in the middle of a long one.
    const all = sentences.map((sentence) => {
      const utterance = new SpeechSynthesisUtterance(sentence);
      utterance.voice = voice;
      utterance.lang = voice.lang;
      return utterance;
    });
    saying.current = all;
    for (const utterance of all) {
      utterance.onend = () => {
        if (saying.current === all && utterance === all.at(-1)) saying.current = [];
      };
      utterance.onerror = () => {
        // After `silence` this is the answer to our own cancel.
        if (saying.current !== all) return;
        silence();
        tell(SPEECH_FAILED);
      };
      synth.speak(utterance);
    }
  }

  useLayoutEffect(() => {
    if (!active) silence();
  }, [active]);
  useEffect(() => {
    gone.current = false;
    synthesis()?.getVoices(); // the first call makes some browsers load them
    // In the capture phase: before the button does its work, such as listening.
    const goesOn = ({ type, target }: Event) => {
      if (type === 'input' || (target instanceof Element && target.closest(CONTROLS))) silence();
    };
    document.addEventListener('click', goesOn, true);
    document.addEventListener('input', goesOn, true);
    // Some browsers go on speaking while the next page loads.
    window.addEventListener('pagehide', silence);
    // The switch is for every tab. Without a key, all that was stored is gone.
    const elsewhere = ({ key }: StorageEvent) => {
      if (key !== null && key !== SPEAK_KEY) return;
      const next = readSetting();
      if (!next) silence();
      now.current.on = next;
      setOn(next);
    };
    window.addEventListener('storage', elsewhere);
    return () => {
      window.removeEventListener('storage', elsewhere);
      document.removeEventListener('click', goesOn, true);
      document.removeEventListener('input', goesOn, true);
      window.removeEventListener('pagehide', silence);
      gone.current = true;
      silence();
    };
  }, []);

  return {
    on,
    note,
    speak: (sentences: readonly string[]) => speak(sentences),
    turn: (next: boolean) => {
      if (!next) silence();
      storeSetting(next);
      setOn(next);
    },
  };
}
