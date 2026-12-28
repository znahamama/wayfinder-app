// One sentence on why the plan shown came first, from the answer alone. The server ranks by whole
// minutes and by distances as they are shown, so two plans can be equal: then neither is "fastest".
// Every plan of an answer fits, on a real route. The server shows a few of those that fit, so the
// number is of the plans shown. About those that were not checked, nothing is said.
import { shownMeters } from '@wayfinder/shared';
import { deadlineMargin } from '../lib/copy';
import { everythingCompared } from '../lib/noPlan';
import type { PlanAnswer, ShownPlan } from './types';

/** "Fastest" when the winner is ahead of every other plan, "Tied for fastest" when one is level. */
function rankedFirst(answer: PlanAnswer): string {
  const { objective, alternatives } = answer;
  if (objective === 'accessible_first') return 'First';
  const lead = alternatives.map((other) => {
    switch (objective) {
      case 'fastest':
        return other.totalMinutesDifference;
      case 'shortest_distance':
        return shownMeters(other.route.distanceMeters) - shownMeters(answer.route.distanceMeters);
      case 'fewest_stops':
        return other.stops.length - answer.stops.length;
    }
  });
  const word = { fastest: 'fastest', shortest_distance: 'shortest', fewest_stops: 'fewest stops' }[
    objective
  ];
  const least = Math.min(...lead);
  if (least < 0) return 'First';
  return least === 0 ? `Tied for ${word}` : word.charAt(0).toUpperCase() + word.slice(1);
}

/** Nothing else can fit: every plan was checked, with every place and every stop. */
function nothingLeftOut(answer: PlanAnswer): boolean {
  return (
    everythingCompared(answer) &&
    // Only "Fewest stops" also compares plans without an optional stop.
    (answer.allStopsRequired || answer.objective === 'fewest_stops')
  );
}

function reason(answer: PlanAnswer, kind: ShownPlan['kind']): string {
  const shown = 1 + answer.alternatives.length;
  const { verified } = answer.counts;
  if (shown > 1) {
    if (kind !== 'winner') return `One of the ${shown} plans shown.`;
    const how = answer.objective === 'accessible_first' ? ', by accessible stops, then time' : '';
    return `${rankedFirst(answer)} of the ${shown} plans shown${how}.`;
  }
  if (nothingLeftOut(answer)) return 'The only plan that fits.';
  return verified > 1
    ? `The only one that fits of ${verified} plans checked on real routes.`
    : 'The only plan checked on a real route, and it fits.';
}

/** With the time to spare of the plan shown, when it has a deadline. */
export function whyFirst(answer: PlanAnswer, { kind, variant }: ShownPlan): string {
  const { deadline } = variant;
  const margin = deadline && deadlineMargin(deadline);
  if (!margin) return reason(answer, kind);
  const late = (deadline.marginMinutes ?? 0) < 0;
  return `${reason(answer, kind)} ${late ? `${margin} your deadline` : margin}.`;
}
