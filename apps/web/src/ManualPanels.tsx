import type { ReactNode } from 'react';
import { Button } from './ui/Button';

/**
 * The manual destination, route and stop controls. They work on the user's own picks, so while the
 * map shows an assistant plan they are replaced by one explicit way back.
 */
export function ManualPanels(props: {
  planShown: boolean;
  /** Discards the assistant plan. The manual route is computed again, because the plan replaced it. */
  onEdit: () => void;
  children: ReactNode;
}) {
  if (!props.planShown) return <>{props.children}</>;
  return (
    <section className="wf-card">
      <Button onClick={props.onEdit}>Edit manually</Button>
      <p className="hint">This discards the assistant plan.</p>
    </section>
  );
}
