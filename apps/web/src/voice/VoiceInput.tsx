// The microphone in the corner of a field, and the one line under it.
import { useEffect, useId, useRef } from 'react';
import { LISTENING, SPEAK_TRIP, VOICE_NOTICE, VOICE_NOT_NOW, VOICE_USE } from '../lib/copy';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import type { Voice } from './useVoice';

export function VoiceButton({ voice, label = SPEAK_TRIP }: { voice: Voice; label?: string }) {
  const { state } = voice;
  const on = state === 'starting' || state === 'listening';
  return (
    <IconButton
      icon="mic"
      label={label}
      className={state === 'listening' ? 'wf-voice wf-voice--listening' : 'wf-voice'}
      aria-pressed={on}
      onClick={voice.press}
    />
  );
}

interface LineProps {
  voice: Voice;
  /** Moves the focus to the microphone, which stops it as well. */
  toButton: () => void;
  /** What it says while it listens. */
  listening?: string;
}

/** Before the first use: where the voice goes. */
function VoiceNotice({ voice, toButton }: LineProps) {
  const notice = useId();
  const use = useRef<HTMLDivElement>(null);
  useEffect(() => use.current?.querySelector('button')?.focus(), []);
  return (
    <div className="wf-voice-notice">
      <p id={notice}>{VOICE_NOTICE}</p>
      <div ref={use} className="wf-voice-choice">
        <Button
          variant="primary"
          aria-describedby={notice}
          onClick={() => {
            toButton();
            voice.agree();
          }}
        >
          {VOICE_USE}
        </Button>
        <Button
          onClick={() => {
            voice.end();
            toButton();
          }}
        >
          {VOICE_NOT_NOW}
        </Button>
      </div>
    </div>
  );
}

export function VoiceLine({ voice, toButton, listening = LISTENING }: LineProps) {
  const { state, message } = voice;
  if (state === 'asking') return <VoiceNotice voice={voice} toButton={toButton} />;
  if (message) return <p className="wf-voice-line">{message}</p>;
  // The button already says that it is on. Read out loud, the word would be heard as well.
  if (state === 'listening') {
    return (
      <p className="wf-voice-line wf-voice-line--on" aria-hidden="true">
        {listening}
      </p>
    );
  }
  return null;
}
