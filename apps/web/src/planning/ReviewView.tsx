// The last check before driving: where to, how long it takes, everything there is to know about it,
// the trip, and what was checked. Every sentence of the server is verbatim, always in view, and said
// once. The two ways to confirm stay in view at the bottom, with what went wrong above them.
import type { ReactNode } from 'react';
import type { PlanVariant } from '@wayfinder/shared';
import { finalProblem, isPlanGone } from '../confirmation';
import { ErrorNotice } from '../ErrorNotice';
import {
  ALL_STOPS_REQUIRED,
  PLAN_AGAIN,
  PLAN_EXPIRED,
  ROUTE_SOURCE,
  WHAT_TO_KNOW,
  nothingSavedYet,
  preferenceNotMet,
} from '../lib/copy';
import { formatTime } from '../lib/format';
import { CreditLine } from '../photos/PhotoCredit';
import { useLoaded } from '../photos/useLoaded';
import { usePlacePhoto } from '../photos/usePlacePhoto';
import { PreferenceActionsContext } from '../preferences/PreferenceActions';
import { Banner } from '../ui/Banner';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { MediaImg } from '../ui/MediaSlot';
import { Checked } from './Checked';
import { PlanSummary } from './PlanSummary';
import { ReviewTrip } from './ReviewTrip';
import { StatusLine } from './StatusLine';
import { TripTitle } from './TripHead';
import type { Confirming } from './useConfirm';

/** The destination, with its photo as soon as there is one. Without it the name has all the room. */
function ReviewHead({ variant }: { variant: PlanVariant }) {
  const destination = variant.stops.at(-1);
  // The size that the plans show too, so that it is asked for once.
  const { observe, image, photo } = usePlacePhoto(destination ?? { ref: '', name: '' }, 'large');
  const shown = useLoaded(image?.src);
  return (
    <header ref={observe} className="wf-review-head">
      <div className="wf-review-title">
        <p className="wf-trip-aside">Review your trip</p>
        <TripTitle variant={variant} />
        {shown && photo && <CreditLine credit={photo} />}
      </div>
      {shown && image && (
        <span className="wf-review-photo">
          <MediaImg image={image} />
        </span>
      )}
    </header>
  );
}

export function ReviewView(props: {
  variant: PlanVariant;
  timeZone: string;
  notes: readonly string[];
  allStopsRequired?: boolean;
}) {
  const { variant, timeZone } = props;
  // A wish that is not met is no danger, and it is with the other requirements below the trip.
  const isBelow = (warning: string) =>
    variant.constraintSummary.some(({ label }) => warning.startsWith(preferenceNotMet(label)));
  // The server repeats what to check among the warnings, and a warning among the notes.
  const warnings = new Set([
    ...(variant.checkBeforeConfirm ?? []),
    ...variant.warnings.filter((warning) => !isBelow(warning)),
  ]);
  const notes = new Set([
    ...props.notes,
    ...(variant.note ? [variant.note] : []),
    ...(props.allStopsRequired ? [ALL_STOPS_REQUIRED] : []),
  ]);
  for (const warning of warnings) notes.delete(warning);
  return (
    <div className="wf-review">
      <ReviewHead variant={variant} />
      <PlanSummary variant={variant} timeZone={timeZone} />
      {warnings.size + notes.size > 0 && (
        <ul className="wf-know" aria-label={WHAT_TO_KNOW}>
          {[...warnings].map((warning) => (
            <li key={warning} className="wf-know-warning">
              <Icon name="warning" size={20} />
              <span>{warning}</span>
            </li>
          ))}
          {[...notes].map((note) => (
            <li key={note}>
              <StatusLine tone="note">{note}</StatusLine>
            </li>
          ))}
        </ul>
      )}
      <ReviewTrip variant={variant} timeZone={timeZone} />
      <div className="wf-review-end">
        {/* Planning again belongs to the plans, not to the last look at one of them. */}
        <PreferenceActionsContext value={null}>
          <Checked
            constraints={variant.constraintSummary}
            said={new Set([...warnings, ...notes])}
          />
        </PreferenceActionsContext>
        <p className="wf-source">{ROUTE_SOURCE[variant.route.source]}</p>
      </div>
    </div>
  );
}

/** The action slot of Review: what went wrong, or else what is true until then, and two buttons. */
export function ReviewAction(props: {
  variant: PlanVariant;
  timeZone: string;
  confirming: Confirming;
  onPlanAgain: () => void;
}) {
  const { variant, confirming } = props;
  const { saving, error } = confirming;
  const final = error && finalProblem(error.code);
  const gone = Boolean(final);
  let problem: ReactNode = null;
  if (error && isPlanGone(error.code)) {
    problem = (
      <Banner tone="warning" action={<Button onClick={props.onPlanAgain}>{PLAN_AGAIN}</Button>}>
        {PLAN_EXPIRED}
      </Banner>
    );
  } else if (final) problem = <Banner tone="warning">{final}</Banner>;
  else if (error) {
    problem = <ErrorNotice error={error} onRetry={() => confirming.confirm(variant)} />;
  }
  return (
    <>
      {problem}
      {/* After a failed try it is not certain that nothing was saved. */}
      {!error && (
        <p className="wf-held">{nothingSavedYet(formatTime(variant.expiresAt, props.timeZone))}</p>
      )}
      <Button
        variant="primary"
        disabled={saving !== false || gone}
        aria-busy={saving === 'start' || undefined}
        onClick={() => confirming.confirm(variant, 'start')}
      >
        {saving === 'start' ? 'Saving…' : 'Confirm and start'}
      </Button>
      <Button
        disabled={saving !== false || gone}
        aria-busy={saving === 'save' || undefined}
        onClick={() => confirming.confirm(variant, 'save')}
      >
        {saving === 'save' ? 'Saving…' : 'Save for later'}
      </Button>
    </>
  );
}
