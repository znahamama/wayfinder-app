import { createContext, useContext } from 'react';

/** Trips this page has seen ended or deleted. Nothing may offer to start one of them again. */
export interface TripsOver {
  ids: ReadonlySet<string>;
  /**
   * `underWay`: one of them was being driven until now. The device has moved since, so a start that
   * came from it is given up. Trips that were opened in this page count as such by themselves.
   */
  add: (tripIds: readonly string[], underWay?: boolean) => void;
}

export const TripsOverContext = createContext<TripsOver>({ ids: new Set(), add: () => undefined });

export const useTripsOver = () => useContext(TripsOverContext);
