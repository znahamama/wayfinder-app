// The map while a trip is planned: only what the server has said so far. Every part comes with its
// step, and fades once a later step or the answer takes it away. Must be a child of Map.
import { useMemo, type CSSProperties } from 'react';
import { AdvancedMarker, Polyline } from '@vis.gl/react-google-maps';
import { decodePolyline, splitAt, trackOf, type LatLngPoint } from '@wayfinder/shared';
import { foundPlace, kindLabel } from '../lib/copy';
import { categoryIcon, Icon } from '../ui/Icon';
import { MOTION_MS, ROAD_STYLE } from '../ui/tokens';
import { metresBetween, placeKey, type LiveMap } from './planningMap';
import { useGrowth } from './useGrowth';
import { useLingering } from './useLingering';

const CENTRE: [string, string] = ['50%', '50%'];
/** All stops are there after this and the time of one of them (--wf-duration-pop). */
const STOPS_APART_MS = 100;

/** Two rings that spread from a place and fade, one after the other, until they are taken away. */
export const Rings = () => (
  <span className="wf-rings" aria-hidden="true">
    <span />
    <span />
  </span>
);

function Road({ path, leaving }: { path: readonly LatLngPoint[]; leaving: boolean }) {
  const track = useMemo(() => trackOf(path), [path]);
  const drawn = useGrowth(MOTION_MS.road, true);
  const gone = useGrowth(MOTION_MS.leave, leaving);
  const shown = useMemo(() => splitAt(track, track.length * drawn).driven, [track, drawn]);
  return (
    <Polyline
      path={shown}
      {...ROAD_STYLE}
      strokeOpacity={ROAD_STYLE.strokeOpacity * (leaving ? 1 - gone : 1)}
    />
  );
}

const NOTHING: Pick<LiveMap, 'places' | 'road' | 'stops' | 'comparing'> = {
  places: [],
  road: null,
  stops: [],
  comparing: false,
};

/** Stays mounted without `live`, so that what it has drawn can fade under the answer. */
export function PlanningLive(props: {
  live: LiveMap | undefined;
  origin: LatLngPoint | null | undefined;
  /** How wide the pill of the destination can be. Null: as wide as the styles allow. */
  pillWidth: number | null;
  zIndex: { stop: number; destination: number };
}) {
  const { places, road, stops, comparing } = props.live ?? NOTHING;
  const { origin, pillWidth, zIndex } = props;
  const [settled] = places.length === 1 ? places : [];
  const destinations = useLingering(
    settled ? [{ ...settled, key: placeKey(settled.position) }] : [],
    MOTION_MS.leave,
  );
  const roads = useLingering(
    useMemo(() => (road ? [{ key: road, path: decodePolyline(road) }] : []), [road]),
    MOTION_MS.leave,
  );
  const pins = useLingering(
    useMemo(() => {
      const from = origin ?? stops[0]?.position;
      const away = (at: LatLngPoint) => (from ? metresBetween(from, at) : 0);
      return stops
        .toSorted((a, b) => away(a.position) - away(b.position))
        .map((stop, i) => ({
          ...stop,
          key: `${stop.category ?? 'place'} ${placeKey(stop.position)}`,
          delay: Math.round((i / Math.max(1, stops.length - 1)) * STOPS_APART_MS),
        }));
    }, [stops, origin?.lat, origin?.lng]),
    MOTION_MS.leave,
  );
  const leave = (leaving: boolean) => (leaving ? ' wf-leaving' : '');

  return (
    <>
      {roads.map(({ key, path, leaving }) => (
        <Road key={`road-${key}`} path={path} leaving={leaving} />
      ))}
      {pins.map(({ key, category, position, delay, leaving }) => (
        <AdvancedMarker
          // A second kind of stop can be at the same place.
          key={`stop-${key}`}
          position={position}
          title={kindLabel(category)}
          zIndex={zIndex.stop}
          anchorPoint={CENTRE}
        >
          <span
            className={`wf-found-stop${leave(leaving)}`}
            style={{ '--wf-delay': `${delay}ms` } as CSSProperties}
          >
            <span className={comparing ? 'wf-found-stop-pin wf-compared' : 'wf-found-stop-pin'}>
              <Icon name={categoryIcon(category)} size={16} />
            </span>
          </span>
        </AdvancedMarker>
      ))}
      {destinations.map(({ key, name, position, leaving }) => (
        <AdvancedMarker
          key={`destination-${key}`}
          position={position}
          title={foundPlace(name)}
          zIndex={zIndex.destination}
          anchorPoint={CENTRE}
        >
          <span className={`wf-spot wf-spot--destination${leave(leaving)}`}>
            <Rings />
            <span className="wf-spot-drop">
              <span className="wf-spot-dot" />
              <span
                className="wf-spot-name wf-pin wf-pin--destination"
                style={{ maxWidth: pillWidth ?? undefined }}
              >
                <Icon name="flag" size={16} />
                <span className="wf-pin-name">{name}</span>
              </span>
            </span>
          </span>
        </AdvancedMarker>
      ))}
    </>
  );
}
