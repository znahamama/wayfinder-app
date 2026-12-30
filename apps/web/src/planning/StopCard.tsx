// One place of the itinerary: a plain card, not a button. Its times come first. The header is a grid
// of photo, text and the expand button, so nothing overlaps the name. The name is shown once, and
// what a screen reader needs about the place is in the hidden text right after it. The destination
// has its photo wide, on top of the card, as soon as there is one. Without one it is a card like the
// others, and never an empty frame.
import { useId, useState } from 'react';
import { photoEligible, type PlanStop } from '@wayfinder/shared';
import {
  DESTINATION,
  NOT_IN_REQUEST,
  accessStatuses,
  kindLabel,
  openQuestion,
  visitLength,
} from '../lib/copy';
import { HOURS_SOURCE, type HoursLabel as Hours } from '../lib/hoursLabel';
import { streetOf } from '../lib/street';
import { CreditLine } from '../photos/PhotoCredit';
import { PlacePhotoFrame } from '../photos/PlacePhoto';
import { useLoaded } from '../photos/useLoaded';
import { usePlacePhoto } from '../photos/usePlacePhoto';
import { Chip } from '../ui/Chip';
import { IconButton } from '../ui/IconButton';
import { MediaFrame } from '../ui/MediaFrame';
import { MediaSlot } from '../ui/MediaSlot';
import { HoursLabel } from './HoursLabel';
import { PlaceName } from './PlaceName';
import { StatusLine } from './StatusLine';

/**
 * "Gas station · 52 Kenmount Rd · 7 min stop (app estimate)", or "Destination · 5 Signal Hill Rd".
 * `last`: only its place in the plan makes it the destination, for a stop can have no kind either.
 */
export function stopMeta(stop: PlanStop, last: boolean): string {
  const parts = [
    last ? DESTINATION : kindLabel(stop.category),
    streetOf(stop),
    !last && stop.stopMinutes !== undefined && visitLength(stop.stopMinutes, stop.stopTimeSource),
  ];
  return parts.filter(Boolean).join(' · ');
}

export function StopCard(props: {
  stop: PlanStop;
  /** The destination. */
  last: boolean;
  /** "3:34 to 3:41", or "Arrive 3:56 PM". */
  times: string;
  /** Always shown, and once the card is open the times of the day too. */
  hours: Hours;
  /** "stop 2" or "the destination", for the expand button's name. */
  position: string;
  /** Read after the name: where the place sits in the trip, and every status. */
  srAfter: string;
}) {
  const { stop, last } = props;
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  // The size that Review shows too, so that it is asked for once.
  const { observe, loading, image, photo } = usePlacePhoto(stop, last ? 'large' : 'thumb');
  const loaded = useLoaded(last ? image?.src : undefined);
  const wide = loaded ? image : null;
  // The wide photo has little room below it, and the marker says already that it is the destination.
  const meta = wide ? streetOf(stop) : stopMeta(stop, last);
  // The open card adds only what is not in the header already.
  const access = accessStatuses(stop);
  const question = openQuestion(access);
  const more = access.filter((status) => status !== question);
  const { day } = props.hours;
  const hasLarge = !last && stop.hasPhoto === true && photoEligible(stop.category);
  /** Without anything to add, there is nothing to open. */
  const hasMore = open || hasLarge || wide || more.length > 0 || day;
  const classes = [
    'wf-card wf-stop-card',
    open && 'wf-stop-card--open',
    wide && 'wf-stop-card--wide',
  ];
  return (
    <div ref={observe} className={classes.filter(Boolean).join(' ')}>
      {wide && <MediaFrame aspect={open ? '16:9' : '3:1'} image={wide} />}
      <div className="wf-stop-head">
        {/* While open, the large photo with its own credit takes the thumbnail's place. */}
        {!wide && (
          <span className="wf-stop-media" hidden={open && hasLarge}>
            <MediaSlot size={48} category={stop.category} loading={loading} image={image} />
          </span>
        )}
        <div className="wf-stop-text">
          <p className="wf-stop-times" aria-hidden="true">
            {props.times}
          </p>
          <h4 className="wf-stop-name">
            <PlaceName name={stop.name} />
            <span className="wf-sr-only">{props.srAfter}</span>
          </h4>
          {meta && (
            <p className="wf-stop-meta" aria-hidden="true">
              {meta}
            </p>
          )}
          <HoursLabel label={props.hours} />
          {question && (
            <StatusLine tone={question.tone} className="wf-stop-status" hidden>
              {question.text}
            </StatusLine>
          )}
        </div>
        {hasMore && (
          <IconButton
            icon="chevron"
            label={`Details of ${props.position}`}
            className={open ? 'wf-expand wf-expand--open' : 'wf-expand'}
            aria-expanded={open}
            aria-controls={detailsId}
            onClick={() => setOpen(!open)}
          />
        )}
      </div>
      {photo && (wide || !open) && <CreditLine credit={photo} />}
      {stop.notInRequest && (
        <p className="wf-stop-tags">
          <Chip status="atRisk">{NOT_IN_REQUEST}</Chip>
        </p>
      )}
      <div className={open ? 'wf-grow wf-grow--open' : 'wf-grow'}>
        <div id={detailsId} className="wf-stop-details" hidden={!open}>
          {/* The large photo of a stop is asked for only once the card is open. */}
          {open && hasLarge && <PlacePhotoFrame place={stop} aspect="16:9" />}
          {open && day && (
            <p className="wf-stop-opening">
              {day.times} <small>{HOURS_SOURCE}</small>
            </p>
          )}
          {open && more.length > 0 && (
            <ul className="wf-status-list" aria-label="Checks">
              {more.map((s) => (
                <li key={s.text}>
                  <StatusLine tone={s.tone}>{s.text}</StatusLine>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
