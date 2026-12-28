// The browser's own speech recognition. TypeScript has its events, but not the class itself.

export interface Recognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEvent) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  /** Ends listening. What was said until now may still come as a result. */
  stop: () => void;
  /** Ends listening, without a result. */
  abort: () => void;
}
export type RecognitionClass = new () => Recognition;

/** Null where the browser cannot do it, as Firefox. Chrome and Safari have it under a prefix. */
export function speechApi(): RecognitionClass | null {
  const own = window as Window & {
    SpeechRecognition?: RecognitionClass;
    webkitSpeechRecognition?: RecognitionClass;
  };
  return own.SpeechRecognition ?? own.webkitSpeechRecognition ?? null;
}

/** What was heard so far: the words that are settled, and all of them. */
export function heard({ results }: Pick<SpeechRecognitionEvent, 'results'>) {
  const parts = Array.from(results, (result) => ({
    words: result[0]?.transcript ?? '',
    settled: result.isFinal,
  }));
  const join = (some: typeof parts) => some.map(({ words }) => words).join('');
  return { settled: join(parts.filter(({ settled }) => settled)), all: join(parts) };
}

/** What was there before stays as it is, with the words after it. */
export function append(before: string, words: string): string {
  const added = words.trim();
  if (added === '') return before;
  return before === '' || /\s$/.test(before) ? before + added : `${before} ${added}`;
}
