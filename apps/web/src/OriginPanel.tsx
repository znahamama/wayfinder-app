import { useEffect, useId, useRef, type RefObject } from 'react';
import { ErrorNotice } from './ErrorNotice';
import { FROM_YOUR_WORDS, START_WORDS } from './lib/copy';
import { hasStartWords } from './lib/startWords';
import { useMapShown } from './map/PlanningMapContext';
import { useMapInsets } from './map/useMapFrame';
import { GoogleMapsLogo } from './photos/GoogleMapsLogo';
import { PlaceName } from './planning/PlaceName';
import { PlaceSearch } from './PlaceSearch';
import { buttonClass } from './ui/Button';
import { Icon } from './ui/Icon';
import { useChangeFocus } from './useChangeFocus';
import type { Start } from './useStart';
import type { Journey, JourneyOrigin } from './useJourney';

/** A position that may be further off than this is called approximate. */
const PRECISE_M = 100;

function locationWords({ accuracyM }: { accuracyM: number }): string {
  return accuracyM <= PRECISE_M ? 'location' : 'approximate location';
}

const asksWhich = ({ typed, places }: NonNullable<Start['question']>) =>
  START_WORDS.which(typed, places.length);

/** What is seen in front of the start: a dot, hollow until there is one, and "From". */
const From = ({ chosen }: { chosen: boolean }) => (
  <span className="wf-origin-from" aria-hidden="true">
    <span className={chosen ? 'wf-origin-dot' : 'wf-origin-dot wf-origin-dot--hollow'} />
    From
  </span>
);
/** The same for a screen reader (planning.css hides it from view). */
const Verb = () => <span className="wf-origin-verb">Starting from </span>;

/**
 * The chosen start. Its one line is level with the dot and the buttons. What stands under it takes no
 * height, so a street name can arrive, or not, and nothing moves.
 *
 * The live region is there before any start is, and empty, so that a screen reader says each start
 * once: when it is chosen, or for a GPS start when its street name is known or will not come.
 */
function StartSummary(props: {
  origin: JourneyOrigin | null;
  label: string | null;
  finding: boolean;
  /** "From here" in the words: the browser is asked only once the trip is planned. */
  later: boolean;
}) {
  const { origin, label, later } = props;
  const fromWords = later || origin?.fromWords !== undefined;
  const mapShown = useMapShown();
  const place = origin?.kind === 'place' ? origin.place.name : null;
  const words = origin?.kind === 'gps' ? `Your ${locationWords(origin)}` : null;
  const finding = words !== null && props.finding;
  const near = words && label && `Near ${label}`;
  const className = [
    'wf-origin-chosen',
    later && 'wf-origin-later',
    // Seen for a moment, as the user is looking at their words.
    origin?.fromWords !== undefined && 'wf-origin-new',
    words && 'wf-origin-gps',
    words && !mapShown && 'wf-origin-gps--no-map',
  ];
  return (
    <div key={origin?.fromWords} className={className.filter(Boolean).join(' ')}>
      {/* Outside the live region: it is not the start yet. */}
      {finding && <span className="wf-origin-finding">Finding your street…</span>}
      <p role="status" className="wf-origin-summary" title={place ?? undefined}>
        {later && (
          <>
            <Verb />
            {START_WORDS.later}
          </>
        )}
        {place && (
          <>
            <Verb />
            <PlaceName name={place} />
          </>
        )}
        {near && (
          <>
            <span className="wf-origin-near" title={near}>
              {near}
            </span>{' '}
            <span className="wf-origin-accuracy">
              {fromWords ? `${words}, ${FROM_YOUR_WORDS}` : words}
            </span>
          </>
        )}
        {words && !near && !finding && (
          <>
            <Verb />
            {words}
          </>
        )}
      </p>
      {/* Outside the live region: only the start itself is announced. */}
      {fromWords && !near && <span className="wf-origin-accuracy">{FROM_YOUR_WORDS}</span>}
      {near && !mapShown && <GoogleMapsLogo />}
    </div>
  );
}

export function OriginPanel(props: {
  journey: Journey;
  start: Start;
  /** The search field, which is there whenever no start is chosen. */
  field?: RefObject<HTMLInputElement | null>;
  /** The line that asks for a start, while it is on screen. */
  missing?: string | null;
  /** How often "Plan trip" was pressed without what the words leave open. */
  asked?: number;
  /** "Use it", for whoever wants to point to its line. */
  useWords?: RefObject<HTMLButtonElement | null>;
}) {
  const { journey, start, missing, asked = 0 } = props;
  const line = useId();
  const { band } = useMapInsets();
  const change = useRef<HTMLButtonElement>(null);
  const { origin } = journey.picks;
  const { label, locating, problem, later, question, conflict, note } = start;
  const shown = origin !== null || later;
  const ownField = useRef<HTMLInputElement>(null);
  const field = props.field ?? ownField;
  const changing = useChangeFocus(shown, change, field);
  // "Use it" has gone with its line. The start that it set stands in its place.
  const used = useRef(false);
  useEffect(() => {
    if (used.current && conflict === null) {
      (change.current ?? field.current)?.focus();
      used.current = false;
    }
  }, [conflict]);
  const says = conflict !== null ? START_WORDS.conflict(conflict) : note;
  /** One line at a time: what is known about the words says more than that something is missing. */
  const asks = says === null ? missing : null;

  return (
    <section
      className={shown ? 'wf-origin wf-origin--collapsed' : 'wf-origin'}
      aria-label={shown ? 'Start' : undefined}
    >
      {!shown && <h2 className="wf-card-title">Start</h2>}
      <From chosen={origin !== null} />
      <StartSummary origin={origin} label={label.label} finding={label.finding} later={later} />
      {shown ? (
        <button
          ref={change}
          type="button"
          className="wf-text-button wf-origin-change"
          onClick={() => {
            changing();
            start.remove();
          }}
        >
          Change
        </button>
      ) : (
        <>
          {problem && <ErrorNotice error={{ message: problem }} />}
          <PlaceSearch
            label="Search for a starting place"
            // The label is not seen.
            placeholder={question ? asksWhich(question) : 'Where are you starting from?'}
            choices={question && { places: question.places, asked }}
            field={field}
            missing={asks || (says !== null && missing) ? line : undefined}
            floats={band !== 'phone'}
            epoch={journey.epoch}
            onPick={(place) =>
              // Also one that they found by typing on: it answers the question when it fits the words.
              question &&
              (question.places.includes(place) || hasStartWords(question.typed, place.name))
                ? start.chooseFromWords(place)
                : start.choose({ kind: 'place', place })
            }
            onExpired={journey.expire}
            onFound={journey.found}
          />
          <button
            type="button"
            className={buttonClass()}
            onClick={() => start.locate()}
            disabled={locating}
          >
            <Icon name="locate" size={16} />
            {locating ? 'Finding your location…' : 'Use my location'}
          </button>
        </>
      )}
      {/* There before it says anything, so that a screen reader hears it once. */}
      <div
        className={
          asks || (says !== null && (asked > 0 || missing))
            ? 'wf-start-line wf-start-line--asks'
            : 'wf-start-line'
        }
      >
        <p id={line} role="status" className={asks ? 'wf-missing' : undefined}>
          {asks ?? says}
          {question && <span className="wf-sr-only">{asksWhich(question)}</span>}
        </p>
        {conflict !== null && (
          <button
            ref={props.useWords}
            type="button"
            className="wf-text-button wf-origin-change"
            aria-describedby={line}
            onClick={() => {
              used.current = true;
              start.useWords();
            }}
          >
            {START_WORDS.use}
          </button>
        )}
      </div>
    </section>
  );
}
