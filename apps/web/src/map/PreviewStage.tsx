// What stands on the map while the camera follows a route: the way back, a card at each place, and the
// bar with the way that is behind the camera. The panel is away for so long (AppShell.tsx). The camera
// is in flyover.ts, and useFlyover.ts says where it is.
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { CATEGORIES, type PlanStop } from '@wayfinder/shared';
import {
  DESTINATION,
  PREVIEWING,
  SKIP_PREVIEW,
  arriveAt,
  backToPlan,
  placeOfAll,
} from '../lib/copy';
import { formatArrivalTime, formatShortArrival, formatVisit } from '../lib/format';
import { hoursLabel } from '../lib/hoursLabel';
import { streetOf } from '../lib/street';
import { usePhotoCache } from '../photos/PhotoCacheProvider';
import { CreditLine } from '../photos/PhotoCredit';
import { useLoaded } from '../photos/useLoaded';
import { mayHavePhoto, useAskedPhoto } from '../photos/usePlacePhoto';
import { HoursLabel } from '../planning/HoursLabel';
import { PlaceName } from '../planning/PlaceName';
import { Icon, categoryIcon } from '../ui/Icon';
import { MediaImg } from '../ui/MediaSlot';
import { MOTION_MS } from '../ui/tokens';
import type { Rect, Size } from './mapInsets';
import type { MapRoute } from './planningMap';
import { useLingering } from './useLingering';
import { useMapInsets } from './useMapFrame';

/** Between the card and its marker, and between the card and what else is on the map. */
const GAP_PX = 16;
/** So much of the card is above the middle of its marker, where there is room. */
const ABOVE_SHARE = 0.7;

/**
 * Where the card stands: right of its marker, or left of it, and where neither has room above or below
 * it. Never over it. All in the same pixels.
 */
export function placeCard(at: Rect, card: Size, free: Rect): { left: number; top: number } {
  const within = (from: number, size: number, start: number, end: number) =>
    Math.max(start, Math.min(from, end - size));
  const middle = { x: (at.left + at.right) / 2, y: (at.top + at.bottom) / 2 };
  const beside = [at.right + GAP_PX, at.left - GAP_PX - card.width].find(
    (left) => left >= free.left && left + card.width <= free.right,
  );
  if (beside !== undefined) {
    const top = middle.y - card.height * ABOVE_SHARE;
    return { left: beside, top: within(top, card.height, free.top, free.bottom) };
  }
  const above = at.top - GAP_PX - card.height;
  return {
    left: within(middle.x - card.width / 2, card.width, free.left, free.right),
    top: above >= free.top ? above : at.bottom + GAP_PX,
  };
}

interface Trip {
  departIso: string;
  timeZone: string;
}

function PlaceCard(props: {
  stop: PlanStop;
  /** From 1. Null: the destination. */
  number: number | null;
  trip: Trip;
  leaving: boolean;
  /** The marker of the place. Null: the card has a place of its own, as on a phone. */
  marker: RefObject<HTMLElement | null> | null;
}) {
  const { stop, number, marker } = props;
  const { departIso, timeZone } = props.trip;
  const card = useRef<HTMLDivElement>(null);
  const { image, photo } = useAskedPhoto(stop, 'large');
  const shown = useLoaded(image?.src);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  // Again when a photo comes late, because the card is taller then. The camera stands still for so long.
  useLayoutEffect(() => {
    const box = card.current;
    const stage = box?.parentElement;
    if (!marker || !box || !stage) return;
    const all = stage.getBoundingClientRect();
    const at = marker.current?.getBoundingClientRect() ?? all;
    const edge = (selector: string) => stage.querySelector(selector)?.getBoundingClientRect();
    const free = {
      left: all.left + GAP_PX,
      right: all.right - GAP_PX,
      top: (edge('.wf-preview-back')?.bottom ?? all.top) + GAP_PX,
      bottom: (edge('.wf-preview-bar')?.top ?? all.bottom) - GAP_PX,
    };
    const { left, top } = placeCard(at, { width: box.offsetWidth, height: box.offsetHeight }, free);
    setPlace({ left: left - all.left, top: top - all.top });
  }, [shown]);
  const kind = [stop.category && CATEGORIES[stop.category].label, streetOf(stop)].filter(Boolean);
  const when =
    number === null
      ? `${DESTINATION} · ${arriveAt(formatArrivalTime(stop.arrivalIso, departIso, timeZone))}`
      : `Stop ${number} · ${formatVisit(stop.arrivalIso, stop.leaveIso, departIso, timeZone)}`;
  const hours = hoursLabel(stop, departIso, timeZone);
  const photographed = shown && image !== null;
  const classes = [
    'wf-place-card',
    photographed && 'wf-place-card--photo',
    props.leaving && 'wf-leaving',
  ];
  return (
    <div ref={card} className={classes.filter(Boolean).join(' ')} style={place ?? undefined}>
      <span className="wf-place-card-media">
        {photographed ? (
          <MediaImg image={image} />
        ) : (
          <Icon name={number === null ? 'flag' : categoryIcon(stop.category)} size={20} />
        )}
      </span>
      <div className="wf-place-card-text">
        <p className="wf-place-card-when">{when}</p>
        <p className="wf-place-card-name">
          <PlaceName name={stop.name} />
        </p>
        {kind.length > 0 && <p className="wf-place-card-kind">{kind.join(' · ')}</p>}
        <HoursLabel label={hours} />
        <p className="wf-sr-only">{hours.spoken}</p>
        {photographed && photo && <CreditLine credit={photo} />}
      </div>
    </div>
  );
}

/** So many dots have room for all names. With more of them only the current one has its name. */
const NAMED_DOTS = 3;

/** "4:34": a dot has little room, and the card has the whole time. */
const dotTime = (iso: string, { departIso, timeZone }: Trip) =>
  formatShortArrival(iso, departIso, timeZone).replace(/ [AP]M$/, '');

function PreviewBar(props: {
  places: readonly PlanStop[];
  trip: Trip;
  /** How many places are behind the camera, with the start. */
  reached: number;
  line: RefObject<HTMLSpanElement | null>;
  onEnd: () => void;
}) {
  const { places, reached } = props;
  const dots = [
    { key: 'start', name: 'Start', time: null },
    ...places.map(({ ref, name, arrivalIso }) => ({
      key: ref,
      name,
      time: dotTime(arrivalIso, props.trip),
    })),
  ];
  // It takes the place of the button that was pressed.
  const skip = useRef<HTMLButtonElement>(null);
  useEffect(() => skip.current?.focus({ preventScroll: true }), []);
  return (
    <section className="wf-preview-bar" aria-label={PREVIEWING}>
      <div className="wf-preview-way">
        <p className="wf-preview-title">
          {PREVIEWING} · {placeOfAll(reached, dots.length)}
        </p>
        <div className="wf-preview-line" aria-hidden="true">
          <span ref={props.line} />
        </div>
        <ol
          className={`wf-preview-dots${dots.length > NAMED_DOTS ? ' wf-preview-dots--many' : ''}`}
        >
          {dots.map(({ key, name, time }, i) => {
            const current = i === reached - 1;
            return (
              <li
                key={key}
                className={[
                  'wf-preview-dot',
                  i < reached && 'wf-preview-dot--behind',
                  current && 'wf-preview-dot--current',
                ]
                  .filter(Boolean)
                  .join(' ')}
                aria-current={current ? 'step' : undefined}
                style={{ left: `${(i / (dots.length - 1)) * 100}%` }}
              >
                <span className="wf-preview-label">
                  <span className="wf-preview-name">{name}</span>
                  {time && (
                    <>
                      <span className="wf-preview-apart">&nbsp;·&nbsp;</span>
                      <span>{time}</span>
                    </>
                  )}
                </span>
              </li>
            );
          })}
        </ol>
      </div>
      <button ref={skip} type="button" className="wf-preview-skip" onClick={props.onEnd}>
        {SKIP_PREVIEW}
      </button>
    </section>
  );
}

export function PreviewStage(props: {
  route: MapRoute;
  timeZone: string;
  /** The stops are on the road, so the camera stands at each of them. Otherwise only at the end. */
  withStops: boolean;
  place: number | null;
  reached: number;
  line: RefObject<HTMLSpanElement | null>;
  marker: RefObject<HTMLElement | null>;
  onEnd: () => void;
}) {
  const { route, timeZone, place, onEnd } = props;
  const { places: all = [] } = route;
  const places = props.withStops ? all : all.slice(-1);
  const { band } = useMapInsets();
  const cache = usePhotoCache();
  // At once and for all of them, so that most are there when the camera is. Nothing waits for them.
  useEffect(() => {
    for (const stop of places) if (mayHavePhoto(stop)) cache?.request(stop.ref, 'large');
  }, []);
  const trip = { departIso: route.departIso ?? route.arrivalIso, timeZone };
  const cards = useLingering(place === null ? [] : [{ key: String(place) }], MOTION_MS.leave);
  return (
    <div className="wf-preview-stage">
      <button type="button" className="wf-preview-back" onClick={onEnd}>
        <Icon name="chevron" size={20} />
        <span>{backToPlan(route.destinationName ?? DESTINATION)}</span>
      </button>
      {cards.map(({ key, leaving }) => {
        const stop = places[Number(key)];
        return (
          stop && (
            <PlaceCard
              key={key}
              stop={stop}
              number={stop === places.at(-1) ? null : Number(key) + 1}
              trip={trip}
              leaving={leaving}
              marker={band === 'phone' ? null : props.marker}
            />
          )
        );
      })}
      <PreviewBar
        places={places}
        trip={trip}
        reached={props.reached}
        line={props.line}
        onEnd={onEnd}
      />
    </div>
  );
}
