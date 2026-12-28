// The choice between the winner and its alternatives: a radio group of boxes with a circle each, so
// that nobody takes them for the stops of one route. From left to right the minutes, the way and one
// tag. Arrow keys move the selection (roving tabindex).
import { useRef, type KeyboardEvent, type Ref } from 'react';
import { chooseWay } from '../lib/copy';
import { formatArrivalTime, formatDistance } from '../lib/format';
import { planNames } from '../lib/planNames';
import { planTag } from '../lib/planTags';
import { tripTime } from '../lib/tripTime';
import { Icon } from '../ui/Icon';
import type { ShownPlan } from './types';

export function PlanSelector(props: {
  plans: readonly ShownPlan[];
  selected: number;
  timeZone: string;
  onSelect: (index: number) => void;
  ref?: Ref<HTMLDivElement>;
}) {
  const { plans, selected } = props;
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const variants = plans.map(({ variant }) => variant);
  const names = planNames(variants);

  function move(event: KeyboardEvent, from: number): void {
    const last = plans.length - 1;
    const to = {
      ArrowRight: from === last ? 0 : from + 1,
      ArrowDown: from === last ? 0 : from + 1,
      ArrowLeft: from === 0 ? last : from - 1,
      ArrowUp: from === 0 ? last : from - 1,
      Home: 0,
      End: last,
    }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    props.onSelect(to);
    buttons.current[to]?.focus({ preventScroll: true });
  }

  return (
    <div
      ref={props.ref}
      className="wf-plan-list"
      role="radiogroup"
      aria-label={chooseWay(plans.length)}
    >
      {plans.map(({ variant }, i) => {
        const { timing, route } = variant;
        const tag = planTag(variants, i);
        const checked = i === selected;
        const { name, apart } = names[i] ?? { name: '', apart: null };
        const direct = variant.stops.length < 2;
        return (
          <button
            key={variant.proposalId}
            ref={(el) => {
              buttons.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            className={checked ? 'wf-plan-row wf-plan-row--selected' : 'wf-plan-row'}
            onClick={() => props.onSelect(i)}
            onKeyDown={(event) => move(event, i)}
          >
            <span className="wf-plan-circle" aria-hidden="true" />
            <span className="wf-plan-row-time">{tripTime(timing)}</span>{' '}
            <span className="wf-plan-row-rest">
              <span className="wf-plan-row-way">
                <span className="wf-plan-row-name" title={direct ? undefined : name}>
                  {direct ? formatDistance(route.distanceMeters) : `via ${name}`}
                </span>
                {apart && (
                  // On a line of its own, so the comma is only for the ear.
                  <span className="wf-plan-row-apart">
                    <span className="wf-sr-only">, </span>
                    {apart}
                  </span>
                )}
              </span>{' '}
              {tag && (
                <span className={tag.kind ? `wf-plan-tag wf-plan-tag--${tag.kind}` : 'wf-plan-tag'}>
                  {tag.kind === 'risk' && <Icon name="warning" size={16} />}
                  {tag.text}
                </span>
              )}
            </span>
            {/* The page says it once, for the plan that is chosen. */}
            <span className="wf-sr-only">
              , arrives {formatArrivalTime(timing.arrivalIso, timing.departIso, props.timeZone)}
            </span>
          </button>
        );
      })}
    </div>
  );
}
