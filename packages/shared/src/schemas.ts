// Contracts shared by the API (apps/server) and the browser (apps/web).
import { z } from 'zod';
import { Category, FuelType } from './categories.js';

/** Machine-readable error codes. Clients branch on `code`, never on `message`. */
export const ErrorCode = z.enum([
  'bad_request',
  'validation_error',
  'payload_too_large',
  'unsupported_media_type',
  'forbidden_origin',
  'not_found',
  'rate_limited',
  'db_unavailable',
  'internal_error',
  'ref_not_found',
  'invalid_selection',
  'solve_not_found',
  'no_route',
  'proposal_not_found',
  'proposal_consumed',
  'proposal_superseded',
  'proposal_rejected',
  'proposal_expired',
  'plan_mismatch',
  'idempotency_key_reused',
  'idempotency_in_progress',
  'trip_not_found',
  'invalid_transition',
  'another_trip_active',
  'trip_not_active',
  'stop_not_next',
  'stop_not_arrived',
  'location_required',
  /** The trip moved on after a change was proposed for it. */
  'trip_changed',
  'preference_not_found',
  /** One of this kind is saved already: change that one. */
  'preference_exists',
  'preference_limit',
  'provider_unavailable',
  'provider_timeout',
  /** A rerank stopped waiting for its COMMIT: its plans may or may not be stored. */
  'rerank_outcome_unknown',
  'provider_rate_limited',
  'provider_rejected',
  'provider_invalid_response',
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

/** One field-level problem, used in `details` for validation errors. */
export const FieldIssue = z.object({
  path: z.string(),
  message: z.string(),
});
export type FieldIssue = z.infer<typeof FieldIssue>;

/** The single error shape returned by every endpoint. */
export const ErrorEnvelope = z.object({
  error: z.object({
    code: ErrorCode,
    message: z.string(),
    /** True when repeating the same request may succeed. Absent means false. */
    retryable: z.boolean().optional(),
    /** With `another_trip_active`: the user's trip that is active. */
    tripId: z.string().optional(),
    details: z.array(FieldIssue).optional(),
  }),
});
export type ErrorEnvelope = z.infer<typeof ErrorEnvelope>;

/** GET /api/v1/health */
export const HealthResponse = z.object({
  status: z.literal('ok'),
  db: z.literal('ok'),
});
export type HealthResponse = z.infer<typeof HealthResponse>;

/** GET /api/v1/me */
export const MeResponse = z.object({
  userId: z.uuid(),
  sessionExpiresAt: z.iso.datetime(),
});
export type MeResponse = z.infer<typeof MeResponse>;

const Latitude = z.number().min(-90).max(90);
const Longitude = z.number().min(-180).max(180);

/** A server-issued opaque reference. Unknown, foreign and expired refs all yield ref_not_found. */
const Ref = z.string().min(1).max(64);

/** Where a search or route starts: device coordinates, or a place the server already verified. */
export const Origin = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('coords'),
    lat: Latitude,
    lng: Longitude,
    accuracyM: z.number().nonnegative(),
  }),
  z.strictObject({ kind: z.literal('place'), ref: Ref }),
]);
export type Origin = z.infer<typeof Origin>;

/** POST /api/v1/places/search */
export const PlacesSearchRequest = z
  .strictObject({
    query: z.string().trim().min(1).max(80).optional(),
    category: Category.optional(),
    near: Origin.optional(),
    alongRouteRef: Ref.optional(),
    maxResults: z.number().int().min(1).max(10).default(5),
  })
  .refine((body) => (body.query === undefined) !== (body.category === undefined), {
    path: ['query'],
    message: 'Provide exactly one of query or category',
  })
  .refine((body) => body.category === undefined || body.near || body.alongRouteRef, {
    path: ['near'],
    message: 'A category search needs near or alongRouteRef',
  });
export type PlacesSearchRequest = z.infer<typeof PlacesSearchRequest>;
export type PlacesSearchInput = z.input<typeof PlacesSearchRequest>;

/** One verified candidate. `null` means the provider did not say: show it as unknown. */
export const Candidate = z.object({
  ref: z.string(),
  name: z.string(),
  shortAddress: z.string().optional(),
  category: Category.optional(),
  openNow: z.boolean().nullable(),
  accessibility: z.object({
    wheelchairParking: z.boolean().nullable(),
    wheelchairEntrance: z.boolean().nullable(),
  }),
  fuelTypes: z.array(FuelType).nullable(),
  /** Straight-line metres from `near`; absent when the request had no `near`. */
  distanceFromOriginM: z.number().int().nonnegative().optional(),
  /** As PlanStop.hasPhoto. */
  hasPhoto: z.boolean().optional(),
  /**
   * For a pin on the map. In responses only: no request accepts it, and it is not stored. Absent
   * when the server no longer has valid coordinates for the place.
   */
  location: z.object({ lat: Latitude, lng: Longitude }).optional(),
});
export type Candidate = z.infer<typeof Candidate>;

export const PlacesSearchResponse = z.object({ candidates: z.array(Candidate) });
export type PlacesSearchResponse = z.infer<typeof PlacesSearchResponse>;

/** The usual limit of what a user can ask for in one text. */
const RequestText = z.string().trim().min(1).max(500);

/** POST /api/v1/places/start: the starting point that the request names in its own words. */
export const StartInTextRequest = z.strictObject({ text: RequestText });
export type StartInTextRequest = z.infer<typeof StartInTextRequest>;

/** The user's own words for the start, as they typed them. */
const TypedStart = z.string().min(1).max(500);
/** `place` and `places` can be sent as the origin of a request, like any other result of a search. */
export const StartInTextResponse = z.discriminatedUnion('kind', [
  /** The text names no start, or it is not certain that it does. */
  z.object({ kind: z.literal('none') }),
  /** "From here": the position of the device, which only the browser can ask for. */
  z.object({ kind: z.literal('device') }),
  /** "To my location": the trip would end at the device, which is no place. Its start is not read. */
  z.object({ kind: z.literal('to_device') }),
  /** A place that the user saved under this word. */
  z.object({ kind: z.literal('saved'), typed: TypedStart, place: Candidate }),
  z.object({
    kind: z.literal('place'),
    typed: TypedStart,
    place: Candidate,
    /** More entries for the same institution, for a user who does not want the first one. */
    others: z.array(Candidate).min(1).max(4).optional(),
  }),
  /** The user has to say which. A single one does not have the typed name in full. */
  z.object({
    kind: z.literal('several'),
    typed: TypedStart,
    places: z.array(Candidate).min(1).max(5),
  }),
  /** "From home", and nothing is saved under that word. */
  z.object({ kind: z.literal('not_saved'), typed: TypedStart }),
  z.object({ kind: z.literal('not_found'), typed: TypedStart }),
]);
export type StartInTextResponse = z.infer<typeof StartInTextResponse>;

/**
 * Groups the suggestions of one typing session and the pick that ends it. Google bills by it. Make a
 * new one for each typing session, and after every pick.
 */
const SuggestSessionToken = z.uuidv4().toLowerCase();

/** POST /api/v1/places/suggest */
export const PlaceSuggestRequest = z.strictObject({
  input: z.string().trim().min(3).max(80),
  sessionToken: SuggestSessionToken,
  /** Places near here come first. It excludes nothing. */
  near: Origin.optional(),
});
export type PlaceSuggestRequest = z.infer<typeof PlaceSuggestRequest>;

/** For the list only: a suggestion has no location, and is no place until it is picked. */
export const PlaceSuggestion = z.object({
  suggestionRef: z.string(),
  mainText: z.string(),
  secondaryText: z.string().nullable(),
});
export type PlaceSuggestion = z.infer<typeof PlaceSuggestion>;

/** Empty also when suggestions are switched off or the provider fails. */
export const PlaceSuggestResponse = z.object({ suggestions: z.array(PlaceSuggestion).max(5) });
export type PlaceSuggestResponse = z.infer<typeof PlaceSuggestResponse>;

/** POST /api/v1/places/suggest/pick, answered with a Candidate. */
export const PlacePickRequest = z.strictObject({
  suggestionRef: Ref,
  /** The one that the suggestion was asked for with. */
  sessionToken: SuggestSessionToken,
});
export type PlacePickRequest = z.infer<typeof PlacePickRequest>;

/** POST /api/v1/routes/preview. The last stop is the destination. */
export const RoutePreviewRequest = z.strictObject({
  origin: Origin,
  stops: z.array(Ref).min(1).max(4),
});
export type RoutePreviewRequest = z.infer<typeof RoutePreviewRequest>;

export const RouteWaypoint = z.object({
  kind: z.enum(['origin', 'stop', 'destination']),
  lat: Latitude,
  lng: Longitude,
});
export type RouteWaypoint = z.infer<typeof RouteWaypoint>;

/** How the driving figures were computed. `estimate` when the provider did not make it clear. */
export const RouteSource = z.enum([
  'google_routes_traffic_aware',
  'google_routes_without_live_traffic',
  'google_routes_estimate',
]);
export type RouteSource = z.infer<typeof RouteSource>;

export const RoutePreviewResponse = z.object({
  routeRef: z.string(),
  distanceMeters: z.number().int().nonnegative(),
  durationSeconds: z.number().int().nonnegative(),
  etaIso: z.iso.datetime(),
  legs: z.array(
    z.object({
      distanceMeters: z.number().int().nonnegative(),
      durationSeconds: z.number().int().nonnegative(),
    }),
  ),
  /** Origin, stops and destination in travel order, for map markers. */
  waypoints: z.array(RouteWaypoint),
  encodedPolyline: z.string(),
  computedAtIso: z.iso.datetime(),
  source: RouteSource,
  /** IANA zone in which every time must be shown. */
  timeZone: z.string(),
  /** What to know before saving it, as sentences of the app. */
  warnings: z.array(z.string()).optional(),
});
export type RoutePreviewResponse = z.infer<typeof RoutePreviewResponse>;

/**
 * POST /api/v1/proposals answers with this, and every AI plan carries it: the stored, immutable
 * version of the plan on screen. Confirming needs both the id and the digest.
 */
export const ProposalRef = z.object({
  proposalId: z.uuid(),
  /** SHA-256 of the plan as displayed. Send back the one that came with the plan being shown. */
  planDigest: z.string().regex(/^[0-9a-f]{64}$/),
  expiresAt: z.iso.datetime(),
  /** Stored with the proposal: show these next to the confirm button. */
  checkBeforeConfirm: z.array(z.string()).optional(),
});
export type ProposalRef = z.infer<typeof ProposalRef>;

/** POST /api/v1/proposals: the AI-free path. */
export const CreateProposalRequest = z.strictObject({ routeRef: Ref });
export type CreateProposalRequest = z.infer<typeof CreateProposalRequest>;

/** POST /api/v1/proposals/:id/confirm, with an Idempotency-Key header (UUID). */
export const ConfirmProposalRequest = z.strictObject({
  planDigest: ProposalRef.shape.planDigest,
});
export type ConfirmProposalRequest = z.infer<typeof ConfirmProposalRequest>;

export const TripStatus = z.enum(['confirmed', 'active', 'completed', 'cancelled']);
export type TripStatus = z.infer<typeof TripStatus>;

/** Why a trip ended without the user. `abandoned`: no location for a while (ABANDON_AFTER_MIN). */
export const TripEndReason = z.enum(['abandoned']);
export type TripEndReason = z.infer<typeof TripEndReason>;

export const ConfirmProposalResponse = z.object({
  tripId: z.uuid(),
  revision: z.number().int().positive(),
  status: TripStatus,
});
export type ConfirmProposalResponse = z.infer<typeof ConfirmProposalResponse>;

/** POST /api/v1/proposals/:id/reject */
export const RejectProposalResponse = z.object({
  proposalId: z.uuid(),
  status: z.literal('rejected'),
});
export type RejectProposalResponse = z.infer<typeof RejectProposalResponse>;

/** GET /api/v1/trips, newest first. */
export const TripsQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  /** `nextCursor` of the previous page. */
  cursor: z.string().max(200).optional(),
});
export type TripsQuery = z.infer<typeof TripsQuery>;

export const TripSummary = z.object({
  id: z.uuid(),
  createdAt: z.iso.datetime(),
  status: TripStatus,
  /** Absent when the user ended the trip, or it has not ended. */
  endReason: TripEndReason.optional(),
  /** The sentence to show with `endReason`. */
  endMessage: z.string().optional(),
  /** The user's own words or a generic label, never a provider name. */
  destinationLabel: z.string(),
  /**
   * Fetched from the provider for this answer, never stored. Null when the provider cannot say:
   * show `destinationLabel`.
   */
  destinationName: z.string().nullable(),
  /** Stops on the way. The destination is not counted. */
  stopCount: z.number().int().nonnegative(),
});
export type TripSummary = z.infer<typeof TripSummary>;

export const TripsResponse = z.object({
  trips: z.array(TripSummary),
  /** IANA zone in which to show `createdAt`. */
  timeZone: z.string(),
  /** Null on the last page. */
  nextCursor: z.string().nullable(),
});
export type TripsResponse = z.infer<typeof TripsResponse>;

export const TripStop = z.object({
  kind: z.enum(['stop', 'destination']),
  category: Category.nullable(),
  label: z.string(),
  /** Fetched from the provider for this answer. Null when that failed: show `label`. */
  name: z.string().nullable(),
  shortAddress: z.string().nullable(),
  dwellMin: z.number().int().nonnegative().nullable(),
});
export type TripStop = z.infer<typeof TripStop>;

/** GET /api/v1/trips/:id */
export const TripDetail = z.object({
  id: z.uuid(),
  status: TripStatus,
  /** Absent when the user ended the trip, or it has not ended. */
  endReason: TripEndReason.optional(),
  /** The sentence to show with `endReason`. */
  endMessage: z.string().optional(),
  revision: z.number().int().positive(),
  originLabel: z.string(),
  /** HH:MM in `timeZone`, on the day the trip was planned. */
  deadlineLocal: z.string().nullable(),
  timeZone: z.string(),
  createdAt: z.iso.datetime(),
  confirmedAt: z.iso.datetime(),
  /** Travel order; the last entry is the destination. */
  stops: z.array(TripStop).min(1),
  /** False when at least one place name could not be fetched. */
  namesAvailable: z.boolean(),
});
export type TripDetail = z.infer<typeof TripDetail>;

/** Whether the user gave the time at a stop, or the app estimates it from a fixed table. */
export const StopTimeSource = z.enum(['user', 'estimate']);
export type StopTimeSource = z.infer<typeof StopTimeSource>;

/** Opening hours over a whole visit to a stop. `not_verified`: the provider does not say. */
export const StopHours = z.enum(['open_for_visit', 'not_verified']);
export type StopHours = z.infer<typeof StopHours>;

/** Opening hours of the destination at the arrival. */
export const DestinationHours = z.enum(['open_at_arrival', 'not_verified', 'closed_at_arrival']);
export type DestinationHours = z.infer<typeof DestinationHours>;

/** What the provider reports for one accessibility need. `unknown`: it does not say. */
export const AccessibilityCheck = z.object({
  need: z.enum(['wheelchair_parking', 'wheelchair_entrance']),
  status: z.enum(['yes', 'no', 'unknown']),
});
export type AccessibilityCheck = z.infer<typeof AccessibilityCheck>;

const ClockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/**
 * One time in which a place is open on the day of an arrival, as HH:MM on the clock of the trip.
 * Without `opens` it was open already when the day began. Without `closes` it does not close that
 * day, or nobody says when. A `closes` that is not after `opens` is on the next day. With neither,
 * the place is open for the whole day.
 */
export const OpenTime = z.object({ opens: ClockTime.optional(), closes: ClockTime.optional() });
export type OpenTime = z.infer<typeof OpenTime>;

/** One intermediate stop and the time allowed for it. */
export const PlanStop = z.object({
  ref: z.string(),
  name: z.string(),
  /**
   * Absent for the destination, which is the last one. Absent also for a stop that is none of the
   * kinds on the list, such as a mall.
   */
  category: Category.optional(),
  /** Absent for the destination, like its source. */
  stopMinutes: z.number().int().nonnegative().optional(),
  stopTimeSource: StopTimeSource.optional(),
  /** The assistant recorded this stop, and no word of the request shows it. */
  notInRequest: z.boolean().optional(),
  /** Planned arrival. For the destination it equals `timing.arrivalIso`. */
  arrivalIso: z.iso.datetime(),
  /** Stops only: arrival plus `stopMinutes`. */
  leaveIso: z.iso.datetime().optional(),
  /** A stop: open for the whole visit or not verified. The destination: at the arrival. */
  hours: z.union([StopHours, DestinationHours]),
  /** Only when the request had an accessibility need: one entry for each need asked. */
  accessibility: z.array(AccessibilityCheck).optional(),
  /**
   * Set only when place photos are switched on and the place may show one (photoEligible): true
   * when the provider has a photo of it. Load it from /places/:ref/photo. Not in the digest.
   */
  hasPhoto: z.boolean().optional(),
  /** Added for the answer only, when the provider gave one. Not in the digest. */
  shortAddress: z.string().optional(),
  /**
   * When the place is open on the day of the arrival, in order. Empty: closed all day. Added for the
   * answer only, and never against `hours`: absent when they are not verified. Not in the digest.
   */
  openTimes: z.array(OpenTime).optional(),
});
export type PlanStop = z.infer<typeof PlanStop>;

export const ClarificationSlot = z.enum(['destination', 'stop']);
export type ClarificationSlot = z.infer<typeof ClarificationSlot>;

/** One option the user picked from a clarification. */
export const Selection = z.strictObject({
  offerId: z.string().min(1).max(64),
  slot: ClarificationSlot,
  ref: Ref,
});
export type Selection = z.infer<typeof Selection>;

/** `must` is a requirement, `prefer` only influences the ranking. */
export const Strength = z.enum(['must', 'prefer']);
export type Strength = z.infer<typeof Strength>;

export const AccessibilityNeed = z.enum(['wheelchair_parking', 'wheelchair_entrance']);
export type AccessibilityNeed = z.infer<typeof AccessibilityNeed>;

// ---- saved preferences ----

/** What a user can save. Each kind at most once. */
export const PreferenceKey = z.enum([
  'avoid_tolls',
  'fuel_type',
  'accessibility_need',
  'usual_destination',
]);
export type PreferenceKey = z.infer<typeof PreferenceKey>;

/** Never "must": Google prefers routes without tolls where reasonable, and promises none. */
const TOLLS_PREFERENCE = {
  key: z.literal('avoid_tolls'),
  value: z.literal(true),
  strength: z.literal('prefer').default('prefer'),
};
const FUEL_PREFERENCE = {
  key: z.literal('fuel_type'),
  value: FuelType,
  strength: Strength.default('prefer'),
};
const ACCESSIBILITY_PREFERENCE = {
  key: z.literal('accessibility_need'),
  value: AccessibilityNeed,
  strength: Strength.default('prefer'),
};

/** One that belongs to a trip by itself, whatever the request says. */
export const PreferenceInput = z.discriminatedUnion('key', [
  z.strictObject(TOLLS_PREFERENCE),
  z.strictObject(FUEL_PREFERENCE),
  z.strictObject(ACCESSIBILITY_PREFERENCE),
]);
export type PreferenceInput = z.infer<typeof PreferenceInput>;

/** The user's own word for a place, such as "home". Used only for a request that says it. */
export const UsualName = z
  .string()
  .trim()
  .max(30)
  .regex(/^[\p{L}\p{N}][\p{L}\p{M}\p{N} '’-]*$/u, 'Use letters, numbers and spaces only');
/** `placeRef` is a place of this session that the user picked from a search. */
const UsualDestinationInput = z.strictObject({
  key: z.literal('usual_destination'),
  name: UsualName,
  placeRef: Ref,
});

/** POST /api/v1/preferences */
export const SavePreferenceRequest = z.union([PreferenceInput, UsualDestinationInput]);
export type SavePreferenceRequest = z.infer<typeof SavePreferenceRequest>;

/** PUT /api/v1/preferences/:id, for one of the same kind. Without `placeRef` the place stays. */
export const ReplacePreferenceRequest = z.union([
  PreferenceInput,
  UsualDestinationInput.partial({ placeRef: true }),
]);
export type ReplacePreferenceRequest = z.infer<typeof ReplacePreferenceRequest>;

const SAVED = { id: z.uuid(), updatedAt: z.iso.datetime() };
/** One that the user saved. Nothing else is ever saved for them. */
export const Preference = z.discriminatedUnion('key', [
  z.object({ ...SAVED, ...TOLLS_PREFERENCE }),
  z.object({ ...SAVED, ...FUEL_PREFERENCE }),
  z.object({ ...SAVED, ...ACCESSIBILITY_PREFERENCE }),
  z.object({
    ...SAVED,
    key: z.literal('usual_destination'),
    name: UsualName,
    /** Looked up by its ID for this answer, never stored. Null when the provider cannot say. */
    place: z.object({ name: z.string(), shortAddress: z.string().optional() }).nullable(),
  }),
]);
export type Preference = z.infer<typeof Preference>;

/** GET /api/v1/preferences */
export const PreferencesResponse = z.object({ preferences: z.array(Preference) });
export type PreferencesResponse = z.infer<typeof PreferencesResponse>;

/** The saved preferences to leave out of this one answer. They stay saved. */
const WithoutPreferences = z.array(PreferenceKey).max(PreferenceKey.options.length).optional();

/** POST /api/v1/ai/plan-turn. `selections` answer earlier clarifications of the same text. */
export const PlanTurnRequest = z.strictObject({
  text: RequestText,
  origin: Origin,
  /**
   * The destination picked by hand, if any. It settles a tie; the words in `text` come first. It is
   * only a hint, so one of the wrong shape counts as none.
   */
  destinationRef: Ref.optional().catch(undefined),
  /** One destination and up to three stops. */
  selections: z.array(Selection).max(4).optional(),
  withoutPreferences: WithoutPreferences,
});
export type PlanTurnRequest = z.infer<typeof PlanTurnRequest>;

export const CannotPlanReason = z.enum([
  'no_verified_place',
  'unsupported_request',
  'needs_more_info',
]);
export type CannotPlanReason = z.infer<typeof CannotPlanReason>;

export const FallbackReason = z.enum([
  'ai_timeout',
  'ai_unavailable',
  'ai_invalid_output',
  'ai_disabled',
]);
export type FallbackReason = z.infer<typeof FallbackReason>;

/** Every Google Maps request of one turn, also those that failed or were repeated. */
export const MapsCalls = z.object({
  destinationSearches: z.number().int().nonnegative(),
  /** Searches for stops: along the direct route, and once more around the start for a name. */
  stopSearches: z.number().int().nonnegative(),
  /** Origins times destinations of every route matrix. A matrix is a single request. */
  matrixElements: z.number().int().nonnegative(),
  routes: z.number().int().nonnegative(),
  /** Lookups of one place by its ID. */
  placeLookups: z.number().int().nonnegative(),
  /** HTTP requests of every kind together. */
  requests: z.number().int().nonnegative(),
});
export type MapsCalls = z.infer<typeof MapsCalls>;

/** What happened during the turn. Never holds user text, place names, queries or coordinates. */
export const TurnTrace = z.object({
  traceId: z.uuid(),
  promptVersion: z.string(),
  model: z.string(),
  modelCalls: z.number().int().nonnegative(),
  toolCalls: z.array(
    z.object({
      name: z.string(),
      ok: z.boolean(),
      latencyMs: z.number().int().nonnegative(),
      errorCode: z.string().optional(),
    }),
  ),
  /** Destination results merged because they were entries for the same place. */
  merged_duplicates: z.number().int().nonnegative(),
  mapsCalls: MapsCalls,
  latencyMs: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  /** Cost of the usage the provider reported. A lower bound when `usageComplete` is false. */
  estimatedCostUsd: z.number().nonnegative(),
  /** False when a model call ended without a usage report. */
  usageComplete: z.boolean(),
});
export type TurnTrace = z.infer<typeof TurnTrace>;

export const DeadlineStatus = z.enum([
  'on_time',
  'at_risk',
  'late',
  'deadline_passed',
  /** The clocks skip this time, or the day is neither today nor tomorrow: nothing to compare. */
  'unresolvable_time',
]);
export type DeadlineStatus = z.infer<typeof DeadlineStatus>;

/** What the plans are ranked by, after every requirement is applied. */
export const Objective = z.enum([
  'fastest',
  'shortest_distance',
  'accessible_first',
  'fewest_stops',
]);
export type Objective = z.infer<typeof Objective>;

/** Things users ask for that no provider data can verify. */
export const UnsupportedConstraint = z.enum(['budget', 'scenic']);
export type UnsupportedConstraint = z.infer<typeof UnsupportedConstraint>;

/** Every constraint a plan is checked against. */
export const ConstraintKind = z.enum([
  'stop',
  'stop_order',
  'deadline',
  'opening_hours',
  'accessibility',
  'fuel_type',
  'max_detour',
  'avoid_tolls',
  'usual_destination',
  'destination_hours',
  'budget',
  'scenic',
]);
export type ConstraintKind = z.infer<typeof ConstraintKind>;

/** One constraint and how the plan shown does on it. */
export const ConstraintSummary = z.object({
  kind: ConstraintKind,
  strength: z.enum(['must', 'prefer', 'always', 'unsupported']),
  /** `unknown`: the provider does not say. Never shown as satisfied. */
  status: z.enum(['satisfied', 'not_satisfied', 'unknown', 'not_applied']),
  /** Short template text, for example "Arrive by 4:30 PM NT today". */
  label: z.string(),
  /** Template text saying what the status means here. */
  note: z.string().optional(),
  /** It comes from this saved preference, and not from the request. */
  preference: PreferenceKey.optional(),
});
export type ConstraintSummary = z.infer<typeof ConstraintSummary>;

/** Why a place found on the way was not used. */
export const RejectionReason = z.enum([
  'accessibility_unknown',
  'accessibility_not_available',
  'fuel_type_unknown',
  'fuel_type_not_listed',
  'closed_at_arrival',
  'closes_during_visit',
  'beyond_candidate_limit',
  'ranked_lower',
]);
export type RejectionReason = z.infer<typeof RejectionReason>;

export const RejectedCandidate = z.object({
  /** App-owned: the kind of stop, or the name that the user typed for it. Not unique. */
  label: z.string(),
  /** The provider's words. Show it only as a labelled name. */
  name: z.string(),
  /** Absent for a place that is none of the kinds on the list. */
  category: Category.optional(),
  reasons: z.array(RejectionReason).min(1),
  /** Template text for the reasons. */
  explanation: z.string(),
});
export type RejectedCandidate = z.infer<typeof RejectedCandidate>;

/** One complete, verified plan with its own stored proposal. */
export const PlanVariant = z.object({
  /** The stored proposal of exactly this plan. */
  ...ProposalRef.shape,
  /** Travel order; the last entry is the destination. */
  stops: z.array(PlanStop).min(1),
  route: RoutePreviewResponse,
  timing: z.object({
    /** The instant every time of this plan was computed from: leaving now. */
    departIso: z.iso.datetime(),
    drivingSeconds: z.number().int().nonnegative(),
    stopMinutes: z.number().int().nonnegative(),
    /** Departure plus driving plus time at stops. `route.etaIso` is driving only. */
    arrivalIso: z.iso.datetime(),
  }),
  deadline: z
    .object({
      localTime: z.string().nullable(),
      /** How the server read the deadline, for example "4:30 PM NT today". */
      display: z.string(),
      /** The user's own deadline, when this plan is an option for a later one. */
      askedFor: z.string().optional(),
      status: DeadlineStatus,
      /** Whole minutes between arrival and deadline; negative when late, null when unresolvable. */
      marginMinutes: z.number().int().nullable(),
    })
    .optional(),
  /** What was asked for and how this very plan does on it. */
  constraintSummary: z.array(ConstraintSummary),
  /** What to know before confirming this plan. */
  warnings: z.array(z.string()),
  /** Set when the plan was found only by computing a route again. */
  note: z.string().optional(),
});
export type PlanVariant = z.infer<typeof PlanVariant>;

/** Another verified plan that also meets every requirement. Differences are against the winner. */
export const AlternativePlan = PlanVariant.extend({
  totalMinutesDifference: z.number().int(),
  distanceMetersDifference: z.number().int(),
  summary: z.string(),
});
export type AlternativePlan = z.infer<typeof AlternativePlan>;

/** A changed request that does fit, computed with a real route. */
export const PlanOption = PlanVariant.extend({
  change: z.enum(['drop_stop', 'relax_deadline']),
  summary: z.string(),
});
export type PlanOption = z.infer<typeof PlanOption>;

/** What the solver did. Every number here is a count, never an estimate. */
const SolveReport = {
  /** For POST /ai/solves/:solveId/rerank. */
  solveId: z.string(),
  objective: Objective,
  constraintSummary: z.array(ConstraintSummary),
  rejected: z.array(RejectedCandidate),
  /** Where `rejected` was cut: how many more places of that kind were not compared. */
  notCompared: z.array(z.string()).optional(),
  /** Template sentences about the request: times that nothing was done with, and leaving now. */
  notes: z.array(z.string()),
  counts: z.object({
    /** Plans compared by estimate under this objective. */
    evaluated: z.number().int().nonnegative(),
    /** Of those, the ones computed with a real route. */
    verified: z.number().int().nonnegative(),
  }),
  /** Calls for stops and routes in this turn, repeated ones included. See also trace.mapsCalls. */
  calls: z.object({
    searches: z.number().int().nonnegative(),
    matrixElements: z.number().int().nonnegative(),
    routes: z.number().int().nonnegative(),
  }),
};

/** Every sentence in these responses comes from a server template, never from the model. */
export const PlanTurnResponse = z.discriminatedUnion('kind', [
  PlanVariant.extend({
    kind: z.literal('plan'),
    ...SolveReport,
    /** IANA zone of every time in this plan. */
    timeZone: z.string(),
    explanation: z.string(),
    /** Why this plan won. */
    why: z.array(z.string()),
    alternatives: z.array(AlternativePlan).max(2),
    /** True when no stop is optional, so fewest_stops can only give the same as fastest. */
    allStopsRequired: z.boolean(),
    /** Named in the request and not saved yet. Nothing is saved until the user asks for it. */
    canRemember: z.array(PreferenceInput).optional(),
    trace: TurnTrace,
  }),
  z.object({
    kind: z.literal('no_feasible_plan'),
    ...SolveReport,
    timeZone: z.string(),
    /** Says how much was evaluated. It never claims that no plan exists. */
    message: z.string(),
    /** The requirements that stood in the way, as template text. */
    binding: z.array(z.string()),
    options: z.array(PlanOption).max(3),
    /** Why there are no options, or what to do next. */
    hint: z.string().optional(),
    /** The saved preferences that ruled out places or the destination. Offer the trip without them. */
    blockedBy: z.array(PreferenceKey).min(1).optional(),
    trace: TurnTrace,
  }),
  z.object({
    /** Only from a rerank: the figures it needs are too old. Nothing was replaced. */
    kind: z.literal('stale'),
    solveId: z.string(),
    objective: Objective,
    message: z.string(),
    trace: TurnTrace,
  }),
  z.object({
    kind: z.literal('clarification'),
    /** Send it back with the chosen ref. */
    offerId: z.string(),
    slot: ClarificationSlot,
    question: z.string(),
    /** One when a single place was found and it does not have the name the user gave. */
    options: z.array(Candidate).min(1).max(5),
    trace: TurnTrace,
  }),
  z.object({
    kind: z.literal('cannot_plan'),
    reason: CannotPlanReason,
    message: z.string(),
    suggestedQuery: z.string().optional(),
    trace: TurnTrace,
  }),
  z.object({
    kind: z.literal('fallback'),
    reason: FallbackReason,
    message: z.string(),
    preservedText: z.string(),
    suggestedQuery: z.string().optional(),
    trace: TurnTrace,
  }),
]);
export type PlanTurnResponse = z.infer<typeof PlanTurnResponse>;

/** The media type of a planning turn told in lines. Ask for it by name in `Accept`. */
export const PLAN_TURN_LINES_TYPE = 'application/x-ndjson';

const StepLocation = z.strictObject({ lat: Latitude, lng: Longitude });

/**
 * One thing that is settled while a turn is still being planned. For display only: the answer
 * decides. Rules for the client:
 * - A later step of one kind replaces the earlier one.
 * - `understood` clears everything after it. It can come again, when its destination fell away.
 * - `destination` clears the road and the stop places.
 */
export const PlanStep = z.discriminatedUnion('kind', [
  /** The request was read. Words are the user's own, exactly as typed, never the model's. */
  z.strictObject({
    kind: z.literal('understood'),
    /** Null when the words cannot be located in the request. */
    destination: z.string().nullable(),
    stops: z
      .array(
        z.strictObject({
          /** Absent for a stop that is none of the kinds on the list. */
          category: Category.optional(),
          /** Only when the user named a particular place for this stop. */
          typed: z.string().optional(),
        }),
      )
      .max(3),
    /** The deadline as the server read it. Null without one, or when it names no known moment. */
    arriveByIso: z.iso.datetime().nullable(),
    /** IANA zone in which `arriveByIso` must be shown. */
    timeZone: z.string(),
  }),
  /** Every place that can still be the destination. More than one: it is not decided yet. */
  z.strictObject({
    kind: z.literal('destination'),
    places: z
      .array(
        z.strictObject({
          /** The provider's name, or the word the user typed for a place they saved ("home"). */
          name: z.string(),
          location: StepLocation,
        }),
      )
      .min(1)
      .max(5),
  }),
  /** The road from the start straight to the settled destination, without stops. */
  z.strictObject({ kind: z.literal('direct_route'), encodedPolyline: z.string().min(1) }),
  /** Places along that road that can be a stop. Not sent when there are none. */
  z.strictObject({
    kind: z.literal('stop_places'),
    places: z
      .array(
        z.strictObject({
          category: Category.optional(),
          location: StepLocation,
          /** For a stop without a kind: which one of `understood.stops`, from 1. */
          stop: z.number().int().min(1).max(3).optional(),
        }),
      )
      .min(1)
      .max(12),
  }),
  /** The plans are being compared and checked with real routes. The answer is next. */
  z.strictObject({ kind: z.literal('comparing') }),
]);
export type PlanStep = z.infer<typeof PlanStep>;

/**
 * One line of POST /api/v1/ai/plan-turn with `Accept: application/x-ndjson`: any number of steps,
 * then exactly one `answer` or `error`, which is the last line. A failure before the first line has
 * its usual status and a plain ErrorEnvelope instead.
 */
export const PlanTurnLine = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('step'), step: PlanStep }),
  /** The same answer as without lines. */
  z.strictObject({ type: z.literal('answer'), answer: PlanTurnResponse }),
  /** The content of an ErrorEnvelope. */
  z.strictObject({ type: z.literal('error'), ...ErrorEnvelope.shape }),
]);
export type PlanTurnLine = z.infer<typeof PlanTurnLine>;

/** POST /api/v1/ai/solves/:solveId/rerank. Answers with `plan`, `no_feasible_plan` or `stale`. */
export const RerankRequest = z.strictObject({ objective: Objective });
export type RerankRequest = z.infer<typeof RerankRequest>;

/** One GPS sample. `seq` rises by at least 1 with every sample of a trip. */
export const GpsSample = z.strictObject({
  seq: z.number().int().min(0).max(2_147_483_647),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  accuracyM: z.number().nonnegative().max(1_000_000),
  recordedAt: z.iso.datetime().max(40),
});
export type GpsSample = z.infer<typeof GpsSample>;

/** POST /api/v1/trips/:id/location. `routeRevision` is the route the client shows, 0 for none. */
export const LocationRequest = GpsSample.extend({
  routeRevision: z.number().int().nonnegative(),
});
export type LocationRequest = z.infer<typeof LocationRequest>;

/** The answer to start, complete and cancel. It is stored, so it holds app-owned fields only. */
export const TripTransition = z.object({
  tripId: z.string(),
  status: TripStatus,
  revision: z.number().int().positive(),
});
export type TripTransition = z.infer<typeof TripTransition>;

export const NavigationStop = z.object({
  /** Stays with the stop when another one is added before it. `seq` does not. */
  id: z.uuid(),
  seq: z.number().int().nonnegative(),
  kind: z.enum(['stop', 'destination']),
  category: Category.nullable(),
  label: z.string(),
  /** The provider's words, null when it did not answer. */
  name: z.string().nullable(),
});
export type NavigationStop = z.infer<typeof NavigationStop>;

/** "Mark as arrived": the stop that was on the screen when the user decided. */
export const ArrivalRequest = z.strictObject({ stopId: z.uuid() });
export type ArrivalRequest = z.infer<typeof ArrivalRequest>;

/** The arrival of the latest route. `drivingMinutes` plus `stopMinutes` is arrival minus `asOfIso`. */
export const NavigationEta = z.object({
  arrivalIso: z.iso.datetime(),
  asOfIso: z.iso.datetime(),
  drivingMinutes: z.number().int().nonnegative(),
  stopMinutes: z.number().int().nonnegative(),
  /** Some stop ahead has no known visit time, so it counts as 0 minutes. */
  stopTimeUnknown: z.boolean(),
  /**
   * The way to the next stop. Null while the user is at one. On one route `minutes` and `meters`
   * never go up. On the way to the destination `arrivalIso` is the one above.
   */
  next: z
    .object({
      arrivalIso: z.iso.datetime(),
      /** Driving time left, rounded up. */
      minutes: z.number().int().positive(),
      meters: z.number().int().nonnegative(),
    })
    .nullable(),
});
export type NavigationEta = z.infer<typeof NavigationEta>;

export const NavigationRoute = z.object({
  revision: z.number().int().positive(),
  encodedPolyline: z.string(),
  distanceMeters: z.number().int().nonnegative(),
  source: RouteSource,
  /** Where the car gets to at each stop ahead, in travel order. */
  stops: z.array(z.object({ seq: z.number().int(), lat: z.number(), lng: z.number() })),
});
export type NavigationRoute = z.infer<typeof NavigationRoute>;

/** What happened to the route last. The client has the sentence for each. */
/** `way_round`: the user took a way round a closed road. `rerouted` is any other new route. */
export const RouteNotice = z.enum([
  'rerouted',
  'way_round',
  'reroute_failed',
  'refreshed',
  'refresh_failed',
]);
export type RouteNotice = z.infer<typeof RouteNotice>;

/**
 * Who says that a road is closed. They are never mixed up: a simulated closure is not a report, and
 * what a user says is not verified. Only `simulated` can be made so far.
 */
export const ClosureSource = z.enum(['simulated', 'user', 'provider']);
export type ClosureSource = z.infer<typeof ClosureSource>;

/** A way round, as the card shows it. The digest of its proposal covers all of it. */
export const Detour = z.object({
  /** The moment of these figures. */
  asOfIso: z.iso.datetime(),
  /** At the destination: on the current route if the road were open, and with the way round. */
  arrivalIfOpenIso: z.iso.datetime(),
  arrivalIso: z.iso.datetime(),
  /** The differences to the current route. Below 0 when the way round is quicker or shorter. */
  extraMinutes: z.number().int(),
  extraMeters: z.number().int(),
  /** The deadline of the trip with the way round. Null when the trip has none. */
  deadline: z
    .object({
      display: z.string(),
      status: DeadlineStatus,
      marginMinutes: z.number().int().nullable(),
    })
    .nullable(),
  encodedPolyline: z.string(),
  notes: z.array(z.string()),
});
export type Detour = z.infer<typeof Detour>;

/** The closed road of a trip under way. */
export const RoadClosure = z.object({
  id: z.uuid(),
  source: ClosureSource,
  reportedIso: z.iso.datetime(),
  /** The words that came with it. Not ours and not checked: show them as plain text only. */
  notice: z.string().nullable(),
  /** The closed stretch, for the map. */
  encodedPolyline: z.string(),
  /** Where it is for the current route. `unknown` while the server has no route. */
  place: z.enum(['ahead', 'behind', 'off_route', 'unknown']),
  /** Metres from the user to where it begins, along the route. Null unless it is ahead. */
  aheadM: z.number().int().nonnegative().nullable(),
  /**
   * `open`: nothing was decided or looked for yet. `kept`: the user goes on along their route.
   * `taken`: they took a way round, and a later route may still lead back here.
   */
  state: z.enum(['open', 'searching', 'offered', 'none', 'failed', 'kept', 'taken']),
  /** Why there is no way round, with `none` and `failed`. */
  message: z.string().nullable(),
  /** With `none`: every route that was checked goes through it before it turns off. */
  tooLate: z.boolean(),
  /** The app may be asked to look again. */
  canSearch: z.boolean(),
  /** With `offered`. Nothing has changed yet: confirm it as a change of the trip, or reject it. */
  offer: z
    .object({
      proposal: ProposalRef,
      detour: Detour,
      /** Metres from the user to where it turns off. Null after a new route. */
      turnOffInM: z.number().int().nonnegative().nullable(),
      /** The figures became clearly worse when the user took the way round, so nothing was saved. */
      changed: z.string().optional(),
    })
    .nullable(),
});
export type RoadClosure = z.infer<typeof RoadClosure>;

/** POST /api/v1/trips/:id/simulated-closure. The development and the test server only. */
export const SimulatedClosureRequest = z.strictObject({
  /** From the user to where the closed part begins, along the route. */
  aheadM: z.number().int().min(100).max(5_000),
  notice: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^\P{C}+$/u, 'must have no control characters')
    .optional(),
});
export type SimulatedClosureRequest = z.infer<typeof SimulatedClosureRequest>;

/** GET /api/v1/trips/:id/navigation, and the answer to every sample, arrival and Continue. */
export const NavigationView = z.object({
  tripId: z.string(),
  status: TripStatus,
  /** Absent when the user ended the trip, or it has not ended. */
  endReason: TripEndReason.optional(),
  /** The sentence to show with `endReason`. */
  endMessage: z.string().optional(),
  revision: z.number().int().positive(),
  timeZone: z.string(),
  /** Newest accepted sample: the next one needs a higher number. */
  lastSeq: z.number().int().nullable(),
  routeRevision: z.number().int().nonnegative(),
  /** Only when the client does not have this revision yet. */
  route: NavigationRoute.optional(),
  /** The server lost the route and needs a new sample to compute it again. */
  waitingForLocation: z.boolean(),
  position: z.object({ lat: z.number(), lng: z.number(), accuracyM: z.number() }).nullable(),
  nextStop: NavigationStop.nullable(),
  arrived: z.boolean(),
  stopsLeft: z.number().int().nonnegative(),
  /** Every stop of the trip, the destination included. */
  stopCount: z.number().int().positive(),
  /**
   * How the arrival was noticed: at the next stop while `arrived`, at the destination once the
   * trip is completed. Null otherwise, or when the trip ended without an arrival.
   */
  arrivedBy: z.enum(['location', 'manual']).nullable(),
  offRoute: z.boolean(),
  /** A new route is being computed. */
  rerouting: z.boolean(),
  /** The limit of reroutes for one trip is used up. */
  reroutingPaused: z.boolean(),
  notice: RouteNotice.nullable(),
  eta: NavigationEta.nullable(),
  deadline: z
    .object({
      display: z.string(),
      status: DeadlineStatus,
      marginMinutes: z.number().int().nullable(),
      /** The latest reroute made the status worse. */
      worseAfterReroute: z.boolean(),
    })
    .nullable(),
  /** Absent when no closed road is known for this trip. */
  closure: RoadClosure.optional(),
});
export type NavigationView = z.infer<typeof NavigationView>;

// ---- one more stop for a trip under way ----

/** Where the new stop goes. The tap version knows `next` and `last` only. */
export const TripChangePosition = z.enum(['next', 'last']);
export type TripChangePosition = z.infer<typeof TripChangePosition>;

/** POST /api/v1/trips/:id/changes: a sentence for the assistant, or a tap without it. */
export const TripChangeRequest = z.union([
  z.strictObject({
    text: z.string().trim().min(1).max(500),
    withoutPreferences: WithoutPreferences,
  }),
  z.strictObject({
    category: Category,
    position: TripChangePosition,
    withoutPreferences: WithoutPreferences,
  }),
]);
export type TripChangeRequest = z.infer<typeof TripChangeRequest>;

/** Everything the card shows. The digest of the proposal covers all of it. */
export const TripChange = z.object({
  category: Category,
  /** From Google. */
  name: z.string(),
  shortAddress: z.string().optional(),
  /** Its place in the order of all stops of the trip, from 0. */
  seq: z.number().int().nonnegative(),
  /** The user's own labels of the stops around it. Null: it is the next stop. */
  after: z.string().nullable(),
  before: z.string(),
  stopMinutes: z.number().int().nonnegative(),
  /** The moment of these figures. A time on another date than this one is shown with its day. */
  asOfIso: z.iso.datetime(),
  /** When the trip reaches the new stop, and what is known of its opening hours then. */
  stopArrivalIso: z.iso.datetime(),
  hours: StopHours,
  /** At the destination: as navigation shows it now, and with the new stop. */
  arrivalBeforeIso: z.iso.datetime(),
  arrivalAfterIso: z.iso.datetime(),
  /** The difference of the two. Below 0 when the traffic got better since the last route. */
  extraMinutes: z.number().int(),
  /** The deadline of the trip with the new stop. Null when the trip has none. */
  deadline: z
    .object({
      display: z.string(),
      status: DeadlineStatus,
      marginMinutes: z.number().int().nullable(),
    })
    .nullable(),
  /** No compared place keeps the deadline, in numbers. Null when this one does, or without one. */
  conflict: z.string().nullable(),
  /** What was checked for a saved preference, and what was not checked. Show all of them. */
  notes: z.array(z.string()),
  timeZone: z.string(),
});
export type TripChange = z.infer<typeof TripChange>;

export const TripChangeResponse = z.discriminatedUnion('kind', [
  /** Nothing has changed yet: confirm it, or reject it as any proposal. */
  z.object({
    kind: z.literal('proposal'),
    proposal: ProposalRef,
    change: TripChange,
    /**
     * Only as the answer to a confirmation: the figures had become clearly worse, so nothing was
     * saved. Show this sentence with the new figures. They need a confirmation of their own.
     */
    changed: z.string().optional(),
  }),
  /** Understood, and it cannot be done. */
  z.object({
    kind: z.literal('cannot_change'),
    message: z.string(),
    /** The saved preferences that ruled out every place. Offer to look without them. */
    blockedBy: z.array(PreferenceKey).min(1).optional(),
  }),
  /** The assistant gave no usable answer. The buttons do not need it. */
  z.object({ kind: z.literal('fallback'), reason: FallbackReason, message: z.string() }),
]);
export type TripChangeResponse = z.infer<typeof TripChangeResponse>;

/** The answer to a confirmation: the trip as it is now, or why it has not changed. */
export const TripChangeConfirmation = z.union([TripTransition, TripChangeResponse]);
export type TripChangeConfirmation = z.infer<typeof TripChangeConfirmation>;

/** The answer to taking a way round: the trip, or why nothing was saved. The view has the rest. */
export const DetourConfirmation = z.union([
  TripTransition,
  z.object({ kind: z.literal('not_taken'), message: z.string() }),
]);
export type DetourConfirmation = z.infer<typeof DetourConfirmation>;

// ---- a street name for a GPS position (UX-02) ----

/** POST /api/v1/location/label */
export const LocationLabelRequest = z.strictObject({
  lat: Latitude,
  lng: Longitude,
  accuracyM: z.number().nonnegative(),
});
export type LocationLabelRequest = z.infer<typeof LocationLabelRequest>;

/** For display only: no request takes it. Null when there is no label, for whatever reason. */
export const LocationLabelResponse = z.strictObject({ label: z.string().max(80).nullable() });
export type LocationLabelResponse = z.infer<typeof LocationLabelResponse>;

// ---- place photos (D18) ----

/**
 * The only origin that photo images are served from. The web CSP allows exactly this in img-src,
 * and the server refuses an image link anywhere else.
 */
export const PHOTO_IMAGE_ORIGIN = 'https://lh3.googleusercontent.com';

/** `thumb` is 128 px wide at most, `large` 800 px. */
export const PhotoSize = z.enum(['thumb', 'large']);
export type PhotoSize = z.infer<typeof PhotoSize>;

/** GET /places/:ref/photo and /places/:ref/photo/credit */
export const PhotoQuery = z.strictObject({ size: PhotoSize.optional() });
export type PhotoQuery = z.infer<typeof PhotoQuery>;

/** One author of a photo, as Google asks it to be credited. `uri` is their profile, when given. */
export const PhotoAuthor = z.object({
  name: z.string().min(1),
  uri: z.url().nullable(),
});
export type PhotoAuthor = z.infer<typeof PhotoAuthor>;

/** GET /places/:ref/photo/credit without `size`: the credit of the photo Google gives first now. */
export const PhotoCredit = z.object({
  authors: z.array(PhotoAuthor).min(1),
  /** The photo on Google Maps. Show it with the credit. */
  photoMapsUri: z.url().nullable(),
});
export type PhotoCredit = z.infer<typeof PhotoCredit>;

/**
 * GET /places/:ref/photo/credit?size=thumb|large: one photo, chosen once, with its credit. Show
 * `imageUri` only with these `authors`: a credit from another request may be another photo.
 */
export const PhotoCreditWithImage = PhotoCredit.extend({
  imageUri: z.url().refine((uri) => uri.startsWith(`${PHOTO_IMAGE_ORIGIN}/`)),
});
export type PhotoCreditWithImage = z.infer<typeof PhotoCreditWithImage>;
