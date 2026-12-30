// One AI turn: the model proposes through tools; this loop validates, executes and limits.
// A single deadline covers model calls, retries and tools. Whatever goes wrong, the user's text
// is kept and the answer is a typed response, so the AI-free path can take over.
import {
  localTime,
  type FallbackReason,
  type PlanTurnRequest,
  type PlanTurnResponse,
} from '@wayfinder/shared';
import type { OfferStore } from '../refs/offerStore.js';
import { sorted, type PreferenceReader } from '../services/preferences.js';
import type { Budget, SolveDeps } from '../services/solve.js';
import { isNamedBy, namedStart, originalPhrase, redactUserText, startPhrase } from './grounding.js';
import { MAX_MODEL_CALLS, MAX_TOOL_CALLS, TURN_DEADLINE_MS } from './limits.js';
import {
  ModelError,
  type ModelAdapter,
  type ModelMessage,
  type ModelTurn,
  type ToolResultBlock,
  type ToolUseBlock,
} from './model/types.js';
import { PlanSteps, type OnStep } from './planSteps.js';
import { PLANNER_PROMPT } from './prompts/planner.js';
import { cannotPlanMessage, fallbackMessage } from './templates.js';
import { TERMINAL_TOOLS, TOOL_SPECS, isToolName } from './tools/definitions.js';
import {
  executeTool,
  forModel,
  prepareAhead,
  type ToolContext,
  type ToolResult,
  type TurnOutcome,
} from './tools/execute.js';
import { failure, validateToolCall } from './tools/validate.js';
import { TraceRecorder, type ModelPrices } from './trace.js';
import { TurnState, operationKey } from './turnState.js';

/** A failed model call is repeated only when this much of the budget is left. */
const MIN_RETRY_BUDGET_MS = 3_000;
/**
 * What the model may be told of a place it left out: it needs a new record and the solver after that.
 * In the live evaluation three replies took 6 s in the middle and 8 s at the 95th percentile.
 */
const REPLIES_AFTER_REMINDER = 2;
const MIN_REMINDER_BUDGET_MS = 6_000;
/** ProviderUnavailable in its three forms: 5xx or network, timeout, and Google's own rate limit. */
const UNAVAILABLE: ReadonlySet<string> = new Set([
  'provider_unavailable',
  'provider_timeout',
  'provider_rate_limited',
]);
const NEEDS_TOOL =
  'Your reply had no tool call. Continue by calling a tool, and finish with solve_constraints, ask_user or cannot_plan.';

export interface PlannerDeps extends SolveDeps {
  enabled: boolean;
  model: ModelAdapter;
  offers: OfferStore;
  prices: ModelPrices;
  preferences: PreferenceReader;
  /** Shortened in tests only. */
  deadlineMs?: number;
}

export interface PlanTurnInput extends PlanTurnRequest {
  userId: string;
  sessionId: string;
  /** Aborted when the client goes away. */
  signal?: AbortSignal;
  /** Hears each step the moment it is true, and nothing once the turn is over. Never waited for. */
  onStep?: OnStep;
}

/** Ends the loop with a fallback. */
class TurnFailed extends Error {
  constructor(readonly reason: FallbackReason) {
    super(reason);
  }
}

/** Ends the loop when Google was unavailable twice, whatever tool or operation it was. */
class ProviderDown extends Error {}

/** Says that maps did not answer. The assistant is not to blame. */
function providerDown({ evidence }: TurnState): TurnOutcome {
  const reason = 'no_verified_place';
  return { kind: 'cannot_plan', reason, message: cannotPlanMessage(reason, evidence) };
}

export async function runPlanTurn(
  deps: PlannerDeps,
  input: PlanTurnInput,
): Promise<PlanTurnResponse> {
  const trace = new TraceRecorder(deps.model.model, deps.prices);
  // A choice the user was never offered is refused before anything else happens; this throws a 400.
  const { sessionId } = input;
  const chosen = deps.offers.resolve(input.selections ?? [], input.text, sessionId);
  const state = new TurnState(chosen, deps.enabled ? startInText(deps, input) : undefined);
  // A choice belongs to the request that was asked about, so its times count from that one.
  const askedAtMs = chosen.askedAtMs ?? deps.clock();

  const finish = (outcome: TurnOutcome): PlanTurnResponse => {
    const reason = 'reason' in outcome ? outcome.reason : undefined;
    deps.logger.info({ ...trace.logFields(), outcome: outcome.kind, reason }, 'ai turn');
    return { ...outcome, trace: trace.snapshot() };
  };
  // The user's own phrase as they typed it, not the model's copy of it.
  const suggestedQuery = () =>
    state.intent ? originalPhrase(state.intent.destination_query, input.text) : undefined;
  const fallback = (reason: FallbackReason) =>
    finish({
      kind: 'fallback',
      reason,
      message: fallbackMessage(reason),
      preservedText: input.text,
      suggestedQuery: suggestedQuery(),
    });

  if (!deps.enabled) return fallback('ai_disabled');

  // Refs sent by the client must be valid before any budget is spent; these throw a 404.
  if (input.origin.kind === 'place') deps.refs.resolvePlace(input.origin.ref, sessionId);
  const firstMessage = describeRequest(deps, input, state, askedAtMs);

  const deadline = startDeadline(deps.deadlineMs ?? TURN_DEADLINE_MS, input.signal);
  try {
    // Before the model is asked: a plan that ignores what the user saved must not come out.
    const saved = await Promise.race([deps.preferences.load(input.userId), deadline.expired]);
    const ctx: ToolContext = {
      ...deps,
      preferences: { ...sorted(saved), without: input.withoutPreferences ?? [] },
      navigation: deps.navigation.counting(trace.mapsCalls),
      mapsCalls: trace.mapsCalls,
      state,
      userId: input.userId,
      sessionId,
      origin: input.origin,
      pickedPlaceId: pickedPlaceId(deps, input),
      userText: input.text,
      askedAtMs,
      guard: deadline,
      steps: input.onStep && new PlanSteps(input.onStep, deps.logger, deadline.signal),
    };
    // The race matters: a provider that ignores the abort must not delay or change the answer.
    const outcome = await Promise.race([
      runLoop(deps.model, ctx, trace, firstMessage, deadline).catch((err: unknown) => {
        if (err instanceof ProviderDown) return providerDown(state);
        throw err;
      }),
      deadline.expired,
    ]);
    // The last check: a late result is discarded even if it won the race.
    deadline.assertActive();
    return finish(
      outcome.kind === 'cannot_plan' ? { ...outcome, suggestedQuery: suggestedQuery() } : outcome,
    );
  } catch (err) {
    if (deadline.signal.aborted) return fallback('ai_timeout');
    if (err instanceof TurnFailed) return fallback(err.reason);
    deps.logger.error({ traceId: trace.traceId, err }, 'ai turn failed unexpectedly');
    return fallback('ai_unavailable');
  } finally {
    deadline.stop(); // also cancels work that nobody will wait for
  }
}

/**
 * `assertActive` throws when the signal has aborted or the time is up, whichever shows first: a
 * busy event loop can delay the timer past the limit.
 */
interface Deadline extends Budget {
  /** Rejects when the signal aborts. */
  expired: Promise<never>;
  stop(): void;
}

function startDeadline(ms: number, clientSignal: AbortSignal | undefined): Deadline {
  const controller = new AbortController();
  const endsAt = performance.now() + ms;
  const remainingMs = () => endsAt - performance.now();
  const timer = setTimeout(() => controller.abort(), ms);
  const signal = clientSignal
    ? AbortSignal.any([controller.signal, clientSignal])
    : controller.signal;
  const expired = new Promise<never>((_, reject) => {
    const fail = () => reject(new TurnFailed('ai_timeout'));
    if (signal.aborted) fail();
    else signal.addEventListener('abort', fail, { once: true });
  });
  expired.catch(() => undefined); // the race may already be over
  return {
    signal,
    expired,
    remainingMs,
    assertActive: () => {
      if (remainingMs() <= 0) controller.abort();
      if (signal.aborted) throw new TurnFailed('ai_timeout');
    },
    stop: () => {
      clearTimeout(timer);
      controller.abort();
    },
  };
}

/** The destination picked by hand. It is only a hint: an unknown or expired ref counts as none. */
function pickedPlaceId(
  { refs }: PlannerDeps,
  { destinationRef, sessionId }: PlanTurnInput,
): string | undefined {
  if (!destinationRef) return undefined;
  try {
    return refs.resolvePlace(destinationRef, sessionId).placeId;
  } catch {
    return undefined;
  }
}

/** The user's words for the starting point, when they name what is set as the start. */
function startInText({ refs }: PlannerDeps, input: PlanTurnInput): string | undefined {
  const { origin, sessionId, text } = input;
  if (origin.kind !== 'place') {
    // "From here", and the position of the device is set.
    const start = startPhrase(text);
    return start?.kind === 'device' ? start.typed : undefined;
  }
  const { userText } = refs.foundBy(origin.ref, sessionId);
  const { name } = refs.resolvePlace(origin.ref, sessionId);
  const named = namedStart(text, [name, ...(userText ? [userText] : [])]);
  if (named !== undefined) return named;
  // "From Memorial", and the user then found Memorial University by other words. Its name alone
  // counts, not its address, and here also for a mere kind: any place would be "the airport".
  const start = startPhrase(text);
  return start?.kind === 'name' && isNamedBy(start.typed, { name }) ? start.typed : undefined;
}

/**
 * The user's request and server facts as JSON data. The starting point itself is never sent: only
 * which of the user's own words name it.
 */
function describeRequest(
  deps: PlannerDeps,
  input: PlanTurnInput,
  { chosen, namedStart: start }: TurnState,
  askedAtMs: number,
): ModelMessage {
  const { sessionId } = input;
  const place = (ref: string) => forModel({ ref }, { refs: deps.refs, sessionId });
  const text = JSON.stringify({
    current_local_time: localTime(askedAtMs, deps.timeZone),
    user_request: redactUserText(input.text),
    selected_start: start,
    selected_destination: chosen.destination && place(chosen.destination),
  });
  return { role: 'user', content: [{ type: 'text', text }] };
}

async function runLoop(
  model: ModelAdapter,
  ctx: ToolContext,
  trace: TraceRecorder,
  firstMessage: ModelMessage,
  deadline: Deadline,
): Promise<TurnOutcome> {
  const messages: ModelMessage[] = [firstMessage];
  const tools = new ToolRunner(ctx, trace);
  let corrected = false;
  let transportRetried = false;

  while (trace.modelCalls < MAX_MODEL_CALLS) {
    trace.modelCalls += 1;
    let turn: ModelTurn;
    try {
      turn = await model.createTurn({
        system: PLANNER_PROMPT,
        messages,
        tools: TOOL_SPECS,
        signal: deadline.signal,
      });
    } catch (err) {
      deadline.assertActive();
      if (!(err instanceof ModelError)) throw err;
      const retry =
        err.retryable && !transportRetried && deadline.remainingMs() >= MIN_RETRY_BUDGET_MS;
      if (!retry) throw new TurnFailed('ai_unavailable');
      transportRetried = true;
      continue;
    }
    trace.modelTurn(turn); // first, so usage that did arrive is counted
    deadline.assertActive();
    // A refusal, or output cut off at the token limit, is not a usable answer.
    if (turn.stopReason === 'refusal' || turn.stopReason === 'max_tokens') {
      throw new TurnFailed('ai_invalid_output');
    }

    const calls = turn.content.filter((block): block is ToolUseBlock => block.type === 'tool_use');
    if (turn.content.length > 0) messages.push({ role: 'assistant', content: turn.content });
    if (calls.length === 0) {
      if (corrected) throw new TurnFailed('ai_invalid_output');
      corrected = true;
      messages.push({ role: 'user', content: [{ type: 'text', text: NEEDS_TOOL }] });
      continue;
    }
    ctx.state.canRecordAgain =
      trace.modelCalls + REPLIES_AFTER_REMINDER <= MAX_MODEL_CALLS &&
      deadline.remainingMs() >= MIN_REMINDER_BUDGET_MS;
    const { outcome, results } = await tools.runAll(calls);
    deadline.assertActive();
    if (outcome) return outcome;
    messages.push({ role: 'user', content: results });
    // Only while a further reply can still call the solver.
    if (trace.modelCalls < MAX_MODEL_CALLS && tools.callsLeft > 0) prepareAhead(ctx);
  }
  // The model-call budget is spent without a terminal tool. When that is because maps kept failing,
  // the assistant is not to blame.
  const { evidence } = ctx.state;
  if (evidence === 'maps_failed' || evidence === 'routes_failed') return providerDown(ctx.state);
  throw new TurnFailed('ai_invalid_output');
}

/** Executes the tool calls of each model reply within the turn's tool budget. */
class ToolRunner {
  private executed = 0;

  constructor(
    private readonly ctx: ToolContext,
    private readonly trace: TraceRecorder,
  ) {}

  get callsLeft(): number {
    return MAX_TOOL_CALLS - this.executed;
  }

  /**
   * Runs record_intent first, then independent calls concurrently, then a terminal call, unless
   * one of them ended the turn. Returns one result per call, in the order of the calls, because
   * the API needs an answer for each.
   */
  async runAll(
    calls: readonly ToolUseBlock[],
  ): Promise<{ outcome?: TurnOutcome; results: ToolResultBlock[] }> {
    // Checked before anything starts, so a batch that is too large leaves no work behind.
    if (this.executed + calls.length > MAX_TOOL_CALLS) throw new TurnFailed('ai_invalid_output');

    const end = calls.findIndex((call) => isToolName(call.name) && TERMINAL_TOOLS.has(call.name));
    const independent = end < 0 ? calls : calls.slice(0, end);
    const terminal = calls[end];
    const isIntent = (call: ToolUseBlock) => call.name === 'record_intent';
    const results = new Map<ToolUseBlock, ToolResult>();
    const started = new Set<string>();
    const run = async (call: ToolUseBlock) => {
      const result = await this.run(call, started);
      results.set(call, result);
      return result;
    };

    for (const call of independent.filter(isIntent)) {
      const result = await run(call);
      // Nothing is searched for a request that needs an answer first.
      if (result.ok && 'outcome' in result) return { outcome: result.outcome, results: [] };
    }
    const found = await Promise.all(independent.filter((call) => !isIntent(call)).map(run));
    // A search can end the turn by itself. Then the terminal call of the same reply does not run.
    for (const result of found) {
      if (result.ok && 'outcome' in result) return { outcome: result.outcome, results: [] };
    }
    if (terminal) {
      const result = await run(terminal);
      if (result.ok && 'outcome' in result) return { outcome: result.outcome, results: [] };
    }
    const ignored = failure('after_terminal', 'Ignored: the turn ends at a terminal tool.');
    return { results: calls.map((call) => toBlock(call, results.get(call) ?? ignored)) };
  }

  /** `started` holds the operations already run in this batch. */
  private async run(call: ToolUseBlock, started: Set<string>): Promise<ToolResult> {
    const { guard } = this.ctx;
    guard.assertActive();
    this.executed += 1;
    const startedAt = performance.now();
    const result = await this.validateAndExecute(call, started);
    guard.assertActive();
    const errorCode = result.ok ? undefined : result.code;
    this.trace.toolCall(call.name, call.input, performance.now() - startedAt, errorCode);
    this.trace.mergedDuplicates = this.ctx.state.mergedDuplicates;
    // Thrown, so that neither the rest of this reply nor the model gets another turn.
    if (errorCode && UNAVAILABLE.has(errorCode) && this.ctx.state.outageEndsTurn()) {
      throw new ProviderDown();
    }
    return result;
  }

  private async validateAndExecute(call: ToolUseBlock, started: Set<string>): Promise<ToolResult> {
    const { ctx } = this;
    const valid = validateToolCall(call.name, call.input, ctx);
    if (!valid.ok) return valid;

    const key = operationKey(
      valid.call,
      (ref) => ctx.refs.resolvePlace(ref, ctx.sessionId).placeId,
    );
    if (started.has(key)) {
      return failure('duplicate_call', 'The same call is already in this reply. Use its result.');
    }
    started.add(key);
    if (!ctx.state.startAttempt(key)) {
      return failure('retry_limit', 'This call was made too often in this turn. Do not repeat it.');
    }
    const result = await executeTool(valid.call, ctx);
    ctx.state.finishAttempt(key, result.ok ? undefined : result.code);
    return result;
  }
}

function toBlock(call: ToolUseBlock, result: ToolResult): ToolResultBlock {
  const content = result.ok ? { ok: true, ...('data' in result ? result.data : {}) } : result;
  return {
    type: 'tool_result',
    toolUseId: call.id,
    content: JSON.stringify(content),
    isError: !result.ok,
  };
}
