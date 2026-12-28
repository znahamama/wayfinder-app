import { useRef, type Ref } from 'react';
import { useMapInsets } from './map/useMapFrame';
import { PlaceName } from './planning/PlaceName';
import { PlaceSearch } from './PlaceSearch';
import { Icon } from './ui/Icon';
import { useChangeFocus } from './useChangeFocus';
import { toApiOrigin, type Journey } from './useJourney';

/** The destination picked by hand: a search until there is one, then one row as for the start. */
export function DestinationPanel(props: {
  journey: Journey;
  /** What the assistant understood. Each new one replaces the words in the field. */
  prefill: { id: string; text: string } | null;
  /** The heading, which takes the focus when the assistant hands over to this form. */
  heading: Ref<HTMLHeadingElement>;
}) {
  const { journey, prefill } = props;
  const { origin, destination } = journey.picks;
  const { band } = useMapInsets();
  const change = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const changing = useChangeFocus(destination !== null, change, field);
  // The field goes with a choice. After an expiry it is back with its words, after "Change" without.
  const words = useRef({ id: prefill?.id, text: prefill?.text ?? '' });
  if (words.current.id !== prefill?.id) {
    words.current = { id: prefill?.id, text: prefill?.text ?? '' };
  }

  return (
    <section
      className={
        destination
          ? 'wf-trip-row wf-destination wf-destination--chosen'
          : 'wf-trip-row wf-destination'
      }
    >
      <h2 ref={props.heading} tabIndex={-1} className="wf-card-title">
        Destination
      </h2>
      <span className="wf-origin-from" aria-hidden="true">
        <Icon name="map-pin" size={16} />
        To
      </span>
      {/* There before any choice is, and empty: a screen reader says each choice once. */}
      <div className="wf-origin-chosen">
        <p role="status" className="wf-row-summary" title={destination?.name}>
          {destination && (
            <>
              <span className="wf-origin-verb">Destination: </span>
              <PlaceName name={destination.name} />
            </>
          )}
        </p>
      </div>
      {destination ? (
        <button
          ref={change}
          type="button"
          className="wf-text-button wf-origin-change"
          aria-label="Change destination"
          onClick={() => {
            words.current.text = '';
            changing();
            journey.dropDestination();
          }}
        >
          Change
        </button>
      ) : (
        <PlaceSearch
          // A new prefill starts a new search box; otherwise the typed text is kept.
          key={prefill?.id}
          initialText={words.current.text}
          onType={(text) => {
            words.current.text = text;
          }}
          label="Search for a destination"
          placeholder="Where are you going?"
          field={field}
          floats={band !== 'phone'}
          near={origin ? toApiOrigin(origin) : undefined}
          epoch={journey.epoch}
          onPick={(place) => journey.pick({ destination: place })}
          onExpired={journey.expire}
          onFound={journey.found}
        />
      )}
    </section>
  );
}
