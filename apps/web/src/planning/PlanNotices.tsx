// Everything plan-level to know about the plan shown, verbatim and never behind a disclosure:
// under the numbers, each with its icon, warnings first. Template text from the server: nothing here is
// parsed or moved into the stops.
import type { PlanVariant } from '@wayfinder/shared';
import { ALL_STOPS_REQUIRED } from '../lib/copy';
import type { OpenLine } from '../lib/requirements';
import { StatusLine } from './StatusLine';

export function PlanNotices(props: {
  /** The plan shown. None where no plan fits: only the notes apply there. */
  variant?: Pick<PlanVariant, 'warnings' | 'note'>;
  /** What is not met or not known, and no warning says. */
  open?: readonly OpenLine[];
  notes: readonly string[];
  /** The existing hint: fewest stops cannot differ from fastest. */
  allStopsRequired?: boolean;
}) {
  const { variant } = props;
  // An option of "no feasible plan" can warn about what the answer already notes.
  const notes = props.notes.filter((note) => !variant?.warnings.includes(note));
  return (
    <div className="wf-plan-notices">
      {variant?.warnings.map((warning) => (
        <StatusLine key={warning} tone="problem">
          {warning}
        </StatusLine>
      ))}
      {props.open?.map(({ text, tone }) => (
        <StatusLine key={text} tone={tone}>
          {text}
        </StatusLine>
      ))}
      {notes.map((note) => (
        <StatusLine key={note} tone="note">
          {note}
        </StatusLine>
      ))}
      {variant?.note && <StatusLine tone="note">{variant.note}</StatusLine>}
      {props.allStopsRequired && <StatusLine tone="note">{ALL_STOPS_REQUIRED}</StatusLine>}
    </div>
  );
}
