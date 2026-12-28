// Does the boot warm-up remove the cold-start penalty? The API compiles strict tool schemas on
// first use and caches them for 24 hours, so "cold" is reproduced with schemas it has never seen.
// Compares the same planning request after no warm-up, after a warm-up, and once already warm.
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { AnthropicModelAdapter } from '../src/ai/model/anthropic.js';
import { ModelError, type ToolSpec } from '../src/ai/model/types.js';
import { PLANNER_PROMPT } from '../src/ai/prompts/planner.js';
import { TOOL_SPECS } from '../src/ai/tools/definitions.js';
import { parseEnv } from '../src/env.js';
import { loadRootDotenv } from '../src/loadDotenv.js';
import { printTable, writeEvidence, type CheckRecord } from './evidence.js';

const RUNS = 3;

loadRootDotenv();
const env = parseEnv(
  z.object({
    ANTHROPIC_API_KEY: z.string().min(1),
    ANTHROPIC_MODEL: z.string().min(1).default('claude-sonnet-5-5'),
  }),
  process.env,
);
const model = new AnthropicModelAdapter({
  apiKey: env.ANTHROPIC_API_KEY,
  model: env.ANTHROPIC_MODEL,
});
const records: CheckRecord[] = [];

/** Our tools with one enum value nobody has used before, so the schema must be compiled. */
function unseenTools(): ToolSpec[] {
  const nonce = `unused_${randomBytes(4).toString('hex')}`;
  return TOOL_SPECS.map((tool) =>
    tool.name === 'cannot_plan'
      ? {
          ...tool,
          inputSchema: {
            type: 'object',
            additionalProperties: false,
            required: ['reason'],
            properties: { reason: { type: 'string', enum: ['unsupported_request', nonce] } },
          },
        }
      : tool,
  );
}

async function call(check: string, tools: readonly ToolSpec[], maxTokens?: number): Promise<void> {
  const text = maxTokens
    ? 'Warm-up. Do nothing.'
    : JSON.stringify({
        current_local_time: '14:00',
        user_request: 'Take me to the Avalon Mall and stop for gas on the way',
      });
  try {
    const turn = await model.createTurn({
      system: PLANNER_PROMPT,
      messages: [{ role: 'user', content: [{ type: 'text', text }] }],
      tools,
      maxTokens,
      signal: AbortSignal.timeout(60_000),
    });
    const { latencyMs, stopReason, usage } = turn;
    records.push({
      check,
      pass: true,
      status: 200,
      latencyMs,
      reason: 'ok',
      stopReason,
      counts: { ...usage },
    });
  } catch (err) {
    const status = err instanceof ModelError ? err.status : null;
    const reason = status === 400 ? 'request_rejected_400' : 'api_error';
    records.push({ check, pass: false, status, latencyMs: null, reason });
  }
}

await call('real tools, first call of this process', TOOL_SPECS);
for (let run = 1; run <= RUNS; run++) {
  const cold = unseenTools();
  await call(`run ${run}: no warm-up, first turn`, cold);
  await call(`run ${run}: no warm-up, second turn`, cold);
  const warmed = unseenTools();
  await call(`run ${run}: warm-up call, max_tokens 1`, warmed, 1);
  await call(`run ${run}: first turn after warm-up`, warmed);
}
printTable(records);
console.log(
  `Evidence: ${writeEvidence({ script: 'measure-warmup', model: env.ANTHROPIC_MODEL, checks: records })}`,
);
process.exitCode = records.every((record) => record.pass) ? 0 : 1;
