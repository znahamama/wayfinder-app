// The requirements that are met, in one quiet line at the end of a plan that opens them. The others
// are with the warnings at the top (PlansView).
import { useId, useState } from 'react';
import type { ConstraintSummary } from '@wayfinder/shared';
import { automaticChecksPassed, requirementsMet } from '../lib/copy';
import { sortRequirements } from '../lib/requirements';
import { Icon } from '../ui/Icon';
import { PreferenceLines, RequirementLines } from './RequirementLines';

export function RequirementStatus({ constraints }: { constraints: readonly ConstraintSummary[] }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const { met, asked, checks, saved } = sortRequirements(constraints);
  const passed = automaticChecksPassed(checks.length);
  return (
    <>
      {met.length + checks.length > 0 && (
        <div>
          <button
            type="button"
            className="wf-met-line"
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => setOpen(!open)}
          >
            <Icon name="check" size={16} />
            <span>{met.length > 0 ? requirementsMet(met.length, asked) : passed}</span>
            <span className={open ? 'wf-expand wf-expand--open' : 'wf-expand'}>
              <Icon name="chevron" size={16} />
            </span>
          </button>
          <div className={open ? 'wf-grow wf-grow--open' : 'wf-grow'}>
            <div id={panelId} hidden={!open} className="wf-met-details">
              <RequirementLines constraints={met} />
              {met.length > 0 && checks.length > 0 && <p className="wf-quiet-note">{passed}</p>}
              <RequirementLines constraints={checks} label="Automatic checks" />
            </div>
          </div>
        </div>
      )}
      {/* What the user did not ask for this time is never summed up with what they did. */}
      <PreferenceLines constraints={saved} />
    </>
  );
}
