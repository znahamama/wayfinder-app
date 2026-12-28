import { lazy } from 'react';

/**
 * Null unless this is the development server with the flag set. A production build replaces `DEV`
 * with false, so the import below and everything behind it is left out of the bundle.
 */
export const Simulator =
  import.meta.env.DEV && import.meta.env.VITE_ENABLE_GPS_SIM === 'true'
    ? lazy(() => import('./SimulatorPanel'))
    : null;
