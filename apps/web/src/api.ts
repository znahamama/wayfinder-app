// The only module that talks to the API. Requests and responses use the shared zod schemas.
import { z } from 'zod';
import {
  Candidate,
  ConfirmProposalResponse,
  DetourConfirmation,
  ErrorEnvelope,
  LocationLabelResponse,
  NavigationView,
  PLAN_TURN_LINES_TYPE,
  PhotoCreditWithImage,
  PlaceSuggestResponse,
  PlanTurnLine,
  PlanTurnResponse,
  PlacesSearchResponse,
  Preference,
  PreferencesResponse,
  ProposalRef,
  RejectProposalResponse,
  RoutePreviewResponse,
  StartInTextResponse,
  TripChangeConfirmation,
  TripChangeResponse,
  TripDetail,
  TripTransition,
  TripsResponse,
  type ArrivalRequest,
  type ErrorCode,
  type GpsSample,
  type LocationLabelRequest,
  type LocationRequest,
  type NavigationStop,
  type Objective,
  type PhotoSize,
  type PlacePickRequest,
  type PlaceSuggestRequest,
  type PlaceSuggestion,
  type PlanTurnRequest,
  type PlacesSearchInput,
  type PlanStep,
  type ReplacePreferenceRequest,
  type RoutePreviewRequest,
  type SavePreferenceRequest,
  type StartInTextRequest,
  type TripChangeRequest,
} from '@wayfinder/shared';
import { formatWait } from './lib/format';
import { readLines } from './lib/readLines';

/** `unreachable`: no usable answer from our server (stopped, network down, or a proxy error page). */
export type ApiErrorCode = ErrorCode | 'unreachable';

export class ApiError extends Error {
  constructor(
    readonly code: ApiErrorCode,
    message: string,
    /** With `another_trip_active`: the trip that is active. */
    readonly tripId?: string,
    /** With `rate_limited`: how long the server wants to be left alone. */
    readonly waitSeconds?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * One GET /api/v1/me before any other call, so the session cookie exists before a search or plan is
 * sent. Without it, calls sent at once on a fresh load each made their own session, and the refs of
 * one were unknown to the other. Shared by every caller; cleared on failure so the next call retries.
 */
let session: Promise<void> | null = null;

export function ensureSession(): Promise<void> {
  session ??= fetch('/api/v1/me', { credentials: 'same-origin' }).then(
    (res) => {
      if (!res.ok) session = null;
    },
    () => {
      session = null;
    },
  );
  return session;
}

/** The next call bootstraps a new session: after the data is deleted, or between tests. */
export function resetSession(): void {
  session = null;
}

const SESSIONLESS = new Set(['/api/v1/health']);

const unreachable = () => new ApiError('unreachable', 'The Wayfinder server could not be reached.');

async function send(path: string, init?: RequestInit): Promise<Response> {
  if (!SESSIONLESS.has(path)) await ensureSession();
  try {
    return await fetch(path, { credentials: 'same-origin', ...init });
  } catch {
    throw unreachable();
  }
}

async function request<T>(path: string, schema: z.ZodType<T>, init?: RequestInit): Promise<T> {
  return readJson(await send(path, init), schema);
}

async function readJson<T>(res: Response, schema: z.ZodType<T>): Promise<T> {
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const envelope = ErrorEnvelope.safeParse(body);
    throw envelope.success ? refusal(envelope.data, res) : unreachable();
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw unreachable();
  return parsed.data;
}

function refusal({ error }: ErrorEnvelope, res: Response): ApiError {
  const { code, message, tripId } = error;
  if (code !== 'rate_limited') return new ApiError(code, `${message}.`, tripId);
  const seconds = Number(res.headers.get('Retry-After'));
  const wait = seconds > 0 ? formatWait(seconds) : 'a minute';
  const tooMany = `Too many requests. Try again in ${wait}.`;
  return new ApiError(code, tooMany, tripId, seconds > 0 ? seconds : 60);
}

/** GET a JSON endpoint and validate the body against a shared schema. */
export function getJson<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  return request(path, schema);
}

function postJson<T>(
  path: string,
  body: unknown,
  schema: z.ZodType<T>,
  signal?: AbortSignal,
  headers?: Record<string, string>,
): Promise<T> {
  return request(path, schema, post(body, signal, headers));
}

const post = (
  body: unknown,
  signal?: AbortSignal,
  headers?: Record<string, string>,
): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify(body),
  signal,
});

export function searchPlaces(input: PlacesSearchInput): Promise<PlacesSearchResponse> {
  return postJson('/api/v1/places/search', input, PlacesSearchResponse);
}

/**
 * Suggestions for an unfinished text (UX-03). Empty on any failure, a 429 and an unknown `near`
 * included: the user can still search. Never a banner.
 */
export async function suggestPlaces(
  input: PlaceSuggestRequest,
  signal: AbortSignal,
): Promise<PlaceSuggestion[]> {
  try {
    const path = '/api/v1/places/suggest';
    return (await postJson(path, input, PlaceSuggestResponse, signal)).suggestions;
  } catch {
    return [];
  }
}

/** The place behind a suggestion, as a search would give it. */
export function pickSuggestion(input: PlacePickRequest, signal: AbortSignal): Promise<Candidate> {
  return postJson('/api/v1/places/suggest/pick', input, Candidate, signal);
}

export function previewRoute(input: RoutePreviewRequest): Promise<RoutePreviewResponse> {
  return postJson('/api/v1/routes/preview', input, RoutePreviewResponse);
}

/**
 * Plans a trip. The server tells what is settled on the way (`onStep`), line by line, and the last
 * line is the answer or the error. An answer in plain JSON has no steps. Without an answer it fails
 * and is never sent again by itself: that would be a second call of the assistant.
 */
export async function planTurn(
  input: PlanTurnRequest,
  signal: AbortSignal,
  onStep: (step: PlanStep) => void,
): Promise<PlanTurnResponse> {
  const headers = { Accept: `${PLAN_TURN_LINES_TYPE}, application/json` };
  const res = await send('/api/v1/ai/plan-turn', post(input, signal, headers));
  const type = res.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase();
  if (type !== PLAN_TURN_LINES_TYPE || !res.body) return readJson(res, PlanTurnResponse);
  try {
    for await (const text of readLines(res.body)) {
      if (signal.aborted) break;
      const line = planLine(text);
      if (line?.type === 'step') onStep(line.step);
      if (line?.type === 'answer') return line.answer;
      if (line?.type === 'error') throw refusal(line, res);
    }
  } catch (err) {
    if (err instanceof ApiError) throw err;
  }
  throw unreachable(); // it broke off
}

/** Null for a line that is not valid, such as a step of a newer server. It is ignored. */
function planLine(text: string): PlanTurnLine | null {
  try {
    return PlanTurnLine.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
}

/** Ranks the plans of an earlier answer again. The assistant is not asked. */
export function rerankPlans(
  solveId: string,
  objective: Objective,
  signal: AbortSignal,
): Promise<PlanTurnResponse> {
  const path = `/api/v1/ai/solves/${encodeURIComponent(solveId)}/rerank`;
  return postJson(path, { objective }, PlanTurnResponse, signal);
}

export function createProposal(routeRef: string): Promise<ProposalRef> {
  return postJson('/api/v1/proposals', { routeRef }, ProposalRef);
}

/** `key` must be the same for every attempt to confirm one proposal. */
export function confirmProposal(
  { proposalId, planDigest }: ProposalRef,
  key: string,
): Promise<ConfirmProposalResponse> {
  const path = `/api/v1/proposals/${proposalId}/confirm`;
  const headers = { 'Idempotency-Key': key };
  return postJson(path, { planDigest }, ConfirmProposalResponse, undefined, headers);
}

/**
 * One photo of a place with its own credit (D18). Null on any failure, which the page shows as the
 * category tile. Never a banner: a missing photo is not an error to the user.
 */
export async function getPhotoCredit(
  ref: string,
  size: PhotoSize,
): Promise<PhotoCreditWithImage | null> {
  const path = `/api/v1/places/${encodeURIComponent(ref)}/photo/credit?size=${size}`;
  try {
    return await request(path, PhotoCreditWithImage);
  } catch {
    return null;
  }
}

/**
 * A street name for a GPS position (UX-02). Null on any failure, a 429 included: the start then keeps
 * its usual text. Never a banner.
 */
export async function getLocationLabel(
  { lat, lng, accuracyM }: LocationLabelRequest,
  signal: AbortSignal,
): Promise<string | null> {
  const body: LocationLabelRequest = { lat, lng, accuracyM };
  try {
    return (await postJson('/api/v1/location/label', body, LocationLabelResponse, signal)).label;
  } catch {
    return null;
  }
}

/**
 * The start that the request names in its words. It fails as any call does, a 429 with its wait
 * included. The caller never makes a banner of that: the user sets the start by hand then.
 */
export function readStart(
  { text }: StartInTextRequest,
  signal: AbortSignal,
): Promise<StartInTextResponse> {
  return postJson('/api/v1/places/start', { text }, StartInTextResponse, signal);
}

export function listPreferences(): Promise<PreferencesResponse> {
  return getJson('/api/v1/preferences', PreferencesResponse);
}

const preferencePath = (id: string) => `/api/v1/preferences/${encodeURIComponent(id)}`;

/** Only ever called by a tap of the user. */
export function savePreference(input: SavePreferenceRequest): Promise<Preference> {
  return postJson('/api/v1/preferences', input, Preference);
}

export function replacePreference(
  id: string,
  input: ReplacePreferenceRequest,
): Promise<Preference> {
  return request(preferencePath(id), Preference, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
}

export const deletePreference = (id: string) => remove(preferencePath(id));

export function listTrips(cursor?: string): Promise<TripsResponse> {
  const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
  return getJson(`/api/v1/trips${query}`, TripsResponse);
}

export function getTrip(id: string): Promise<TripDetail> {
  return getJson(`/api/v1/trips/${encodeURIComponent(id)}`, TripDetail);
}

const tripPath = (id: string, rest: string) => `/api/v1/trips/${encodeURIComponent(id)}/${rest}`;

/** `key` must be the same for every attempt of one action on one trip. */
export function startTrip(id: string, sample: GpsSample, key: string): Promise<TripTransition> {
  const headers = { 'Idempotency-Key': key };
  return postJson(tripPath(id, 'start'), sample, TripTransition, undefined, headers);
}

export function endTrip(
  id: string,
  how: 'complete' | 'cancel',
  key: string,
): Promise<TripTransition> {
  const headers = { 'Idempotency-Key': key };
  return postJson(tripPath(id, how), {}, TripTransition, undefined, headers);
}

export function getNavigation(id: string): Promise<NavigationView> {
  return getJson(tripPath(id, 'navigation'), NavigationView);
}

export function sendLocation(id: string, sample: LocationRequest): Promise<NavigationView> {
  return postJson(tripPath(id, 'location'), sample, NavigationView);
}

/** Asks for one more stop. Nothing changes until `confirmTripChange`. */
export function proposeTripChange(
  id: string,
  request: TripChangeRequest,
  signal: AbortSignal,
): Promise<TripChangeResponse> {
  return postJson(tripPath(id, 'changes'), request, TripChangeResponse, signal);
}

/** `key` must be the same for every attempt to confirm one proposal. */
export function confirmTripChange(
  id: string,
  { proposalId, planDigest }: ProposalRef,
  key: string,
): Promise<TripChangeConfirmation> {
  const path = tripPath(id, `changes/${proposalId}/confirm`);
  const headers = { 'Idempotency-Key': key };
  return postJson(path, { planDigest }, TripChangeConfirmation, undefined, headers);
}

/** Takes the way round a closed road that is offered. The route changes only with this. */
export function confirmDetour(
  id: string,
  { proposalId, planDigest }: ProposalRef,
  key: string,
): Promise<DetourConfirmation> {
  const path = tripPath(id, `changes/${proposalId}/confirm`);
  const headers = { 'Idempotency-Key': key };
  return postJson(path, { planDigest }, DetourConfirmation, undefined, headers);
}

/** Looks for a way round once more. Answers when the search is over. */
export function searchDetour(id: string): Promise<NavigationView> {
  return postJson(tripPath(id, 'closure/search'), {}, NavigationView);
}

export function rejectProposal(proposalId: string): Promise<RejectProposalResponse> {
  return postJson(`/api/v1/proposals/${proposalId}/reject`, {}, RejectProposalResponse);
}

/** The user says that they are at this stop, the one they were asked about. */
export function markArrived(
  id: string,
  { id: stopId, seq }: Pick<NavigationStop, 'id' | 'seq'>,
): Promise<NavigationView> {
  const body: ArrivalRequest = { stopId };
  return postJson(tripPath(id, `stops/${seq}/arrive`), body, NavigationView);
}

/** Continue to the next stop. */
export function completeStop(id: string, seq: number): Promise<NavigationView> {
  return postJson(tripPath(id, `stops/${seq}/complete`), {}, NavigationView);
}

/** The server checks the content type of every mutation, with or without a body. */
async function remove(path: string): Promise<void> {
  const headers = { 'Content-Type': 'application/json' };
  await request(path, z.null(), { method: 'DELETE', headers });
}

export const deleteTrip = (id: string) => remove(`/api/v1/trips/${encodeURIComponent(id)}`);
export const deleteAllTrips = () => remove('/api/v1/trips');
export async function deleteMe(): Promise<void> {
  await remove('/api/v1/me');
  resetSession();
}

export function toApiError(err: unknown): ApiError {
  return err instanceof ApiError ? err : new ApiError('unreachable', 'Something went wrong.');
}
