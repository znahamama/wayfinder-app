// Scripted, deterministic ModelAdapter for tests and evals. Each step answers one createTurn call.
import { setTimeout as sleep } from 'node:timers/promises';
import {
  ModelError,
  type ModelAdapter,
  type ModelMessage,
  type ModelTurn,
  type TurnRequest,
} from './types.js';

/** A candidate as the model sees it in a tool result. */
export interface SeenCandidate {
  ref: string;
  name: string;
}

export interface FakeToolCall {
  name: string;
  input: unknown;
}

export interface FakeStep {
  text?: string;
  /** Tool calls, optionally built from the candidates returned so far (refs are random). */
  tools?: FakeToolCall[] | ((seen: SeenCandidate[]) => FakeToolCall[]);
  stopReason?: string;
  delayMs?: number;
  /** Keep working after the caller aborts, like a provider that ignores cancellation. */
  ignoreAbort?: boolean;
  /** Fail with this HTTP status instead of answering. */
  errorStatus?: number;
}

export class FakeModelAdapter implements ModelAdapter {
  readonly model = 'fake-model';
  /** Every request received, with the messages as they were at that moment. */
  readonly requests: { messages: ModelMessage[]; startedAt: number }[] = [];
  private next = 0;

  constructor(private readonly script: readonly FakeStep[]) {}

  async createTurn(request: TurnRequest): Promise<ModelTurn> {
    const started = performance.now();
    this.requests.push({ messages: structuredClone(request.messages), startedAt: started });
    const step = this.script[this.next++];
    if (!step) throw new Error('FakeModelAdapter: the script has no more steps');

    if (step.delayMs) {
      const signal = step.ignoreAbort ? undefined : request.signal;
      await sleep(step.delayMs, undefined, { signal }).catch(() => {
        throw new ModelError(false, null);
      });
    }
    if (step.errorStatus !== undefined) {
      throw new ModelError(step.errorStatus === 429 || step.errorStatus >= 500, step.errorStatus);
    }
    const tools =
      typeof step.tools === 'function' ? step.tools(seenCandidates(request.messages)) : step.tools;
    return {
      content: [
        ...(step.text === undefined ? [] : [{ type: 'text' as const, text: step.text }]),
        ...(tools ?? []).map((tool, i) => ({
          type: 'tool_use' as const,
          id: `toolu_${this.next}_${i}`,
          ...tool,
        })),
      ],
      stopReason: step.stopReason ?? (tools?.length ? 'tool_use' : 'end_turn'),
      usage: { inputTokens: 1000, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 100 },
      latencyMs: Math.round(performance.now() - started),
      model: this.model,
    };
  }
}

/** Every candidate in the tool results so far, oldest first. */
function seenCandidates(messages: readonly ModelMessage[]): SeenCandidate[] {
  const seen: SeenCandidate[] = [];
  for (const message of messages) {
    if (message.role !== 'user') continue;
    for (const block of message.content) {
      if (block.type !== 'tool_result') continue;
      const { candidates } = JSON.parse(block.content) as { candidates?: SeenCandidate[] };
      seen.push(...(candidates ?? []));
    }
  }
  return seen;
}
