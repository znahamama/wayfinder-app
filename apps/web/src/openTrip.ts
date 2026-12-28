import { createContext, useContext } from 'react';

/** Opens the navigation view of a saved trip, which starts it when it has not started yet. */
export const OpenTripContext = createContext<(tripId: string) => void>(() => undefined);

export const useOpenTrip = () => useContext(OpenTripContext);
