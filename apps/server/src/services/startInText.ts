// The starting point that a request names, before the assistant is asked. Code reads the phrase and
// looks it up, and the page puts the answer into its start field, in front of the user. The words go
// with the ref, so the assistant later finds the start in the text settled. Nothing is logged or
// stored here: neither the text nor a place.
import type { Candidate, StartInTextResponse } from '@wayfinder/shared';
import {
  bestMatches,
  endsAtDevice,
  isNamedDestination,
  isWholeName,
  mergeDuplicates,
  meansHome,
  namedStart,
  sharedWords,
  startPhrase,
  type StartPhrase,
} from '../ai/grounding.js';
import { FAR_AWAY_M, NEARBY_M, haversineMeters } from '../maps/geo.js';
import { LatLngSchema, type Place } from '../maps/types.js';
import type { RefStore } from '../refs/refStore.js';
import type { NavigationService } from './navigation.js';
import { sorted, type PreferenceReader } from './preferences.js';
import { beginsWithName, isNamedInFull, isOneInstitution, isSureStart } from './startFit.js';
import { usualDestinationFor } from './usedPreferences.js';

/** What a user can be asked to choose from. */
const MAX_PLACES = 5;
/** A town or a region is no place to be "in" for a drive. After "from" the user means it. */
const AREA =
  /^(?:locality|sublocality|neighborhood|postal_town|colloquial_area|country|continent|administrative_area_level_\d)$/;
const NONE = { kind: 'none' } as const;

export interface StartReaderDeps {
  navigation: NavigationService;
  preferences: PreferenceReader;
  refs: RefStore;
}

export class StartReader {
  constructor(private readonly deps: StartReaderDeps) {}

  async read(
    text: string,
    owner: { userId: string; sessionId: string },
  ): Promise<StartInTextResponse> {
    if (endsAtDevice(text)) return { kind: 'to_device' };
    const phrase = startPhrase(text);
    if (!phrase) return NONE;
    if (phrase.kind === 'device') return { kind: 'device' };
    const { typed } = phrase;
    // What the user saved under this word comes first, as for a destination.
    const { destinations } = sorted(await this.deps.preferences.load(owner.userId));
    const usual =
      usualDestinationFor(destinations, typed) ??
      (meansHome(typed) ? usualDestinationFor(destinations, 'home') : undefined);
    if (usual) {
      const place = await this.deps.navigation.placeById(usual.placeId);
      if (!place) return { kind: 'not_found', typed };
      const found = this.deps.navigation.issueCandidate(place, owner.sessionId, {
        userText: typed,
      });
      return { kind: 'saved', typed, place: found };
    }
    if (phrase.kind === 'own') return { kind: 'not_saved', typed };
    return this.search(text, phrase, owner.sessionId);
  }

  private async search(
    text: string,
    { typed, longer, isUnsure }: Extract<StartPhrase, { typed: string; isUnsure: boolean }>,
    sessionId: string,
  ): Promise<StartInTextResponse> {
    const factsOf = ({ ref }: Candidate) => this.deps.refs.resolvePlace(ref, sessionId);
    let { places, shorter } = await this.named(typed, text, sessionId);
    if (longer && !places.some((place) => isWholeName(typed, factsOf(place)))) {
      const found = await this.named(longer, text, sessionId);
      const whole = found.places.filter((place) => isWholeName(longer, factsOf(place)));
      if (whole.length > 0) {
        [places, shorter] = [whole, []];
        typed = longer;
      }
    }
    if (isUnsure) {
      const isPlace = (place: Candidate) => !isArea(factsOf(place));
      [places, shorter] = [places.filter(isPlace), shorter.filter(isPlace)];
    }
    const [first, ...more] = places;
    if (!first) return isUnsure ? NONE : { kind: 'not_found', typed };
    const facts = places.map(factsOf);
    if (more.length === 0 && isSureStart(typed, factsOf(first))) {
      return { kind: 'place', typed, place: first };
    }
    // "I'm in trouble" is not Trouble Bar.
    if (more.length === 0 && isUnsure) return NONE;
    if (more.length > 0 && isOneInstitution(typed, facts)) {
      return { kind: 'place', typed, place: first, others: more };
    }
    // Nothing has the typed name, so what begins it may be meant: "Memorial University".
    const isNamed = facts.some((place) => isNamedInFull(typed, place));
    const offered = isNamed ? places : [...shorter, ...places];
    return { kind: 'several', typed, places: offered.slice(0, MAX_PLACES) };
  }

  /**
   * `places` really have the typed name, by the rules for a destination (execute.ts). The whole name
   * of the `shorter` ones only begins it.
   */
  private async named(
    typed: string,
    text: string,
    sessionId: string,
  ): Promise<{ places: Candidate[]; shorter: Candidate[] }> {
    const { navigation, refs } = this.deps;
    const factsOf = ({ ref }: Candidate) => refs.resolvePlace(ref, sessionId);
    /** The text goes on with the name of the place: "Bed" of "Bed and Breakfast Inn". */
    const isTyped = ({ name }: Pick<Place, 'name'>) => namedStart(text, [name]) !== undefined;
    const { candidates } = await navigation.searchPlaces(
      { query: typed, maxResults: MAX_PLACES },
      sessionId,
      {
        userText: typed,
        isNamed: (place) => isNamedDestination(typed, place) || beginsWithName(typed, place),
      },
    );
    const named = candidates.filter((place) => isNamedDestination(typed, factsOf(place)));
    // No start is set yet, so the distance is the one from the service area.
    const distance = (place: Candidate) => {
      const at = LatLngSchema.safeParse(factsOf(place).location);
      return at.success ? haversineMeters(navigation.areaCentre, at.data) : 0;
    };
    const hasNearby = named.some((place) => distance(place) <= NEARBY_M);
    const near = candidates.filter((place) => !hasNearby || distance(place) <= FAR_AWAY_M);
    const kept = near.filter((place) => named.includes(place));
    const best = mergeDuplicates(bestMatches(kept, typed, []), factsOf);
    const whole = best.filter(isTyped);
    const fitting = whole.length > 0 ? whole : best;
    // The only one left is a guess when a place far away fits the words better.
    const [only, ...more] = fitting;
    const isGuess =
      only !== undefined &&
      more.length === 0 &&
      !isTyped(only) &&
      named.some(
        (place) =>
          !kept.includes(place) &&
          (isTyped(place) || sharedWords(place, typed, []) > sharedWords(only, typed, [])),
      );
    const shorter = near.filter(
      (place) => !fitting.includes(place) && beginsWithName(typed, factsOf(place)),
    );
    return { places: isGuess ? [] : fitting, shorter: mergeDuplicates(shorter, factsOf) };
  }
}

const isArea = ({ primaryType, types }: Pick<Place, 'primaryType' | 'types'>) =>
  [primaryType, ...(types ?? [])].some((type) => type && AREA.test(type));
