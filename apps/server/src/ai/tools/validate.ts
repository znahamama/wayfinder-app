// Validation of every tool call, always in this order: allow-list, arguments, refs, phase rules.
// Messages go to the model, so they never say why a ref is unknown. The only words of others in them
// are names that the user typed, cleaned like the request itself.
import type { RefStore } from '../../refs/refStore.js';
import {
  destinationNameWords,
  isCategoryInsteadOfDestination,
  redactUserText,
  isGrounded,
  leavesOutStreet,
  stopNameWords,
  withoutStopNames,
} from '../grounding.js';
import { MAX_STOPS } from '../leftOut.js';
import { groundRequest } from '../requestGrounding.js';
import type { TurnState } from '../turnState.js';
import { ToolArgs, isToolName, refsIn, type ArgsOf, type ToolCall } from './definitions.js';

export interface ToolFailure {
  ok: false;
  code: string;
  retryable: boolean;
  message: string;
}

export function failure(code: string, message: string, retryable = false): ToolFailure {
  return { ok: false, code, retryable, message };
}

export type Validation = { ok: true; call: ToolCall } | ToolFailure;

export interface ValidationContext {
  state: TurnState;
  refs: RefStore;
  sessionId: string;
  /** What the user typed. */
  userText: string;
  /** When the user asked. */
  askedAtMs: number;
  timeZone: string;
}

export function validateToolCall(name: string, input: unknown, ctx: ValidationContext): Validation {
  if (!isToolName(name)) return failure('unknown_tool', 'This tool does not exist.');

  const parsed = ToolArgs[name].safeParse(input);
  if (!parsed.success) {
    return failure('invalid_arguments', 'The arguments do not match the schema of this tool.');
  }
  // The schema was looked up by this name, so name and arguments belong together.
  const call = { name, args: parsed.data } as ToolCall;

  for (const ref of refsIn(call)) {
    if (!ctx.state.isKnownRef(ref) || placeIdOf(ref, ctx) === undefined) {
      return failure('unknown_ref', 'Use only refs returned in this conversation.');
    }
  }
  return phaseError(call, ctx) ?? { ok: true, call };
}

/** The solver plans to one destination, which the user chose or which is the only best match. */
function destinationError(state: TurnState): ToolFailure | null {
  if (state.destination) return null;
  return state.bestDestinations.length > 1
    ? failure(
        'ambiguous_destination',
        'Several candidates match the request equally well. Call ask_user with all the eligible ones.',
      )
    : failure('no_destination', 'There is no eligible destination. Search first, or cannot_plan.');
}

function placeIdOf(ref: string, ctx: ValidationContext): string | undefined {
  try {
    return ctx.refs.resolvePlace(ref, ctx.sessionId).placeId;
  } catch {
    return undefined;
  }
}

function phaseError(call: ToolCall, ctx: ValidationContext): ToolFailure | null {
  const { state } = ctx;
  if (call.name === 'cannot_plan') {
    // Said once: without a destination the model may still have to give up.
    if (call.args.reason !== 'needs_more_info' || !state.remindOfStart()) return null;
    return failure(
      'start_already_set',
      'The user has set the starting point in the app. Words about a start in user_request are settled: they are neither a stop nor the destination. Plan the trip; only without any destination call cannot_plan again.',
    );
  }
  if (call.name === 'record_intent') {
    return state.intent
      ? failure('intent_already_recorded', 'record_intent was already called in this turn.')
      : (queryError(call.args, ctx.userText) ?? groundingError(call.args, ctx));
  }
  if (!state.intent) {
    return failure('intent_required', 'A successful record_intent must come first.');
  }
  if (call.name === 'solve_constraints') return destinationError(state);
  return call.name === 'ask_user' ? optionsError(call.args, ctx) : null;
}

function queryError(
  { destination_query: query, stops }: ArgsOf<'record_intent'>,
  userText: string,
): ToolFailure | null {
  const categories = stops.map((stop) => stop.category);
  if (!isGrounded(query, userText)) {
    return failure(
      'ungrounded_query',
      'Copy the destination from user_request exactly, as one continuous phrase.',
    );
  }
  if (stops.some(({ place_query: name }) => name && !isGrounded(name, userText))) {
    return failure(
      'ungrounded_query',
      'Copy the place_query of each stop from user_request exactly, as one continuous phrase, or use null.',
    );
  }
  // "Tim Hortons on Water Street" is no other Tim Hortons.
  const named = [
    ...(destinationNameWords(query).length > 0 ? [query] : []),
    ...stops.flatMap(({ category, place_query: name }) =>
      name && stopNameWords(name, category).length > 0 ? name : [],
    ),
  ];
  if (named.some((name) => leavesOutStreet(name, userText))) {
    return failure(
      'ungrounded_query',
      'user_request has a street right after a name you recorded. Copy the name with its street, as one continuous phrase.',
    );
  }
  // A name is never passed over, so one that holds no name goes back to the model. "Gas station" is
  // taken for any station.
  const onlyAKind = stops.some(
    ({ category, place_query: name }) =>
      name &&
      category !== 'fuel' &&
      // "Stop at a mall" ends the turn with a question for its name.
      category !== 'other' &&
      stopNameWords(name, category).length === 0,
  );
  if (onlyAKind) {
    return failure(
      'kind_as_place',
      'A place_query names a kind of stop and no particular place. Use null for it.',
    );
  }
  // "Take me to the supermarket, stop at Tim Hortons": the name says nothing for the destination.
  const names = stops.flatMap(({ place_query }) => place_query ?? []);
  const goalText = withoutStopNames(userText, names, query);
  return isCategoryInsteadOfDestination(query, goalText, categories)
    ? failure(
        'category_as_destination',
        'This is a kind of stop. Record the destination the user named, and this under stops.',
      )
    : null;
}

/** Numbers, days and an order of stops that the user's own words do not support. */
function groundingError(
  args: ArgsOf<'record_intent'>,
  { state, userText, askedAtMs, timeZone }: ValidationContext,
): ToolFailure | null {
  const grounding = groundRequest(args, userText, askedAtMs, timeZone);
  if (!grounding.ok) return failure(grounding.code, grounding.message);

  // A place the user asked for is not in the record. Said once, and only while there is time to plan
  // after it. Otherwise the trip is planned, and the plan says what is missing.
  const names = grounding.request.asked.missing
    .filter(({ isCertain, isNameless }) => isCertain && !isNameless)
    .map(({ text }) => JSON.stringify(redactUserText(text)));
  const hasRoom = names.length > 0 && args.stops.length < MAX_STOPS;
  return hasRoom && state.remindOfPlace()
    ? failure(
        'place_left_out',
        `The user also asks to go to ${names.join(' and ')}. Record all of it again with every place, in the order of travel: the last one is destination_query, the others are stops. Use category other for a place that is none of the kinds.`,
      )
    : null;
}

/** Exactly the eligible ones: an offered place becomes eligible once the user picks it. */
function optionsError(
  { option_refs }: ArgsOf<'ask_user'>,
  ctx: ValidationContext,
): ToolFailure | null {
  const { state } = ctx;
  if (new Set(option_refs.map((ref) => placeIdOf(ref, ctx))).size !== option_refs.length) {
    return failure('invalid_options', 'Options must be different places.');
  }
  if (state.chosen.destination) {
    return failure('already_selected', 'The user has already chosen. Call solve_constraints.');
  }
  const eligible = state.bestDestinations;
  if (eligible.length < 2) {
    return failure(
      'no_ambiguity',
      'There is nothing to choose between. Use the eligible candidate, if there is one.',
    );
  }
  return option_refs.length === eligible.length &&
    eligible.every((ref) => option_refs.includes(ref))
    ? null
    : failure('invalid_options', 'Offer all the eligible candidates and no others.');
}
