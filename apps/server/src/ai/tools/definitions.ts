// The closed set of tools. Each has a strict JSON schema for the API and an equivalent zod schema
// enforced here. Strict schemas do not support length, count or range limits, so those are stated
// in the descriptions and enforced only by zod. No tool takes coordinates, place IDs or URLs, and
// the only numbers are ones the user gave. search_places and solve_constraints have no arguments:
// the server works on what was recorded.
import { z } from 'zod';
import {
  AccessibilityNeed,
  CannotPlanReason,
  Category,
  FuelType,
  Objective,
  Strength,
  UnsupportedConstraint,
} from '@wayfinder/shared';
import { hasForbiddenContent } from '../../maps/sanitize.js';
import type { ToolSpec } from '../model/types.js';
import { StopCategory } from '../stopKind.js';

/** Exactly the shape the server issues, so a ref field can carry nothing else. */
const Ref = z.string().regex(/^pl_[A-Za-z0-9_-]{22}$/);
/** The only free text the model writes. Whether the user said it is checked in validate.ts. */
const Query = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .refine((text) => !hasForbiddenContent(text));
const TimeUnit = z.enum(['minutes', 'hours']);
const DEADLINE_DAYS = ['today', 'tomorrow'] as const;
const MAX_DWELL_MINUTES = 240;
const MAX_AHEAD_MINUTES = 24 * 60 - 1;

export const ToolArgs = {
  record_intent: z
    .strictObject({
      destination_query: Query,
      stops: z
        .array(
          z.strictObject({
            category: StopCategory,
            strength: Strength,
            place_query: Query.nullish(),
            dwell_minutes: z.number().int().min(1).max(MAX_DWELL_MINUTES).nullish(),
          }),
        )
        .max(3),
      order_fixed: z.boolean(),
      arrival_deadline_local: z
        .string()
        .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
        .nullable(),
      deadline_day: z.enum(DEADLINE_DAYS),
      arrival_within: z
        .strictObject({ amount: z.number().int().min(1), unit: TimeUnit })
        .refine((within) => withinMinutes(within) <= MAX_AHEAD_MINUTES)
        .nullable(),
      deadline_strength: Strength,
      accessibility: z.strictObject({ need: AccessibilityNeed.nullable(), strength: Strength }),
      fuel_type: z.strictObject({ type: FuelType.nullable(), strength: Strength }),
      max_detour_minutes: z.strictObject({
        value: z.number().int().min(1).max(60).nullable(),
        strength: Strength,
      }),
      objective: Objective,
      unsupported: z
        .array(UnsupportedConstraint)
        .max(UnsupportedConstraint.options.length)
        .refine((list) => new Set(list).size === list.length),
    })
    .refine((intent) => !(intent.arrival_deadline_local && intent.arrival_within), {
      message: 'one deadline only',
    }),
  search_places: z.strictObject({}),
  solve_constraints: z.strictObject({}),
  ask_user: z.strictObject({ option_refs: z.array(Ref).min(2).max(5) }),
  cannot_plan: z.strictObject({ reason: CannotPlanReason }),
} as const;

export type ToolName = keyof typeof ToolArgs;
export type ArgsOf<N extends ToolName> = z.infer<(typeof ToolArgs)[N]>;
export type ToolCall = { [N in ToolName]: { name: N; args: ArgsOf<N> } }[ToolName];
export type Intent = ArgsOf<'record_intent'>;

export function withinMinutes({ amount, unit }: { amount: number; unit: string }): number {
  return unit === 'hours' ? amount * 60 : amount;
}

/** These end the turn when they succeed. */
export const TERMINAL_TOOLS: ReadonlySet<ToolName> = new Set([
  'solve_constraints',
  'ask_user',
  'cannot_plan',
]);

export function isToolName(name: string): name is ToolName {
  return Object.hasOwn(ToolArgs, name);
}

/** The refs among the arguments of a call. */
export function refsIn(call: ToolCall): string[] {
  return call.name === 'ask_user' ? call.args.option_refs : [];
}

function object(properties: Record<string, unknown>): ToolSpec['inputSchema'] {
  return {
    type: 'object',
    additionalProperties: false,
    required: Object.keys(properties),
    properties,
  };
}

const oneOf = (options: readonly string[]) => ({ type: 'string', enum: options });
const orNull = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: 'null' }] });
const STRENGTH = {
  ...oneOf(Strength.options),
  description: 'must: the user asked for it. prefer: the user only hinted at it.',
};

export const TOOL_SPECS: readonly ToolSpec[] = [
  {
    name: 'record_intent',
    description:
      'Record what the user asked for. Call it exactly once, in your first reply. The app plans the trip from this record alone, so anything left out is lost.',
    inputSchema: object({
      destination_query: {
        type: 'string',
        description:
          'The destination, copied word for word from user_request, at most 80 characters. Use the full name the user gave.',
      },
      stops: {
        type: 'array',
        description:
          'The stops the user asked for. At most 3; empty when none. When order_fixed is true, this is the order of travel: for "coffee after gas" list fuel, then coffee.',
        items: object({
          category: {
            ...oneOf([...Category.options, 'other']),
            description:
              'The kind of stop. other: a place that is none of these kinds, such as a mall, an electronics store or a warehouse store. It needs place_query.',
          },
          strength: STRENGTH,
          place_query: {
            description:
              'The particular place or brand the user named for this stop, copied word for word from user_request, at most 80 characters. null when they named only a kind of stop.',
            ...orNull({ type: 'string' }),
          },
          dwell_minutes: {
            description:
              'How long the user wants to stay at this stop, in minutes, 1 to 240. null unless they gave a length of time for this very stop.',
            ...orNull({ type: 'integer' }),
          },
        }),
      },
      order_fixed: {
        type: 'boolean',
        description:
          'true if the user stated an order, such as "first", "then" or "after the gas station". Then stops must be listed in the order of travel. Otherwise false.',
      },
      arrival_deadline_local: {
        description:
          'A deadline the user gave as a clock time, as 24-hour HH:MM. Otherwise null. Never calculate it.',
        ...orNull({ type: 'string', pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' }),
      },
      deadline_day: {
        ...oneOf(DEADLINE_DAYS),
        description:
          'The day of arrival_deadline_local. tomorrow whenever the user wrote "tomorrow" for it; otherwise today. Never work out a day.',
      },
      arrival_within: {
        description:
          'A deadline the user gave as a length of time from now, such as "in 20 minutes". Otherwise null.',
        ...orNull(object({ amount: { type: 'integer' }, unit: oneOf(TimeUnit.options) })),
      },
      deadline_strength: STRENGTH,
      accessibility: object({
        need: orNull(oneOf(AccessibilityNeed.options)),
        strength: STRENGTH,
      }),
      fuel_type: object({ type: orNull(oneOf(FuelType.options)), strength: STRENGTH }),
      max_detour_minutes: object({
        value: {
          description: 'The most extra driving the user accepts, 1 to 60 minutes, or null.',
          ...orNull({ type: 'integer' }),
        },
        strength: STRENGTH,
      }),
      objective: {
        ...oneOf(Objective.options),
        description: 'What to optimize. fastest unless the user asked for something else.',
      },
      unsupported: {
        type: 'array',
        description: 'Wishes about cost (budget) or scenery (scenic). Empty when none.',
        items: oneOf(UnsupportedConstraint.options),
      },
    }),
  },
  {
    name: 'search_places',
    description:
      'Find verified places for the recorded destination_query. Returns up to 5 candidates near the starting point, or none. `eligible` marks the best match; when several are eligible, only the user can choose between them.',
    inputSchema: object({}),
  },
  {
    name: 'solve_constraints',
    description:
      'Plan the recorded trip to the eligible or selected destination, and end the turn. The app finds the stops, compares the plans, checks every requirement and explains the result.',
    inputSchema: object({}),
  },
  {
    name: 'ask_user',
    description:
      'Ask the user to choose between several eligible destinations, and end the turn. The app writes the question.',
    inputSchema: object({
      option_refs: {
        type: 'array',
        description: 'The refs of all the eligible candidates, 2 to 5.',
        items: { type: 'string', description: 'A ref from this conversation, copied exactly.' },
      },
    }),
  },
  {
    name: 'cannot_plan',
    description: 'End the turn because no plan can be made. The app writes the message.',
    inputSchema: object({ reason: oneOf(CannotPlanReason.options) }),
  },
];
