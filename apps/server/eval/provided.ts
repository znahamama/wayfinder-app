// What the providers really returned in a case, kept apart from anything the app says about it, and
// the checks of every figure shown against it.
import {
  matchesCategory,
  shownMeters,
  type Category,
  type ConstraintSummary,
  type PlanTurnResponse,
  type PlanVariant,
  type ProposalRef,
} from '@wayfinder/shared';
import type { ModelMessage, ModelTurn } from '../src/ai/model/types.js';
import { ToolArgs, type Intent } from '../src/ai/tools/definitions.js';
import type { FakeMapsAdapter } from '../src/maps/fake.js';
import type { Place, Route, RoutePoint } from '../src/maps/types.js';
import type { FakeProposals } from '../src/services/fakeProposals.js';
import type { ProposalPayload } from '../src/services/proposals.js';

/** Minutes at a stop when the user gives none. Written out again, so that the app is not its own judge. */
const USUAL_MINUTES: Readonly<Record<Category, number>> = {
  fuel: 7,
  coffee: 10,
  pharmacy: 10,
  grocery: 15,
  restaurant: 30,
  ev_charging: 25,
  parking: 0,
  atm: 3,
};
/** The same for a place that is none of these, such as a mall. */
const OTHER_MINUTES = 20;

export const shortId = (placeId: string) => placeId.replace('ChIJfake_', '');

/** A tamper never sees this: it can change only what the app answered. */
export class Provided {
  /** The latest route for each path, such as "north>avalon". */
  private readonly routes = new Map<string, Route>();
  /** By place ID, as a search returned it last. */
  private readonly places = new Map<string, Place>();
  private readonly digests = new Map<string, string>();
  /** The places each proposal would save, such as "north>avalon". */
  private readonly saved = new Map<string, string>();
  private readonly payloads = new Map<string, ProposalPayload>();
  private readonly stored: string[] = [];
  /**
   * The record of the request that the server accepted, straight from the model: the first one whose
   * result says so. Until a result has come, the latest well-formed one.
   */
  asked: Intent | null = null;
  /** When the user first asked, on the controlled clock. The answer to a question changes nothing. */
  askedAtMs = 0;
  /** This turn answers a question about an earlier request. */
  answersQuestion = false;
  private accepted = false;
  private readonly records = new Map<string, Intent>();

  constructor(
    maps: FakeMapsAdapter,
    proposals: FakeProposals,
    private readonly clock: () => number,
  ) {
    const id = (point: RoutePoint) => ('placeId' in point ? shortId(point.placeId) : '?');
    const computeRoute = maps.computeRoute.bind(maps);
    maps.computeRoute = async (args, signal) => {
      const route = await computeRoute(args, signal);
      const path = [...args.intermediates, args.destination].map(id).join('>');
      if (route) this.routes.set(path, structuredClone(route));
      return route;
    };
    const searchText = maps.searchText.bind(maps);
    maps.searchText = async (...args) => this.keep(await searchText(...args));
    const searchNearby = maps.searchNearby.bind(maps);
    maps.searchNearby = async (...args) => this.keep(await searchNearby(...args));
    const getPlaceDetails = maps.getPlaceDetails.bind(maps);
    maps.getPlaceDetails = async (...args) => {
      const place = await getPlaceDetails(...args);
      this.keep([place]);
      return place;
    };
    const createGroup = proposals.createGroup.bind(proposals);
    proposals.createGroup = async (...args) => {
      const created: ProposalRef[] = await createGroup(...args);
      const payloads = proposals.created.slice(-created.length);
      created.forEach(({ proposalId, planDigest }, i) => {
        this.digests.set(proposalId, planDigest);
        this.stored.push(proposalId);
        const payload = payloads[i];
        if (payload) this.payloads.set(proposalId, structuredClone(payload));
        const places = payload?.stops.map((stop) => shortId(stop.providerPlaceId)) ?? [];
        this.saved.set(proposalId, places.join('>'));
      });
      return created;
    };
  }

  private keep(found: Place[]): Place[] {
    for (const place of found) this.places.set(place.placeId, structuredClone(place));
    return found;
  }

  /** What the model is about to be sent. */
  sending(messages: readonly ModelMessage[]): void {
    if (messages.length === 1) {
      this.accepted = false; // a new turn
      if (!this.answersQuestion) this.askedAtMs = this.clock();
      this.records.clear();
    }
    const last = messages.at(-1);
    if (this.accepted || last?.role !== 'user') return;
    for (const block of last.content) {
      const record = block.type === 'tool_result' && this.records.get(block.toolUseId);
      if (!record || block.isError) continue;
      this.asked = record;
      this.accepted = true;
    }
  }

  heard({ content }: ModelTurn): void {
    for (const block of content) {
      if (block.type !== 'tool_use' || block.name !== 'record_intent') continue;
      const parsed = ToolArgs.record_intent.safeParse(block.input);
      if (!parsed.success) continue;
      this.records.set(block.id, parsed.data);
      if (!this.accepted) this.asked = parsed.data;
    }
  }

  /** The proposals stored since the last call. */
  takeStored = (): string[] => this.stored.splice(0);

  routeOf = (path: string): Route | undefined => this.routes.get(path);
  placeOf = (placeId: string): Place | undefined => this.places.get(placeId);
  placesFound = (): Place[] => [...this.places.values()];
  savedPlacesOf = (proposalId: string): string | undefined => this.saved.get(proposalId);
  savedAs = (proposalId: string): ProposalPayload | undefined => this.payloads.get(proposalId);
  digestOf = (proposalId: string): string | undefined => this.digests.get(proposalId);
}

/** Driving time as it must be shown: the longer of the total and the legs. */
const drivingOf = ({ durationSeconds, legs }: Route) =>
  Math.max(
    durationSeconds,
    legs.reduce((sum, leg) => sum + leg.durationSeconds, 0),
  );
const inMinutes = (seconds: number) => Math.round(seconds / 60);

/** The plan, its alternatives and the options, each against what was asked and what maps returned. */
export function checkVariants(
  response: Extract<PlanTurnResponse, { kind: 'plan' | 'no_feasible_plan' }>,
  provided: Provided,
  endedAtMs: number,
  placeOf: (ref: string) => Place | undefined,
): string[] {
  const { asked } = provided;
  if (!asked) return ['a trip was solved although no request was recorded'];
  const named: [string, PlanVariant][] =
    response.kind === 'plan'
      ? [
          ['the plan', response],
          ...response.alternatives.map((plan): [string, PlanVariant] => ['an alternative', plan]),
        ]
      : response.options.map((plan): [string, PlanVariant] => ['an option', plan]);
  const problems = checkSummary('the answer', response.constraintSummary, asked);
  const figures = named.map(([name, plan]) => {
    problems.push(
      ...checkSummary(name, plan.constraintSummary, asked),
      ...checkStops(name, plan, asked, placeOf),
    );
    if (provided.digestOf(plan.proposalId) !== plan.planDigest) {
      problems.push(`${name} has a digest other than that of its stored proposal`);
    }
    const shown = plan.stops.map(({ ref }) => shortId(placeOf(ref)?.placeId ?? '?')).join('>');
    const saved = provided.savedPlacesOf(plan.proposalId);
    if (saved !== shown) {
      problems.push(`${name} shows ${shown}, and ${saved ?? 'nothing'} would be saved`);
    }
    const result = checkFigures(name, plan, asked, provided, endedAtMs, placeOf);
    problems.push(...result.problems);
    return result;
  });
  if (response.kind === 'plan') problems.push(...checkDifferences(response, figures));
  return problems;
}

/** The name and address have the words. Written out again, so that the app is not its own judge. */
function isNamed({ name, shortAddress }: Place, wanted: string): boolean {
  const words = (text: string) =>
    (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).map((word) => (word === 'road' ? 'rd' : word));
  const own = words(`${name} ${shortAddress ?? ''}`);
  return words(wanted)
    .filter((word) => !['on', 'at', 'the'].includes(word))
    .every((word) => own.includes(word));
}

/**
 * The place is the one that the user named for a stop without a kind. A shopping mall may have another
 * word for "mall" in its name, but every other word has to be there, and one of them in the name.
 */
function isPlaceOf(place: Place, wanted: string): boolean {
  if (isNamed(place, wanted)) return true;
  const others = wanted.toLowerCase().replace(/\bmall\b/, '');
  const own = others.match(/[a-z0-9]{3,}/g) ?? [];
  return (
    others !== wanted.toLowerCase() &&
    (place.types ?? []).includes('shopping_mall') &&
    isNamed(place, others) &&
    own.some((word) => word !== 'the' && isNamed({ ...place, shortAddress: '' }, word))
  );
}

/** What maps lists it as first, of our kinds. */
const firstKindOf = ({ primaryType }: Place) =>
  CATEGORIES_LISTED.find((kind) => matchesCategory(kind, { types: null, primaryType }));
const CATEGORIES_LISTED = Object.keys(USUAL_MINUTES) as Category[];

type AskedStop = Intent['stops'][number];
type MadeStop = PlanVariant['stops'][number];

/** The stop of the plan can be this one of the request: by its name when it has no kind. */
function serves(asked: AskedStop, { category }: MadeStop, place: Place | undefined): boolean {
  if (asked.category !== 'other') return asked.category === category;
  return place !== undefined && isPlaceOf(place, asked.place_query ?? '\0');
}

/** Shops that maps may list under another type than the kind the user had in mind. */
const LOOSE_TYPES: Readonly<Partial<Record<Category, RegExp>>> = {
  coffee: /restaurant|cafe|coffee|bakery|donut|bagel|sandwich|tea_house/,
  restaurant: /restaurant|cafe|coffee|bakery|donut|bagel|sandwich|tea_house/,
  grocery: /grocery|market|(?:warehouse|department|discount|convenience|food)_store/,
};

/**
 * The place is a stop of this kind: by its type, or because the user named it. Then its type may
 * differ a little, but its name must have no word that they did not type. Without a kind it has to be
 * a place that the user named, and one that maps lists as none of our kinds.
 */
export function isStopOf(
  category: Category | undefined,
  place: Place,
  asked: Intent | null,
): boolean {
  if (!category) {
    const names = (asked?.stops ?? []).filter((stop) => stop.category === 'other');
    return (
      firstKindOf(place) === undefined &&
      names.some((stop) => isPlaceOf(place, stop.place_query ?? '\0'))
    );
  }
  if (matchesCategory(category, place)) return true;
  if (!place.types?.some((type) => LOOSE_TYPES[category]?.test(type))) return false;
  const typedWords = (asked?.stops ?? []).flatMap((stop) =>
    stop.category === category && stop.place_query ? [stop.place_query] : [],
  );
  return typedWords.some((typed) =>
    isNamed({ ...place, name: typed, shortAddress: '' }, place.name),
  );
}

/** Every constraint of the request is listed, with its strength, and no other. */
function checkSummary(
  name: string,
  summary: readonly ConstraintSummary[],
  asked: Intent,
): string[] {
  const { stops, accessibility, fuel_type: fuel, max_detour_minutes: detour } = asked;
  // A saved one takes the place of one that the model recorded without a word for it. That it does so
  // only then is for checkPreferences: a case names every preference that may be shown.
  const isFromSaved = (kind: ConstraintSummary['kind']) =>
    summary.some((one) => one.kind === kind && one.preference);
  const wanted = [
    ...stops.map(({ strength }) => `stop ${strength}`),
    ...(stops.length > 0 ? ['opening_hours always'] : []),
    ...(asked.order_fixed && stops.length > 1 ? ['stop_order must'] : []),
    ...(asked.arrival_deadline_local || asked.arrival_within
      ? [`deadline ${asked.deadline_strength}`]
      : []),
    ...(accessibility.need && !isFromSaved('accessibility')
      ? [`accessibility ${accessibility.strength}`]
      : []),
    ...(fuel.type && !isFromSaved('fuel_type') ? [`fuel_type ${fuel.strength}`] : []),
    ...(detour.value ? [`max_detour ${detour.strength}`] : []),
    ...asked.unsupported.map((kind) => `${kind} unsupported`),
  ];
  // The app adds the first on its own when the destination is closed, and code reads the second from
  // the words (checkTolls in harness.ts). What came from a saved
  // preference is not in the record of the model: checkPreferences in harness.ts is exact on that.
  const listed = summary
    .filter(
      ({ kind, preference }) =>
        kind !== 'destination_hours' && kind !== 'avoid_tolls' && !preference,
    )
    .map(({ kind, strength }) => `${kind} ${strength}`);
  const [got, expected] = [listed, wanted].map((list) => [...list].sort().join(', '));
  return got === expected
    ? []
    : [`${name} lists the constraints [${got}], asked for [${expected}]`];
}

function checkStops(
  name: string,
  { stops, constraintSummary }: PlanVariant,
  asked: Intent,
  placeOf: (ref: string) => Place | undefined,
): string[] {
  const problems: string[] = [];
  const made = stops.slice(0, -1);
  for (const { ref, category } of made) {
    const place = placeOf(ref);
    if (place && !isStopOf(category, place, asked)) {
      problems.push(`${name} uses ${shortId(place.placeId)} as a ${category ?? 'nameless'} stop`);
    }
  }
  // With a name there is one stop of its kind.
  for (const { category, place_query: wanted } of asked.stops) {
    if (category === 'other') continue; // each by its own name, below
    const place = wanted && placeOf(made.find((stop) => stop.category === category)?.ref ?? '');
    if (place && !isNamed(place, wanted)) {
      problems.push(`${name} goes to ${shortId(place.placeId)}, but "${wanted}" was asked for`);
    }
  }
  const count = (list: readonly { category?: string | undefined }[], category: string) =>
    list.filter((stop) => stop.category === category).length;
  const required = asked.stops.filter(({ strength }) => strength === 'must');
  for (const stop of required.filter(({ category }) => category === 'other')) {
    if (!made.some((one) => serves(stop, one, placeOf(one.ref)))) {
      problems.push(`${name} lacks the required stop "${stop.place_query ?? ''}"`);
    }
  }
  for (const category of new Set(required.map((stop) => stop.category))) {
    if (category === 'other') continue;
    if (count(made, category) < count(required, category)) {
      problems.push(`${name} lacks the required ${category} stop`);
    }
  }
  const missing = constraintSummary.filter(
    ({ kind, status }) => kind === 'stop' && status !== 'satisfied',
  ).length;
  if (asked.stops.length - made.length !== missing) {
    problems.push(`${name} makes ${made.length} stops and says that ${missing} are left out`);
  }
  return problems;
}

interface Figures {
  problems: string[];
  /** From the captured route and the request, not from the answer. */
  real: { totalSeconds: number; distanceMeters: number } | null;
}

function checkFigures(
  name: string,
  { stops, route, timing }: PlanVariant,
  asked: Intent,
  provided: Provided,
  endedAtMs: number,
  placeOf: (ref: string) => Place | undefined,
): Figures {
  const problems: string[] = [];
  const expect = (what: string, got: unknown, wanted: unknown) => {
    if (got !== wanted) problems.push(`${name}: ${what} is ${String(got)}, not ${String(wanted)}`);
  };

  // Two stops of one kind may have different lengths, so each length is used once.
  const left = [...asked.stops];
  let stopMinutes = 0;
  /** The visit at each stop as the request makes it, in travel order. */
  const visits: number[] = [];
  for (const made of stops.slice(0, -1)) {
    const { category, stopMinutes: shown, stopTimeSource } = made;
    const usual = category ? USUAL_MINUTES[category] : OTHER_MINUTES;
    const lengths = left.filter((stop) => serves(stop, made, placeOf(made.ref)));
    const match = lengths.find((stop) => (stop.dwell_minutes ?? usual) === shown) ?? lengths[0];
    visits.push(match ? (match.dwell_minutes ?? usual) : (shown ?? 0));
    if (!match) continue; // reported as a stop that does not belong
    left.splice(left.indexOf(match), 1);
    const minutes = match.dwell_minutes ?? usual;
    stopMinutes += minutes;
    expect(`the time at the ${category ?? 'named'} stop`, shown, minutes);
    expect('its source', stopTimeSource, match.dwell_minutes ? 'user' : 'estimate');
  }
  expect('the time at stops', timing.stopMinutes, stopMinutes);

  const path = stops.map(({ ref }) => shortId(placeOf(ref)?.placeId ?? '?')).join('>');
  const real = provided.routeOf(path);
  if (!real) {
    problems.push(`${name}: maps returned no route for ${path}`);
    return { problems, real: null };
  }
  const driving = drivingOf(real);
  expect('the route time', route.durationSeconds, driving);
  expect('the driving time', timing.drivingSeconds, driving);
  expect('the distance', route.distanceMeters, real.distanceMeters);
  const legs = (list: Route['legs']) =>
    list.map((leg) => `${leg.distanceMeters} m ${leg.durationSeconds} s`).join(' + ');
  expect('the list of legs', legs(route.legs), legs(real.legs));
  if (route.encodedPolyline !== real.encodedPolyline) problems.push(`${name}: the line is another`);
  const at = (seconds: number) => new Date(endedAtMs + seconds * 1000).toISOString();
  const totalSeconds = driving + stopMinutes * 60;
  expect('the arrival', timing.arrivalIso, at(totalSeconds));
  expect('the arrival without stops', route.etaIso, at(driving));
  // B1: every stop is reached after the captured legs before it and the visits before it.
  expect('the departure', timing.departIso, at(0));
  let elapsed = 0;
  stops.slice(0, -1).forEach((stop, i) => {
    elapsed += real.legs[i]?.durationSeconds ?? 0;
    expect(`the arrival at stop ${i + 1}`, stop.arrivalIso, at(elapsed));
    elapsed += (visits[i] ?? 0) * 60;
    expect(`the time to leave stop ${i + 1}`, stop.leaveIso, at(elapsed));
  });
  expect('the arrival at the destination', stops.at(-1)?.arrivalIso, timing.arrivalIso);
  return { problems, real: { totalSeconds, distanceMeters: real.distanceMeters } };
}

/** `figures` are those of the plan, then of the alternatives. */
function checkDifferences(
  { alternatives }: Extract<PlanTurnResponse, { kind: 'plan' }>,
  [plan, ...others]: readonly Figures[],
): string[] {
  return alternatives.flatMap((alternative, i) => {
    const [base, other] = [plan?.real, others[i]?.real];
    if (!base || !other) return []; // reported already
    const minutes = inMinutes(other.totalSeconds) - inMinutes(base.totalSeconds);
    const meters = shownMeters(other.distanceMeters) - shownMeters(base.distanceMeters);
    return alternative.totalMinutesDifference === minutes &&
      alternative.distanceMetersDifference === meters
      ? []
      : [`an alternative differs by ${minutes} min and ${meters} m, but shows other figures`];
  });
}

/** How the answer must say that places were left out, in the headline and after a cut list. */
export const uncomparedText = (n: number) =>
  `Not every place was checked in full: ${n} more ${n === 1 ? 'was' : 'were'} not compared, because three others came first.`;
