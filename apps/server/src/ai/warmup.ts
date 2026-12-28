// One small model call at boot. The API compiles strict tool schemas on first use and caches them,
// so it must carry the real tools. It never delays startup, and a failure only means a slower
// first turn. Its cost belongs to no turn, so it is logged here.
import type { Logger } from 'pino';
import { ModelError, type ModelAdapter } from './model/types.js';
import { PLANNER_PROMPT } from './prompts/planner.js';
import { estimateCostUsd, type ModelPrices } from './trace.js';
import { TOOL_SPECS } from './tools/definitions.js';

const TIMEOUT_MS = 60_000;

export async function warmUpModel(
  model: ModelAdapter,
  logger: Logger,
  prices: ModelPrices,
): Promise<void> {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  try {
    const { usage } = await model.createTurn({
      system: PLANNER_PROMPT,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Warm-up. Do nothing.' }] }],
      tools: TOOL_SPECS,
      maxTokens: 1,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    logger.info(
      { latencyMs: elapsed(), ...usage, observedCostUsd: estimateCostUsd(usage, prices) },
      'ai warm-up done',
    );
  } catch (err) {
    // The message of a ModelError is ours. Any other error is one nobody expected.
    const reason = err instanceof ModelError ? { error: err.message } : { err };
    logger.warn({ latencyMs: elapsed(), ...reason }, 'ai warm-up failed');
  }
}
