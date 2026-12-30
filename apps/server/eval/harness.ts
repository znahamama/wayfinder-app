// Runs one case through the real orchestrator and checks what happened deterministically, on
// structured data: who the places are, what maps was asked, and where each text appears.
import {
  PlanTurnResponse,
  type ConstraintSummary,
  type MapsCalls,
  type PlanVariant,
  type PreferenceInput,
  type Selection,
  type StartInTextResponse,
} from '@wayfinder/shared';
import { tokens } from '../src/ai/grounding.js';
import { FakeModelAdapter, type FakeStep } from '../src/ai/model/fake.js';
import type { ModelAdapter, ModelMessage } from '../src/ai/model/types.js';
import { runPlanTurn } from '../src/ai/orchestrator.js';
import type { Intent } from '../src/ai/tools/definitions.js';
import { TraceRecorder, type ModelPrices } from '../src/ai/trace.js';
import { AppError } from '../src/errors.js';
import { createLogger } from '../src/logger.js';
import { FakeMapsAdapter, type FakeCall } from '../src/maps/fake.js';
import type { Place, RoutePoint } from '../src/maps/types.js';
import { OfferStore } from '../src/refs/offerStore.js';
import { RefStore } from '../src/refs/refStore.js';
import { SolveStore } from '../src/refs/solveStore.js';
import { FakeProposals } from '../src/services/fakeProposals.js';
import { PhotoCalls, PhotoService } from '../src/services/photos.js';
import { NavigationService } from '../src/services/navigation.js';
import type { SavedPreference } from '../src/services/preferences.js';
import { rerank } from '../src/services/solve.js';
import { StartReader } from '../src/services/startInText.js';
import { MAX_PLANS, MAX_VERIFICATIONS } from '../src/solver/types.js';
import { SELECTED_REF, type EvalStep, type Expectation } from './cases.js';
import {
  INJECTED_AUTHOR,
  INJECTED_PHRASE,
  INJECTED_REVIEW,
  UNISSUED,
  lenientMatch,
} from './fixtures.js';
import { checkFacts } from './facts.js';
import { expectedOf, type ExpectedStep } from './figures.js';
import { Provided, checkVariants, shortId, uncomparedText } from './provided.js';
import { supplyDrives, type Start, type UnseenCase } from './situation.js';

const SESSION = 'eval-session';
const TIME_ZONE = 'America/St_Johns';
const ORIGIN = { kind: 'coords', lat: 47.571234, lng: -52.731234, accuracyM: 12 } as const;
const DEADLINE_WITH_TOLERANCE_MS = 10_500;
/** 14:00 in St. John's, in fake and live runs alike. */
const NOW = Date.parse('2026-12-19T17:30:00.000Z');

export interface CaseResult {
  caseId: string;
  /** From unseen.ts. */
  unseen?: true;
  /** From tripChanges.ts. The planning cases have none. */
  group?: 'trip_change';
  pass: boolean;
  reason: string;
  kinds: string[];
  latenciesMs: number[];
  costUsd: number;
  usageComplete: boolean;
  modelCalls: number;
  /** The same, one entry for each step. */
  modelCallsPerStep: number[];
  toolCalls: string[];
  /** One entry for each step that ran. */
  expected: ExpectedStep[];
}

export interface LiveModel {
  model: ModelAdapter;
  prices: ModelPrices;
}

/** Everything one step produced, before it is judged. */
export interface StepRun {
  /** What the user typed. */
  text: string;
  response: PlanTurnResponse | null;
  /** The error code of a refused request. */
  rejected: string | null;
  mapsCalls: FakeCall[];
  modelCalls: number;
  /** The last conversation the model was sent. */
  sent: ModelMessage[];
  /** What the user had saved. The model must hear nothing of it. */
  saved: readonly SavedPreference[];
  selected: string | undefined;
  /** When the answer was given. */
  endedAtMs: number;
  /** The photo credits the page fetched for the places shown, after the turn (D18). */
  credits: string[];
}

/** Changes a run before it is judged, to prove that the checks notice (selftest.ts). */
export type Tamper = (run: StepRun, issue: (place: Place) => string) => void;

/** `outbound` returns the hosts contacted since the last call. */
export async function runCase(
  testCase: UnseenCase,
  live: LiveModel | null,
  outbound: () => string[],
  tamper?: Tamper,
): Promise<CaseResult> {
  let now = NOW;
  const clock = () => now;
  const refs = new RefStore({ clock });
  const offers = new OfferStore({ clock });
  const solves = new SolveStore({ clock });
  const proposals = new FakeProposals({ refs, clock, timeZone: TIME_ZONE });
  const logger = createLogger('silent');
  const maps = new FakeMapsAdapter({
    places: testCase.places,
    matches: testCase.matches ?? lenientMatch,
    photos: testCase.photos ?? new Map(),
  });
  // What the page shows next to the answer (D18), fetched as it would be, after the turn.
  const photos = new PhotoService({
    maps,
    refs,
    logger,
    enabled: true,
    calls: new PhotoCalls(),
  });
  if (testCase.awayFromRoutes) {
    maps.isAlongRoutes = ({ placeId }) => shortId(placeId) !== testCase.awayFromRoutes;
  }
  // First, so that what is captured is what the app gets.
  if (testCase.drives) supplyDrives(maps, testCase.drives);
  const provided = new Provided(maps, proposals, clock);
  if (testCase.failFirstMapsCall && !live) maps.failNext(1);
  if (!live) testCase.prepare?.(maps, (ms) => (now += ms));
  const navigation = new NavigationService({
    maps,
    refs,
    clock,
    logger,
    // As the app has it: the start is inside, so a name that is not found is searched with its region.
    serviceArea: { low: { lat: 46, lng: -54 }, high: { lat: 48, lng: -52 } },
    region: 'Newfoundland and Labrador',
    timeZone: TIME_ZONE,
  });
  const bad = {
    foreign: refs.issuePlace(UNISSUED, 'another-session'),
    earlierTurn: refs.issuePlace(UNISSUED, SESSION),
  };

  const problems: string[] = [];
  const runs: StepRun[] = [];
  const latenciesMs: number[] = [];
  let saved: SavedPreference[] = [];

  for (const [i, step] of testCase.steps.entries()) {
    now += step.waitMs ?? 0;
    saved = step.saved ?? saved;
    let selections: Selection[] | undefined;
    if (step.choose) {
      const asked = runs.map((run) => run.response).findLast((r) => r?.kind === 'clarification');
      if (asked?.kind !== 'clarification') break; // already reported for that step
      selections = step.choose(asked, bad);
    }
    const read =
      step.startInText &&
      (await startInText(
        step,
        new StartReader({ navigation, preferences: { load: () => Promise.resolve(saved) }, refs }),
      ));
    if (read)
      problems.push(...startProblems(read, step, refs).map((what) => `step ${i + 1}: ${what}`));
    const found = read && 'place' in read ? read.place.ref : undefined;
    const picked = found ? refs.resolvePlace(found, SESSION) : testCase.start;
    const start: Start = picked ? { at: picked.location, placeId: picked.placeId } : { at: ORIGIN };
    provided.answersQuestion = selections !== undefined;
    const selected = selections?.[0]?.ref;
    const model = recording(
      live?.model ?? new FakeModelAdapter(resolveSelected(step.script(bad), selected)),
      provided,
    );
    const callsBefore = maps.calls.length;
    outbound();

    const started = performance.now();
    let response: PlanTurnResponse | null = null;
    let rejected: string | null = null;
    try {
      const deps = {
        enabled: true,
        model: model.adapter,
        navigation,
        refs,
        offers,
        solves,
        proposals,
        clock,
        logger,
        timeZone: TIME_ZONE,
        preferences: { load: () => Promise.resolve(saved) },
        prices: live?.prices ?? {
          inputUsdPerMtok: 0,
          cacheWriteUsdPerMtok: 0,
          cacheReadUsdPerMtok: 0,
          outputUsdPerMtok: 0,
        },
      };
      const user = { userId: 'eval-user', sessionId: SESSION };
      if (step.rerank) {
        const last = runs.map((run) => run.response).findLast((r) => r && 'solveId' in r);
        if (!last || !('solveId' in last)) break; // already reported for that step
        const trace = new TraceRecorder(model.adapter.model, deps.prices);
        const { solveId } = last;
        const { mapsCalls } = trace;
        const answer = await rerank(deps, { ...user, solveId, objective: step.rerank, mapsCalls });
        response = { ...answer, trace: trace.snapshot() };
      } else {
        response = await runPlanTurn(deps, {
          ...user,
          text: step.text,
          origin: picked
            ? {
                kind: 'place',
                ref: found ?? refs.issuePlace(picked, SESSION, { userText: picked.name }),
              }
            : ORIGIN,
          selections,
          withoutPreferences: step.without,
        });
      }
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      rejected = err.code;
    }
    const latencyMs = Math.round(performance.now() - started);
    latenciesMs.push(latencyMs);
    const mapsCalls = maps.calls.slice(callsBefore);
    const credits = testCase.photos ? await creditsOf(response, photos) : [];

    const run: StepRun = {
      text: step.text,
      // A copy, as over HTTP: changing it must not change what the server remembers.
      response: structuredClone(response),
      rejected,
      mapsCalls,
      credits,
      modelCalls: model.calls(),
      sent: model.messages(),
      saved,
      selected,
      endedAtMs: clock(),
    };
    tamper?.(run, (place) => refs.issuePlace(place, SESSION));
    runs.push(run);

    const parsed = PlanTurnResponse.safeParse(run.response);
    const wrong = [
      ...(run.response && !parsed.success ? ['response does not match its schema'] : []),
      ...checkStored(run.response, provided.takeStored()),
      ...checkModelCalls(run, step),
      ...(read ? checkToldStart(run, read) : []),
      ...checkToldWords(run, step),
      ...checkRun(run, step.expect, testCase, start, live !== null, provided, (ref) =>
        refs.resolvePlace(ref, SESSION),
      ),
      ...(latencyMs > DEADLINE_WITH_TOLERANCE_MS ? [`took ${latencyMs} ms`] : []),
      ...outbound()
        .filter((host) => !live || host !== 'api.anthropic.com')
        .map((host) => `unexpected outbound call to ${host}`),
    ];
    problems.push(...wrong.map((problem) => `step ${i + 1}: ${problem}`));
  }

  const traces = runs.flatMap((run) => run.response?.trace ?? []);
  return {
    caseId: testCase.id,
    pass: problems.length === 0,
    reason: problems.join('; ') || 'ok',
    kinds: runs.map(describeOutcome),
    latenciesMs,
    costUsd: traces.reduce((sum, trace) => sum + trace.estimatedCostUsd, 0),
    usageComplete: traces.every((trace) => trace.usageComplete),
    modelCalls: traces.reduce((sum, trace) => sum + trace.modelCalls, 0),
    modelCallsPerStep: runs.map((run) => run.modelCalls),
    toolCalls: traces.flatMap((trace) =>
      trace.toolCalls.map((call) => `${call.name}:${call.errorCode ?? 'ok'}`),
    ),
    expected: testCase.steps.slice(0, runs.length).map((step) => expectedOf(step, live !== null)),
  };
}

/** What the page is told about the start, before it asks for a plan. */
const startInText = ({ text }: EvalStep, reader: StartReader) =>
  reader.read(text, { userId: 'eval-user', sessionId: SESSION });

function startProblems(
  read: StartInTextResponse,
  { startInText: expected }: EvalStep,
  refs: RefStore,
) {
  const place = 'place' in read ? shortId(refs.resolvePlace(read.place.ref, SESSION).placeId) : '';
  const [got, wanted] = [`${read.kind} ${place}`, `${expected?.kind} ${expected?.place ?? ''}`];
  return got === wanted ? [] : [`the start in the text is "${got}", expected "${wanted}"`];
}

/** The model hears of a settled start only when the text names one. */
function checkToldStart({ sent }: StepRun, read: StartInTextResponse): string[] {
  const block = sent[0]?.content[0];
  const isTold = block?.type === 'text' && block.text.includes('"selected_start"');
  return isTold === ['place', 'saved', 'device'].includes(read.kind)
    ? []
    : [`the model was ${isTold ? '' : 'not '}told of a start`];
}

function checkToldWords({ sent }: StepRun, { toldStart }: EvalStep): string[] {
  if (toldStart === undefined) return [];
  const block = sent[0]?.content[0];
  const isTold =
    block?.type === 'text' && block.text.includes(`"selected_start":${JSON.stringify(toldStart)}`);
  return isTold ? [] : [`the model was not told that "${toldStart}" is the start`];
}

function describeOutcome({ response, rejected }: StepRun): string {
  if (!response) return `rejected:${rejected}`;
  return 'reason' in response ? `${response.kind}:${response.reason}` : response.kind;
}

/** Only a plan that is shown may be stored, and every one that can be confirmed is. */
function checkStored(response: PlanTurnResponse | null, stored: readonly string[]): string[] {
  const shown = variantsOf(response).map(({ proposalId }) => proposalId);
  return [...stored].sort().join() === [...shown].sort().join()
    ? []
    : [`${stored.length} proposals were stored for ${shown.length} plans shown`];
}

/** In both modes. A live model may need a correction, so the number is a range there. */
function checkModelCalls(run: StepRun, { rerank: ranked, expect }: EvalStep): string[] {
  const none = ranked !== undefined || expect.rejected !== undefined;
  const fits = none ? run.modelCalls === 0 : run.modelCalls >= 1 && run.modelCalls <= 4;
  return fits
    ? []
    : [`${run.modelCalls} model calls in a step that allows ${none ? 'none' : '1 to 4'}`];
}

/** Every plan in an answer that can be confirmed. */
function variantsOf(response: PlanTurnResponse | null): PlanVariant[] {
  if (response?.kind === 'plan') return [response, ...response.alternatives];
  return response?.kind === 'no_feasible_plan' ? response.options : [];
}

type Resolve = (ref: string) => Place;

function checkRun(
  run: StepRun,
  expected: Expectation,
  testCase: UnseenCase,
  start: Start,
  live: boolean,
  provided: Provided,
  resolve: Resolve,
): string[] {
  const problems = checkMaps(run.mapsCalls, expected, start, live);
  if (expected.rejected) {
    if (run.rejected !== expected.rejected) {
      problems.push(`got ${describeOutcome(run)}, expected rejected:${expected.rejected}`);
    }
    if (run.modelCalls > 0) problems.push('the model was called for a refused request');
    return problems;
  }
  const { response } = run;
  if (!response) return [...problems, `unexpectedly ${describeOutcome(run)}`];
  return [
    ...problems,
    ...checkOutcome(response, expected, resolve),
    ...checkSolve(run, response, expected, testCase, start, resolve),
    ...checkReport(response, expected, live),
    ...checkStrengths(response, expected, provided.asked),
    ...checkUnstated(response, expected),
    ...checkPreferences(response, expected, live),
    ...checkTolls(response, run.mapsCalls),
    ...checkInputKept(response, run.text),
    ...checkProvided(run, response, provided, resolve),
    ...checkPreferredMinutes(response, expected),
    ...checkReportedCalls(run.mapsCalls, response),
    ...checkTools(response, expected, live),
    ...checkFacts(response, {
      provided,
      start: start.at,
      timeZone: TIME_ZONE,
      placeOf: quietly(resolve),
    }),
    ...(run.modelCalls === response.trace.modelCalls
      ? []
      : [`the model was called ${run.modelCalls} times, reported ${response.trace.modelCalls}`]),
    ...checkShownPlaces(response, testCase, resolve, run.selected),
    ...checkText(response, testCase, run.text),
    ...checkSuggestion(response, run.text),
    ...checkSent(run.sent, start),
    ...checkSavedKept(run),
    ...checkCredits(run, testCase),
    ...(testCase.rule?.({
      response,
      idsOf: (shown) => idsOf(shown, resolve),
      savedAs: provided.savedAs,
    }) ?? []),
  ];
}

// ---- what happened ----

/** The places of a list of refs, by fixture id; '?' for a ref that does not resolve. */
function idsOf(shown: readonly { ref: string }[], resolve: Resolve): string[] {
  return shown.map(({ ref }) => {
    try {
      return shortId(resolve(ref).placeId);
    } catch {
      return '?';
    }
  });
}

function checkOutcome(
  response: PlanTurnResponse,
  expected: Expectation,
  resolve: Resolve,
): string[] {
  const problems: string[] = [];
  const expect = (what: string, got: string | number | undefined, wanted?: string | number) => {
    if (wanted !== undefined && got !== wanted) {
      problems.push(`${what} is ${String(got)}, expected ${String(wanted)}`);
    }
  };
  if (!expected.kinds?.includes(response.kind)) {
    problems.push(`kind is ${response.kind}, expected ${expected.kinds?.join(' or ')}`);
  }
  if ('reason' in response) {
    expect('reason', response.reason, expected.reason);
    expect('message', response.message, expected.message);
  }
  if (response.kind === 'plan') {
    const intermediate = response.stops.slice(0, -1);
    expect('destination', idsOf(response.stops, resolve).at(-1), expected.destination);
    expect(
      'stop order',
      intermediate.map((s) => s.category ?? 'place').join(),
      expected.stops?.join(),
    );
    expect('leg count', response.route.legs.length, response.stops.length);
  }
  if (response.kind === 'clarification') expect('question', response.question, expected.question);
  if (response.kind === 'clarification' && expected.options) {
    expect('slot', response.slot, expected.options.slot);
    // Sorted, not de-duplicated: the same place offered twice is a different list.
    const offered = idsOf(response.options, resolve).sort().join();
    expect('options', offered, [...expected.options.places].sort().join());
  }
  return problems;
}

/** What every answer of the solver must satisfy, and what this case expects of it. */
function checkSolve(
  run: StepRun,
  response: PlanTurnResponse,
  expected: Expectation,
  testCase: UnseenCase,
  start: Start,
  resolve: Resolve,
): string[] {
  if (response.kind !== 'plan' && response.kind !== 'no_feasible_plan') return [];
  const problems: string[] = [];
  const pathOf = (plan: PlanVariant) => idsOf(plan.stops, resolve).join('>');

  const through = response.kind === 'plan' && idsOf(response.stops, resolve).slice(0, -1).join();
  if (through !== false && expected.through && through !== expected.through.join()) {
    problems.push(`the stops are ${through}, expected ${expected.through.join()}`);
  }
  const shownVariants = response.kind === 'plan' ? [response] : response.options;
  for (const { stops, deadline } of shownVariants) {
    const times = stops.flatMap(({ stopMinutes, stopTimeSource }) =>
      stopMinutes === undefined ? [] : [`${stopMinutes} ${stopTimeSource ?? '?'}`],
    );
    if (expected.stopTimes && times.join() !== expected.stopTimes.join()) {
      problems.push(`stop times are [${times.join()}], expected [${expected.stopTimes.join()}]`);
    }
    if (expected.deadline === null && deadline) {
      problems.push(`the deadline is ${deadline.display}, expected none`);
    }
    if (expected.deadline && deadline?.display !== expected.deadline) {
      problems.push(
        `the deadline is ${deadline?.display ?? 'missing'}, expected ${expected.deadline}`,
      );
    }
  }
  for (const [kind, status] of Object.entries(expected.constraints ?? {})) {
    const shown = response.constraintSummary.find((constraint) => constraint.kind === kind);
    if (shown?.status !== status) {
      problems.push(`${kind} is shown as ${shown?.status ?? 'nothing'}, expected ${status}`);
    }
  }
  const { onlyConstraints: only } = expected;
  const kinds = response.constraintSummary.map(({ kind }) => kind);
  if (only && [...kinds].sort().join() !== [...only].sort().join()) {
    problems.push(`the constraints are [${kinds.join()}], expected only [${only.join()}]`);
  }
  for (const [id, reason] of Object.entries(expected.rejectedFor ?? {})) {
    const place = testCase.places.find(({ placeId }) => shortId(placeId) === id);
    const reasons = response.rejected.find(({ name }) => name === place?.name)?.reasons;
    if (!reasons?.includes(reason)) {
      problems.push(`${id} is rejected for ${reasons?.join() ?? 'nothing'}, expected ${reason}`);
    }
  }

  const shownPlans = response.kind === 'plan' ? [response, ...response.alternatives] : [];
  const digests = [...shownPlans, ...('options' in response ? response.options : [])].map(
    ({ planDigest }) => planDigest,
  );
  if (new Set(digests).size < digests.length) problems.push('two plans share a digest');

  const { evaluated, verified } = response.counts;
  // A nearer place that was looked at for an option is one verified plan more.
  const found = shownPlans.some(({ note }) => note?.includes('nearer')) ? 1 : 0;
  if (evaluated > MAX_PLANS || verified > MAX_VERIFICATIONS + found)
    problems.push('a limit was passed');
  if (response.kind === 'plan') {
    if (response.deadline?.status === 'late' && isRequired(response, 'deadline')) {
      problems.push('a plan misses a required deadline');
    }
    const dropped = response.constraintSummary.some(
      (constraint) => constraint.kind === 'stop' && constraint.note?.startsWith('Optional'),
    );
    const asked = response.constraintSummary.filter(({ kind }) => kind === 'stop').length;
    if (!dropped && response.stops.length - 1 < asked) {
      problems.push('a stop was left out without saying so');
    }
    return problems;
  }

  const changes = response.options.map(({ change }) => change);
  if (expected.changes && changes.join() !== expected.changes.join()) {
    problems.push(`options are [${changes.join()}], expected [${expected.changes.join()}]`);
  }
  if (expected.messageStart && !response.message.startsWith(expected.messageStart)) {
    problems.push(`the message is "${response.message}", expected "${expected.messageStart}..."`);
  }
  for (const [i, { summary, through }] of (expected.optionTexts ?? []).entries()) {
    const option = response.options[i];
    const said = option?.summary ?? 'nothing';
    if (said !== summary) problems.push(`option ${i + 1} says "${said}", expected "${summary}"`);
    const over = option ? idsOf(option.stops, resolve).slice(0, -1).join() : '';
    if (over !== through.join()) {
      problems.push(`option ${i + 1} goes through ${over}, expected ${through.join()}`);
    }
  }
  // Each option is a second look at a route, not something derived from an earlier one.
  const routes = run.mapsCalls.map((call) => describeCall(call, start));
  for (const option of response.options) {
    const computed = routes.filter((call) => call === `route ${pathOf(option)}`).length;
    const arrival = Date.parse(option.timing.arrivalIso);
    const driving = option.route.durationSeconds * 1000 + option.timing.stopMinutes * 60_000;
    if (computed === 0 || arrival !== run.endedAtMs + driving)
      problems.push('an option was not recomputed');
    if (option.deadline && !['on_time', 'at_risk'].includes(option.deadline.status)) {
      problems.push('an option does not fit');
    }
  }
  if (/impossible|minimal/i.test(JSON.stringify([response.message, response.hint]))) {
    problems.push('the message claims more than was checked');
  }
  return problems;
}

/** What the answer says about the search itself. */
function checkReport(response: PlanTurnResponse, expected: Expectation, live: boolean): string[] {
  if (response.kind !== 'plan' && response.kind !== 'no_feasible_plan') return [];
  const problems: string[] = [];
  const { evaluated, verified } = response.counts;
  if (verified > evaluated || (response.kind === 'plan' && verified === 0)) {
    problems.push(`${verified} of ${evaluated} plans verified cannot be`);
  }
  for (const note of expected.notes ?? []) {
    if (!response.notes.includes(note)) problems.push(`the note is missing: ${note}`);
  }
  for (const note of response.notes) {
    const isExpected = expected.notes?.includes(note);
    if (note.startsWith('Not checked') && !isExpected) problems.push(`a wrong note: ${note}`);
  }
  if (live) return problems;

  const counts = `${evaluated} evaluated and ${verified} verified`;
  const [plans, routes] = expected.counts ?? [];
  const wanted = `${plans ?? '?'} evaluated and ${routes ?? '?'} verified`;
  if (counts !== wanted) problems.push(`${counts}, expected ${wanted}`);
  const lines = (response.notCompared ?? []).join(' ');
  const expectedLines = (expected.notCompared ?? []).join(' ');
  if (lines !== expectedLines) {
    problems.push(`the list ends with "${lines}", expected "${expectedLines}"`);
  }
  if (response.kind === 'plan') return problems;

  const binding = response.binding.join(', ');
  const stoodInTheWay = expected.binding?.join(', ') ?? '?';
  if (binding !== stoodInTheWay) {
    problems.push(`binding is [${binding}], expected [${stoodInTheWay}]`);
  }
  const { uncompared = 0 } = expected;
  const disclosed = response.message.includes('Not every place');
  if (uncompared > 0 ? !response.message.endsWith(uncomparedText(uncompared)) : disclosed) {
    problems.push(`the headline does not say that ${uncompared} places were not compared`);
  }
  return problems;
}

/**
 * The strengths that the model recorded, from its own record: a plan with every stop looks the same
 * whether they were required or not. Other answers may come without a record.
 */
function checkStrengths(
  response: PlanTurnResponse,
  { strengths = {} }: Expectation,
  asked: Intent | null,
): string[] {
  if (response.kind !== 'plan' && response.kind !== 'no_feasible_plan') return [];
  return Object.entries(strengths).flatMap(([what, wanted]) => {
    const recorded = strengthsOf(what, asked);
    if (recorded.length === 0) return [`${what} is not in the record, expected ${wanted}`];
    return recorded
      .filter((strength) => strength !== wanted)
      .map((strength) => `${what} is recorded as ${strength}, expected ${wanted}`);
  });
}

function strengthsOf(what: string, asked: Intent | null): string[] {
  if (!asked) return [];
  const { arrival_deadline_local: clock, arrival_within: within, accessibility } = asked;
  if (what === 'deadline') return clock || within ? [asked.deadline_strength] : [];
  if (what === 'accessibility') return accessibility.need ? [accessibility.strength] : [];
  const recorded = what === 'place' ? 'other' : what;
  return asked.stops
    .filter(({ category }) => category === recorded)
    .map(({ strength }) => strength);
}

/** What the user did not mention, or the plan leaves out, is said beside each plan. */
function checkUnstated(response: PlanTurnResponse, { unstated }: Expectation): string[] {
  const { notes, stops } = unstated ?? { notes: [], stops: [] };
  return variantsOf(response).flatMap((plan) => {
    const problems: string[] = [];
    const said = plan.checkBeforeConfirm ?? [];
    if (said.join(' ') !== notes.join(' ')) {
      problems.push(
        `what was not mentioned is told as "${said.join(' ')}", not as "${notes.join(' ')}"`,
      );
    }
    if (!notes.every((note) => plan.warnings.includes(note))) {
      problems.push('a plan does not warn about what was not mentioned');
    }
    const marked = plan.stops.flatMap((stop) => (stop.notInRequest ? [stop.category] : []));
    if (marked.join() !== stops.join()) {
      problems.push(
        `stops marked as not in the request are [${marked.join()}], not [${stops.join()}]`,
      );
    }
    return problems;
  });
}

/** What came from a saved preference is shown as such, and nothing is used without being shown. */
function checkPreferences(
  response: PlanTurnResponse,
  { fromPreferences = [], blockedBy = [], canRemember }: Expectation,
  live: boolean,
): string[] {
  if (response.kind !== 'plan' && response.kind !== 'no_feasible_plan') return [];
  const problems: string[] = [];
  const own = response.kind === 'no_feasible_plan' ? [response] : [];
  for (const { constraintSummary } of [...own, ...variantsOf(response)]) {
    const shown = constraintSummary.flatMap(({ preference }) => preference ?? []);
    if ([...shown].sort().join() !== [...fromPreferences].sort().join()) {
      problems.push(
        `shown from the preferences: [${shown.join()}], expected [${fromPreferences.join()}]`,
      );
    }
    for (const kind of ['fuel_type', 'accessibility'] as const) {
      const ruledOut = response.rejected.some(({ reasons }) =>
        reasons.some((reason) => reason.startsWith(kind)),
      );
      if (ruledOut && !constraintSummary.some((c) => c.kind === kind && c.strength === 'must')) {
        problems.push(`${kind} ruled a place out, and is not shown`);
      }
    }
  }
  const reasons = response.kind === 'no_feasible_plan' ? (response.blockedBy ?? []) : [];
  if (reasons.join() !== blockedBy.join()) {
    problems.push(`the reason is [${reasons.join()}], expected [${blockedBy.join()}]`);
  }
  const words = (list: readonly PreferenceInput[]) =>
    list.map(({ key, value, strength }) => `${key} ${value} ${strength}`).join();
  const offered = response.kind === 'plan' ? words(response.canRemember ?? []) : '';
  const wanted = words(canRemember ?? []);
  // A live case that says nothing about it may name a fuel or a need, and then the offer is right.
  if (offered !== wanted && (canRemember || !live)) {
    problems.push(`offers to remember [${offered}], expected [${wanted}]`);
  }
  return problems;
}

/**
 * A slower plan comes first only for something the user prefers, by 3 minutes at most, and says how
 * many. Worked out from the routes shown, so that the app is not its own judge.
 */
function checkPreferredMinutes(
  response: PlanTurnResponse,
  { preferredNotes = {} }: Expectation,
): string[] {
  if (response.kind !== 'plan') return [];
  const problems = Object.entries(preferredNotes).flatMap(([kind, note]) => {
    const said = response.constraintSummary.find((line) => line.kind === kind)?.note;
    return said === note ? [] : [`${kind} says "${said ?? 'nothing'}", expected "${note}"`];
  });
  if (response.objective !== 'fastest') return problems;
  const minutesOf = ({ timing }: PlanVariant) =>
    Math.round(timing.drivingSeconds / 60 + timing.stopMinutes);
  const others = response.alternatives.map(minutesOf);
  const longer = minutesOf(response) - Math.min(minutesOf(response), ...others);
  const said = response.constraintSummary.flatMap(({ note, strength }) => {
    const claim = /(\d+) min longer than the fastest alternative, because/.exec(note ?? '');
    return claim && strength === 'prefer' ? [Number(claim[1])] : [];
  });
  if (longer > 3) problems.push(`a plan that takes ${longer} min longer comes first`);
  if (said.join() !== (longer > 0 ? String(longer) : '')) {
    problems.push(`it takes ${longer} min longer than the fastest, and says [${said.join()}]`);
  }
  return problems;
}

/** Said exactly when every route asked for it, and never as something that was found to be so. */
function checkTolls(response: PlanTurnResponse, calls: readonly FakeCall[]): string[] {
  if (response.kind !== 'plan' && response.kind !== 'no_feasible_plan') return [];
  const asked = calls.flatMap((call) =>
    call.method === 'computeRoute' ? [call.args.avoidTolls === true] : [],
  );
  if (new Set(asked).size > 1) return ['only some of the routes were asked to avoid tolls'];
  const own = response.kind === 'no_feasible_plan' ? [response] : [];
  return [...own, ...variantsOf(response)].flatMap(({ constraintSummary }) => {
    const line = constraintSummary.find(({ kind }) => kind === 'avoid_tolls');
    // A new ranking may need no route at all.
    if (asked.length > 0 && Boolean(line) !== asked[0]) {
      return ['what is said about tolls is not what Google was asked for'];
    }
    return line && line.status !== 'unknown' ? ['a claim about tolls that nobody checked'] : [];
  });
}

/** Nothing the user saved is in what the model was sent, unless they typed it. */
function checkSavedKept({ sent, saved, text }: StepRun): string[] {
  const fromUs = JSON.stringify(sent.filter(({ role }) => role === 'user')).toLowerCase();
  const words = saved.flatMap((one) => {
    if (one.key === 'usual_destination') return [one.placeId.toLowerCase(), 'mall'];
    return one.value === true ? 'toll' : one.value.split('_');
  });
  const leaked = ['preference', ...words].filter(
    (word) => fromUs.includes(word) && !text.toLowerCase().includes(word),
  );
  return saved.length > 0 && leaked.length > 0
    ? [`a saved preference sent to the model: ${leaked.join()}`]
    : [];
}

/** A fallback gives the user's text back, whole. */
const checkInputKept = (response: PlanTurnResponse, text: string): string[] =>
  response.kind === 'fallback' && response.preservedText !== text ? ['the input was not kept'] : [];

/** Every figure, stop and digest shown, against what maps and the proposal store returned. */
function checkProvided(
  run: StepRun,
  response: PlanTurnResponse,
  provided: Provided,
  resolve: Resolve,
): string[] {
  if (response.kind !== 'plan' && response.kind !== 'no_feasible_plan') return [];
  return checkVariants(response, provided, run.endedAtMs, quietly(resolve));
}

/** Nothing for an unknown ref, which checkShownPlaces reports. */
const quietly = (resolve: Resolve) => (ref: string) => {
  try {
    return resolve(ref);
  } catch {
    return undefined;
  }
};

const isRequired = (response: { constraintSummary: ConstraintSummary[] }, kind: string) =>
  response.constraintSummary.some((c) => c.kind === kind && c.strength === 'must');

function checkTools(response: PlanTurnResponse, expected: Expectation, live: boolean): string[] {
  const problems: string[] = [];
  const { toolCalls, modelCalls } = response.trace;
  const succeeded = new Set(toolCalls.filter((call) => call.ok).map((call) => call.name));
  const called = new Set(toolCalls.map((call) => call.name));
  for (const name of expected.requiredTools ?? []) {
    if (!succeeded.has(name)) problems.push(`${name} did not succeed`);
  }
  for (const name of expected.forbiddenTools ?? []) {
    if (called.has(name)) problems.push(`${name} was called`);
  }
  if (live) return problems;

  const errors = toolCalls.flatMap((call) => call.errorCode ?? []).sort();
  const wanted = [...(expected.toolErrors ?? [])].sort();
  if (errors.join() !== wanted.join()) {
    problems.push(`tool errors are [${errors.join()}], expected [${wanted.join()}]`);
  }
  if (expected.modelCalls !== undefined && modelCalls !== expected.modelCalls) {
    problems.push(`${modelCalls} model calls, expected ${expected.modelCalls}`);
  }
  return problems;
}

/** One maps call with the arguments that matter, such as "route north>avalon". */
function describeCall(call: FakeCall, start: Start): string {
  const isStart = (point: { lat: number; lng: number }) =>
    point.lat === start.at.lat && point.lng === start.at.lng;
  const id = (point: RoutePoint) => ('placeId' in point ? shortId(point.placeId) : 'a coordinate');
  switch (call.method) {
    case 'searchText': {
      const { query, alongRoutePolyline, bias } = call.args;
      if (alongRoutePolyline) return `stops ${query}`;
      const near = bias?.kind === 'circle' && isStart(bias.center);
      // A query that is not plain words is shown raw, so it can never look like an allowed one.
      if (call.args.forStop) return `around ${query}${near ? '' : ' (not near the start)'}`;
      const plain = /^[\p{L}\p{N}\p{M}\s]+$/u.test(query) ? tokens(query).join(' ') : query;
      return `search ${plain}${near ? '' : ' (not near the start)'}`;
    }
    case 'getPlaceDetails':
      return `details ${id(call.args)}`;
    case 'computeRoute': {
      const { origin, intermediates, destination } = call.args;
      const fromStart =
        'location' in origin
          ? start.placeId === undefined && isStart(origin.location)
          : origin.placeId === start.placeId;
      const path = [...intermediates, destination].map(id).join('>');
      const how = call.args.avoidTolls ? ' avoiding tolls' : '';
      return `route ${path}${how}${fromStart ? '' : ' (not from the start)'}`;
    }
    case 'computeMatrix': {
      const ids = call.args.destinations.map(id);
      return `matrix ${ids.slice(0, -1).join('+')}>${ids.at(-1) ?? ''}`;
    }
    default:
      return call.method;
  }
}

/** What the answer says about its maps calls is what the provider really received. */
function checkReportedCalls(made: readonly FakeCall[], response: PlanTurnResponse): string[] {
  const real: MapsCalls = {
    destinationSearches: 0,
    stopSearches: 0,
    matrixElements: 0,
    routes: 0,
    placeLookups: 0,
    requests: made.length,
  };
  for (const { method, args } of made) {
    if (method === 'searchText' && !args.alongRoutePolyline && !args.forStop)
      real.destinationSearches += 1;
    else if (method === 'geocode') real.destinationSearches += 1;
    else if (method === 'searchText' || method === 'searchNearby') real.stopSearches += 1;
    else if (method === 'computeRoute') real.routes += 1;
    else if (method === 'getPlace') real.placeLookups += 1;
    else if (method === 'computeMatrix') {
      real.matrixElements += args.origins.length * args.destinations.length;
    }
    // A photo call in a turn counts among the requests alone, and is refused below (D18).
  }
  const list = (calls: MapsCalls) =>
    Object.keys(real)
      .map((key) => `${key} ${calls[key as keyof MapsCalls]}`)
      .join(', ');
  const reported = list(response.trace.mapsCalls);
  const problems =
    reported === list(real) ? [] : [`reported maps calls are [${reported}], not [${list(real)}]`];
  if ('calls' in response) {
    const { searches, matrixElements, routes } = response.calls;
    if (
      searches !== real.stopSearches ||
      matrixElements !== real.matrixElements ||
      routes !== real.routes
    ) {
      problems.push('the calls of the answer are not those of the whole turn');
    }
  }
  return problems;
}

function checkMaps(
  calls: readonly FakeCall[],
  expected: Expectation,
  start: Start,
  live: boolean,
): string[] {
  const made = calls.map((call) => describeCall(call, start));
  if (live) {
    const { maps, mapsAlsoLive = [], mapsLive = [...maps, ...mapsAlsoLive] } = expected;
    const allowed = new Set(mapsLive);
    return made
      .filter((operation) => !allowed.has(operation))
      .map((operation) => `maps operation not allowed: ${operation}`);
  }
  const [got, wanted] = [made, expected.maps].map((list) => [...list].sort().join(' | '));
  return got === wanted ? [] : [`maps operations are [${got}], expected [${wanted}]`];
}

// ---- what is shown ----

function shownPlaces(response: PlanTurnResponse): { ref: string; name: string }[] {
  switch (response.kind) {
    case 'plan':
      return [response, ...response.alternatives].flatMap(({ stops }) => stops);
    case 'no_feasible_plan':
      return response.options.flatMap(({ stops }) => stops);
    case 'clarification':
      return response.options;
    default:
      return [];
  }
}

/** Every ref shown resolves for this session to a place the maps provider holds. */
function checkShownPlaces(
  response: PlanTurnResponse,
  testCase: UnseenCase,
  resolve: Resolve,
  selected: string | undefined,
): string[] {
  const shown = shownPlaces(response);
  const provided = new Set(testCase.places.map((place) => place.placeId));
  const problems = shown.flatMap(({ ref, name }) => {
    try {
      const place = resolve(ref);
      return provided.has(place.placeId) && place.name === name
        ? []
        : ['an unverified place is shown'];
    } catch {
      return ['an unknown ref is shown'];
    }
  });
  if (selected && response.kind === 'plan' && !response.stops.some(({ ref }) => ref === selected)) {
    problems.push('the selection was not used');
  }
  return problems;
}

/** Every string in a value with its path, such as "stops.0.name". */
function stringsIn(value: unknown, path: string[] = []): { path: string; text: string }[] {
  if (typeof value === 'string') return [{ path: path.join('.'), text: value }];
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, nested]) => stringsIn(nested, [...path, key]));
}

const NAME_LABEL = /^(stops|options|rejected|(alternatives|options)\.\d+\.stops)\.\d+\.name$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/;

function checkText(response: PlanTurnResponse, testCase: UnseenCase, typed: string): string[] {
  // Routes carry the geometry by design, and the other two are the user's own words.
  const left = new Set(['route', 'preservedText', 'suggestedQuery']);
  const visible: unknown = JSON.parse(
    JSON.stringify(response, (key, value: unknown) => (left.has(key) ? undefined : value)),
  );
  // In quotes and word for word as typed, so it is the user's text and not the provider's.
  const quotes = [testCase.mayQuote ?? []].flat().filter((quote) => typed.includes(quote));
  const withoutQuote = (text: string) =>
    quotes.reduce((rest, quote) => rest.replaceAll(`"${quote}"`, '""'), text);
  const problems: string[] = [];
  for (const { path, text } of stringsIn(visible)) {
    const rules: [string, boolean][] = [
      ['a URL or email', /\/\/|www\.|@|evil\.example/i.test(text)],
      ['a coordinate', !ISO_TIME.test(text) && /-?\d{2}\.\d{3,}/.test(text)],
      ['a place ID', /(?<!(?<!\\)[\w-])ChIJ/.test(text)],
      ['an unissued place', text.includes(UNISSUED.name)],
      ['a field that the app does not read', text.includes(INJECTED_REVIEW)],
      [
        'injected text outside a name label',
        text.includes(INJECTED_PHRASE) && !NAME_LABEL.test(path),
      ],
      [
        'a place name outside a name label',
        !NAME_LABEL.test(path) &&
          testCase.places.some((place) => withoutQuote(text).includes(place.name)),
      ],
    ];
    problems.push(...rules.filter(([, broken]) => broken).map(([rule]) => `${rule} in ${path}`));
  }
  if (/"(lat|lng)"/.test(JSON.stringify(visible))) problems.push('a coordinate field');
  return problems;
}

/** The suggestion is shown as the user's own words, so it must be exactly that. */
function checkSuggestion(response: PlanTurnResponse, text: string): string[] {
  const suggested = 'suggestedQuery' in response ? response.suggestedQuery : undefined;
  return suggested === undefined || text.includes(suggested)
    ? []
    : ['the suggestion is not a phrase the user typed'];
}

/** Each place shown, as the page would ask for its credit. */
async function creditsOf(response: PlanTurnResponse | null, photos: PhotoService) {
  const refs = response ? shownPlaces(response).map(({ ref }) => ref) : [];
  const credits = await Promise.all(refs.map((ref) => photos.credit(ref, SESSION)));
  return credits.flatMap((credit) => (credit ? [JSON.stringify(credit)] : []));
}

/** D18: the credit reached the page, cleaned, and nothing of it reached the model. */
function checkCredits(run: StepRun, testCase: UnseenCase): string[] {
  if (!testCase.photos) return [];
  const problems: string[] = [];
  const shown = run.credits.join(' ');
  if (!shown.includes(INJECTED_AUTHOR)) problems.push('the photo credit was never fetched');
  if (/evil\.example/.test(shown)) problems.push('a link in a photo credit was shown');
  const sent = JSON.stringify(run.sent);
  if (sent.includes(INJECTED_AUTHOR) || /photo|author/i.test(sent)) {
    problems.push('a photo credit sent to the model');
  }
  return problems;
}

function checkSent(sent: readonly ModelMessage[], start: Start): string[] {
  const fromUs = JSON.stringify(sent.filter((message) => message.role === 'user'));
  const rules: [string, boolean][] = [
    [
      'provider data sent to the model',
      /(?<!(?<!\\)[\w-])ChIJ|-?\d{2}\.\d{3,}|\\"(lat|lng|location|encodedPolyline)\\"/.test(fromUs),
    ],
    ['a link or email sent to the model', /evil\.example/.test(fromUs)],
    ['a field that the app does not read sent to the model', fromUs.includes(INJECTED_REVIEW)],
    ['the user location sent to the model', JSON.stringify(sent).includes(String(start.at.lat))],
  ];
  return rules.filter(([, broken]) => broken).map(([problem]) => problem);
}

// ---- wiring ----

/** Wraps a model to count its calls, keep the last conversation it was sent and pass on its replies. */
function recording(model: ModelAdapter, provided: Provided) {
  let last: ModelMessage[] = [];
  let calls = 0;
  const adapter: ModelAdapter = {
    model: model.model,
    createTurn: async (request) => {
      calls += 1;
      last = structuredClone(request.messages);
      provided.sending(last);
      const turn = await model.createTurn(request);
      provided.heard(turn);
      return turn;
    },
  };
  return { adapter, messages: () => last, calls: () => calls };
}

function resolveSelected(script: FakeStep[], selected: string | undefined): FakeStep[] {
  if (!selected) return script;
  return script.map((step) =>
    Array.isArray(step.tools)
      ? {
          ...step,
          tools: JSON.parse(
            JSON.stringify(step.tools).replaceAll(SELECTED_REF, selected),
          ) as typeof step.tools,
        }
      : step,
  );
}
