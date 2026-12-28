// What was checked for the plan under review, a line for each, in plain words. Only what is met has a
// check. Everything else has the icon and the words that it has on the plans.
import type { ConstraintSummary } from '@wayfinder/shared';
import { WHAT_WAS_CHECKED } from '../lib/copy';
import { isMet, sortRequirements } from '../lib/requirements';
import { FromPreferences } from '../preferences/FromPreferences';
import { STATUS, STRENGTH, TONE } from './RequirementLines';
import { StatusLine } from './StatusLine';

/** Who wanted it. What comes from a saved preference says it in the heading above its lines. */
const WANTED = { must: ', as you asked', prefer: ', as you preferred' } as const;

function words({ strength, status, label, preference }: ConstraintSummary) {
  if (strength === 'unsupported') return `${label} (${STRENGTH[strength]}): Not applied`;
  if (status !== 'satisfied') return `${label} (${STRENGTH[strength]}): ${STATUS[status]}`;
  if (preference) return `${label}, ${STRENGTH[strength]}`;
  if (strength !== 'always') return `${label}${WANTED[strength]}`;
  return (
    <>
      {label}
      <span className="wf-checked-by"> · {STRENGTH[strength]}</span>
    </>
  );
}

function Lines(props: {
  items: readonly ConstraintSummary[];
  label: string;
  /** What the page says already. */
  said: ReadonlySet<string>;
}) {
  if (props.items.length === 0) return null;
  return (
    <ul className="wf-status-list" aria-label={props.label}>
      {props.items.map((item, i) => (
        <li key={i}>
          <StatusLine tone={item.strength === 'unsupported' ? 'notVerified' : TONE[item.status]}>
            {words(item)}
            {item.note && !props.said.has(item.note) && (
              <small className="wf-requirement-note"> {item.note}</small>
            )}
          </StatusLine>
        </li>
      ))}
    </ul>
  );
}

export function Checked(props: {
  constraints: readonly ConstraintSummary[];
  said: ReadonlySet<string>;
}) {
  const { constraints, ...rest } = props;
  // Whether the stops are open is said at each of them (ReviewTrip). A note that is nowhere else stays.
  const atTheStops = ({ kind, status, note }: ConstraintSummary) =>
    kind === 'opening_hours' &&
    (status === 'satisfied' || (status === 'unknown' && (!note || props.said.has(note))));
  const own = constraints.filter((item) => !item.preference && !atTheStops(item));
  const saved = constraints.filter(({ preference }) => preference);
  // What is not in order comes first, then what was asked for, then what the app always checks.
  const { open, met, checks } = sortRequirements(own);
  const savedInOrder = [...saved.filter((item) => !isMet(item)), ...saved.filter(isMet)];
  return (
    <>
      <Lines {...rest} items={[...open, ...met, ...checks]} label={WHAT_WAS_CHECKED} />
      <FromPreferences items={savedInOrder}>
        <Lines {...rest} items={savedInOrder} label="From your preferences" />
      </FromPreferences>
    </>
  );
}
