// How the plan came about, short enough to read at a glance: the steps from the trace with their
// times, the counts in words, and the total.
import type { TurnTrace } from '@wayfinder/shared';
import { STEP_FAILED, TRIED_AGAIN, countsInWords, turnTotal } from '../lib/copy';
import { Icon } from '../ui/Icon';
import { planSteps, type PlanStep } from './planSteps';
import type { Solved } from './types';

function StepRow({ step }: { step: PlanStep }) {
  return (
    <li className={step.ok ? 'wf-step' : 'wf-step wf-step--failed'}>
      <Icon name={step.ok ? 'check' : 'warning'} size={16} />
      <span>
        {step.label}
        {step.retry && <span className="wf-step-word"> {TRIED_AGAIN}</span>}
        {step.ok ? (
          <span className="wf-sr-only"> ok</span>
        ) : (
          <span className="wf-step-word"> {STEP_FAILED}</span>
        )}
      </span>
      {step.time && <span className="wf-step-time"> {step.time}</span>}
    </li>
  );
}

export function StepList(props: {
  answer: Solved;
  /** Every answer of today's server has one. Without it, only the counts are shown. */
  trace: TurnTrace | undefined;
}) {
  const { answer, trace } = props;
  const steps = trace ? planSteps(trace) : [];
  return (
    <>
      {steps.length > 0 && (
        <ol className="wf-steps" aria-label="Planning steps">
          {steps.map((step, i) => (
            <StepRow key={i} step={step} />
          ))}
        </ol>
      )}
      <p className="wf-counts">{countsInWords(answer.counts, answer.kind === 'plan')}</p>
      {trace && <p className="wf-counts">{turnTotal(trace)}</p>}
    </>
  );
}
