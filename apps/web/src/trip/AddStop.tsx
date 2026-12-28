// "Add a stop": a button in the bar of the trip, and a window above the bar with one sentence, or
// buttons that need no assistant, and then what the stop costs. The trip changes only with "Add this
// stop". The question can be spoken: then it is asked by itself, and the answer is said out loud too.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { CATEGORIES, Category, type TripChange, type TripChangePosition } from '@wayfinder/shared';
import { ErrorNotice } from '../ErrorNotice';
import {
  ASK_ELSE,
  ASK_ELSE_NOTE,
  LISTENING_AGAIN,
  SPEAK_ANSWERS,
  SPEAK_STOP,
  STOP_HOURS,
  VOICE_UNSURE,
  visitLength,
} from '../lib/copy';
import { difference, formatArrivalTime, formatTime } from '../lib/format';
import { deadlineText } from '../navigationBanners';
import { PlaceName } from '../planning/PlaceName';
import { Banner } from '../ui/Banner';
import { Button } from '../ui/Button';
import { Chip } from '../ui/Chip';
import { CATEGORY_ICONS, Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { useSpeaker } from '../voice/useSpeaker';
import { useVoice, type Voice } from '../voice/useVoice';
import { VoiceButton, VoiceLine } from '../voice/VoiceInput';
import { CostLine, Details, NotWhileDriving } from './Decide';
import { MessageLine } from './TripMessages';
import { TRIP_CHIP, newStopCosts, openNotes, outcomeOf } from './tripWords';
import { useAddStop, type Proposed } from './useAddStop';

/** The most that the server takes. */
const MAX_LENGTH = 500;

const POSITIONS: readonly [TripChangePosition, string][] = [
  ['next', 'As the next stop'],
  ['last', 'As the last stop'],
];

const MISSED = {
  trip_same: 'Not added: you arrived first. Your trip has not changed.',
  // Another tab changed it.
  trip_changed: 'Not added: you arrived first. It is not part of your trip.',
  stops_changed: 'The stops of your trip have changed, so that answer no longer fits.',
};
const UNKNOWN = 'It is not known whether this stop was added: the answer did not arrive.';
const ALREADY = 'The stop had already been added. It is part of your trip now.';
const OVER = 'These figures are too old to add this stop. Ask again for new ones.';

export function AddStop(props: {
  tripId: string;
  /** At a stop nothing can be added. What was typed waits here until the trip goes on. */
  arrived: boolean;
  atDestination: boolean;
  stopCount: number;
  /** Of the trip: another one means that its stops have changed. */
  revision: number;
  onAdded: (change: TripChange) => void;
  /** Where its button stands in the bar. */
  place: HTMLElement | null;
}) {
  const { arrived } = props;
  const speaker = useSpeaker({ active: !arrived });
  const adding = useAddStop(props.tripId, props, props.onAdded, speaker.speak);
  const { open, text, answer, failed, busy, missed } = adding;
  const proposed = answer?.kind === 'proposal' ? answer : null;
  const [position, setPosition] = useState<TripChangePosition>('next');
  const opener = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const wasOpen = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const askWindow = useRef<HTMLDivElement>(null);
  const microphone = () => form.current?.querySelector<HTMLElement>('.wf-voice');
  /** For a screen reader: what became of listening. */
  const [heardNews, setHeardNews] = useState('');
  const voice = useVoice({
    text,
    setText: adding.setText,
    limit: MAX_LENGTH,
    active: open && !arrived,
    announce: setHeardNews,
    replaces: proposed !== null || adding.asked,
    unsure: VOICE_UNSURE,
    onDone: (whole) => {
      if (whole) {
        // Also when the same words were typed before: this time they were spoken.
        adding.setText(text, true);
        adding.ask({ text });
        return;
      }
      // To read it over and go on. Not when the user has gone to something else meanwhile.
      const now = document.activeElement;
      if (now && now !== document.body && now !== microphone()) return;
      field.current?.focus();
      field.current?.setSelectionRange(text.length, text.length);
    },
  });
  // The control that was pressed is gone, so the focus goes where the user goes on.
  useEffect(() => {
    if (open) field.current?.focus();
    else if (wasOpen.current) opener.current?.focus();
    wasOpen.current = open;
  }, [open]);
  // From the card to the field: the button that stops listening is there now.
  const fromCard = useRef(false);
  useEffect(() => {
    if (fromCard.current && !proposed) microphone()?.focus();
    fromCard.current = false;
  }, [proposed]);

  /** The user goes on in another way than speaking. Words that come later would undo it. */
  const instead = (then: () => void) => () => {
    voice.end();
    then();
  };
  const spokenNote = speaker.note && (
    <p role="status" className="wf-quiet-note">
      {speaker.note}
    </p>
  );
  const already = adding.already && <Banner tone="info">{ALREADY}</Banner>;
  // Trying again is of no use once the figures are too old.
  const failure =
    failed &&
    !adding.again &&
    (failed.again ? (
      <ErrorNotice error={failed.error} onRetry={instead(failed.again)} />
    ) : (
      <Banner tone="error">{failed.error.message}</Banner>
    ));
  if (arrived) {
    const hasText = text.trim() !== '';
    const next = hasText
      ? ' Your words are kept: ask again after you continue.'
      : ' You can ask again after you continue.';
    if (missed) {
      return (
        <MessageLine tone="info">
          <Banner tone="info">{`${MISSED[missed]}${props.atDestination ? '' : next}`}</Banner>
        </MessageLine>
      );
    }
    // Whether the stop was added may not be known yet. Retry asks again.
    if (!proposed || !failure) return null;
    return (
      <>
        {adding.unknown && (
          <MessageLine tone="warning">
            <Banner tone="warning">{UNKNOWN}</Banner>
          </MessageLine>
        )}
        <MessageLine tone="error">{failure}</MessageLine>
      </>
    );
  }
  /** It stays in the bar while the window is open, so that nothing in the bar moves. */
  const button = (
    <button
      ref={opener}
      type="button"
      className="wf-button"
      aria-expanded={open}
      onClick={() => {
        if (!open) return adding.show();
        (field.current ?? askWindow.current?.querySelector<HTMLElement>('[tabindex]'))?.focus();
      }}
    >
      <Icon name="plus" size={20} />
      Add a stop
    </button>
  );
  const inBar = props.place && createPortal(button, props.place);
  if (!open) {
    return (
      <>
        {already && <MessageLine tone="info">{already}</MessageLine>}
        {inBar}
      </>
    );
  }
  /** One window for the question and the answer, so it comes up only once. */
  const inWindow = (content: ReactNode) => (
    <>
      <div ref={askWindow} className="wf-card wf-trip-window wf-add-stop">
        {content}
      </div>
      {inBar}
    </>
  );
  if (proposed) {
    const listenAgain = (listen: () => void) => () => {
      fromCard.current = true;
      adding.askElse(proposed, listen);
    };
    return inWindow(
      <ChangeCard
        key={proposed.proposal.proposalId}
        proposed={proposed}
        busy={busy}
        unknown={adding.unknown}
        over={adding.over}
        onAgain={adding.again && instead(adding.again)}
        // The card stays while the notice is on it, and with "Not now".
        voice={{ ...voice, agree: listenAgain(voice.agree) }}
        onAskElse={voice.willAsk ? voice.press : listenAgain(voice.press)}
        onAdd={instead(() => adding.add(proposed))}
        onKeep={instead(() => adding.keep(proposed))}
      >
        {spokenNote}
        {failure}
      </ChangeCard>,
    );
  }
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (text.trim() === '' || busy) return;
    instead(() => adding.ask({ text }))();
    voice.checked();
  };
  return inWindow(
    <>
      <header className="wf-trip-window-head">
        <h3 className="wf-card-title">Add a stop</h3>
        <IconButton icon="close" label="Close" onClick={instead(adding.close)} />
      </header>
      <div className="wf-trip-scroll">
        <NotWhileDriving />
        {already}
        {missed && (
          <Banner tone="info">
            {`${MISSED[missed]} ${text.trim() === '' ? 'You can ask again.' : 'Your words are still here: ask again.'}`}
          </Banner>
        )}
        <form ref={form} onSubmit={submit}>
          <div className={voice.supported ? 'wf-add-stop-voice' : undefined}>
            <label>
              Which stop, and where?
              <textarea
                ref={field}
                rows={2}
                maxLength={MAX_LENGTH}
                value={text}
                placeholder="Add Tim Hortons as the next stop"
                onChange={(event) => {
                  // The user's own text wins over what is still being heard.
                  voice.end();
                  adding.setText(event.target.value);
                }}
              />
            </label>
            {voice.supported && (
              <VoiceButton
                label={SPEAK_STOP}
                voice={{
                  ...voice,
                  press: () => {
                    // A new question: the answer to the last one must not come in between.
                    adding.stopAsking();
                    voice.press();
                  },
                }}
              />
            )}
          </div>
          <VoiceLine
            voice={voice}
            toButton={() => microphone()?.focus()}
            {...(adding.asked && { listening: LISTENING_AGAIN })}
          />
          <p role="status" className="wf-sr-only">
            {heardNews}
          </p>
          <Button type="submit" variant="primary" disabled={text.trim() === '' || busy !== false}>
            Find a stop
          </Button>
        </form>
        {busy === 'asking' && (
          <p role="status" className="wf-quiet-note">
            Looking for a stop. Your trip goes on meanwhile.
          </p>
        )}
        {answer && answer.kind !== 'proposal' && (
          <Banner
            tone={answer.kind === 'fallback' ? 'warning' : 'info'}
            action={
              adding.lookWithout && (
                <Button onClick={instead(adding.lookWithout)}>
                  Look again without your preferences
                </Button>
              )
            }
          >
            {answer.message}
          </Banner>
        )}
        {spokenNote}
        {failure}
        {voice.supported && (
          <label className="wf-speak-answers">
            <input
              type="checkbox"
              role="switch"
              checked={speaker.on}
              onChange={(event) => speaker.turn(event.target.checked)}
            />
            {SPEAK_ANSWERS}
          </label>
        )}
        <fieldset className="wf-add-stop-kinds" disabled={busy !== false}>
          <legend>Or choose without the assistant</legend>
          <div className="wf-add-stop-positions">
            {POSITIONS.map(([value, label]) => (
              <label key={value}>
                <input
                  type="radio"
                  name="wf-add-stop-position"
                  checked={position === value}
                  onChange={() => setPosition(value)}
                />
                {label}
              </label>
            ))}
          </div>
          <div className="wf-add-stop-buttons">
            {Category.options.map((category) => (
              <Button
                key={category}
                icon={CATEGORY_ICONS[category]}
                onClick={instead(() => adding.ask({ category, position }))}
              >
                {CATEGORIES[category].label}
              </Button>
            ))}
          </div>
        </fieldset>
      </div>
    </>,
  );
}

/** Everything the digest covers is on this card: what decides first, and the rest under "Details". */
function ChangeCard(props: {
  proposed: Proposed;
  busy: ReturnType<typeof useAddStop>['busy'];
  /** "Add this stop" was tapped, and the stop may be saved. */
  unknown: boolean;
  /** Its figures are too old. `onAgain` asks for new ones: null while that is of no use. */
  over: boolean;
  onAgain: (() => void) | null;
  voice: Voice;
  onAskElse: () => void;
  onAdd: () => void;
  onKeep: () => void;
  /** What went wrong. It stays in view with the buttons. */
  children: ReactNode;
}) {
  const { voice, onAgain } = props;
  const busy = props.busy !== false;
  const { change } = props.proposed;
  const { deadline, timeZone } = change;
  const heading = useRef<HTMLHeadingElement>(null);
  const askElse = useRef<HTMLDivElement>(null);
  useEffect(() => heading.current?.focus({ preventScroll: true }), []);
  const time = (iso: string) => formatArrivalTime(iso, change.asOfIso, timeZone);
  const status = deadline && deadlineText({ deadline });
  const open = openNotes(change.notes);
  return (
    <>
      <div className="wf-trip-scroll">
        <p className="wf-eyebrow">
          {props.unknown ? 'Perhaps added' : 'Not added yet'}: {CATEGORIES[change.category].label}
        </p>
        <h3 ref={heading} tabIndex={-1} className="wf-trip-name">
          <PlaceName name={change.name} />
        </h3>
        {props.unknown && <Banner tone="warning">{UNKNOWN}</Banner>}
        <CostLine
          outcome={outcomeOf(
            newStopCosts(change.extraMinutes),
            { ...change, arrivalIso: change.arrivalAfterIso },
            timeZone,
          )}
          changed={props.proposed.changed && 'Not added yet: this has changed.'}
          alert={props.proposed.changed !== undefined || change.conflict !== null}
        />
        <p className="wf-add-stop-chips">
          <Chip status={change.hours === 'open_for_visit' ? 'onTime' : 'notVerified'}>
            {STOP_HOURS[change.hours]}
          </Chip>
        </p>
        {open.map((note) => (
          <p key={note} className="wf-add-stop-line">
            {note}
          </p>
        ))}
        {change.shortAddress && <p className="wf-add-stop-line">{change.shortAddress}</p>}
        <p className="wf-add-stop-line">
          {change.after === null ? 'Your next stop' : `After ${change.after}`}, before{' '}
          {change.before}
        </p>
        <NotWhileDriving />
        <Details>
          {props.proposed.changed && <p>{props.proposed.changed}</p>}
          {change.conflict && <p>{change.conflict}</p>}
          <dl className="wf-add-stop-figures">
            <div>
              <dt>Final arrival now</dt>
              <dd>{time(change.arrivalBeforeIso)}</dd>
            </div>
            <div>
              <dt>With this stop</dt>
              <dd>{time(change.arrivalAfterIso)}</dd>
            </div>
            <div>
              <dt>Difference</dt>
              <dd>{difference(change.extraMinutes)}</dd>
            </div>
          </dl>
          <p>
            At this stop {time(change.stopArrivalIso)},{' '}
            {visitLength(change.stopMinutes, 'estimate')}
          </p>
          {deadline && (
            <p className="wf-add-stop-chips">
              <Chip status={TRIP_CHIP[deadline.status]}>{status}</Chip>
            </p>
          )}
          <p>Figures of {formatTime(change.asOfIso, timeZone)}.</p>
          <ul className="wf-add-stop-notes">
            {change.notes
              .filter((note) => !open.includes(note))
              .map((note) => (
                <li key={note}>{note}</li>
              ))}
          </ul>
        </Details>
        {onAgain && (
          <Banner tone="warning" action={<Button onClick={onAgain}>Ask again</Button>}>
            {OVER}
          </Banner>
        )}
        {voice.supported && (
          <div ref={askElse} className="wf-ask-else">
            <Button icon="mic" disabled={busy} onClick={props.onAskElse}>
              {ASK_ELSE}
            </Button>
            <p className="wf-voice-line">{ASK_ELSE_NOTE}</p>
            {voice.state === 'asking' && (
              <VoiceLine
                voice={voice}
                toButton={() => askElse.current?.querySelector('button')?.focus()}
              />
            )}
          </div>
        )}
      </div>
      <div className="wf-trip-decide">
        {props.children}
        <Button
          variant="primary"
          icon="plus"
          disabled={busy || props.over}
          aria-busy={props.busy === 'saving' || undefined}
          onClick={props.onAdd}
        >
          Add this stop
        </Button>
        <Button disabled={busy} onClick={props.onKeep}>
          Keep my trip
        </Button>
      </div>
    </>
  );
}
