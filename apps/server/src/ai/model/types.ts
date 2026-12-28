// The model behind one interface, so the orchestrator, tests and evals do not know the provider.

export interface ToolUseBlock {
  type: 'tool_use';
  id: string;
  name: string;
  /** Untrusted until validated. */
  input: unknown;
}

export type ModelBlock =
  | { type: 'text'; text: string }
  | ToolUseBlock
  /** Provider blocks (such as thinking) that must be sent back unchanged and are never read. */
  | { type: 'opaque'; raw: unknown };

export interface ToolResultBlock {
  type: 'tool_result';
  toolUseId: string;
  content: string;
  isError: boolean;
}

export type ModelMessage =
  | { role: 'user'; content: ({ type: 'text'; text: string } | ToolResultBlock)[] }
  | { role: 'assistant'; content: ModelBlock[] };

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: { type: 'object' } & Record<string, unknown>;
}

export interface TurnRequest {
  system: string;
  messages: ModelMessage[];
  tools: readonly ToolSpec[];
  /** Cancels the call. The caller owns every time limit. */
  signal: AbortSignal;
  maxTokens?: number;
}

export interface ModelUsage {
  /** Every input token, whether it was cached or not. */
  inputTokens: number;
  /** Of those, the ones written to the prompt cache and the ones read from it. */
  cacheWriteTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
}

export interface ModelTurn {
  content: ModelBlock[];
  stopReason: string | null;
  usage: ModelUsage;
  latencyMs: number;
  model: string;
}

/** Makes exactly one provider call, never retries, and throws only ModelError. */
export interface ModelAdapter {
  readonly model: string;
  createTurn(request: TurnRequest): Promise<ModelTurn>;
}

/** A failed model call. Carries no provider text, so it is safe to log. */
export class ModelError extends Error {
  override readonly name = 'ModelError';
  constructor(
    /** True when the same request may succeed if repeated. */
    readonly retryable: boolean,
    readonly status: number | null,
  ) {
    super(`model call failed (${status ?? 'no response'})`);
  }
}
