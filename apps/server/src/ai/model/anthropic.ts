// ModelAdapter on the Claude API. The request shape is the one proven by gate A3 (D5): strict
// tools, tool_choice auto, thinking between_tools, effort low, and NO sampling parameters.
import Anthropic from '@anthropic-ai/sdk';
import { createAnthropicClient } from '../../providers/anthropic/client.js';
import {
  ModelError,
  type ModelAdapter,
  type ModelBlock,
  type ModelMessage,
  type ModelTurn,
  type ModelUsage,
  type TurnRequest,
} from './types.js';

const MAX_TOKENS = 1024;
/** Only a backstop: the caller's signal is the real limit. */
const SDK_TIMEOUT_MS = 60_000;

export class AnthropicModelAdapter implements ModelAdapter {
  readonly model: string;
  private readonly client: Anthropic;

  constructor(opts: { apiKey: string; model: string }) {
    this.model = opts.model;
    this.client = createAnthropicClient(opts.apiKey);
  }

  async createTurn(request: TurnRequest): Promise<ModelTurn> {
    const started = performance.now();
    try {
      const message = await this.client.messages.create(
        {
          model: this.model,
          max_tokens: request.maxTokens ?? MAX_TOKENS,
          // The breakpoint covers what comes before it too: the tools and this text.
          system: [{ type: 'text', text: request.system, cache_control: { type: 'ephemeral' } }],
          messages: request.messages.map(toApiMessage),
          tools: request.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            strict: true,
            input_schema: tool.inputSchema,
          })),
          tool_choice: { type: 'auto' },
          thinking: { type: 'between_tools' },
          output_config: { effort: 'low' },
        },
        { signal: request.signal, timeout: SDK_TIMEOUT_MS },
      );
      return {
        content: message.content.map(fromApiBlock),
        stopReason: message.stop_reason,
        usage: fromApiUsage(message.usage),
        latencyMs: Math.round(performance.now() - started),
        model: message.model,
      };
    } catch (err) {
      throw toModelError(err);
    }
  }
}

/** The API counts cached tokens apart from `input_tokens`. */
export function fromApiUsage(
  usage: Pick<
    Anthropic.Usage,
    'input_tokens' | 'output_tokens' | 'cache_creation_input_tokens' | 'cache_read_input_tokens'
  >,
): ModelUsage {
  const cacheWriteTokens = usage.cache_creation_input_tokens ?? 0;
  const cacheReadTokens = usage.cache_read_input_tokens ?? 0;
  return {
    inputTokens: usage.input_tokens + cacheWriteTokens + cacheReadTokens,
    cacheWriteTokens,
    cacheReadTokens,
    outputTokens: usage.output_tokens,
  };
}

export function toModelError(err: unknown): ModelError {
  if (err instanceof Anthropic.APIUserAbortError) return new ModelError(false, null);
  if (err instanceof Anthropic.APIConnectionError) return new ModelError(true, null);
  if (err instanceof Anthropic.APIError) {
    const status = typeof err.status === 'number' ? err.status : null;
    return new ModelError(status === 429 || (status !== null && status >= 500), status);
  }
  return new ModelError(false, null);
}

function fromApiBlock(block: Anthropic.ContentBlock): ModelBlock {
  if (block.type === 'text') return { type: 'text', text: block.text };
  if (block.type === 'tool_use') {
    return { type: 'tool_use', id: block.id, name: block.name, input: block.input };
  }
  return { type: 'opaque', raw: block };
}

function toApiMessage(message: ModelMessage): Anthropic.MessageParam {
  if (message.role === 'user') {
    return {
      role: 'user',
      content: message.content.map((block) =>
        block.type === 'text'
          ? block
          : {
              type: 'tool_result' as const,
              tool_use_id: block.toolUseId,
              content: block.content,
              is_error: block.isError,
            },
      ),
    };
  }
  return {
    role: 'assistant',
    content: message.content.map((block) =>
      // Opaque blocks only ever come from fromApiBlock above.
      block.type === 'opaque' ? (block.raw as Anthropic.ContentBlockParam) : block,
    ),
  };
}
