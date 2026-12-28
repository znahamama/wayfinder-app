// Thin Claude API client: official SDK, 10 s timeout, NO automatic retries (the SDK default is 2).
// ai/model/anthropic.ts wraps it; the orchestrator owns the turn deadline and the retry budget.
import Anthropic from '@anthropic-ai/sdk';

const TIMEOUT_MS = 10_000;

export function createAnthropicClient(apiKey: string): Anthropic {
  return new Anthropic({ apiKey, maxRetries: 0, timeout: TIMEOUT_MS });
}

export interface TimedMessage {
  message: Anthropic.Message;
  latencyMs: number;
}

export async function createMessage(
  client: Anthropic,
  params: Anthropic.MessageCreateParamsNonStreaming,
): Promise<TimedMessage> {
  const started = performance.now();
  const message = await client.messages.create(params, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return { message, latencyMs: Math.round(performance.now() - started) };
}
