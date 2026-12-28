// What the cards have in common on which something is decided while driving: one sentence with what it
// costs, one line that it is not for the driver, and "Details" with everything else, word for word.
import type { ReactNode } from 'react';
import { Icon } from '../ui/Icon';
import { revealGrown } from '../ui/reveal';
import type { Outcome } from './tripWords';

export const NOT_WHILE_DRIVING = 'Not while driving. Ask a passenger or stop first.';
export const DETAILS = 'Details';

/** `changed`: the figures are other ones than the user decided about. That is said at once. */
export function CostLine(props: { outcome: Outcome; changed?: string | null; alert?: boolean }) {
  const { lead, late, end } = props.outcome;
  return (
    <p className="wf-trip-sentence" role={props.alert ? 'alert' : undefined}>
      {props.changed && <strong>{props.changed} </strong>}
      {lead}
      {late && <strong className="wf-trip-late">{late}</strong>}
      {end}
    </p>
  );
}

export const NotWhileDriving = () => <p className="wf-trip-hint">{NOT_WHILE_DRIVING}</p>;

export function Details({ children }: { children: ReactNode }) {
  return (
    <details
      className="wf-trip-details"
      onToggle={({ currentTarget }) => currentTarget.open && void revealGrown(currentTarget)}
    >
      <summary>
        {DETAILS}
        <span className="wf-expand">
          <Icon name="chevron" size={16} />
        </span>
      </summary>
      <div className="wf-trip-details-body">{children}</div>
    </details>
  );
}
