// "How we chose", one quiet line at the end that opens in place: why this plan, the steps with their
// times and the counts, then the rest in "Technical details". The counts are counts, never estimates.
// The reasons and the places not chosen are templates of the server, with their wording kept.
import type { ReactNode } from 'react';
import type { RejectedCandidate, RouteSource } from '@wayfinder/shared';
import {
  CALCULATED_NOT_GUESSED,
  HOW_WE_CHOSE,
  REAL_PLACES,
  STEP_TIMES_NOTE,
  TECHNICAL_DETAILS,
  aiReadRequest,
  bestChecked,
  combinationsCompared,
  wholeTurn,
} from '../lib/copy';
import { fromRequest } from '../lib/requirements';
import { TracePanel } from '../TracePanel';
import { Icon } from '../ui/Icon';
import { PlaceName } from './PlaceName';
import { revealGrown } from '../ui/reveal';
import { StepList } from './StepList';
import type { Solved } from './types';

export function NotChosen({
  rejected,
  notCompared = [],
}: {
  rejected: readonly RejectedCandidate[];
  notCompared?: readonly string[] | undefined;
}) {
  if (rejected.length === 0) return null;
  return (
    <details className="wf-not-chosen">
      <summary>Not chosen ({rejected.length})</summary>
      <ul>
        {rejected.map(({ label, name, explanation }, i) => (
          <li key={i}>
            {label}: {explanation}
            <br />
            <PlaceName name={name} />
          </li>
        ))}
        {notCompared.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </details>
  );
}

export function HowWeChose(props: {
  answer: Solved;
  /** The route source of the plan shown. None when no plan was shown. */
  source?: RouteSource | undefined;
  /** One sentence on why this plan. None where the page already gives the reason. */
  first?: string | undefined;
  why?: readonly string[];
  /** The winner's explanation, verbatim. No other plan has one. */
  explanation?: string | undefined;
  /** Against the first plan, for another one. */
  comparison?: string | undefined;
  /** What the page says in short, here word for word. */
  children?: ReactNode;
}) {
  const { answer } = props;
  return (
    <details
      className="wf-how"
      onToggle={({ currentTarget }) => currentTarget.open && void revealGrown(currentTarget)}
    >
      <summary>
        <Icon name="info" size={16} />
        <span>{HOW_WE_CHOSE}</span>
        <span className="wf-expand">
          <Icon name="chevron" size={16} />
        </span>
      </summary>
      <div className="wf-how-body">
        <div className="wf-how-short">
          {props.first && <p className="wf-how-first">{props.first}</p>}
          {props.comparison && <p>{props.comparison}</p>}
          {props.children}
          <StepList answer={answer} trace={answer.trace} />
        </div>
        <details className="wf-technical">
          <summary>{TECHNICAL_DETAILS}</summary>
          <ul className="wf-how-facts">
            {props.explanation && <li>{props.explanation}</li>}
            <li>{aiReadRequest(fromRequest(answer.constraintSummary).length)}</li>
            <li>{REAL_PLACES}</li>
            <li>{combinationsCompared(answer.counts.evaluated)}</li>
            {props.source && <li>{bestChecked(answer.counts.verified, props.source)}</li>}
          </ul>
          {props.why && props.why.length > 0 && (
            <ul className="wf-how-why">
              {props.why.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          )}
          <p className="wf-quiet-note">{wholeTurn(answer.trace.mapsCalls)}</p>
          {answer.trace.toolCalls.length > 0 && <p className="wf-quiet-note">{STEP_TIMES_NOTE}</p>}
          <NotChosen rejected={answer.rejected} notCompared={answer.notCompared} />
          <TracePanel trace={answer.trace} />
          <p className="wf-quiet-note">{CALCULATED_NOT_GUESSED}</p>
        </details>
      </div>
    </details>
  );
}
