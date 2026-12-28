import { useEffect, useMemo, useRef, useState } from 'react';
import { AdvancedMarker, Polyline, useMap } from '@vis.gl/react-google-maps';
import {
  decodePolyline,
  type LatLngPoint,
  type NavigationRoute,
  type NavigationView,
} from '@wayfinder/shared';
import { besideLine } from './trip/besideLine';
import { follow } from './trip/drivenRoad';
import { turnBetween } from './trip/drivingView';
import { splitAt, trackOf } from './trip/routeProgress';
import { useFollow } from './trip/useFollow';
import { useGlide, type Drive, type OnMove } from './trip/useGlide';
import { Icon } from './ui/Icon';
import { COLOR } from './ui/tokens';

export interface NavigationMapData {
  route: NavigationRoute | null;
  position: NavigationView['position'];
  /** From the plan confirmed in this session, when known. */
  destinationName?: string;
  /** What the card says about the trip. Without it nothing of the road counts as driven. */
  trip?: {
    id: string;
    /** The stop ahead, or the one the user has arrived at. */
    nextSeq: number | null;
    arrived: boolean;
    offRoute: boolean;
    over: boolean;
  };
  /** A closed road, and the way round it while the user decides. Both are encoded lines. */
  closure?: { closed: string; detour: string | null } | null;
  /** The car of the simulator. Never there for a real device. */
  drive?: Drive | undefined;
}

/** The way ahead in the accent colour. Same weight, opacity and order as before. */
export const TRIP_ROUTE_STYLE = {
  strokeColor: COLOR.accent,
  strokeOpacity: 0.85,
  strokeWeight: 6,
} as const;
/** The road already driven. The way ahead is above it where both use the same road. */
export const DRIVEN_STYLE = { ...TRIP_ROUTE_STYLE, strokeColor: COLOR.placeholder } as const;
/** A way round that is offered, next to the current route. */
export const DETOUR_STYLE = { ...TRIP_ROUTE_STYLE, strokeColor: COLOR.origin } as const;
export const CLOSED_STYLE = {
  strokeColor: COLOR.warning,
  strokeOpacity: 1,
  strokeWeight: 10,
} as const;
export const CLOSED_LABEL = 'Road closed (simulated)';
const Z = { driven: 1, detour: 2, ahead: 3, closed: 4, position: 10 } as const;
const CENTRE: [string, string] = ['50%', '50%'];

/** The label changes its side after a turn of this much, so that it does not jump to and fro. */
const LABEL_TURN_DEG = 15;

/** Beside the closed part, also when the map turns. */
function ClosedLabel({ line }: { line: readonly LatLngPoint[] }) {
  const map = useMap();
  const [heading, setHeading] = useState(() => map?.getHeading() ?? 0);
  useEffect(() => {
    if (!map) return;
    const listener = map.addListener('heading_changed', () => {
      const now = map.getHeading() ?? 0;
      setHeading((was) => (Math.abs(turnBetween(was, now)) < LABEL_TURN_DEG ? was : now));
    });
    return () => listener.remove();
  }, [map]);
  const label = useMemo(() => besideLine(line, heading), [line, heading]);
  if (!label) return null;
  return (
    <AdvancedMarker position={label.at} title={CLOSED_LABEL} anchorPoint={label.anchor}>
      <span className="wf-pin wf-pin--destination">
        <Icon name="warning" size={16} />
        <span className="wf-pin-name">{CLOSED_LABEL}</span>
      </span>
    </AdvancedMarker>
  );
}

/** The two things the button for the camera does. */
const [WHOLE, BACK] = ['Show whole route', 'Re-centre'];

/** The way ahead, the road driven, the stops and the user. Must be a child of Map. */
export function NavigationOverlay({ navigation }: { navigation: NavigationMapData }) {
  const { route, destinationName, trip } = navigation;
  const over = trip?.over ?? false;
  const position = over ? null : navigation.position;
  const map = useMap();
  const path = useMemo(() => (route ? decodePolyline(route.encodedPolyline) : []), [route]);
  const whole = useMemo(() => (path.length > 0 ? trackOf(path) : null), [path]);

  const progress =
    trip && !over
      ? follow(trip.id, route, position, { seq: trip.nextSeq, arrived: trip.arrived })
      : null;
  const track = progress ? progress.track : whole;
  const along = progress?.along ?? 0;
  const split = useMemo(() => track && splitAt(track, along), [track, along]);
  const { lat, lng } = position ?? {};
  const at = useMemo(
    () => (lat === undefined || lng === undefined ? null : { lat, lng }),
    [lat, lng],
  );

  const moveTo = useRef<OnMove>(() => true);
  const glide = useGlide(
    {
      track,
      revision: route?.revision ?? null,
      along,
      position: at,
      heading: progress?.heading ?? null,
      arrived: trip?.arrived ?? false,
      drive: navigation.drive,
    },
    (...car) => moveTo.current(...car),
    () => map?.getHeading() ?? 0,
  );
  useEffect(() => {
    const listener = map?.addListener('heading_changed', glide.redraw);
    return () => listener?.remove();
  }, [map]);
  const closedLine = (!over && navigation.closure?.closed) || null;
  const detourLine = (!over && navigation.closure?.detour) || null;
  const closed = useMemo(() => (closedLine ? decodePolyline(closedLine) : []), [closedLine]);
  const detour = useMemo(() => (detourLine ? decodePolyline(detourLine) : null), [detourLine]);
  /** All that the user decides on: from the car to the destination, and the closed part. */
  const both = useMemo(() => detour && [...detour, ...closed], [detour, closed]);
  const camera = useFollow(map, path, at !== null, glide.place, both);
  moveTo.current = camera.moveTo;

  return (
    <>
      {progress?.trail.map((driven, i) => (
        <Polyline key={i} path={driven} {...DRIVEN_STYLE} zIndex={Z.driven} />
      ))}
      {split && split.driven.length > 0 && (
        <Polyline ref={glide.driven} path={split.driven} {...DRIVEN_STYLE} zIndex={Z.driven} />
      )}
      {split && (
        <Polyline ref={glide.ahead} path={split.ahead} {...TRIP_ROUTE_STYLE} zIndex={Z.ahead} />
      )}
      {detour && <Polyline path={detour} {...DETOUR_STYLE} zIndex={Z.detour} />}
      {closed.length > 0 && <Polyline path={closed} {...CLOSED_STYLE} zIndex={Z.closed} />}
      {closed.length > 0 && <ClosedLabel line={closed} />}
      {route?.stops.map((stop, i) => {
        const last = i === route.stops.length - 1;
        const title = last ? 'Destination' : `Stop ${stop.seq + 1}`;
        return (
          <AdvancedMarker key={stop.seq} position={{ lat: stop.lat, lng: stop.lng }} title={title}>
            {last ? (
              <span className="wf-pin wf-pin--destination">
                <Icon name="flag" size={16} />
                {destinationName && <span className="wf-pin-name">{destinationName}</span>}
              </span>
            ) : (
              <span className="wf-pin wf-pin--stop">{stop.seq + 1}</span>
            )}
          </AdvancedMarker>
        );
      })}
      {at && (
        <AdvancedMarker
          ref={glide.marker}
          position={at}
          title="Your position"
          zIndex={Z.position}
          anchorPoint={CENTRE}
        >
          <span className="wf-pin wf-pin--position">
            <span ref={glide.arrow} className="wf-pin-arrow" hidden>
              <svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true">
                <path d="M12 2 20 21 12 16.5 4 21Z" />
              </svg>
            </span>
          </span>
        </AdvancedMarker>
      )}
      {map && at && (
        <button
          type="button"
          className="wf-map-button wf-camera-button"
          title={camera.following ? WHOLE : BACK}
          onClick={camera.toggle}
        >
          <Icon name={camera.following ? 'route' : 'locate'} size={24} />
          <span className="wf-sr-only">{camera.following ? WHOLE : BACK}</span>
        </button>
      )}
    </>
  );
}
