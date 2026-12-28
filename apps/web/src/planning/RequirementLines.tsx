// Requirements word for word: each with who wanted it, its status and the server's note, as a line with
// an icon. The short lines at the top of a plan are made in lib/requirements.ts.
import type { ConstraintSummary } from '@wayfinder/shared';
import { FromPreferences } from '../preferences/FromPreferences';
import type { StatusTone } from '../lib/copy';
import { StatusLine } from './StatusLine';

export const STATUS: Record<ConstraintSummary['status'], string> = {
  satisfied: 'Met',
  not_satisfied: 'Not met',
  unknown: 'Unknown',
  not_applied: 'Not judged',
};
export const STRENGTH: Record<ConstraintSummary['strength'], string> = {
  must: 'required',
  prefer: 'preferred',
  always: 'always checked',
  unsupported: 'not supported',
};
export const TONE: Record<ConstraintSummary['status'], StatusTone> = {
  satisfied: 'ok',
  not_satisfied: 'problem',
  unknown: 'unknown',
  not_applied: 'notVerified',
};

/** What was asked for, and apart from it what came from the saved preferences. */
export function RequirementLines(props: {
  constraints: readonly ConstraintSummary[];
  label?: string | undefined;
}) {
  return (
    <>
      <RequirementList
        constraints={props.constraints.filter((c) => !c.preference)}
        label={props.label}
      />
      <PreferenceLines constraints={props.constraints} />
    </>
  );
}

export function PreferenceLines(props: { constraints: readonly ConstraintSummary[] }) {
  const items = props.constraints.filter((constraint) => constraint.preference);
  return (
    <FromPreferences items={items}>
      <RequirementList constraints={items} label="From your preferences" />
    </FromPreferences>
  );
}

/** How the plan shown does on each: an icon and the same words as before. */
export function RequirementList({
  constraints,
  label: listLabel = 'What was asked for',
}: {
  constraints: readonly ConstraintSummary[];
  label?: string | undefined;
}) {
  if (constraints.length === 0) return null;
  return (
    <ul className="wf-status-list wf-requirements" aria-label={listLabel}>
      {constraints.map(({ status, strength, label, note }, i) => {
        const unsupported = strength === 'unsupported';
        return (
          <li key={i}>
            <StatusLine tone={unsupported ? 'notVerified' : TONE[status]}>
              <span className="wf-requirement">
                <strong>{label}</strong> ({STRENGTH[strength]}):{' '}
                {unsupported ? 'Not applied' : STATUS[status]}
              </span>
              {note && <small className="wf-requirement-note"> {note}</small>}
            </StatusLine>
          </li>
        );
      })}
    </ul>
  );
}
