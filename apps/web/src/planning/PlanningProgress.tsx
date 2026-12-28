// While the assistant works, in the frame that the plans use too (PlanFrame.tsx): the seconds in the
// bar, what was understood below it, and each part of the work in the card. All of it follows the
// server's steps (planningFacts.ts). Only the seconds, and the line that they fill, follow the clock.
import { useEffect, useState } from 'react';
import { CATEGORIES } from '@wayfinder/shared';
import { ENTER_ADDRESSES, PLANNING_TITLE, PLANNING_TRIP, foundPlace } from '../lib/copy';
import { Icon } from '../ui/Icon';
import { PlaceName } from './PlaceName';
import { settledPlace, type PlanningFacts } from './planningFacts';
import { deadlineOf, planningRows } from './planningRows';

const DEADLINE_S = 10;
/** A name this long takes three lines in the large size. */
const LONG_NAME = 34;

/** The user's own words, never Google's: the destination, each stop, and the deadline. */
function wordsOf(facts: PlanningFacts, now: Date): string[] {
  const { understood } = facts;
  if (!understood) return [];
  const deadline = deadlineOf(facts, now);
  return [
    ...(understood.destination ? [`To ${understood.destination}`] : []),
    ...understood.stops.map(({ category, typed }) => typed ?? CATEGORIES[category].label),
    ...(deadline ? [`By ${deadline}`] : []),
  ];
}

/** In the bar. Not read out: neither the seconds nor the line say how much is done. */
export function Seconds() {
  const [startedAt] = useState(() => Date.now());
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setElapsed((Date.now() - startedAt) / 1000), 250);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <>
      <p className="wf-top-bar-time" aria-hidden="true">
        {Math.min(Math.floor(elapsed), DEADLINE_S)} s · up to {DEADLINE_S} s
      </p>
      <span className="wf-top-bar-track" aria-hidden="true">
        <span style={{ transform: `scaleX(${Math.min(elapsed / DEADLINE_S, 1)})` }} />
      </span>
    </>
  );
}

export function Understood({ facts }: { facts: PlanningFacts }) {
  const [now] = useState(() => new Date());
  const words = wordsOf(facts, now);
  if (words.length === 0) return null;
  return (
    <ul className="wf-understood" aria-label="What was understood">
      {words.map((word, i) => (
        <li key={`${i} ${word}`}>{word}</li>
      ))}
    </ul>
  );
}

export function PlanningProgress(props: {
  facts: PlanningFacts;
  onManual: () => void;
  /** Says it to screen-reader users. */
  announce: (message: string) => void;
}) {
  const { facts, announce } = props;
  const [now] = useState(() => new Date());
  const place = settledPlace(facts)?.name;
  // Once, and not the rows. It is taken back when it is no longer true, and when the answer comes.
  useEffect(() => {
    if (place === undefined) return;
    announce(foundPlace(place));
    return () => announce('');
  }, [place]);

  const isRead = facts.understood !== null || facts.places !== null;
  return (
    <>
      <p role="status" className="wf-planning-now">
        {PLANNING_TRIP}
      </p>
      <h2
        className={
          place && place.length > LONG_NAME
            ? 'wf-planning-title wf-planning-title--long'
            : 'wf-planning-title'
        }
      >
        {place === undefined ? (
          isRead ? (
            PLANNING_TITLE.finding
          ) : (
            PLANNING_TITLE.reading
          )
        ) : (
          <>
            {PLANNING_TITLE.findingTo} <PlaceName name={place} />
          </>
        )}
      </h2>
      <ul className="wf-planning-rows">
        {planningRows(facts, now).map((row) => (
          <li key={row.key} className={`wf-planning-row wf-planning-row--${row.state}`}>
            <span className="wf-planning-mark">
              <Icon name={row.state === 'done' ? 'check' : row.icon} size={16} />
            </span>
            <span className="wf-planning-row-text">
              {row.text}
              {row.place !== undefined && (
                <>
                  {' '}
                  <PlaceName name={row.place} />
                </>
              )}
            </span>
          </li>
        ))}
      </ul>
      {/* The shape of the plans that come. */}
      <div className="wf-planning-blocks" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
      <button type="button" className="wf-text-button" onClick={props.onManual}>
        {ENTER_ADDRESSES}
      </button>
    </>
  );
}
