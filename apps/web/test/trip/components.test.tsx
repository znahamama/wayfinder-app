// @vitest-environment jsdom
// The trip view's parts on their own: the stop position, the trip card and the route notices.
import { afterEach, describe, expect, it } from 'vitest';
import { CATEGORIES } from '@wayfinder/shared';
import { tripViewArrived } from '../fixtures/increment2';
import { MALL_STOP, view } from '../navigationHelpers';
import { RouteNotices } from '../../src/trip/RouteNotices';
import { stopPosition } from '../../src/trip/stopPosition';
import { TripTiming } from '../../src/trip/TripBar';
import { STOP_TIME_UNKNOWN, menuNotes } from '../../src/trip/tripTimes';
import { TripCard } from '../../src/trip/TripCard';
import { TripProgress } from '../../src/trip/TripProgress';
import { etaText } from '../../src/navigationBanners';
import { cleanup, render } from '../ui/helpers';

afterEach(cleanup);

describe('stopPosition', () => {
  // seq is 0-based over every stop, the destination included.
  const cases = [
    ['the first stop', view(), 1, 2],
    ['a middle stop', tripViewArrived(), 2, 3],
    [
      'the destination',
      {
        ...tripViewArrived(),
        nextStop: {
          id: MALL_STOP,
          seq: 2,
          kind: 'destination' as const,
          category: null,
          label: 'Mall',
          name: null,
        },
        stopsLeft: 1,
      },
      3,
      3,
    ],
  ] as const;

  it.each(cases)('gives "Stop n of stopCount" for %s', (_, v, n, count) => {
    expect(stopPosition(v)).toBe(n);
    expect(v.stopCount).toBe(count);
    // The derived rule and the seq rule agree.
    expect(stopPosition(v)).toBe((v.nextStop?.seq ?? -1) + 1);
    expect(render(<TripCard view={v} />).textContent).toContain(`Stop ${n} of ${count}`);
  });

  it('is null without a next stop', () => {
    expect(stopPosition(view({ nextStop: null }))).toBeNull();
  });
});

describe('the trip card', () => {
  const deadline = {
    display: '4:30 PM NT today',
    status: 'at_risk' as const,
    marginMinutes: 3,
    worseAfterReroute: false,
  };

  it('shows the stop ahead and its place', () => {
    const shown = render(<TripCard view={view({ deadline })} />);
    expect(shown.querySelector('.wf-eyebrow')?.textContent).toBe('Next stop');
    expect(shown.querySelector('.wf-trip-name q')?.textContent).toBe('Iceberg Fuels');
    expect(shown.textContent).toContain(CATEGORIES.fuel.label);
    expect(shown.textContent).toContain('Stop 1 of 2');
  });

  it('leaves the final arrival as of, and the deadline in words, to the bar', () => {
    expect(render(<TripCard view={view({ deadline })} />).textContent).not.toMatch(/\d:\d\d/);
    const shown = render(<TripTiming view={view({ deadline })} names={null} />);
    expect(shown.querySelector('.wf-trip-final > .wf-sr-only')?.textContent).toBe(
      'Final arrival 4:27 PM NT',
    );
    // etaText is unchanged. The menu has it verbatim, and the bar has not.
    expect(etaText(view())).toBe(
      'ETA 4:27 PM NT (17 min driving + 10 min at stops, as of 4:00 PM NT)',
    );
    expect(menuNotes(view({ deadline }))).toEqual([
      etaText(view()),
      'At risk: arrive by 4:30 PM NT today, 3 min to spare',
    ]);
    expect(shown.textContent).not.toMatch(/as of|driving/);
    const chip = shown.querySelector('.wf-chip--at-risk');
    expect(chip?.querySelector('.wf-trip-short')?.textContent).toBe('Tight: 3 min to spare');
    expect(chip?.querySelector('.wf-sr-only')?.textContent).toBe(
      'At risk: arrive by 4:30 PM NT today, 3 min to spare',
    );
  });

  it('says Destination for the last one, and the label when the provider gave no name', () => {
    const v = view({
      nextStop: {
        id: MALL_STOP,
        seq: 1,
        kind: 'destination',
        category: null,
        label: 'the mall',
        name: null,
      },
      stopsLeft: 1,
    });
    const shown = render(<TripCard view={v} />);
    expect(shown.querySelector('.wf-eyebrow')?.textContent).toBe('Destination');
    expect(shown.querySelector('.wf-trip-name')?.textContent).toBe('the mall');
    expect(shown.textContent).toContain('Stop 2 of 2');
  });

  it('notes stop times that are not known', () => {
    const eta = { ...view().eta!, stopTimeUnknown: true };
    const shown = render(<TripTiming view={view({ eta })} names={null} />);
    expect(shown.querySelector('.wf-trip-unknown > .wf-sr-only')?.textContent).toBe(
      STOP_TIME_UNKNOWN,
    );
    expect(shown.querySelector('.wf-trip-unknown > .wf-trip-short')?.textContent).toBe(
      'Without the time at some stops.',
    );
    expect(menuNotes(view({ eta }))).toContain(STOP_TIME_UNKNOWN);
    expect(STOP_TIME_UNKNOWN).toBe('The time at some stops is not known and not included.');
  });

  it('leaves the minutes and the distance to the bar, and nothing says when to leave', () => {
    const shown = render(<TripCard view={view({ deadline })} />).textContent;
    const bar = render(<TripTiming view={view({ deadline })} names={null} />).textContent;
    expect(bar).not.toMatch(/leave by/i);
    for (const banned of [
      /min away/i,
      /minutes away/i,
      /\b\d+(\.\d+)?\s?(km|mi)\b/,
      /m away/i,
      /leave by/i,
    ]) {
      expect(shown).not.toMatch(banned);
    }
  });
});

describe('the route notices', () => {
  const notices = (patch: Parameters<typeof view>[0], fresh = false) => {
    const shown = render(<RouteNotices view={view(patch)} fresh={fresh} />);
    return [...shown.querySelectorAll('.wf-banner')].map((b) => [
      b.getAttribute('role'),
      b.textContent,
    ]);
  };
  const worse = {
    display: '4:30 PM NT today',
    status: 'late' as const,
    marginMinutes: -3,
    worseAfterReroute: true,
  };

  it.each([
    ['off route', { offRoute: true }, false, [['status', 'Off route. Finding a new route…']]],
    [
      'rerouting paused',
      { offRoute: true, reroutingPaused: true },
      false,
      [['status', 'Rerouting paused']],
    ],
    [
      'reroute failed',
      { offRoute: true, notice: 'reroute_failed' as const },
      false,
      [
        [
          'alert',
          'Off route. No new route found, trying again. Go back to the shown route if you can.',
        ],
      ],
    ],
    [
      'refresh failed',
      { notice: 'refresh_failed' as const },
      false,
      [['alert', "Couldn't refresh the route. Trying again shortly."]],
    ],
    [
      'refresh failed while rerouting',
      { notice: 'refresh_failed' as const, rerouting: true },
      false,
      [],
    ],
    ['rerouted', { notice: 'rerouted' as const }, true, [['status', 'New route ready']]],
    ['rerouted, later', { notice: 'rerouted' as const }, false, []],
    ['refreshed', { notice: 'refreshed' as const }, true, [['status', 'Route refreshed']]],
    [
      'waiting for location',
      { waitingForLocation: true },
      false,
      [['status', 'Waiting for location to refresh route']],
    ],
    [
      'worse after a reroute',
      { deadline: worse },
      false,
      [['status', 'With the new route you may arrive after 4:30 PM.']],
    ],
    ['nothing', {}, false, []],
  ])('%s', (_, patch, fresh, expected) => {
    expect(notices(patch, fresh)).toEqual(expected);
  });

  it('leaves the arrival to the arrival view', () => {
    expect(notices({ arrived: true })).toEqual([]);
  });
});

describe('the trip progress', () => {
  const v = tripViewArrived(); // at stop 2 of 3

  it('has a dot for every stop and the destination, with the fallback labels', () => {
    const shown = render(<TripProgress view={v} names={null} />);
    const steps = [...shown.querySelectorAll('li')];
    expect(steps.map((li) => li.className.split('--')[1])).toEqual(['done', 'next', 'upcoming']);
    expect(steps.map((li) => li.querySelector('.wf-trip-progress-label')?.textContent)).toEqual([
      'Stop 1',
      'Stop 2',
      'Destination',
    ]);
    expect(steps.map((li) => li.querySelector('.wf-sr-only')?.textContent)).toEqual([
      'Stop 1, done',
      'Stop 2, next',
      'Destination, upcoming',
    ]);
  });

  it('uses the names of the confirmed plan', () => {
    const names = [
      { name: 'Iceberg Fuels', category: 'fuel' as const },
      { name: 'Kittiwake Coffee', category: 'coffee' as const },
      { name: 'Avalon Mall', category: null },
    ];
    const shown = render(<TripProgress view={v} names={names} />);
    expect(
      [...shown.querySelectorAll('.wf-trip-progress-label')].map((l) => l.textContent),
    ).toEqual(['Iceberg Fuels', 'Kittiwake Coffee', 'Avalon Mall']);
    expect(shown.querySelector('li .wf-sr-only')?.textContent).toBe('Stop 1, Iceberg Fuels, done');
  });
});
