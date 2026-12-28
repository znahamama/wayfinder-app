// What a route is warned about before it is saved: a road that Google chose far from the start or the
// end, and, for places picked by hand, one that is closed by then.
import { describe, expect, it } from 'vitest';
import { decodePolyline, encodePolyline, type Category } from '@wayfinder/shared';
import { FakeMapsAdapter } from '../src/maps/fake.js';
import { clockMinutes, type OpeningHours } from '../src/maps/hours.js';
import type { ComputeRouteArgs, LatLng, Place } from '../src/maps/types.js';
import { SESSION, SEARCH, SOLVE, expectKind, intent, planner } from './aiHelpers.js';
import { GPS } from './helpers.js';

const NOT_IN = 'That part is not in the time or the distance.';
/** 0.001 degrees to the north are 111 m. */
const north = (metres: number, { lat, lng }: LatLng): LatLng => ({
  lat: lat + metres / 111_195,
  lng,
});

/** Roads that begin and end so many metres from the places. */
class FarRoads extends FakeMapsAdapter {
  constructor(
    private readonly startM: number,
    private readonly endM: number,
    places?: readonly Place[],
  ) {
    super({ places });
  }
  override async computeRoute(args: ComputeRouteArgs, signal?: AbortSignal) {
    const route = await super.computeRoute(args, signal);
    if (!route) return null;
    const points = decodePolyline(route.encodedPolyline);
    const [first, last] = [points[0] ?? GPS, points.at(-1) ?? GPS];
    const line = [north(this.startM, first), ...points.slice(1, -1), north(this.endM, last)];
    return { ...route, encodedPolyline: encodePolyline(line) };
  }
}

/** Saturday, 8:30 in the morning. The places are a few minutes away. */
const from = (hour: number, to: number): OpeningHours => ({
  kind: 'dated',
  periods: [
    {
      open: clockMinutes(2026, 12, 19, Math.floor(hour), (hour % 1) * 60),
      close: clockMinutes(2026, 12, 19, Math.floor(to), (to % 1) * 60),
      truncated: false,
    },
  ],
});
const place = (id: string, along: number, openingHours: OpeningHours | null = null): Place => ({
  placeId: `ChIJfake_${id}`,
  name: `Name ${id}`,
  shortAddress: `${id} Road`,
  location: { lat: GPS.lat + 0.02 * along, lng: GPS.lng },
  primaryType: undefined,
  types: [],
  openNow: null,
  openingHours,
  accessibility: { wheelchairParking: null, wheelchairEntrance: null },
  fuelTypes: null,
});

async function byHand(
  picks: [Place, Category?][],
  maps = new FarRoads(
    0,
    0,
    picks.map(([one]) => one),
  ),
) {
  const { deps } = planner({ maps });
  const stops = picks.map(([one, category]) => deps.refs.issuePlace(one, SESSION, { category }));
  const route = await deps.navigation.previewByHand({ origin: GPS, stops }, SESSION);
  return route.warnings;
}

describe('[second review, H2] a route that begins or ends far from the place', () => {
  it.each([
    [949, 0, [`The route starts about 950 m from your start, on the road Google chose. ${NOT_IN}`]],
    [
      0,
      1_420,
      [`The route ends about 1.4 km from your destination, on the road Google chose. ${NOT_IN}`],
    ],
    [320, 310, [expect.stringContaining('about 300 m from your start'), expect.any(String)]],
    [290, 290, undefined],
  ])('by hand, %i m and %i m away', async (startM, endM, expected) => {
    const mall = place('mall', 1);
    expect(await byHand([[mall]], new FarRoads(startM, endM, [mall]))).toEqual(expected);
  });

  it('is on every plan in words, and so on Review', async () => {
    const script = [{ tools: [intent(['fuel']), SEARCH] }, { tools: [SOLVE] }];
    const plan = expectKind(await planner({ maps: new FarRoads(949, 0), script }).run(), 'plan');
    for (const shown of [plan, ...plan.alternatives]) {
      expect(shown.warnings).toContain(
        `The route starts about 950 m from your start, on the road Google chose. ${NOT_IN}`,
      );
    }
    const near = expectKind(await planner({ script }).run(), 'plan');
    expect(near.warnings.join()).not.toContain('The route');
  });
});

describe('[second review, M1] places picked by hand that are closed', () => {
  const mall = place('mall', 1);

  it.each([
    ['closed', from(12, 18), 'Your stop (Coffee) appears to be closed when you would arrive.'],
    [
      'closing soon',
      from(7, 8.7),
      'Your stop (Coffee) appears to close before a visit of 10 minutes would end.',
    ],
  ])('says it of a stop that is %s', async (_, hours, sentence) => {
    expect(await byHand([[place('cafe', 0.5, hours), 'coffee'], [mall]])).toEqual([sentence]);
  });

  it('says it of the destination, and counts the visit on the way there', async () => {
    const shut = place('mall', 1, from(12, 18));
    expect(await byHand([[shut]])).toEqual([
      'The destination appears to be closed when you would arrive.',
    ]);
    const closing = place('mall', 1, from(7, 8.7));
    expect(await byHand([[closing]])).toBeUndefined();
    expect(await byHand([[place('cafe', 0.5), 'coffee'], [closing]])).toEqual([
      'The destination appears to be closed when you would arrive, with 10 minutes at your stop.',
    ]);
  });

  it('says nothing when they are open or their hours are not known', async () => {
    const open = place('cafe', 0.5, from(7, 18));
    expect(await byHand([[open, 'coffee'], [mall]])).toBeUndefined();
    expect(await byHand([[place('cafe', 0.5), 'coffee'], [mall]])).toBeUndefined();
  });

  it('names several stops by their number', async () => {
    const cafe = place('cafe', 0.5, from(12, 18));
    expect(await byHand([[place('gas', 0.3), 'fuel'], [cafe, 'coffee'], [mall]])).toEqual([
      'Stop 2 (Coffee) appears to be closed when you would arrive.',
    ]);
  });
});
