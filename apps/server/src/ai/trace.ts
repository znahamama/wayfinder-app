// What one turn did, for the response and for one log line. Nothing here may hold user text,
// place names, queries, refs or coordinates.
import { randomUUID } from 'node:crypto';
import type { TurnTrace } from '@wayfinder/shared';
import { noMapsCalls } from '../maps/counting.js';
import type { ModelTurn, ModelUsage } from './model/types.js';
import { PROMPT_VERSION } from './prompts/planner.js';
import { ToolArgs, isToolName } from './tools/definitions.js';

export interface ModelPrices {
  inputUsdPerMtok: number;
  /** For input tokens written to the 5-minute prompt cache, and read from it. */
  cacheWriteUsdPerMtok: number;
  cacheReadUsdPerMtok: number;
  outputUsdPerMtok: number;
}

/** Cost of reported usage, to a millionth of a dollar. */
export function estimateCostUsd(usage: ModelUsage, prices: ModelPrices): number {
  const { inputTokens, cacheWriteTokens, cacheReadTokens, outputTokens } = usage;
  const cost =
    (inputTokens - cacheWriteTokens - cacheReadTokens) * prices.inputUsdPerMtok +
    cacheWriteTokens * prices.cacheWriteUsdPerMtok +
    cacheReadTokens * prices.cacheReadUsdPerMtok +
    outputTokens * prices.outputUsdPerMtok;
  return Number((cost / 1_000_000).toFixed(6));
}

type ToolTrace = TurnTrace['toolCalls'][number];

export class TraceRecorder {
  readonly traceId = randomUUID();
  modelCalls = 0;
  mergedDuplicates = 0;
  /** Every maps request of the turn. NavigationService.counting adds to it. */
  readonly mapsCalls = noMapsCalls();
  private readonly started = performance.now();
  private readonly toolCalls: ToolTrace[] = [];
  private readonly argShapes: Record<string, number>[] = [];
  private readonly modelLatenciesMs: number[] = [];
  private readonly usage: ModelUsage = {
    inputTokens: 0,
    cacheWriteTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
  };

  constructor(
    private readonly model: string,
    private readonly prices: ModelPrices,
  ) {}

  modelTurn(turn: ModelTurn): void {
    this.modelLatenciesMs.push(turn.latencyMs);
    this.usage.inputTokens += turn.usage.inputTokens;
    this.usage.cacheWriteTokens += turn.usage.cacheWriteTokens;
    this.usage.cacheReadTokens += turn.usage.cacheReadTokens;
    this.usage.outputTokens += turn.usage.outputTokens;
  }

  toolCall(name: string, input: unknown, latencyMs: number, errorCode?: string): void {
    this.toolCalls.push({
      // The model controls the name, so only names from the registry are recorded.
      name: isToolName(name) ? name : 'unknown_tool',
      ok: errorCode === undefined,
      latencyMs: Math.round(latencyMs),
      errorCode,
    });
    this.argShapes.push(argShape(name, input));
  }

  /** A copy, so work that finishes after the deadline cannot change it. */
  snapshot(): TurnTrace {
    const { inputTokens, outputTokens } = this.usage;
    return {
      traceId: this.traceId,
      promptVersion: PROMPT_VERSION,
      model: this.model,
      modelCalls: this.modelCalls,
      toolCalls: structuredClone(this.toolCalls),
      merged_duplicates: this.mergedDuplicates,
      mapsCalls: { ...this.mapsCalls },
      latencyMs: Math.round(performance.now() - this.started),
      inputTokens,
      outputTokens,
      estimatedCostUsd: estimateCostUsd(this.usage, this.prices),
      // Every finished call reports its usage; one that failed or was cut off does not.
      usageComplete: this.modelLatenciesMs.length === this.modelCalls,
    };
  }

  logFields() {
    const { cacheWriteTokens, cacheReadTokens } = this.usage;
    return {
      ...this.snapshot(),
      cacheWriteTokens,
      cacheReadTokens,
      argShapes: this.argShapes,
      modelLatenciesMs: this.modelLatenciesMs,
    };
  }
}

/** Known argument names with their lengths. Names the model invented are only counted. */
export function argShape(name: string, input: unknown): Record<string, number> {
  const known = isToolName(name) ? Object.keys(ToolArgs[name].shape) : [];
  const shape: Record<string, number> = {};
  let unknownKeys = 0;
  for (const [key, value] of Object.entries(typeof input === 'object' && input ? input : {})) {
    if (!known.includes(key)) unknownKeys += 1;
    else shape[key] = typeof value === 'string' || Array.isArray(value) ? value.length : 0;
  }
  return unknownKeys > 0 ? { ...shape, unknownKeys } : shape;
}
