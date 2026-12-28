// The prompt cache: what is sent, how usage is counted and what it costs.
import { afterEach, expect, it, vi } from 'vitest';
import { AnthropicModelAdapter } from '../src/ai/model/anthropic.js';
import { PLANNER_PROMPT } from '../src/ai/prompts/planner.js';
import { TOOL_SPECS } from '../src/ai/tools/definitions.js';
import { TraceRecorder, estimateCostUsd } from '../src/ai/trace.js';
import { warmUpModel } from '../src/ai/warmup.js';
import { loadConfig, modelPrices } from '../src/config.js';
import { createLogger } from '../src/logger.js';
import { PRICES } from './aiHelpers.js';
import { memoryStream } from './helpers.js';

afterEach(() => vi.unstubAllGlobals());

interface Body {
  system: unknown;
  tools: unknown;
}

/** A Claude API that answers with this usage and keeps the requests. */
function api(usage: Record<string, number | null>) {
  const bodies: Body[] = [];
  vi.stubGlobal('fetch', (_: unknown, init: RequestInit) => {
    bodies.push(JSON.parse(init.body as string) as Body);
    const message = {
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      model: 'claude-sonnet-5-5',
      content: [],
      stop_reason: 'end_turn',
      usage,
    };
    return Promise.resolve(Response.json(message));
  });
  const adapter = new AnthropicModelAdapter({ apiKey: 'test-key', model: 'claude-sonnet-5-5' });
  const turn = () =>
    adapter.createTurn({
      system: PLANNER_PROMPT,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'x' }] }],
      tools: TOOL_SPECS,
      signal: AbortSignal.timeout(5_000),
    });
  return { adapter, bodies, turn };
}

const USAGE = {
  input_tokens: 300,
  cache_creation_input_tokens: 1_000,
  cache_read_input_tokens: 4_000,
  output_tokens: 200,
};

it('marks the end of the system prompt, whose text is unchanged, also in the warm-up', async () => {
  const { adapter, bodies, turn } = api(USAGE);
  await turn();
  await warmUpModel(adapter, createLogger('silent'), PRICES);
  const system = [{ type: 'text', text: PLANNER_PROMPT, cache_control: { type: 'ephemeral' } }];
  expect(bodies.map((body) => body.system)).toEqual([system, system]);
  expect(bodies[1]?.tools).toEqual(bodies[0]?.tools); // the same prefix, so the same cache
});

it('counts cached tokens as input, with or without a cache', async () => {
  expect((await api(USAGE).turn()).usage).toEqual({
    inputTokens: 5_300,
    cacheWriteTokens: 1_000,
    cacheReadTokens: 4_000,
    outputTokens: 200,
  });
  const none = { ...USAGE, cache_creation_input_tokens: null, cache_read_input_tokens: null };
  expect((await api(none).turn()).usage).toMatchObject({ inputTokens: 300, cacheReadTokens: 0 });
});

it('prices each kind of token, in the trace and in the log', async () => {
  const turn = await api(USAGE).turn();
  // 300 at $2, 1000 at $2.50, 4000 at $0.10 and 200 at $10 per million.
  expect(estimateCostUsd(turn.usage, PRICES)).toBe(0.0055);
  const trace = new TraceRecorder('claude-sonnet-5-5', PRICES);
  trace.modelCalls = 2;
  trace.modelTurn(turn);
  trace.modelTurn(turn);
  expect(trace.snapshot()).toMatchObject({ inputTokens: 10_600, estimatedCostUsd: 0.011 });
  expect(trace.logFields()).toMatchObject({ cacheWriteTokens: 2_000, cacheReadTokens: 8_000 });
  expect(trace.snapshot()).not.toHaveProperty('cacheReadTokens');
});

it('logs the cached tokens of the warm-up', async () => {
  const { stream, output } = memoryStream();
  await warmUpModel(api(USAGE).adapter, createLogger('info', stream), PRICES);
  expect(JSON.parse(output())).toMatchObject({ cacheWriteTokens: 1_000, observedCostUsd: 0.0055 });
});

it('works out the cache prices from the input price unless they are set', () => {
  const env = {
    DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
    SESSION_SECRET: 'x'.repeat(40),
    WEB_ORIGIN: 'http://localhost:5173',
    GOOGLE_MAPS_SERVER_KEY: 'k',
    ANTHROPIC_API_KEY: 'k',
    MODEL_PRICE_INPUT_USD_PER_MTOK: '2',
    MODEL_PRICE_OUTPUT_USD_PER_MTOK: '10',
  };
  expect(modelPrices(loadConfig(env))).toEqual(PRICES);
  const set = { ...env, MODEL_PRICE_CACHE_READ_USD_PER_MTOK: '0.2' };
  expect(modelPrices(loadConfig(set))).toMatchObject({ cacheReadUsdPerMtok: 0.2 });
});
