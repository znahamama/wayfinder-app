import type { TurnTrace } from '@wayfinder/shared';

/** What the assistant did. The trace holds no user text, names or locations. */
export function TracePanel({ trace }: { trace: TurnTrace }) {
  return (
    <details className="trace">
      <summary>
        Trace: {(trace.latencyMs / 1000).toFixed(1)} s, model calls: {trace.modelCalls}, tool calls:{' '}
        {trace.toolCalls.length}
      </summary>
      <ol>
        {trace.toolCalls.map((call, i) => (
          <li key={i}>
            <code>{call.name}</code> {call.ok ? 'ok' : `failed (${call.errorCode ?? 'error'})`},{' '}
            {call.latencyMs} ms
          </li>
        ))}
      </ol>
      <p className="hint">
        {trace.model}, {trace.promptVersion}. {trace.inputTokens} input and {trace.outputTokens}{' '}
        output tokens, observed usage about ${trace.estimatedCostUsd.toFixed(4)}
        {!trace.usageComplete && ' (incomplete: a model call ended without reporting its usage)'}.
        ID {trace.traceId}
      </p>
    </details>
  );
}
