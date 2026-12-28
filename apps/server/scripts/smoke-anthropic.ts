// Gate A3: proves a real strict tool call works on claude-sonnet-5-5 with the approved request
// shape (D5): strict tool, tool_choice auto, thinking between_tools, effort low, and NO sampling
// parameters. If the API rejects a setting, we print the exact error and stop; we never
// "fix" the request by adding or removing parameters.
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { loadRootDotenv } from '../src/loadDotenv.js';
import { parseEnv } from '../src/env.js';
import { createAnthropicClient, createMessage } from '../src/providers/anthropic/client.js';
import { printTable, writeEvidence, type CheckRecord } from './evidence.js';

loadRootDotenv();
const env = parseEnv(
  z.object({
    ANTHROPIC_API_KEY: z.string().min(1),
    ANTHROPIC_MODEL: z.string().min(1).default('claude-sonnet-5-5'),
  }),
  process.env,
);

const RUNS = 3;

// JSON Schema sent to the API (strict: additionalProperties false at every object level).
const extractTripIntent: Anthropic.Tool = {
  name: 'extract_trip_intent',
  description:
    "Record the user's trip intent: where they want to go, stops they want on the way, and any arrival deadline they stated.",
  strict: true,
  input_schema: {
    type: 'object',
    additionalProperties: false,
    required: ['destination_query', 'stops', 'arrival_deadline_text'],
    properties: {
      destination_query: {
        type: 'string',
        description: 'The destination as the user described it.',
      },
      stops: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['category', 'strength'],
          properties: {
            category: { type: 'string', enum: ['fuel', 'coffee', 'pharmacy', 'grocery', 'other'] },
            strength: { type: 'string', enum: ['must', 'prefer'] },
          },
        },
      },
      arrival_deadline_text: {
        type: ['string', 'null'],
        description: 'The deadline exactly as the user phrased it, or null if none was given.',
      },
    },
  },
};

// The equivalent zod schema: the tool input must pass this to count.
const TripIntent = z.strictObject({
  destination_query: z.string(),
  stops: z.array(
    z.strictObject({
      category: z.enum(['fuel', 'coffee', 'pharmacy', 'grocery', 'other']),
      strength: z.enum(['must', 'prefer']),
    }),
  ),
  arrival_deadline_text: z.string().nullable(),
});

const params: Anthropic.MessageCreateParamsNonStreaming = {
  model: env.ANTHROPIC_MODEL,
  max_tokens: 1024,
  system: "Extract the user's trip intent by calling extract_trip_intent. Do not invent places.",
  messages: [{ role: 'user', content: 'Take me to the Avalon Mall and stop for gas on the way.' }],
  tools: [extractTripIntent],
  tool_choice: { type: 'auto' },
  thinking: { type: 'between_tools' },
  output_config: { effort: 'low' },
  // Deliberately absent: temperature, top_p, top_k.
};

async function main(): Promise<void> {
  console.log(`smoke:anthropic — model ${env.ANTHROPIC_MODEL}, key: set (value never printed)\n`);
  const client = createAnthropicClient(env.ANTHROPIC_API_KEY);
  const records: CheckRecord[] = [];

  for (let run = 1; run <= RUNS; run++) {
    const check = `run ${run} extract_trip_intent`;
    try {
      const { message, latencyMs } = await createMessage(client, params);
      const toolUse = message.content.find(
        (b): b is Anthropic.ToolUseBlock =>
          b.type === 'tool_use' && b.name === 'extract_trip_intent',
      );
      const usage = {
        inputTokens: message.usage.input_tokens,
        outputTokens: message.usage.output_tokens,
      };
      const base = {
        check,
        status: 200,
        latencyMs,
        stopReason: message.stop_reason,
        counts: usage,
      };

      if (!toolUse) {
        records.push({ ...base, pass: false, reason: 'no_tool_use' });
        continue;
      }
      const parsed = TripIntent.safeParse(toolUse.input);
      if (!parsed.success) {
        records.push({ ...base, pass: false, reason: 'tool_input_invalid' });
        continue;
      }
      const stops = parsed.data.stops;
      const ok = stops.length === 1 && stops[0]?.category === 'fuel';
      records.push({
        ...base,
        counts: { ...usage, stops: stops.length },
        flags: { deadlineNull: parsed.data.arrival_deadline_text === null },
        pass: ok,
        reason: ok ? 'ok' : 'wrong_stops',
      });
    } catch (err) {
      if (err instanceof Anthropic.APIError) {
        // The exact API error (status, type, message). It never contains the key.
        const status = typeof err.status === 'number' ? err.status : null;
        console.error(`run ${run}: API error ${status ?? '-'}: ${err.message}`);
        const rejected = status === 400;
        // Our AbortSignal.timeout surfaces as a user abort; the SDK's own timeout as a connection timeout.
        const timedOut =
          err instanceof Anthropic.APIConnectionTimeoutError ||
          err instanceof Anthropic.APIUserAbortError;
        records.push({
          check,
          pass: false,
          status,
          latencyMs: null,
          reason: rejected ? 'request_rejected_400' : timedOut ? 'timeout' : 'api_error',
        });
        if (rejected) {
          console.error(
            'A request setting was rejected. Stopping without changing parameters (D5).',
          );
          break;
        }
      } else {
        console.error(`run ${run}: ${err instanceof Error ? err.name : 'unknown error'}`);
        records.push({
          check,
          pass: false,
          status: null,
          latencyMs: null,
          reason: 'network_error',
        });
      }
    }
  }

  printTable(records);
  const ok = records
    .filter((r) => r.pass && r.latencyMs !== null)
    .map((r) => r.latencyMs as number);
  if (ok.length > 0) {
    const sorted = [...ok].sort((a, b) => a - b);
    console.log(
      `latency ms: min ${sorted[0]}, median ${sorted[Math.floor(sorted.length / 2)]}, max ${sorted.at(-1)}`,
    );
  }
  const file = writeEvidence({
    script: 'smoke-anthropic',
    model: env.ANTHROPIC_MODEL,
    checks: records,
  });
  const allPassed = records.length === RUNS && records.every((r) => r.pass);
  console.log(`\nEvidence: ${file}`);
  console.log(allPassed ? `RESULT: ${RUNS}/${RUNS} runs passed` : 'RESULT: FAILED');
  process.exitCode = allPassed ? 0 : 1;
}

main().catch((err: unknown) => {
  console.error('smoke:anthropic crashed:', err instanceof Error ? err.message : 'unknown error');
  process.exitCode = 1;
});
