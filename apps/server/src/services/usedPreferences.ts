// Which saved preferences count for one trip. Code adds them after the request was read and checked,
// so the model has no part in it. The request always wins, and only what is relevant is used.
import type {
  AccessibilityNeed,
  Category,
  FuelType,
  PreferenceInput,
  PreferenceKey,
} from '@wayfinder/shared';
import { tokens } from '../ai/grounding.js';
import { isCategory } from '../ai/stopKind.js';
import type { SpeaksOf } from '../ai/unstated.js';
import type { Place } from '../maps/types.js';
import { accessibilityOf } from '../solver/candidates.js';
import type { Constraints, Wish } from '../solver/types.js';
import type { UsualDestination } from './preferences.js';

export interface SavedPreferences {
  saved: readonly PreferenceInput[];
  /** Not needed for a stop. */
  destinations?: readonly UsualDestination[];
  /** Left out of this one answer by the user. */
  without: readonly PreferenceKey[];
}

export interface UsedPreferences {
  constraints: Constraints;
  /** Why a saved one was not used, where the user could expect it. */
  notes: string[];
  /** Named in the request and not saved. */
  canRemember: PreferenceInput[];
}

const nameWords = (name: string) => tokens(name).join(' ');
/** "Home", "my home" and "the home" are the same word for a place. */
const bareName = (name: string) => nameWords(name).replace(/^(?:my|the|our) (?=.)/, '');
export const isSameName = (one: string, other: string) => bareName(one) === bareName(other);

/** The usual destination that the request names in full: "home", and not "Home Depot". */
export const usualDestinationFor = (destinations: readonly UsualDestination[], named: string) =>
  destinations.find(({ name }) => isSameName(name, named));

/** As the user reads them in a sentence. */
export const PREFERENCE_NOUNS: Readonly<Record<PreferenceKey, string>> = {
  usual_destination: 'usual destination',
  avoid_tolls: 'preference to avoid tolls',
  fuel_type: 'fuel type',
  accessibility_need: 'accessibility need',
};
export const accessibilityLabel = (need: AccessibilityNeed) =>
  need === 'wheelchair_parking'
    ? 'Wheelchair-accessible parking'
    : 'Wheelchair-accessible entrance';
export const fuelLabel = (fuel: FuelType) => `Fuel: ${fuel.replaceAll('_', ' ')}`;

/** For a word about it that the record does not show: "not diesel", "no wheelchair access today". */
const MENTIONED: Readonly<Record<PreferenceInput['key'], string>> = {
  avoid_tolls: 'You mentioned tolls, so your saved preference to avoid them was not used.',
  fuel_type: 'You mentioned a fuel type, so your saved one was not used.',
  accessibility_need: 'You mentioned accessibility, so your saved need was not used.',
};

/** Something the assistant recorded without a word for it is not the request. */
const isAsked = (wish: Wish<unknown> | null) => wish !== null && !wish.notInRequest;

type InputKey = PreferenceInput['key'];
type Value<K extends InputKey> = Extract<PreferenceInput, { key: K }>['value'];

/** The value of one kind, marked as saved. */
export function savedWish<K extends InputKey>(
  saved: readonly PreferenceInput[],
  key: K,
): Wish<Value<K>> | null {
  const found = saved.find((one): one is Extract<PreferenceInput, { key: K }> => one.key === key);
  return found
    ? { value: found.value as Value<K>, strength: found.strength, isPreference: true }
    : null;
}

export function usePreferences(
  constraints: Constraints,
  { saved, without }: SavedPreferences,
  speaksOf: SpeaksOf,
  /** The request names a usual destination that the user left out. */
  isDestinationLeftOut = false,
): UsedPreferences {
  const mentioned: string[] = [];
  const leftOut: PreferenceKey[] = isDestinationLeftOut ? ['usual_destination'] : [];
  const pick = <K extends InputKey>(key: K, isRelevant: boolean, isMentioned: boolean) => {
    const wish = savedWish(saved, key);
    if (!wish || !isRelevant) return null;
    if (without.includes(key)) leftOut.push(key);
    else if (isMentioned) mentioned.push(MENTIONED[key]);
    else return wish;
    return null;
  };
  const { accessibility, fuelType, avoidTolls = null, stops } = constraints;
  const hasGasStation = stops.some(({ category }) => category === 'fuel');
  // "Esso" by its name alone can turn out to be one. Until then nothing is said about it, and
  // without one the solver drops the wish again.
  const mayHaveOne = stops.some(({ category }) => !isCategory(category));
  const isFuelOpen = !without.includes('fuel_type') && !speaksOf.fuelType;
  const used: Constraints = {
    ...constraints,
    accessibility: isAsked(accessibility)
      ? accessibility
      : (pick('accessibility_need', true, speaksOf.accessibility) ?? accessibility),
    fuelType: isAsked(fuelType)
      ? fuelType
      : (pick('fuel_type', hasGasStation, speaksOf.fuelType) ??
        (mayHaveOne && isFuelOpen ? savedWish(saved, 'fuel_type') : null) ??
        fuelType),
    avoidTolls: avoidTolls ?? pick('avoid_tolls', true, speaksOf.tolls),
  };

  const isNew = (key: PreferenceKey, wish: Wish<unknown> | null) =>
    isAsked(wish) && !saved.some((one) => one.key === key);
  // "Prefer" also for what this trip requires: a stronger rule for every trip is the user's choice.
  const strength = 'prefer' as const;
  const canRemember: PreferenceInput[] = [];
  if (isNew('avoid_tolls', avoidTolls)) {
    canRemember.push({ key: 'avoid_tolls', value: true, strength });
  }
  if (fuelType && isNew('fuel_type', fuelType)) {
    canRemember.push({ key: 'fuel_type', value: fuelType.value, strength });
  }
  if (accessibility && isNew('accessibility_need', accessibility)) {
    canRemember.push({ key: 'accessibility_need', value: accessibility.value, strength });
  }
  return { constraints: used, notes: [...leftOutNote(leftOut), ...mentioned], canRemember };
}

function leftOutNote(keys: readonly PreferenceKey[], what: 'trip' | 'stop' = 'trip'): string[] {
  const names = keys.map((key) => PREFERENCE_NOUNS[key]).join(' and ');
  return names ? [`Not used for this ${what}, as you asked: your saved ${names}.`] : [];
}

// ---- one more stop for a trip under way ----

/** A saved preference that a new stop is compared with. */
export interface StopCheck {
  key: InputKey;
  label: string;
  isRequired: boolean;
  /** What is known of this place. Null when it reports nothing. */
  meets(place: Place): boolean | null;
  /** The sentence for the card. */
  note(place: Place): string;
}

/** A sentence for a new stop records nothing about these, so only words against one count. */
export function checksForStop(
  category: Category,
  { saved, without }: SavedPreferences,
  against: SpeaksOf,
): { checks: StopCheck[]; notes: string[] } {
  const checks: StopCheck[] = [];
  const add = (
    key: InputKey,
    label: string,
    { strength }: Wish<unknown>,
    meets: StopCheck['meets'],
    [yes, no, unknown]: [string, string, string],
  ) => {
    const isRequired = strength === 'must';
    const note = (place: Place) => {
      const known = meets(place);
      return `Checked from your preferences: ${label} (${isRequired ? 'always required' : 'preferred'}). This place ${known === null ? unknown : known ? yes : no}.`;
    };
    checks.push({ key, label, isRequired, meets, note });
  };
  const need = savedWish(saved, 'accessibility_need');
  if (need) {
    add(
      'accessibility_need',
      accessibilityLabel(need.value),
      need,
      (place) => accessibilityOf(place, need.value),
      ['reports it', 'reports that it has none', 'does not report it'],
    );
  }
  const fuel = category === 'fuel' ? savedWish(saved, 'fuel_type') : null;
  if (fuel) {
    add(
      'fuel_type',
      fuelLabel(fuel.value),
      fuel,
      ({ fuelTypes }) => fuelTypes && fuelTypes.includes(fuel.value),
      ['lists it', 'does not list it', 'does not report its fuel types'],
    );
  }
  const isAgainst = ({ key }: StopCheck) =>
    key === 'fuel_type' ? against.fuelType : against.accessibility;
  const leftOut = checks.filter(({ key }) => without.includes(key));
  const asked = checks.filter((check) => !leftOut.includes(check));
  return {
    checks: asked.filter((check) => !isAgainst(check)),
    notes: [
      ...leftOutNote(
        leftOut.map(({ key }) => key),
        'stop',
      ),
      ...asked.filter(isAgainst).map(({ key }) => MENTIONED[key]),
    ],
  };
}
