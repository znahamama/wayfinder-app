import { APIProvider, Map } from '@vis.gl/react-google-maps';
import { PlanningOverlay } from './map/PlanningOverlay';
import type { PlanningMapModel } from './map/planningMap';
import { NavigationOverlay, type NavigationMapData } from './NavigationOverlay';

// Initial map viewport only. Never used as an origin or sent to the server.
const ST_JOHNS = { lat: 47.5615, lng: -52.7126 };
const apiKey = import.meta.env.VITE_GOOGLE_MAPS_BROWSER_KEY;
/** Without a key a message is shown instead of the map. */
export const HAS_MAP_KEY = Boolean(apiKey);
// AdvancedMarker needs a map ID. DEMO_MAP_ID is Google's documented value for development.
const mapId = import.meta.env.VITE_GOOGLE_MAP_ID || 'DEMO_MAP_ID';

export const PLANNING_CONTROLS = {
  mapTypeControl: false,
  streetViewControl: false,
  fullscreenControl: false,
  clickableIcons: false,
} as const;
/** The trip view keeps the map as quiet as planning does. */
export const TRIP_CONTROLS = {
  mapTypeControl: false,
  streetViewControl: false,
  fullscreenControl: false,
  clickableIcons: false,
} as const;

/** Render it inside MapPanel, which handles every way the map can fail. */
export function MapView(props: {
  planning: PlanningMapModel | null;
  navigation: NavigationMapData | null;
  onUnavailable: () => void;
  onDrawn: () => void;
}) {
  if (!apiKey) {
    return (
      <div role="alert" className="error-banner">
        Map unavailable: VITE_GOOGLE_MAPS_BROWSER_KEY is not set in .env.
      </div>
    );
  }

  return (
    <div className="map-area">
      <APIProvider apiKey={apiKey} onError={props.onUnavailable}>
        <Map
          className="map"
          defaultCenter={ST_JOHNS}
          defaultZoom={13}
          gestureHandling="greedy"
          mapId={mapId}
          onTilesLoaded={props.onDrawn}
          // Both scopes keep the map quiet. Each value is set in both, because leaving one out
          // would not turn a control back off.
          {...(props.navigation ? TRIP_CONTROLS : PLANNING_CONTROLS)}
          // During a preview Google's buttons go too. Its logo, its terms and the keyboard stay.
          disableDefaultUI={!props.navigation && props.planning?.flying === true}
          {...(!props.navigation && props.planning?.onClear && { onClick: props.planning.onClear })}
        >
          {props.navigation ? (
            <NavigationOverlay navigation={props.navigation} />
          ) : (
            props.planning && <PlanningOverlay model={props.planning} />
          )}
        </Map>
      </APIProvider>
    </div>
  );
}
