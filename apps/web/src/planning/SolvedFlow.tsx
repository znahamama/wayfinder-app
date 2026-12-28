// What follows a solved answer: Plans (or the no-plan options), then Review, then Confirmed. Each
// stage puts its one primary action in the shell's action slot. Give it a key per answer: a new
// answer, also from ranking again, starts over at the winner.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PlanVariant } from '@wayfinder/shared';
import { useMapShown, usePublishMap } from '../map/PlanningMapContext';
import type { MapRoute, PlanningMapModel, StopFocus } from '../map/planningMap';
import { DEADLINE_STATUS, PREVIEW_ENDED, PREVIEW_STARTED, RERANKED, chooseWay } from '../lib/copy';
import { formatArrivalTime } from '../lib/format';
import { noPlanReason, optionTitle } from '../lib/noPlan';
import { fullName, planNames } from '../lib/planNames';
import { tripTime } from '../lib/tripTime';
import { ActionSlot } from '../ui/ActionSlot';
import { BackPill } from '../ui/BackSlot';
import { Button } from '../ui/Button';
import { toTop } from '../ui/reveal';
import { ConfirmedAction, ConfirmedView } from './ConfirmedView';
import type { LookedAtBy } from './Itinerary';
import { NoPlanView } from './NoPlanView';
import { OptimizeMenu, RankingNotice, type Ranking } from './OptimizeMenu';
import { PlanSelector } from './PlanSelector';
import { PlansView } from './PlansView';
import { ReviewAction, ReviewView } from './ReviewView';
import type { ShownPlan, Solved } from './types';
import { useConfirm, type Choice } from './useConfirm';
import { useEntrance } from './useEntrance';
import { useStill } from './useStill';
import { useOpenTrip } from '../openTrip';
import { rememberNames } from '../trip/confirmedNames';
import { useTripsOver } from '../tripsOver';

export type SolvedRanking = Ranking & { rankedAgain: boolean };

/** The plans to choose between: the winner and its alternatives, each with its name. */
export function plansOf(answer: Solved): ShownPlan[] {
  if (answer.kind !== 'plan') return [];
  const variants = [answer, ...answer.alternatives];
  const names = planNames(variants);
  return variants.map((variant, i) => ({
    variant,
    kind: i === 0 ? 'winner' : 'alternative',
    label: names[i] ? fullName(names[i]) : '',
  }));
}

/** Above the plans. Where none fits, the ways out stand right under the reason. */
const titleOfWays = (answer: Solved): string | undefined =>
  answer.kind === 'plan' ? chooseWay(1 + answer.alternatives.length) : undefined;

/** "Irving Oil selected, 26 min, arrives 3:56 PM NT, on time". */
export function selectionMessage(plan: ShownPlan, timeZone: string): string {
  const { arrivalIso, departIso } = plan.variant.timing;
  const parts = [
    `${plan.label} selected`,
    tripTime(plan.variant.timing),
    `arrives ${formatArrivalTime(arrivalIso, departIso, timeZone)}`,
  ];
  const { deadline } = plan.variant;
  if (deadline) parts.push(DEADLINE_STATUS[deadline.status].toLowerCase());
  return parts.join(', ');
}

/** A dialog or menu is open, or a list may be: Escape belongs to it. */
function escapeIsTaken(event: KeyboardEvent): boolean {
  return (
    event.defaultPrevented ||
    event.target instanceof HTMLSelectElement ||
    document.querySelector('dialog[open], [role=menu]') !== null
  );
}

export function SolvedFlow(props: {
  answer: Solved;
  ranking: SolvedRanking;
  /** False while History or a trip is open over it. */
  active?: boolean;
  onEdit: () => void;
  /** As `onEdit`, and the cursor is in the words. Without it, the same as `onEdit`. */
  onChangeRequest?: () => void;
  /** The trip saved here is over. Without it, the same as `onEdit`. */
  onTripOver?: () => void;
  onPlanAgain: () => void;
  /** Leaving the plans: a ranking still on its way is dropped. */
  onLeavePlans: () => void;
  onOpenHistory: () => void;
  /** "Plan another trip": to "Where to?". Without it, the same as `onEdit`. */
  onHome?: () => void;
  announce: (message: string) => void;
  onSaving?: (saving: boolean) => void;
  /** The plans are left for Review, or are here again. */
  onReviewing?: (reviewing: boolean) => void;
}) {
  const { answer, ranking, announce, active = true } = props;
  const [selected, setSelected] = useState(0);
  const [option, setOption] = useState<number | null>(null);
  const [reviewing, setReviewing] = useState(false);
  /** The one focused stop of the Plans stage. It belongs to one plan and never outlives it. */
  const [stopFocus, setStopFocus] = useState<(StopFocus & { planId: string }) | null>(null);
  /** The drive under the mouse, which wins, and the one with the focus. Of one plan, as the stop. */
  const [legs, setLegs] = useState<({ planId: string } & Record<LookedAtBy, number | null>) | null>(
    null,
  );
  /** The plan whose route the camera follows. */
  const [flown, setFlown] = useState<string | null>(null);
  const lookAway = () => {
    setFlown(null);
    setStopFocus(null);
    setLegs(null);
  };
  // Without its map a preview is over, or the panel would stay away.
  const mapShown = useMapShown();
  useEffect(() => setFlown(null), [active, mapShown]);
  const openTrip = useOpenTrip();
  /** The user went elsewhere since the last press: the trip is saved, but not opened over that. */
  const left = useRef(false);
  useEffect(
    () => () => {
      left.current = true;
    },
    [active],
  );
  const confirming = useConfirm((tripId, saved, choice) => {
    // The trip screens show these names: the navigation view names only the stop ahead. They have
    // to be there before the trip opens.
    const stops = saved.stops.map(({ name, category }) => ({ name, category: category ?? null }));
    rememberNames(tripId, stops);
    if (choice === 'start' && !left.current) openTrip(tripId);
  });
  const confirm = (chosen: PlanVariant, choice?: Choice) => {
    if (!confirming.saving) left.current = false;
    confirming.confirm(chosen, choice);
  };

  const { onSaving } = props;
  useEffect(() => {
    onSaving?.(confirming.saving !== false);
    return () => onSaving?.(false);
  }, [confirming.saving]);

  // The trip saved here has ended: "Trip saved" and "Start trip" are no longer true.
  const tripsOver = useTripsOver();
  const ended = confirming.tripId !== null && tripsOver.ids.has(confirming.tripId);
  useEffect(() => {
    if (ended) (props.onTripOver ?? props.onEdit)();
  }, [ended]);

  const listed = plansOf(answer);
  const openOption =
    answer.kind === 'no_feasible_plan' && option !== null ? answer.options[option] : null;
  const plans: ShownPlan[] = openOption
    ? [{ variant: openOption, kind: 'option', label: optionTitle(openOption, answer.timeZone) }]
    : listed;
  const index = openOption ? 0 : selected;
  const plan = plans[index] ?? null;

  useEffect(() => {
    if (ranking.rankedAgain) announce(RERANKED);
    else if (answer.kind === 'no_feasible_plan') {
      announce(noPlanReason(answer).headline);
    }
    // Once for each answer: this component has a key per answer.
  }, []);

  // A new answer has the focus on its heading: Tab goes on from there. The button that was pressed is
  // gone. Coming back from Review, History or a trip does not move the focus.
  // Ranking again keeps it on the menu of the order, where the choice was made (OptimizeMenu.tsx).
  const title = useRef<HTMLHeadingElement>(null);
  const order = useRef<HTMLSelectElement>(null);
  useLayoutEffect(() => {
    const next = ranking.rankedAgain ? order : title;
    if (active) next.current?.focus({ preventScroll: true });
  }, []);
  // The plans, an option, Review and "Trip saved" each open at the top. Under History or a trip the
  // App does it when they are seen again.
  useLayoutEffect(() => {
    if (active) toTop();
  }, [option, reviewing, confirming.tripId]);

  const [list, holdList] = useStill(selected);
  const select = (to: number) => {
    const target = plans[to];
    if (!target || to === index) return;
    holdList();
    setSelected(to);
    lookAway();
    announce(selectionMessage(target, answer.timeZone));
  };

  // The map shows the plans to choose from; from Review on, only the plan under review. A preview starts
  // from both, and leads back to where it started.
  const publish = usePublishMap();
  const latestSelect = useRef(select);
  useEffect(() => {
    latestSelect.current = select;
  });
  const settled = reviewing || confirming.tripId !== null;
  const { onReviewing } = props;
  useLayoutEffect(() => {
    onReviewing?.(settled);
    return () => onReviewing?.(false);
  }, [settled]);
  const planId = plan?.variant.proposalId ?? '';
  const focus = !settled && stopFocus?.planId === planId ? stopFocus : null;
  const saved = confirming.tripId !== null;
  const flying = active && mapShown && !saved && flown === planId;
  const pinStop = (i: number) => {
    setFlown(null);
    setStopFocus({ planId, pinned: { index: i }, hovered: null });
  };
  const hoverStop = (i: number, on: boolean) =>
    setStopFocus((now) => {
      const mine = now?.planId === planId ? now : { planId, pinned: null, hovered: null };
      if (on) return mine.hovered === i ? now : { ...mine, hovered: i };
      return mine.hovered === i ? { ...mine, hovered: null } : now;
    });
  const leg = !settled && legs?.planId === planId ? (legs.hovered ?? legs.focused) : null;
  const lookAtLeg = (i: number, by: LookedAtBy, on: boolean) =>
    setLegs((now) => {
      const mine = now?.planId === planId ? now : { planId, hovered: null, focused: null };
      if (on) return mine[by] === i ? now : { ...mine, [by]: i };
      return mine[by] === i ? { ...mine, [by]: null } : now;
    });
  const unpin = () => setStopFocus((now) => (now?.pinned ? { ...now, pinned: null } : now));
  const fly = (on: boolean) => {
    setFlown(on ? planId : null);
    if (on) unpin();
  };
  const flew = useRef(false);
  useEffect(() => {
    if (flew.current !== flying) announce(flying ? PREVIEW_STARTED : PREVIEW_ENDED);
    flew.current = flying;
  }, [flying]);
  const pinned = focus?.pinned != null;
  useEffect(() => {
    if (!pinned && !flying) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || escapeIsTaken(event)) return;
      setFlown(null);
      unpin();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [pinned, flying]);

  // Once for each answer of the assistant. One that comes under History or a trip is not seen new, and
  // ranking again shows the same plans.
  const entering = useEntrance(active && !ranking.rankedAgain);

  const map = useMemo<PlanningMapModel>(() => {
    const shown = settled ? (plan ? [plan] : []) : plans;
    const routes = shown.map(({ variant, label }): MapRoute => {
      const name = variant.stops.at(-1)?.name;
      return {
        key: variant.proposalId,
        encodedPolyline: variant.route.encodedPolyline,
        waypoints: variant.route.waypoints,
        arrivalIso: variant.timing.arrivalIso,
        departIso: variant.timing.departIso,
        tripTime: tripTime(variant.timing),
        label,
        ...(name !== undefined && { destinationName: name }),
        stops: variant.stops.slice(0, -1),
        places: variant.stops,
      };
    });
    return {
      routes,
      selected: settled ? 0 : index,
      timeZone: answer.timeZone,
      focus,
      leg,
      flying,
      entering,
      ...(active && plan && !saved && { onFly: fly }),
      ...(!settled && {
        onSelect: (i: number) => latestSelect.current(i),
        onStop: pinStop,
        onClear: unpin,
      }),
    };
    // plans and plan follow from these.
  }, [answer, option, index, settled, saved, active, focus, leg, flying, entering]);
  useEffect(() => publish(map), [map]);
  useEffect(() => () => publish(null), []);

  const fewest =
    answer.kind === 'plan' && answer.objective === 'fewest_stops' && answer.allStopsRequired;
  // Without a plan or an option there is nothing to put in another order.
  const hasWays = answer.kind === 'plan' || answer.options.length > 0;
  const canRank = confirming.tripId === null && hasWays;
  const optimize = canRank && (
    <OptimizeMenu
      ref={order}
      title={titleOfWays(answer)}
      solveId={answer.solveId}
      objective={answer.objective}
      ranking={ranking}
    />
  );
  const rankingNotice = <RankingNotice ranking={ranking} onPlanAgain={props.onPlanAgain} />;

  if (confirming.tripId) {
    return (
      <>
        <ConfirmedView />
        <ActionSlot>
          <ConfirmedAction
            tripId={confirming.tripId}
            onOpenHistory={props.onOpenHistory}
            onHome={props.onHome ?? props.onEdit}
          />
        </ActionSlot>
      </>
    );
  }

  if (plan && reviewing) {
    return (
      <>
        <ReviewView
          variant={plan.variant}
          timeZone={answer.timeZone}
          notes={answer.notes}
          allStopsRequired={fewest}
        />
        <BackPill
          label="Back to plans"
          disabled={confirming.saving !== false}
          onClick={() => {
            props.onLeavePlans();
            confirming.clearError();
            lookAway();
            setReviewing(false);
          }}
        />
        <ActionSlot>
          <ReviewAction
            variant={plan.variant}
            timeZone={answer.timeZone}
            confirming={{ ...confirming, confirm }}
            onPlanAgain={props.onPlanAgain}
          />
        </ActionSlot>
      </>
    );
  }

  const review = (
    <Button
      variant="primary"
      disabled={ranking.reranking}
      onClick={() => {
        props.onLeavePlans();
        lookAway();
        setReviewing(true);
      }}
    >
      Review trip
    </Button>
  );

  if (answer.kind === 'no_feasible_plan' && !openOption) {
    return (
      <NoPlanView
        answer={answer}
        titleRef={title}
        onOpen={(i) => {
          setOption(i);
          const opened = answer.options[i];
          if (opened) announce(`${optionTitle(opened, answer.timeZone)}. Plan opened`);
        }}
        onChangeRequest={props.onChangeRequest ?? props.onEdit}
        optimize={optimize}
        rankingNotice={rankingNotice}
        rankingDetails={ranking.rerankDetails}
      />
    );
  }

  if (!plan) return null;
  return (
    <>
      <PlansView
        answer={answer}
        titleRef={title}
        plan={plan}
        focus={focus}
        onHoverStop={hoverStop}
        onLeg={lookAtLeg}
        optimize={openOption ? null : optimize}
        rankingNotice={openOption ? null : rankingNotice}
        rankingDetails={openOption ? null : ranking.rerankDetails}
        selector={
          plans.length > 1 && (
            <PlanSelector
              ref={list}
              plans={plans}
              selected={index}
              timeZone={answer.timeZone}
              onSelect={select}
            />
          )
        }
      />
      <ActionSlot>
        {review}
        {openOption && (
          <Button
            onClick={() => {
              setOption(null);
              lookAway();
            }}
          >
            Back to options
          </Button>
        )}
      </ActionSlot>
    </>
  );
}
