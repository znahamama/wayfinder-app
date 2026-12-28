// The closed set of stop categories. The UI and (from M1b) the model may only pick from this enum;
// the server owns how each category is searched and how membership is verified.
import { z } from 'zod';

export const Category = z.enum([
  'fuel',
  'coffee',
  'pharmacy',
  'grocery',
  'restaurant',
  'ev_charging',
  'parking',
  'atm',
]);
export type Category = z.infer<typeof Category>;

/** The fuels we can check. Anything else a provider lists is ignored. */
export const FuelType = z.enum(['regular_unleaded', 'midgrade', 'premium', 'diesel']);
export type FuelType = z.infer<typeof FuelType>;

export interface CategoryDefinition {
  label: string;
  /** Text Search query, used when searching along a route. */
  textQuery: string;
  /**
   * Google Places types (Table A) that prove membership. A result is kept only when its `types`
   * or `primaryType` intersects this list; a result with no types is never kept.
   */
  allowedTypes: readonly string[];
}

export const CATEGORIES: Readonly<Record<Category, CategoryDefinition>> = {
  fuel: { label: 'Gas station', textQuery: 'gas station', allowedTypes: ['gas_station'] },
  coffee: { label: 'Coffee', textQuery: 'coffee shop', allowedTypes: ['coffee_shop', 'cafe'] },
  pharmacy: {
    label: 'Pharmacy',
    textQuery: 'pharmacy',
    allowedTypes: ['pharmacy', 'drugstore'],
  },
  grocery: {
    label: 'Grocery store',
    textQuery: 'grocery store',
    allowedTypes: ['grocery_store', 'supermarket'],
  },
  restaurant: {
    label: 'Restaurant',
    textQuery: 'restaurant',
    allowedTypes: ['restaurant', 'fast_food_restaurant'],
  },
  ev_charging: {
    label: 'EV charging',
    textQuery: 'EV charging station',
    allowedTypes: ['electric_vehicle_charging_station'],
  },
  parking: {
    label: 'Parking',
    textQuery: 'parking',
    allowedTypes: ['parking', 'parking_lot', 'parking_garage'],
  },
  atm: { label: 'ATM', textQuery: 'ATM', allowedTypes: ['atm'] },
};

/** Deterministic membership check on provider-reported types. Unknown types never match. */
export function matchesCategory(
  category: Category,
  place: { types: readonly string[] | null; primaryType?: string | undefined },
): boolean {
  const allowed = CATEGORIES[category].allowedTypes;
  const reported = [...(place.types ?? []), ...(place.primaryType ? [place.primaryType] : [])];
  return reported.some((type) => allowed.includes(type));
}

/** The stops that may show a place photo (D18). Errands are shown as a category tile. */
const PHOTO_CATEGORIES: ReadonlySet<Category> = new Set(['coffee', 'restaurant']);

/**
 * May this place show a photo? Without a category it is a destination, or a candidate for one, and
 * may always. Of the stops only coffee and restaurant may: never fuel, ev_charging, parking, atm,
 * pharmacy or grocery.
 */
export function photoEligible(category: Category | null | undefined): boolean {
  return category == null || PHOTO_CATEGORIES.has(category);
}
