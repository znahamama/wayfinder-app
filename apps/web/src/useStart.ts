// The start of the trip: picked by hand, the position of the device, or read from the words of the
// request. What was picked by hand is never replaced by words. A start from the words goes with them.
import { useEffect, useRef, useState, type RefObject } from 'react';
import { exactHaversineMeters, type Candidate } from '@wayfinder/shared';
import { START_WORDS } from './lib/copy';
import type { Journey, JourneyOrigin } from './useJourney';
import { useStartInWords } from './useStartInWords';
import { useStartLabel } from './useStartLabel';

const GPS_TIMEOUT_MS = 10_000;

function failureMessage(error: GeolocationPositionError): string {
  const next = ' Search for a starting place instead.';
  if (error.code === error.PERMISSION_DENIED) return `Location access was denied.${next}`;
  if (error.code === error.TIMEOUT) return `Finding your location took too long.${next}`;
  return `Your location is unavailable.${next}`;
}

/** Two answers about one place differ by less. */
const SAME_PLACE_M = 5;
/** The same place found twice has two refs. What is not known about one of them proves nothing. */
const hasSameFacts = (one: Candidate, other: Candidate) =>
  one.name === other.name &&
  one.shortAddress !== undefined &&
  one.shortAddress === other.shortAddress &&
  one.location !== undefined &&
  other.location !== undefined &&
  exactHaversineMeters(one.location, other.location) <= SAME_PLACE_M;
/** The one with the same ref, wherever it is in the list, before one with the same facts. */
const samePlaceIn = (places: readonly Candidate[], wanted: Candidate) =>
  places.find(({ ref }) => ref === wanted.ref) ?? places.find((one) => hasSameFacts(one, wanted));

export function useStart(props: {
  journey: Journey;
  text: string;
  active: boolean;
  savedVersion: number;
  /** The search field of the start. */
  field: RefObject<HTMLInputElement | null>;
}) {
  const { journey, field } = props;
  const { origin } = journey.picks;
  const label = useStartLabel();
  const [locating, setLocating] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const latest = useRef(0);
  const { text, active, savedVersion } = props;
  const words = useStartInWords({ text, active, savedVersion, epoch: journey.epoch });
  const { phrase, answer } = words;
  /** The words that the user did not want as the start: they pressed "Change", or are typing one. */
  const [declined, setDeclined] = useState<string | null>(null);

  const place = answer?.kind === 'place' || answer?.kind === 'saved' ? answer.place : null;
  const places = answer?.kind === 'several' ? answer.places : null;
  /** More entries for the place that was set by itself. Offered once the user does not want it. */
  const others = (answer?.kind === 'place' && answer.others) || null;
  const toDevice = answer?.kind === 'to_device';
  const isDevice = answer?.kind === 'device';
  const namesStart = place !== null || places !== null || isDevice;
  const isOpen = origin === null && declined !== phrase;
  const offered = isOpen ? places : origin === null ? others : null;
  const fromWords = origin?.fromWords;
  /** A saved place that these words no longer stand for, or nobody can say. Not while it is asked. */
  const isOutdated =
    origin?.kind === 'place' &&
    origin.isSaved === true &&
    fromWords === phrase &&
    !words.asking &&
    !toDevice &&
    !(place && samePlaceIn([place], origin.place));
  /** These words are gone, or say something else now. While they are looked up again it stays. */
  const isOver =
    fromWords !== undefined &&
    (fromWords !== phrase ||
      (!words.asking && answer !== null && !namesStart && !toDevice) ||
      (isOutdated && place === null));
  const isDue = (isOpen || isOutdated) && place !== null;

  // The start is gone, for whatever reason: so is its street name, also one still on its way.
  useEffect(() => {
    if (!origin) label.drop();
  }, [origin]);

  function choose(next: JourneyOrigin): void {
    latest.current += 1; // a GPS fix still on its way must not replace this choice
    setLocating(false);
    setProblem(null);
    label.drop();
    journey.pick({ origin: next });
    // Here and not in an effect: one request for each fix, however often this renders.
    if (next.kind === 'gps') label.request(next);
  }

  /** The one place that the words name. */
  const chooseNamed = (named: Candidate, from: string) =>
    choose({
      ...{ kind: 'place', place: named, fromWords: from },
      ...(answer?.kind === 'saved' && { isSaved: true }),
    });

  function drop(): void {
    latest.current += 1; // nor may one bring back the start that is removed here
    setLocating(false);
    label.drop();
    journey.dropStart();
  }

  /** `from`: the words that ask for the position, after a press of the user. */
  function locate(from?: string): void {
    if (!('geolocation' in navigator)) {
      setProblem('This browser cannot share a location. Search for a starting place.');
      if (from !== undefined) setDeclined(from);
      return;
    }
    const request = ++latest.current;
    setLocating(true);
    setProblem(null);
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        if (request !== latest.current) return;
        choose({
          kind: 'gps',
          lat: coords.latitude,
          lng: coords.longitude,
          accuracyM: coords.accuracy,
          ...(from !== undefined && { fromWords: from }),
        });
      },
      (error) => {
        if (request !== latest.current) return;
        setLocating(false);
        setProblem(failureMessage(error));
        // The search takes the place of "Your location, when you plan".
        if (from !== undefined) setDeclined(from);
      },
      { timeout: GPS_TIMEOUT_MS, enableHighAccuracy: true, maximumAge: 60_000 },
    );
  }

  useEffect(() => {
    if (isOver) return drop();
    if (!isDue || !place || phrase === null) return;
    // Nothing takes away a field that the user is typing in.
    const input = field.current;
    if (input && input === document.activeElement && input.value.trim() !== '') {
      return setDeclined(phrase);
    }
    chooseNamed(place, phrase);
  }, [isOver, isDue, place]);
  // A fix for words that are gone comes too late.
  useEffect(() => {
    if (locating && origin === null) {
      latest.current += 1;
      setLocating(false);
    }
  }, [phrase]);

  const isPicked = origin !== null && fromWords === undefined;
  /** The place picked by hand is the one in the words, or one of those that fit them. */
  const picked = isPicked && origin.kind === 'place' ? origin.place : null;
  const named = [...(place ? [place] : []), ...(places ?? others ?? [])];
  const match = picked && samePlaceIn(named, picked);
  const isMet = match != null || (isDevice && origin?.kind === 'gps');
  const conflict =
    namesStart && (isPicked ? !isMet : origin === null && declined === phrase)
      ? isDevice
        ? START_WORDS.device
        : (place?.name ?? (answer && 'typed' in answer ? answer.typed : ''))
      : null;

  return {
    label,
    locating,
    problem,
    choose,
    locate,
    remove(): void {
      if (namesStart) setDeclined(phrase);
      drop();
    },
    /** Nothing is open about the words, and no position is on its way. */
    settled: words.done && !isOver && !isDue && !locating,
    settle: words.flush,
    /** The start is missing because the server gave no answer about the words. It may be asked again. */
    canAskAgain: () => origin === null && words.canRetry(),
    /** The user chose this text, which may be the one that is there. */
    chooseText: words.choose,
    /** "From here", until the trip is planned: only then the browser is asked. */
    later: isDevice && isOpen,
    /** The places that the words fit, for the user to choose one. */
    question:
      offered && answer && 'typed' in answer ? { typed: answer.typed, places: offered } : null,
    /** The trip would end at the device. Nothing can be planned with these words. */
    toDevice: toDevice && !words.changed,
    chooseFromWords: (chosen: Candidate) =>
      choose({ kind: 'place', place: chosen, ...(phrase !== null && { fromWords: phrase }) }),
    /** The words name another start than the one that is set, or one that was taken back. */
    conflict,
    /** The user wants the start in the words after all. */
    useWords(): void {
      if (phrase === null) return;
      setDeclined(null);
      if (isDevice) return locate(phrase);
      if (place) return chooseNamed(place, phrase);
      if (origin) drop();
    },
    locateFromWords: () => phrase !== null && locate(phrase),
    /** What to do about words that lead nowhere. */
    note:
      origin === null && answer?.kind === 'not_saved'
        ? START_WORDS.notSaved(answer.typed)
        : origin === null && answer?.kind === 'not_found'
          ? START_WORDS.notFound(answer.typed)
          : null,
    /** To plan with. The ref that was found for the words tells the server that they name this start. */
    toPlanWith: match ? ({ kind: 'place', place: match } as const) : origin,
  };
}
export type Start = ReturnType<typeof useStart>;
