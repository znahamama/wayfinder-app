import { createContext, useContext } from 'react';
import type { PlanningMapModel } from './planningMap';

/**
 * How a planning stage tells the map what to draw. Null hands the map back to the manual route,
 * if there is one.
 */
export const PlanningMapContext = createContext<(model: PlanningMapModel | null) => void>(
  () => undefined,
);

export const usePublishMap = () => useContext(PlanningMapContext);

/**
 * False while a message stands where the map would be. Google's content then needs Google's logo
 * beside it, because no map shows it.
 */
export const MapShownContext = createContext(true);

export const useMapShown = () => useContext(MapShownContext);
