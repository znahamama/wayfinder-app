import { useEffect, useId, useImperativeHandle, useRef, type FormEvent, type Ref } from 'react';
import { ErrorNotice } from '../ErrorNotice';
import type { Ask } from '../useAsk';
import { useVoice } from '../voice/useVoice';
import { VoiceButton, VoiceLine } from '../voice/VoiceInput';

export const COMPOSER_FORM = 'composer';

/** The most that the server takes. */
const MAX_LENGTH = 500;

const PLACEHOLDER = 'Take me to the Avalon Mall and stop for gas, I need to be there by 4:30';

/** The words on the pill, and the request that it writes. */
const EXAMPLES: ReadonlyArray<[string, string]> = [
  [
    'Memorial to the mall, coffee on the way',
    'Take me from Memorial University to the Avalon Mall and stop for coffee on the way',
  ],
  ['Signal Hill in 40 min, gas on the way', 'Get me to Signal Hill in 40 minutes with a gas stop'],
  ['The Rooms with a pharmacy stop', 'Take me to The Rooms and stop at a pharmacy on the way'],
];

/** For the examples and "Plan trip", which stand outside of this form. */
export interface ComposerHandle {
  focus: () => void;
  /** The cursor at the end of the words, to change them. */
  edit: () => void;
  /** Puts these words in the field, as if the user had typed them. */
  write: (text: string) => void;
  /** The request is on its way: words that come later would be an edit, which drops it. */
  endVoice: () => void;
}

/** The request in the user's own words. "Plan trip" is outside of the form and submits it. */
export function ComposerCard(props: {
  ask: Ask;
  /** False while it is not on screen. */
  active: boolean;
  /** "Plan trip" was pressed. What is missing is asked for there. */
  onPlan: () => void;
  /** The line that asks for the request, while it is on screen. */
  missing: string | null;
  /** What the words ask for and cannot have. `asked`: "Plan trip" was pressed with it. */
  note: { text: string; asked: boolean } | null;
  /** Through the page's one polite live region. */
  announce: (message: string) => void;
  ref?: Ref<ComposerHandle>;
}) {
  const { ask } = props;
  const { error } = ask;
  const form = useRef<HTMLFormElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const missingLine = useId();
  const noteLine = useId();
  const { note } = props;
  const microphone = () => form.current?.querySelector<HTMLElement>('.wf-voice');
  const voice = useVoice({
    text: ask.text,
    setText: ask.setText,
    limit: MAX_LENGTH,
    active: props.active,
    announce: props.announce,
    onDone: () => {
      // Not when the user has gone to something else meanwhile.
      const now = document.activeElement;
      if (now && now !== document.body && now !== microphone()) return;
      edit();
    },
  });
  /** The user's own text wins over what is still being heard. */
  const write = (text: string) => {
    voice.end();
    ask.setText(text);
  };
  /** To read it over and go on. */
  const edit = () => {
    field.current?.focus();
    field.current?.setSelectionRange(ask.text.length, ask.text.length);
  };
  useImperativeHandle(props.ref, () => ({
    write,
    edit,
    focus: () => field.current?.focus(),
    endVoice: voice.end,
  }));
  // The last words stay in view while they come in.
  useEffect(() => {
    if (voice.state === 'listening' && field.current) {
      field.current.scrollTop = field.current.scrollHeight;
    }
  }, [ask.text]);
  return (
    <section className="wf-composer">
      <form
        ref={form}
        className="wf-composer-field"
        id={COMPOSER_FORM}
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          props.onPlan();
        }}
      >
        <label>
          <span className="wf-field-name">Describe your trip</span>
          {/* The styles set the same words once more, unseen: the field is as high as they are. */}
          <span className="wf-request-words" data-words={`${ask.text || PLACEHOLDER} `}>
            <textarea
              ref={field}
              rows={2}
              maxLength={MAX_LENGTH}
              value={ask.text}
              placeholder={PLACEHOLDER}
              aria-invalid={props.missing ? true : undefined}
              aria-describedby={props.missing ? missingLine : note ? noteLine : undefined}
              onChange={(event) => write(event.target.value)}
            />
          </span>
        </label>
        {voice.supported && <VoiceButton voice={voice} />}
      </form>
      {props.missing && (
        <p id={missingLine} className="wf-missing">
          {props.missing}
        </p>
      )}
      {/* There before it says anything, so that a screen reader hears it once. */}
      <div className={note?.asked ? 'wf-start-line wf-start-line--asks' : 'wf-start-line'}>
        <p id={noteLine} role="status">
          {note?.text}
        </p>
      </div>
      <VoiceLine voice={voice} toButton={() => microphone()?.focus()} />
      {error && <ErrorNotice error={error} onRetry={ask.retry} />}
    </section>
  );
}

/** Requests to begin with. One press fills in the field and sends nothing. */
export function Examples({ onPick }: { onPick: (example: string) => void }) {
  return (
    <div className="wf-examples" aria-label="Examples">
      {EXAMPLES.map(([words, request]) => (
        <button
          key={request}
          type="button"
          className="wf-example"
          aria-label={request}
          onClick={() => onPick(request)}
        >
          {words}
        </button>
      ))}
    </div>
  );
}
