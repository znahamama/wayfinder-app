// What the trace of an answer says, as rows to read. Pure, so it is tested without a screen. The
// trace has one entry for each tool call, in the order in which they finished. It says nothing about
// when one began, so nothing here is a timeline.
import type { TurnTrace } from '@wayfinder/shared';
import { FOUND_DESTINATION, stepLabel, stepTime } from '../lib/copy';

export interface PlanStep {
  label: string;
  ok: boolean;
  /** The same tool had failed before: this is the assistant trying again. */
  retry: boolean;
  /** Null for a step too short to tell, and where it would leave out the model's own time. */
  time: string | null;
}

/** Of the server: the same call was already running in the same reply. Nothing had failed. */
const DUPLICATE = 'duplicate_call';

export function planSteps({ toolCalls }: Pick<TurnTrace, 'toolCalls'>): PlanStep[] {
  // A search can work and find nothing that fits. The last one that worked led to the answer.
  const found = toolCalls.findLastIndex(({ name, ok }) => name === 'search_places' && ok);
  return toolCalls.map(({ name, ok, latencyMs }, i) => {
    const before = toolCalls.slice(0, i).findLast((call) => call.name === name);
    return {
      label: i === found ? FOUND_DESTINATION : stepLabel(name),
      ok,
      retry: before !== undefined && !before.ok && before.errorCode !== DUPLICATE,
      time: name === 'record_intent' ? null : stepTime(latencyMs),
    };
  });
}
