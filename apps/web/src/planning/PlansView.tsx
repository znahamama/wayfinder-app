// The Plans layout, in the order in which people decide: where to, how long it takes and what there
// is to know about it, which plans there are, then in a box of its own what happens on the way, and
// at the end, quiet, what is met, where the times come from and how the plan was chosen. This is also the order on the screen and of the Tab key: no
// style moves a block. Used for the winner and its alternatives, and for one option of a no-plan
// answer (then without a selector).
import { useId, type ReactNode, type Ref } from 'react';
import { OPEN_REQUIREMENTS, ROUTE_SOURCE, YOUR_TRIP, comparedWithFirst } from '../lib/copy';
import { openLines, sortRequirements } from '../lib/requirements';
import type { StopFocus } from '../map/planningMap';
import { RememberThis } from '../preferences/RememberThis';
import { HowWeChose } from './HowWeChose';
import { Itinerary, type LookedAtBy } from './Itinerary';
import { PlanNotices } from './PlanNotices';
import { PlanSummary } from './PlanSummary';
import { PreferenceLines, RequirementLines } from './RequirementLines';
import { RequirementStatus } from './RequirementStatus';
import type { ShownPlan, Solved } from './types';
import { TripHead } from './TripHead';
import { whyFirst } from './whyFirst';

export function PlansView(props: {
  answer: Solved;
  plan: ShownPlan;
  titleRef?: Ref<HTMLHeadingElement>;
  /** OptimizeMenu, while plans can still be ranked again. */
  optimize?: ReactNode;
  /** PlanSelector, when there is more than one plan. */
  selector?: ReactNode;
  /** Banners about ranking again: stale, rate limited, failed. */
  rankingNotice?: ReactNode;
  /** The server's own words on a ranking for which nothing fits. */
  rankingDetails?: string | null | undefined;
  /** The stop the user is looking at, on the map or in the itinerary. */
  focus?: StopFocus | null;
  onHoverStop?: (index: number, on: boolean) => void;
  /** The drive that the user is looking at in the itinerary. */
  onLeg?: (index: number, by: LookedAtBy, on: boolean) => void;
}) {
  const { answer, plan } = props;
  const { variant } = plan;
  const tripTitle = useId();
  const winner = plan.kind === 'winner' && answer.kind === 'plan' ? answer : null;
  const { open } = sortRequirements(variant.constraintSummary);
  const lines = openLines(open, variant.warnings);
  // What the page says already is not said again under its requirement.
  const said = new Set([...variant.warnings, ...lines.map(({ text }) => text)]);
  const unsaid = open.map(({ note, ...item }) =>
    note && !said.has(note) ? { ...item, note } : item,
  );
  const asked = unsaid.filter(({ preference }) => !preference);
  const summary =
    plan.kind === 'alternative' && 'summary' in variant && typeof variant.summary === 'string'
      ? variant.summary
      : null;
  return (
    <div className="wf-plans">
      <TripHead ref={props.titleRef} variant={variant} aside="Leaving now" />
      <PlanSummary variant={variant} timeZone={answer.timeZone}>
        <PlanNotices
          variant={variant}
          open={lines}
          notes={answer.notes}
          allStopsRequired={
            answer.kind === 'plan' && answer.objective === 'fewest_stops' && answer.allStopsRequired
          }
        />
        <PreferenceLines constraints={unsaid} />
      </PlanSummary>
      {props.optimize}
      {props.rankingNotice}
      {props.selector}
      <section className="wf-your-trip" aria-labelledby={tripTitle}>
        <h3 id={tripTitle} className="wf-section-title">
          {YOUR_TRIP}
        </h3>
        <Itinerary
          variant={variant}
          timeZone={answer.timeZone}
          focus={props.focus ?? null}
          {...(props.onHoverStop && { onHoverStop: props.onHoverStop })}
          {...(props.onLeg && { onLeg: props.onLeg })}
        />
      </section>
      <div className="wf-plan-end">
        <RequirementStatus key={variant.proposalId} constraints={variant.constraintSummary} />
        <RememberThis />
        <p className="wf-source">{ROUTE_SOURCE[variant.route.source]}</p>
        <HowWeChose
          answer={answer}
          source={variant.route.source}
          first={answer.kind === 'plan' ? whyFirst(answer, plan) : undefined}
          comparison={summary === null ? undefined : comparedWithFirst(summary)}
          why={winner?.why}
          explanation={winner?.explanation}
        >
          <RequirementLines constraints={asked} label={OPEN_REQUIREMENTS} />
          {props.rankingDetails && <p>{props.rankingDetails}</p>}
        </HowWeChose>
      </div>
    </div>
  );
}
