// What the user sees of a closed road, from what is in memory: where it is for the current route,
// and what was found or decided. Worked out for every view, without a call to Google.
import { encodePolyline, type RoadClosure } from '@wayfinder/shared';
import type { LiveClosure, LiveRoute } from '../refs/liveTripStore.js';
import { conflictsWith, type Span } from './closureGeometry.js';

/** For one closure. With 4 requests each, and one for each confirmation. */
export const MAX_SEARCHES = 3;

function spansOn(closure: LiveClosure, route: LiveRoute): readonly Span[] {
  if (closure.on?.routeRevision !== route.revision) {
    const spans = conflictsWith(route.track, closure.closed);
    closure.on = { routeRevision: route.revision, spans };
  }
  return closure.on.spans;
}

/** The next part of the route that is closed and not driven yet. */
export function closedAhead(closure: LiveClosure, route: LiveRoute): Span | null {
  return spansOn(closure, route).find(({ toM }) => toM > route.drivenM) ?? null;
}

export function closureView(
  closure: LiveClosure,
  route: LiveRoute | null,
  { stopArrived }: { stopArrived: boolean },
): RoadClosure {
  const { id, source, notice, reportedAt, closed, decision, searches } = closure;
  const ahead = route && closedAhead(closure, route);
  const searched = decision.kind === 'searching' || decision.kind === 'offered';
  return {
    id,
    source,
    reportedIso: new Date(reportedAt).toISOString(),
    notice,
    encodedPolyline: encodePolyline(closed),
    place: !route
      ? 'unknown'
      : ahead
        ? 'ahead'
        : spansOn(closure, route).length > 0
          ? 'behind'
          : 'off_route',
    aheadM: route && ahead ? Math.max(0, Math.round(ahead.fromM - route.drivenM)) : null,
    state: decision.kind,
    message: 'message' in decision ? decision.message : null,
    tooLate: decision.kind === 'none' && decision.tooLate,
    canSearch: Boolean(ahead) && !stopArrived && !searched && searches < MAX_SEARCHES,
    offer:
      decision.kind === 'offered'
        ? {
            proposal: decision.offer.proposal,
            detour: decision.offer.detour,
            turnOffInM:
              route?.revision === decision.offer.routeRevision
                ? Math.max(0, Math.round(decision.offer.leavesAtM - route.drivenM))
                : null,
            ...(decision.offer.changed !== undefined && { changed: decision.offer.changed }),
          }
        : null,
  };
}
