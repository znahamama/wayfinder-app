// "From your preferences": what a plan used that the request does not say. Never folded away.
import { useId, type ReactNode } from 'react';
import type { ConstraintSummary, PreferenceKey } from '@wayfinder/shared';
import { Button } from '../ui/Button';
import { usePreferenceActions } from './PreferenceActions';

export function FromPreferences(props: {
  /** Only those that come from a preference. */
  items: readonly ConstraintSummary[];
  /** Planning without them is the one thing to do here. */
  isMain?: boolean;
  children: ReactNode;
}) {
  const actions = usePreferenceActions();
  const title = useId();
  const { items } = props;
  if (items.length === 0) return null;
  const used = items.flatMap(({ preference }) => preference ?? []);
  const blocking = items.filter(({ preference: p }) => p && actions?.blockedBy.includes(p));
  // Only the reason is left out, so that the others still count for the trip.
  const some = blocking.length > 0 && blocking.length < items.length;
  const keys: PreferenceKey[] = some
    ? blocking.flatMap(({ preference }) => preference ?? [])
    : used;
  const what = some
    ? blocking.map(({ label }) => `"${label}"`).join(' and ')
    : used.length === 1
      ? 'it'
      : 'them';
  return (
    <section className="wf-from-preferences" aria-labelledby={title}>
      <h3 id={title}>From your preferences</h3>
      {props.children}
      {actions && (
        <Button
          variant={props.isMain ? 'primary' : 'secondary'}
          onClick={() => actions.planWithout(keys)}
        >
          Plan again without {what}
        </Button>
      )}
    </section>
  );
}
