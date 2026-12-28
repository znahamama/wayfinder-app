// A browser that hears what a test says, and one that says out loud what the app tells it to.
import { act } from 'react';
import { vi } from 'vitest';

type Handler = ((event: unknown) => void) | null;
export class FakeSpeech {
  static all: FakeSpeech[] = [];
  static refuses = false;
  static onStart: (() => void) | null = null;
  lang = '';
  interimResults = false;
  continuous = true;
  onstart: Handler = null;
  onresult: Handler = null;
  onerror: Handler = null;
  onend: Handler = null;
  start = vi.fn(() => {
    if (FakeSpeech.refuses) throw new Error('InvalidStateError');
    FakeSpeech.onStart?.();
  });
  stop = vi.fn();
  abort = vi.fn();
  constructor() {
    FakeSpeech.all.push(this);
  }
  static install(): void {
    FakeSpeech.all = [];
    FakeSpeech.refuses = false;
    FakeSpeech.onStart = null;
    vi.stubGlobal('webkitSpeechRecognition', FakeSpeech);
  }
}
export const speech = (): FakeSpeech => {
  const last = FakeSpeech.all.at(-1);
  if (!last) throw new Error('never listened');
  return last;
};
/** Each part is what the browser has so far: with a full stop at its end it is settled. */
export const results = (parts: string[]) => ({
  results: parts.map((words) =>
    Object.assign([{ transcript: words.replace('.', '') }], { isFinal: words.endsWith('.') }),
  ),
});
export const begins = () => act(() => speech().onstart?.({}));
export const hears = (...parts: string[]) => act(() => speech().onresult?.(results(parts)));
export const fails = (error: string) => act(() => speech().onerror?.({ error }));
export const ends = () => act(() => speech().onend?.({}));

interface Said {
  text: string;
  voice: { name: string } | null;
  onend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
}
export const OWN_VOICE = { name: 'Own', lang: 'en-US', localService: true, default: true };
export const CLOUD_VOICE = { name: 'Cloud', lang: 'en-US', localService: false, default: false };

/** `said`: every sentence so far. `queue`: what is still being said. */
export class FakeSynthesis {
  said: string[] = [];
  usedVoices: (string | undefined)[] = [];
  queue: Said[] = [];
  constructor(public voices: object[] = [OWN_VOICE]) {
    vi.stubGlobal('speechSynthesis', this);
    vi.stubGlobal(
      'SpeechSynthesisUtterance',
      class {
        constructor(readonly text: string) {}
      },
    );
  }
  getVoices = () => this.voices;
  speak = vi.fn((utterance: Said) => {
    this.said.push(utterance.text);
    this.usedVoices.push(utterance.voice?.name);
    this.queue.push(utterance);
  });
  /** As a browser does it: what was waiting gets an error. */
  cancel = vi.fn(() => {
    const cut = this.queue;
    this.queue = [];
    for (const utterance of cut) utterance.onerror?.({ error: 'canceled' });
  });
}
