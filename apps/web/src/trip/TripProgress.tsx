import type { CSSProperties } from 'react';
import type { NavigationView } from '@wayfinder/shared';
import type { ConfirmedStop } from './confirmedNames';

type DotState = 'done' | 'next' | 'upcoming';
const STATE_WORDS: Record<DotState, string> = { done: 'done', next: 'next', upcoming: 'upcoming' };

/** The words for one stop: its confirmed name, else "Stop {n}" or "Destination". */
export function progressLabel(
  index: number,
  stopCount: number,
  names: readonly ConfirmedStop[] | null,
): string {
  const name = names?.[index]?.name;
  if (name) return name;
  return index === stopCount - 1 ? 'Destination' : `Stop ${index + 1}`;
}

/** One dot for every stop and the destination: done, next or upcoming. */
export function TripProgress(props: {
  view: Pick<NavigationView, 'nextStop' | 'stopCount'>;
  names: readonly ConfirmedStop[] | null;
}) {
  const { nextStop, stopCount } = props.view;
  if (!nextStop || stopCount < 1) return null;
  const dots = Array.from({ length: stopCount }, (_, i) => {
    const state: DotState = i < nextStop.seq ? 'done' : i === nextStop.seq ? 'next' : 'upcoming';
    const label = progressLabel(i, stopCount, props.names);
    const kind = i === stopCount - 1 ? 'Destination' : `Stop ${i + 1}`;
    const full =
      label === kind
        ? `${kind}, ${STATE_WORDS[state]}`
        : `${kind}, ${label}, ${STATE_WORDS[state]}`;
    return { state, label, full };
  });
  const [next, last] = [dots[nextStop.seq], dots.at(-1)];
  return (
    <div className="wf-trip-progress" style={{ '--wf-trip-stops': stopCount } as CSSProperties}>
      <ol aria-label="Trip progress">
        {dots.map(({ state, label, full }, i) => (
          <li key={i} className={`wf-trip-progress-step wf-trip-progress-step--${state}`}>
            <span className="wf-trip-progress-dot" aria-hidden="true" />
            <span className="wf-trip-progress-label" aria-hidden="true">
              {label}
            </span>
            <span className="wf-sr-only">{full}</span>
          </li>
        ))}
      </ol>
      {/* In place of the names above where they do not fit: the next stop and the destination. */}
      <p className="wf-trip-progress-ends" aria-hidden="true">
        <span style={{ flexBasis: `${((nextStop.seq + 1) / stopCount) * 100}%` }}>
          <span>{next?.label}</span>
        </span>
        {next !== last && <span>{last?.label}</span>}
      </p>
    </div>
  );
}
