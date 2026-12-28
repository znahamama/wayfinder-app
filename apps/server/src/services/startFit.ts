// How well a place fits the words for a start. The start is set without a question only when they
// name it in full. A destination has its own rules (ai/grounding.ts), and nothing here changes them.
import { KIND_WORDS, REGION_WORDS, isWholeName, shorten, tokens } from '../ai/grounding.js';
import { exactHaversineMeters } from '../maps/geo.js';
import { LatLngSchema, type Place } from '../maps/types.js';

type Named = Pick<Place, 'name'>;
type Typed = Pick<Place, 'primaryType' | 'types'>;

/**
 * Google's types for what a town has once under one name. Two entries with that name are then one
 * institution. Never a shop, a restaurant, a bank, a gas station, a pharmacy or a hotel: of a chain
 * the user means one particular branch.
 */
const ONCE_IN_A_TOWN: ReadonlySet<string> = new Set([
  'university',
  'airport',
  'international_airport',
  'hospital',
  'museum',
  'art_museum',
  'history_museum',
  'stadium',
  'arena',
  'park',
  'national_park',
  'state_park',
  'botanical_garden',
  'zoo',
  'aquarium',
  'city_hall',
]);
/** Without a primary type, one of these says that it is a business all the same. */
const BUSINESS =
  /(?:^|_)(?:store|shop|market|restaurant|cafe|bar|food|bank|atm|station|pharmacy|hotel|motel|lodging)$/;
/** The entries of a campus or a hospital are further apart than those of one building. */
const ONE_INSTITUTION_M = 3_000;

/** What a name may have more than the user typed. It says nothing about which place it is. */
const SAYS_NOTHING: ReadonlySet<string> = new Set(
  (
    'the of international national provincial regional municipal historic historical site ' +
    'wholesale supercentre supercenter rd st ave blvd cres hwy'
  ).split(' '),
);
/** People leave these out: "Memorial", "Avalon". Not when they typed another kind of place. */
const LEFT_OUT: ReadonlySet<string> = new Set(
  'university college hospital airport stadium arena mall park'.split(' '),
);

/** The words of a name, in one spelling, without a leading "the". */
function nameWords(name: string): string[] {
  const words = tokens(name).map(shorten);
  return words[0] === 'the' ? words.slice(1) : words;
}

const startsWith = (words: readonly string[], begin: readonly string[]) =>
  begin.length > 0 && begin.every((word, i) => words[i] === word);

/** The whole name of the place is in the words. The rest of them is its town or its street. */
export function isNamedInFull(typed: string, { name }: Named): boolean {
  const [words, own] = [nameWords(typed), nameWords(name)];
  return words.some((_, at) => startsWith(words.slice(at), own));
}

/** The words begin with the whole name of the place and go on: "Memorial University" of "... of X". */
export function beginsWithName(typed: string, { name }: Named): boolean {
  const [words, own] = [nameWords(typed), nameWords(name)];
  return own.length < words.length && startsWith(words, own);
}

const isAirport = ({ primaryType, types }: Typed) =>
  [primaryType, ...(types ?? [])].some((type) => type && /(?:^|_)airport$/.test(type));

/**
 * The only place left is the one that was meant: it is named in full, or what its name has more only
 * says its town or what it is. An airport is "the airport" whatever its own name.
 */
export function isSureStart(
  typed: string,
  place: Named & Typed & Pick<Place, 'shortAddress'>,
): boolean {
  if (isNamedInFull(typed, place)) return true;
  const words = nameWords(typed);
  const more = nameWords(place.name).filter((word) => !words.includes(word));
  const hasKind = words.some((word) => KIND_WORDS.has(word));
  if (words.includes('airport') && isAirport(place)) {
    return !more.some((word) => KIND_WORDS.has(word));
  }
  // "100 Signal Hill Rd, St. John's": the street is not the town.
  const town = nameWords(place.shortAddress?.split(',').slice(1).join(' ') ?? '');
  return more.every(
    (word) =>
      SAYS_NOTHING.has(word) ||
      REGION_WORDS.has(word) ||
      town.includes(word) ||
      (!hasKind && LEFT_OUT.has(word)),
  );
}

function isOnceInATown({ primaryType, types }: Typed): boolean {
  if (primaryType) return ONCE_IN_A_TOWN.has(primaryType);
  const all = types ?? [];
  return all.some((type) => ONCE_IN_A_TOWN.has(type)) && !all.some((type) => BUSINESS.test(type));
}

/** All of them are entries for one institution, whose whole name was typed. The first one will do. */
export function isOneInstitution(
  typed: string,
  places: readonly (Named & Typed & Pick<Place, 'location'>)[],
): boolean {
  const [first] = places;
  if (!first || !isOnceInATown(first)) return false;
  const centre = LatLngSchema.safeParse(first.location);
  return places.every((place) => {
    const at = LatLngSchema.safeParse(place.location);
    return (
      isNamedInFull(typed, place) &&
      isWholeName(first.name, place) &&
      centre.success &&
      at.success &&
      exactHaversineMeters(centre.data, at.data) <= ONE_INSTITUTION_M
    );
  });
}
