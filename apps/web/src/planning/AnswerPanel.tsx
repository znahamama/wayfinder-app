// What the assistant says when it did not plan: a fallback, or a request it cannot plan. Focus moves
// here when the answer arrives, and that is its announcement. So it is not a live region, or a
// screen reader would say it twice.
import { useId, type Ref } from 'react';
import type { PlanTurnResponse } from '@wayfinder/shared';
import { AI_TIMEOUT } from '../lib/copy';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import type { PlanningMode } from './ModeSwitch';

export type UnplannedAnswer = Extract<PlanTurnResponse, { kind: 'fallback' | 'cannot_plan' }>;

export function AnswerPanel(props: {
  answer: UnplannedAnswer;
  mode: PlanningMode;
  onRetry: () => void;
  onManual: () => void;
  ref?: Ref<HTMLDivElement>;
}) {
  const { answer, mode } = props;
  const message = useId();
  const timedOut = answer.kind === 'fallback' && answer.reason === 'ai_timeout';
  return (
    <div
      ref={props.ref}
      role="group"
      tabIndex={-1}
      aria-labelledby={message}
      className="wf-answer-panel"
    >
      <div className="wf-answer-message">
        <Icon name="info" size={20} />
        <p id={message}>{timedOut ? AI_TIMEOUT : answer.message}</p>
      </div>
      {/* In "Describe your trip" the composer right below shows the request. */}
      {answer.kind === 'fallback' && mode === 'manual' && (
        <p className="wf-card wf-request-text wf-answer-quote">{answer.preservedText}</p>
      )}
      {answer.kind === 'fallback' && <Button onClick={props.onRetry}>Try AI again</Button>}
      {answer.kind === 'cannot_plan' && mode === 'describe' && (
        <Button onClick={props.onManual}>Pick stops yourself</Button>
      )}
    </div>
  );
}
