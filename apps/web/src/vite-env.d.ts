/// <reference types="vite/client" />
/// <reference types="google.maps" />

interface ImportMetaEnv {
  readonly VITE_GOOGLE_MAPS_BROWSER_KEY?: string;
  readonly VITE_GOOGLE_MAP_ID?: string;
  /** Development only: 'true' replaces the device's GPS with the simulator. */
  readonly VITE_ENABLE_GPS_SIM?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
