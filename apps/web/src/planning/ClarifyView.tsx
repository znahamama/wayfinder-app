// The assistant found more than one place for what was asked. Each candidate is a card with the
// select button, which has no links inside it, and below it the small credit of the photo that is
// shown. A candidate with a location also has a pin on the map with the number of its row. A pin
// leads to its row and never selects.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Candidate, LatLngPoint, PlanTurnResponse } from '@wayfinder/shared';
import { resultsFromGoogle } from '../lib/copy';
import { formatDistance } from '../lib/format';
import { usePublishMap } from '../map/PlanningMapContext';
import type { PlanningMapModel } from '../map/planningMap';
import { CreditLine } from '../photos/PhotoCredit';
import { usePlacePhoto } from '../photos/usePlacePhoto';
import { MediaSlot } from '../ui/MediaSlot';
import { ScreenTitle } from '../ui/ScreenTitle';
import { focusWentToMap, pointerMoved, reveal } from '../ui/reveal';
import { PlaceName } from './PlaceName';

type Clarification = Extract<PlanTurnResponse, { kind: 'clarification' }>;

function openLabel(openNow: boolean | null): string | null {
  if (openNow === null) return null;
  return openNow ? 'Open now' : 'Closed now';
}

export function CandidateItem(props: {
  candidate: Candidate;
  /** The row's place in the list, from 1. Its pin has the same number. */
  number: number;
  active: boolean;
  onHover: (on: boolean) => void;
  onFocus: (on: boolean) => void;
  selectRef: (button: HTMLButtonElement | null) => void;
  onPick: () => void;
}) {
  const { candidate } = props;
  const photo = usePlacePhoto(candidate, 'thumb');
  const open = openLabel(candidate.openNow);
  const details = [
    candidate.shortAddress ?? 'Address unknown',
    candidate.distanceFromOriginM !== undefined &&
      `${formatDistance(candidate.distanceFromOriginM)} from start in a straight line`,
    open,
  ].filter(Boolean);
  return (
    <li
      className={`wf-card wf-candidate${props.active ? ' wf-candidate--active' : ''}`}
      ref={photo.observe}
      onMouseMove={(event) => pointerMoved(event) && props.onHover(true)}
      onMouseLeave={() => props.onHover(false)}
      onFocus={() => props.onFocus(true)}
      onBlur={(event) => !focusWentToMap(event.nativeEvent) && props.onFocus(false)}
    >
      <button
        ref={props.selectRef}
        type="button"
        className="wf-candidate-select"
        onClick={props.onPick}
        // Enter held down on a pin moves the focus here: its repeats must not select.
        onKeyDown={(event) => event.repeat && event.preventDefault()}
      >
        <span className="wf-result-number">{props.number}</span>
        <MediaSlot
          size={56}
          category={candidate.category}
          loading={photo.loading}
          image={photo.image}
        />
        <span className="wf-candidate-text">
          <span className="wf-candidate-name">
            <PlaceName name={candidate.name} />
          </span>
          {details.map((line) => (
            <span key={String(line)} className="wf-candidate-meta">
              {line}
            </span>
          ))}
        </span>
      </button>
      {photo.photo && <CreditLine credit={photo.photo} />}
    </li>
  );
}

export function ClarifyView(props: {
  clarification: Clarification;
  /** The start, when its position is known. */
  origin?: LatLngPoint | null;
  onPick: (candidate: Candidate) => void;
}) {
  const { clarification, origin } = props;
  const { options } = clarification;
  const selects = useRef<(HTMLButtonElement | null)[]>([]);
  /** Numbers of the rows under the pointer and with the focus. The pointer comes first. */
  const [at, setAt] = useState<{ hovered: number | null; focused: number | null }>({
    hovered: null,
    focused: null,
  });
  const active = at.hovered ?? at.focused;
  const mark = (key: 'hovered' | 'focused', number: number, on: boolean) =>
    setAt((now) => {
      if (on) return now[key] === number ? now : { ...now, [key]: number };
      return now[key] === number ? { ...now, [key]: null } : now;
    });

  const publish = usePublishMap();
  const map = useMemo<PlanningMapModel>(
    () => ({
      routes: [],
      selected: 0,
      timeZone: '',
      origin: origin ? { lat: origin.lat, lng: origin.lng } : null,
      results: options.flatMap(({ name, location }, i) =>
        location ? [{ number: i + 1, name, position: location }] : [],
      ),
      activeResult: active,
      onResult: (number) => {
        const select = selects.current[number - 1];
        setAt({ hovered: null, focused: number });
        reveal(select?.closest('li'));
        // In a later task: the Enter that activated the pin must not also press this button.
        setTimeout(() => select?.focus({ preventScroll: true }), 0);
      },
    }),
    [options, origin?.lat, origin?.lng, active],
  );
  useEffect(() => publish(map), [map]);
  useEffect(() => () => publish(null), []);

  return (
    <div className="wf-planning-stage">
      <header className="wf-screen-head">
        <ScreenTitle text={clarification.question} />
        <p className="wf-screen-sub">{resultsFromGoogle(options.length)}</p>
      </header>
      <ul className="wf-candidates" aria-label="Places from Google">
        {options.map((candidate, i) => (
          <CandidateItem
            key={candidate.ref}
            candidate={candidate}
            number={i + 1}
            active={active === i + 1}
            onHover={(on) => mark('hovered', i + 1, on)}
            onFocus={(on) => mark('focused', i + 1, on)}
            selectRef={(button) => {
              selects.current[i] = button;
            }}
            onPick={() => props.onPick(candidate)}
          />
        ))}
      </ul>
    </div>
  );
}
