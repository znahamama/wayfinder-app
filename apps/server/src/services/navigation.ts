// The deterministic navigation services behind the AI-free endpoints. They know nothing about HTTP,
// so the AI orchestrator's tools call the same functions. An optional guard cancels the provider
// call; once it is no longer active no ref is issued.
import {
  CATEGORIES,
  matchesCategory,
  type Candidate,
  type Category,
  type MapsCalls,
  type Origin,
  type PlacesSearchRequest,
  type PlacesSearchResponse,
  type RoutePreviewRequest,
  type RoutePreviewResponse,
  type RouteWaypoint,
} from '@wayfinder/shared';
import type { Logger } from 'pino';
import { isNamedDestination, isWholeName, namedStops, placesOfName } from '../ai/grounding.js';
import type { Clock } from '../clock.js';
import { AppError } from '../errors.js';
import { counted } from '../maps/counting.js';
import { ProviderRejected } from '../maps/errors.js';
import { FAR_AWAY_M, NEARBY_M, haversineMeters } from '../maps/geo.js';
import { sanitizePlace } from '../maps/sanitize.js';
import {
  assertCompleteMatrix,
  type LatLng,
  type LocationBias,
  type MapsProvider,
  type MatrixElement,
  type Place,
  type RoutePoint,
} from '../maps/types.js';
import type { FoundBy, RefStore } from '../refs/refStore.js';
import { CURRENT_LOCATION, labelFor } from './labels.js';
import { closedOnTheWay, farFromPlaces } from './routeWarnings.js';

const TEXT_BIAS_RADIUS_M = 20_000;
const NEARBY_RADIUS_M = 10_000;
/** Category searches ask for Google's maximum, because verification may discard some results. */
const CATEGORY_FETCH_SIZE = 20;

/** The time limit of the caller. */
export interface CallGuard {
  signal: AbortSignal;
  /** Throws once the caller has given up or run out of time. */
  assertActive(): void;
  /**
   * The last step before a COMMIT, instead of `assertActive`, for a caller that then waits for the
   * outcome: throws when the time is up, and otherwise what is committed counts.
   */
  decide?(): void;
}

export interface NavigationDeps {
  maps: MapsProvider;
  refs: RefStore;
  clock: Clock;
  logger: Logger;
  /** Configured service area; biases text searches that have no origin. Never used as an origin. */
  serviceArea: { low: LatLng; high: LatLng };
  /** Its region, for a name that is not found without one: "Cape Spear". */
  region: string;
  /** IANA zone in which clients show every time. */
  timeZone: string;
}

export class NavigationService {
  constructor(private readonly deps: NavigationDeps) {}

  /** The same service, adding each maps request to `calls`. */
  counting(calls: MapsCalls): NavigationService {
    return new NavigationService({ ...this.deps, maps: counted(this.deps.maps, calls) });
  }

  /**
   * `userText` is what the user typed to find these places, when that is known. It may be stored as
   * the label of a place, so with `isNamed` only the places it is true for carry it.
   */
  async searchPlaces(
    req: PlacesSearchRequest,
    sessionId: string,
    {
      userText,
      isNamed,
      guard,
    }: { userText?: string; isNamed?: (place: Place) => boolean; guard?: CallGuard } = {},
  ): Promise<PlacesSearchResponse> {
    const near = req.near ? this.resolveOrigin(req.near, sessionId).location : undefined;
    const polyline = req.alongRouteRef
      ? this.deps.refs.resolveRoute(req.alongRouteRef, sessionId).encodedPolyline
      : undefined;

    const places = req.category
      ? await this.searchCategory(req.category, near, polyline, guard?.signal)
      : await this.searchQuery(req.query ?? '', req.maxResults, near, polyline, guard, isNamed);
    guard?.assertActive();

    const candidates = places
      .slice(0, req.maxResults)
      .map(sanitizePlace)
      .map((place): Candidate => {
        guard?.assertActive(); // again for each ref: cleaning the places takes time too
        const foundBy: FoundBy = {
          userText: (isNamed?.(place) ?? true) ? userText : undefined,
          category: req.category,
        };
        return this.issueCandidate(place, sessionId, foundBy, near);
      });
    return { candidates };
  }

  /** A place whose ID the user saved. Null when the provider no longer knows it. */
  async placeById(placeId: string, guard?: CallGuard): Promise<Place | null> {
    try {
      const place = await this.deps.maps.getPlaceDetails(placeId, undefined, guard?.signal);
      guard?.assertActive();
      return sanitizePlace(place);
    } catch (err) {
      if (err instanceof ProviderRejected && err.status === 404) return null;
      throw err;
    }
  }

  /** A ref for a cleaned place, with what the user is shown of it. */
  issueCandidate(place: Place, sessionId: string, foundBy: FoundBy, near?: LatLng): Candidate {
    return {
      ref: this.deps.refs.issuePlace(place, sessionId, foundBy),
      name: place.name,
      shortAddress: place.shortAddress,
      category: foundBy.category,
      openNow: place.openNow,
      accessibility: place.accessibility,
      fuelTypes: place.fuelTypes,
      distanceFromOriginM: near ? haversineMeters(near, place.location) : undefined,
    };
  }

  /** The middle of the service area: where a start is expected before there is one. */
  get areaCentre(): LatLng {
    const { low, high } = this.deps.serviceArea;
    return { lat: (low.lat + high.lat) / 2, lng: (low.lng + high.lng) / 2 };
  }

  /** Where the places of a typed text are expected. It restricts nothing. */
  textBias(near: LatLng | undefined): { bias: LocationBias; regionCode?: string } {
    if (near) return { bias: { kind: 'circle', center: near, radiusMeters: TEXT_BIAS_RADIUS_M } };
    return { bias: { kind: 'rectangle', ...this.deps.serviceArea }, regionCode: 'CA' };
  }

  /**
   * Verified places of one kind along a route, cleaned, in provider order. Issues no refs.
   * `name`: only the particular place that the user named, and never another one of its kind.
   */
  async findAlongRoute(
    category: Category,
    routeRef: string,
    sessionId: string,
    guard: CallGuard,
    name?: string,
  ): Promise<Place[]> {
    const { encodedPolyline } = this.deps.refs.resolveRoute(routeRef, sessionId);
    const places = await this.searchCategory(
      category,
      undefined,
      encodedPolyline,
      guard.signal,
      name,
    );
    guard.assertActive();
    return places.map(sanitizePlace);
  }

  /**
   * The places that the user named and that are no kind of stop, such as a mall. What makes them the
   * right ones is their name alone. Cleaned, in provider order. Issues no refs.
   */
  async findNamedAlongRoute(
    name: string,
    routeRef: string,
    sessionId: string,
    guard: CallGuard,
  ): Promise<Place[]> {
    const { encodedPolyline } = this.deps.refs.resolveRoute(routeRef, sessionId);
    const found = await this.deps.maps.searchText(
      { query: name, alongRoutePolyline: encodedPolyline, maxResults: CATEGORY_FETCH_SIZE },
      guard.signal,
    );
    guard.assertActive();
    return this.ofName(found, name);
  }

  /**
   * The same around the start, for a place that lies away from the route. One request, with the bias
   * of a destination and with the region, which a destination gets once its first search is empty.
   * Places that are far away are left out as for a destination: when one is near. If the one that is
   * left out has the very name and the near ones do not, none is certain.
   */
  async findNamedAround(
    name: string,
    origin: Origin,
    sessionId: string,
    guard: CallGuard,
  ): Promise<Place[]> {
    const { maps } = this.deps;
    const near = this.resolveOrigin(origin, sessionId).location;
    const query = this.canAddRegion(name, near) ? `${name}, ${this.deps.region}` : name;
    const found = await maps.searchText(
      { query, maxResults: CATEGORY_FETCH_SIZE, ...this.textBias(near), forStop: true },
      guard.signal,
    );
    guard.assertActive();
    const metersTo = ({ location }: Place) => haversineMeters(near, location);
    const notFar = found.filter((place) => metersTo(place) <= FAR_AWAY_M);
    const named = this.ofName(notFar, name);
    if (!named.some((place) => metersTo(place) <= NEARBY_M)) return this.ofName(found, name);
    const isExact = (place: Place) => isWholeName(name, sanitizePlace(place));
    const isGuess = !named.some(isExact) && found.some((p) => !notFar.includes(p) && isExact(p));
    return isGuess ? [] : named;
  }

  private ofName(found: readonly Place[], name: string): Place[] {
    const verified = placesOfName(found.map(sanitizePlace), name);
    this.deps.logger.info(
      { raw: found.length, verified: verified.length },
      'results for a name verified',
    );
    return verified;
  }

  /** The same along a route that is not behind a ref: that of a trip under way. */
  async findAlongPath(
    category: Category,
    encodedPolyline: string,
    signal: AbortSignal,
    name?: string,
  ): Promise<Place[]> {
    const places = await this.searchCategory(category, undefined, encodedPolyline, signal, name);
    return places.map(sanitizePlace);
  }

  /**
   * Estimates from the origin and every place to every place and the destination. For ranking
   * only: figures for the user come from previewRoute.
   */
  async estimateLegs(
    { origin, placeIds, destination }: { origin: Origin; placeIds: string[]; destination: string },
    sessionId: string,
    guard: CallGuard,
  ): Promise<MatrixElement[]> {
    const places = placeIds.map((placeId) => ({ placeId }));
    const elements = await this.deps.maps.computeMatrix(
      {
        origins: [this.resolveOrigin(origin, sessionId).point, ...places],
        destinations: [...places, { placeId: destination }],
      },
      guard.signal,
    );
    guard.assertActive();
    assertCompleteMatrix(elements, places.length + 1, places.length + 1);
    return elements;
  }

  locationOf(origin: Origin, sessionId: string): LatLng {
    return this.resolveOrigin(origin, sessionId).location;
  }

  async previewRoute(
    req: RoutePreviewRequest,
    sessionId: string,
    guard?: CallGuard,
    { avoidTolls = false } = {},
  ): Promise<RoutePreviewResponse> {
    const origin = this.resolveOrigin(req.origin, sessionId);
    const stops = req.stops.map((ref) => this.deps.refs.resolvePlace(ref, sessionId));
    const planned = this.describeStops(req.stops, sessionId);
    const destination = stops.at(-1);
    if (!destination) throw new AppError(400, 'validation_error', 'At least one stop is required');

    const route = await this.deps.maps.computeRoute(
      {
        origin: origin.point,
        intermediates: stops.slice(0, -1).map((stop) => ({ placeId: stop.placeId })),
        destination: { placeId: destination.placeId },
        ...(avoidTolls && { avoidTolls }),
      },
      guard?.signal,
    );
    guard?.assertActive();
    if (!route) throw new AppError(422, 'no_route', 'No driving route connects these places');

    const computedAt = this.deps.clock();
    const etaIso = new Date(computedAt + route.durationSeconds * 1000).toISOString();
    const waypoints: RouteWaypoint[] = [
      { kind: 'origin', ...origin.location },
      ...stops.map((stop, i): RouteWaypoint => ({
        kind: i === stops.length - 1 ? 'destination' : 'stop',
        ...stop.location,
      })),
    ];
    guard?.assertActive();
    const { encodedPolyline } = route;
    const warnings = farFromPlaces(encodedPolyline, origin.location, destination.location);
    return {
      routeRef: this.deps.refs.issueRoute(
        route,
        sessionId,
        { originLabel: origin.label, stops: planned, etaIso, ...(avoidTolls && { avoidTolls }) },
        req.origin.kind === 'coords',
      ),
      distanceMeters: route.distanceMeters,
      durationSeconds: route.durationSeconds,
      etaIso,
      legs: route.legs,
      waypoints,
      encodedPolyline,
      computedAtIso: new Date(computedAt).toISOString(),
      source: route.source,
      timeZone: this.deps.timeZone,
      ...(warnings.length > 0 && { warnings }),
    };
  }

  /** The same for places that the user picked: nobody has compared their hours with the route yet. */
  async previewByHand(req: RoutePreviewRequest, sessionId: string): Promise<RoutePreviewResponse> {
    const { refs, timeZone } = this.deps;
    const preview = await this.previewRoute(req, sessionId);
    const places = req.stops.map((ref) => ({
      place: refs.resolvePlace(ref, sessionId),
      category: refs.foundBy(ref, sessionId).category,
    }));
    const departMs = Date.parse(preview.computedAtIso);
    const warnings = [
      ...closedOnTheWay(places, preview, departMs, timeZone),
      ...(preview.warnings ?? []),
    ];
    return warnings.length > 0 ? { ...preview, warnings } : preview;
  }

  private describeStops(refs: readonly string[], sessionId: string) {
    return refs.map((ref, i) => {
      const foundBy = this.deps.refs.foundBy(ref, sessionId);
      return {
        placeId: this.deps.refs.resolvePlace(ref, sessionId).placeId,
        category: foundBy.category ?? null,
        label: labelFor(foundBy, i === refs.length - 1 ? 'Destination' : 'Stop'),
      };
    });
  }

  private resolveOrigin(
    origin: Origin,
    sessionId: string,
  ): { location: LatLng; point: RoutePoint; label: string } {
    if (origin.kind === 'coords') {
      const location = { lat: origin.lat, lng: origin.lng };
      return { location, point: { location }, label: CURRENT_LOCATION };
    }
    const place = this.deps.refs.resolvePlace(origin.ref, sessionId);
    return {
      location: place.location,
      point: { placeId: place.placeId },
      label: labelFor(this.deps.refs.foundBy(origin.ref, sessionId), 'Start'),
    };
  }

  /**
   * Google finds nothing for "Cape Spear" here, but does with the region behind it. So a text without
   * any result is searched once more. A longer text also finds other places of the region, so only
   * those with the typed name count: what does not exist stays not found.
   */
  private async searchQuery(
    query: string,
    maxResults: number,
    near: LatLng | undefined,
    polyline: string | undefined,
    guard: CallGuard | undefined,
    isNamed = (place: Place) => isNamedDestination(query, place),
  ): Promise<Place[]> {
    const { maps, region } = this.deps;
    const signal = guard?.signal;
    if (polyline)
      return maps.searchText({ query, maxResults, alongRoutePolyline: polyline }, signal);
    const where = { maxResults, ...this.textBias(near) };
    const found = await maps.searchText({ query, ...where }, signal);
    if (found.length > 0 || !this.canAddRegion(query, near)) return found;
    guard?.assertActive();
    const inRegion = await maps.searchText({ query: `${query}, ${region}`, ...where }, signal);
    return inRegion.filter((place) => isNamed(sanitizePlace(place)));
  }

  private canAddRegion(query: string, near: LatLng | undefined): boolean {
    const hasRegion = query.toLowerCase().includes(this.deps.region.toLowerCase());
    return !hasRegion && (!near || this.isInArea(near));
  }

  private isInArea({ lat, lng }: LatLng): boolean {
    const { low, high } = this.deps.serviceArea;
    return low.lat <= lat && lat <= high.lat && low.lng <= lng && lng <= high.lng;
  }

  /**
   * Type filters sent to the provider only narrow the search. Membership is always decided here,
   * from the types the provider reported, and an empty result stays empty. With a name, that is
   * checked too, and it decides how strictly the types are taken.
   */
  private async searchCategory(
    category: Category,
    near: LatLng | undefined,
    polyline: string | undefined,
    signal: AbortSignal | undefined,
    name?: string,
  ): Promise<Place[]> {
    const { textQuery, allowedTypes } = CATEGORIES[category];
    let found: Place[];
    if (polyline) {
      found = await this.deps.maps.searchText(
        {
          query: name ?? textQuery,
          alongRoutePolyline: polyline,
          // Text Search accepts one type; with several allowed types it would hide valid matches.
          includedType: allowedTypes.length === 1 ? allowedTypes[0] : undefined,
          maxResults: CATEGORY_FETCH_SIZE,
        },
        signal,
      );
    } else if (near) {
      found = await this.deps.maps.searchNearby(
        {
          includedTypes: allowedTypes,
          center: near,
          radiusMeters: NEARBY_RADIUS_M,
          maxResults: CATEGORY_FETCH_SIZE,
        },
        signal,
      );
    } else {
      throw new AppError(400, 'validation_error', 'A category search needs near or alongRouteRef');
    }
    const verified =
      name === undefined
        ? found.filter((place) => matchesCategory(category, place))
        : namedStops(found.map(sanitizePlace), name, category);
    this.deps.logger.info(
      { category, raw: found.length, verified: verified.length },
      'category results verified',
    );
    return verified;
  }
}
