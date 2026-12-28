// The plan in travel order: leave now, each stop with its visit inside its card, the drives between
// them, and the destination. A dotted line on the left joins the markers. Every time is the API's own
// value in route.timeZone: nothing is added up here, even where the destination arrival is up to a
// minute after the sum of the legs.
import { useEffect, useRef, type MouseEvent } from 'react';
import { CATEGORIES, type PlanStop, type PlanVariant } from '@wayfinder/shared';
import { LEAVE_NOW, accessStatuses, visitLengthSpoken } from '../lib/copy';
import {
  formatArrivalTime,
  formatDistance,
  formatDuration,
  formatShortArrival,
  formatVisit,
} from '../lib/format';
import { hoursLabel } from '../lib/hoursLabel';
import { streetOf } from '../lib/street';
import type { StopFocus } from '../map/planningMap';
import { Icon } from '../ui/Icon';
import { focusWentToMap, pointerMoved, reveal } from '../ui/reveal';
import { DriveLine, type Leg } from './DriveLine';
import { StopCard } from './StopCard';

/** The mouse on the drive itself, or the keyboard in the card that it leads to. */
export type LookedAtBy = 'hovered' | 'focused';

/** For the mouse only. With the keyboard, the card after it does the same: this takes no focus. */
const looking = (onLeg: ((by: LookedAtBy, on: boolean) => void) | undefined) =>
  onLeg && {
    onMouseMove: (event: MouseEvent) => pointerMoved(event) && onLeg('hovered', true),
    onMouseLeave: () => onLeg('hovered', false),
  };

/** What a screen reader hears after the place's name. */
export function placeSpoken(
  stop: PlanStop,
  leg: Leg | undefined,
  departIso: string,
  timeZone: string,
): string {
  const parts: string[] = [];
  if (stop.category) parts.push(CATEGORIES[stop.category].label.toLowerCase());
  const street = streetOf(stop);
  if (street) parts.push(street);
  if (leg) {
    parts.push(
      `${formatDuration(leg.durationSeconds)} drive, ${formatDistance(leg.distanceMeters)}`,
    );
  }
  parts.push(`arrive ${formatArrivalTime(stop.arrivalIso, departIso, timeZone)}`);
  if (stop.stopMinutes !== undefined) {
    parts.push(visitLengthSpoken(stop.stopMinutes, stop.stopTimeSource));
  }
  if (stop.leaveIso) {
    parts.push(`leave ${formatArrivalTime(stop.leaveIso, departIso, timeZone)}`);
  }
  const { spoken } = hoursLabel(stop, departIso, timeZone);
  // Not "pm", and not the name of a day.
  parts.push(`${spoken.charAt(0).toLowerCase()}${spoken.slice(1)}`);
  for (const status of accessStatuses(stop)) parts.push(status.text.toLowerCase());
  return `, ${parts.join(', ')}.`;
}

export function ItineraryRow(props: {
  stop: PlanStop;
  index: number;
  last: boolean;
  leg: Leg | undefined;
  /** When the trip departs: a time on a later date says its day. */
  departIso: string;
  timeZone: string;
  /** Set for each click on this stop's marker. */
  pinned: object | null;
  onHover: ((on: boolean) => void) | undefined;
  /** The drive to this place is looked at, or no longer. */
  onLeg: ((by: LookedAtBy, on: boolean) => void) | undefined;
}) {
  const { stop, index, last, departIso, timeZone, pinned, onHover, onLeg } = props;
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (pinned) reveal(card.current);
  }, [pinned]);
  const title = last ? 'Destination' : `Stop ${index + 1}`;
  return (
    <li className={last ? 'wf-it-row wf-it-row--destination' : 'wf-it-row'}>
      <DriveLine leg={props.leg} {...looking(onLeg)} />
      <div className="wf-it-place">
        <span className="wf-it-marker" aria-hidden="true">
          {last ? <Icon name="flag" size={16} /> : index + 1}
        </span>
        <div
          ref={card}
          className={pinned ? 'wf-it-card wf-it-card--focused' : 'wf-it-card'}
          {...(onHover && {
            onMouseMove: (event) => pointerMoved(event) && onHover(true),
            onMouseLeave: () => onHover(false),
          })}
          onFocus={() => {
            onHover?.(true);
            onLeg?.('focused', true);
          }}
          onBlur={(event) => {
            if (!focusWentToMap(event.nativeEvent)) onHover?.(false);
            onLeg?.('focused', false);
          }}
        >
          <span className="wf-sr-only">{title}, </span>
          <StopCard
            stop={stop}
            last={last}
            times={
              last
                ? `Arrive ${formatShortArrival(stop.arrivalIso, departIso, timeZone)}`
                : formatVisit(stop.arrivalIso, stop.leaveIso, departIso, timeZone)
            }
            hours={hoursLabel(stop, departIso, timeZone)}
            position={last ? 'the destination' : `stop ${index + 1}`}
            srAfter={placeSpoken(stop, props.leg, departIso, timeZone)}
          />
        </div>
      </div>
    </li>
  );
}

export function Itinerary(props: {
  variant: PlanVariant;
  timeZone: string;
  /** The stop chosen on the map: its card has a ring and is scrolled to. */
  focus?: StopFocus | null;
  /** A stop's card is hovered or focused, or no longer. Not called for the destination. */
  onHoverStop?: (index: number, on: boolean) => void;
  /** A drive is looked at, or no longer: the one that leads to the place at `index`. */
  onLeg?: (index: number, by: LookedAtBy, on: boolean) => void;
}) {
  const { variant, timeZone, focus, onHoverStop, onLeg } = props;
  const { stops, route, timing } = variant;
  return (
    <ol className="wf-itinerary" aria-label="Itinerary">
      <li className="wf-it-row wf-it-row--start">
        <div className="wf-it-place">
          <span className="wf-it-marker wf-it-marker--origin" aria-hidden="true" />
          <div className="wf-it-start">
            <p>{LEAVE_NOW}</p>
          </div>
        </div>
      </li>
      {stops.map((stop, i) => (
        <ItineraryRow
          key={stop.ref}
          stop={stop}
          index={i}
          last={i === stops.length - 1}
          leg={route.legs[i]}
          departIso={timing.departIso}
          timeZone={timeZone}
          pinned={focus?.pinned?.index === i ? focus.pinned : null}
          onHover={onHoverStop && i < stops.length - 1 ? (on) => onHoverStop(i, on) : undefined}
          onLeg={onLeg && ((by, on) => onLeg(i, by, on))}
        />
      ))}
    </ol>
  );
}
