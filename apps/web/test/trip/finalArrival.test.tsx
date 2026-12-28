// @vitest-environment jsdom
// The times of the bar in each situation: to a stop, to the destination, at a stop, at the destination.
import { afterEach, describe, expect, it } from 'vitest';
import type { DeadlineStatus, NavigationView } from '@wayfinder/shared';
import { deadlineText, etaText } from '../../src/navigationBanners';
import { TripBar } from '../../src/trip/TripBar';
import { STOP_TIME_UNKNOWN, menuNotes } from '../../src/trip/tripTimes';
import { MALL_STOP, view } from '../navigationHelpers';
import { cleanup, css, render, rule } from '../ui/helpers';

afterEach(cleanup);

const next = {
  stop: view().nextStop,
  destination: {
    id: MALL_STOP,
    seq: 1,
    kind: 'destination' as const,
    category: null,
    label: 'Mall',
    name: 'Puffin Plaza Mall',
  },
};
const DEADLINE = {
  ...{ display: '5:00 PM NT today', status: 'on_time' as const, marginMinutes: 33 },
  worseAfterReroute: false,
};
const ETA = view().eta!;
const NAMES = [
  { name: 'Iceberg Fuels', category: 'fuel' as const },
  { name: 'Puffin Plaza Mall', category: null },
];
const bar = (patch: Partial<NavigationView>, names: typeof NAMES | null = NAMES) =>
  render(
    <TripBar view={view(patch)} names={names}>
      {null}
    </TripBar>,
  );
const words = (shown: HTMLElement, selector: string) =>
  [...shown.querySelectorAll(selector)].map((part) => part.textContent);
/** What is seen, in the order of the page, without the line of the progress. */
const seen = (shown: HTMLElement) =>
  words(shown, '.wf-trip-minutes, .wf-trip-beside, .wf-trip-if-open, .wf-trip-short');
const spoken = (shown: HTMLElement) =>
  words(shown, '.wf-trip-bar > :not(.wf-trip-progress) .wf-sr-only, .wf-trip-arrive > .wf-sr-only');
const colour = (shown: HTMLElement) =>
  shown.querySelector('.wf-trip-minutes')?.className.split('--')[1];
const deadline = (
  status: DeadlineStatus,
  marginMinutes: number | null,
  display = '5:45 PM NT today',
) => ({ deadline: { display, status, marginMinutes, worseAfterReroute: false } });

it('to a stop: the minutes, what is beside them, the end of the trip and the deadline', () => {
  const shown = bar({ deadline: DEADLINE });
  expect(seen(shown)).toEqual([
    '8 min',
    '2.9 km4:09 PM',
    'Puffin Plaza Mall at 4:27 PM',
    'On time, 33 min to spare',
  ]);
  expect(spoken(shown)).toEqual([
    '8 minutes to Iceberg Fuels, 2.9 kilometres, arrival 4:09 PM NT',
    'Final arrival at Puffin Plaza Mall, 4:27 PM NT',
    'On time: arrive by 5:00 PM NT today, 33 min to spare',
  ]);
  // What is only seen is not read as well, and the card at the top has the name of the stop.
  for (const part of shown.querySelectorAll('.wf-trip-minutes, .wf-trip-beside, .wf-trip-short')) {
    expect(part.getAttribute('aria-hidden')).toBe('true');
  }
  expect(seen(shown).join()).not.toMatch(/Iceberg|NT|as of/);
});

it('to the destination: no second line for the same time', () => {
  const same = { ...ETA, next: { arrivalIso: ETA.arrivalIso, minutes: 27, meters: 850 } };
  const shown = bar({ nextStop: next.destination, eta: same });
  expect(seen(shown)).toEqual(['27 min', '850 m4:27 PM']);
  expect(spoken(shown)).toEqual([
    '27 minutes to Puffin Plaza Mall, 850 metres, arrival 4:27 PM NT',
  ]);
});

it('at a stop: no minutes, but the end of the trip as the large text, and the deadline', () => {
  const shown = bar({ arrived: true, deadline: DEADLINE });
  expect(seen(shown)).toEqual(['Puffin Plaza Mall at 4:27 PM', 'On time, 33 min to spare']);
  expect(shown.querySelector('.wf-trip-arrive')?.textContent).toContain('at 4:27 PM');
});

it('at the destination: only the progress', () => {
  const shown = bar({ arrived: true, nextStop: next.destination, deadline: DEADLINE });
  expect(seen(shown)).toEqual([]);
  expect(shown.textContent).not.toMatch(/\d:\d\d|min|km/);
  expect(shown.querySelector('[aria-label="Trip progress"]')).not.toBeNull();
});

it('says "Final arrival" without a name, and the day of an arrival on another one', () => {
  expect(seen(bar({}, null))).toContain('Final arrival 4:27 PM');
  cleanup();
  const tomorrow = { ...ETA, arrivalIso: '2026-12-20T10:07:00.000Z' };
  const shown = bar({ eta: tomorrow });
  expect(seen(shown)).toContain('Puffin Plaza Mall Sun 6:37 AM');
  expect(spoken(shown)).toContain('Final arrival at Puffin Plaza Mall, Sun 6:37 AM NT');
});

it('shortens a long name on the screen, never its time, and not for a screen reader', () => {
  const name = 'The Newfoundland and Labrador Centre for Health Information';
  const shown = bar({}, [NAMES[0]!, { name, category: null }]);
  const [label, time] = shown.querySelectorAll('.wf-trip-final > .wf-trip-short > span');
  expect([label?.textContent, time?.textContent]).toEqual([name, 'at 4:27 PM']);
  expect(spoken(shown)).toContain(`Final arrival at ${name}, 4:27 PM NT`);
  expect(rule(css('styles/trip.css'), '.wf-trip-end')).toContain('text-overflow: ellipsis');
  expect(rule(css('styles/trip.css'), '.wf-trip-end + span')).toContain('flex: none');
});

it.each<[string, Partial<NavigationView>, string | null, string]>([
  ['no deadline', {}, null, 'good'],
  ['on time', deadline('on_time', 19), 'On time, 19 min to spare', 'good'],
  ['tight', deadline('at_risk', 2), 'Tight: 2 min to spare', 'risk'],
  ['late', deadline('late', -7), '7 min late for 5:45 PM', 'late'],
  ['very late', deadline('late', -72), '1 h 12 min late for 5:45 PM', 'late'],
  ['passed', deadline('deadline_passed', -9), 'Deadline passed at 5:45 PM', 'late'],
  [
    ...(['not checked', deadline('unresolvable_time', null, '5:45 PM NT on another day')] as const),
    ...(['Deadline not checked: 5:45 PM on another day', 'open'] as const),
  ],
  [
    ...(['tomorrow', deadline('on_time', 19, '12:30 AM tomorrow NT')] as const),
    ...(['On time for 12:30 AM tomorrow, 19 min to spare', 'good'] as const),
  ],
  [
    ...(['late for tomorrow', deadline('late', -7, '12:30 AM tomorrow NT')] as const),
    ...(['7 min late for 12:30 AM tomorrow', 'late'] as const),
  ],
])(
  '%s: short in the bar with its colour, and the full sentence in the menu',
  (_, patch, short, tone) => {
    const shown = bar(patch);
    expect(words(shown, '.wf-chip > .wf-trip-short')).toEqual(short === null ? [] : [short]);
    expect(colour(shown)).toBe(tone);
    // Never the colour alone: each of the others has its icon and its words.
    if (tone !== 'good') expect(shown.querySelector('.wf-chip > .wf-icon')).not.toBeNull();
    const full = deadlineText(view(patch));
    expect(words(shown, '.wf-chip > .wf-sr-only')).toEqual(full === null ? [] : [full]);
    expect(menuNotes(view(patch))).toEqual([
      etaText(view(patch)),
      ...(full === null ? [] : [full]),
    ]);
  },
);

it('a closed road ahead: said once on the screen and with each time to a screen reader', () => {
  const closure = { place: 'ahead', state: 'searching' } as NavigationView['closure'];
  const shown = bar({ closure, deadline: DEADLINE });
  expect(colour(shown)).toBe('open');
  expect(seen(shown).filter((part) => part?.includes('if the road were open'))).toEqual([
    'Times if the road were open',
  ]);
  expect(spoken(shown)).toHaveLength(3);
  for (const part of spoken(shown)) expect(part).toMatch(/, if the road were open$/);
  // "On time" is no promise while the road is closed: no green and no check.
  const chip = shown.querySelector('.wf-chip');
  expect(chip?.className).toContain('wf-chip--unknown');
  expect(chip?.textContent).toContain('On time');
  cleanup();
  // What is late already is not better because of it.
  const late = bar({ closure, ...deadline('late', -7) });
  expect(colour(late)).toBe('late');
  expect(late.querySelector('.wf-chip')?.className).not.toContain('wf-chip--unknown');
});

describe('off the route', () => {
  const FROM = 'from your last point on the route';

  it('has minutes that are neither green nor amber, and claims no "On time"', () => {
    const shown = bar({ offRoute: true, deadline: DEADLINE });
    expect(colour(shown)).toBe('open');
    expect(words(shown, '.wf-chip > .wf-trip-short')).toEqual(['Not known if on time']);
    expect(shown.querySelector('.wf-chip')?.className).toContain('wf-chip--unknown');
    // The same figures as before, and a screen reader hears with each of them where it comes from.
    expect(seen(shown).slice(0, 3)).toEqual([
      '8 min',
      '2.9 km4:09 PM',
      'Puffin Plaza Mall at 4:27 PM',
    ]);
    expect(spoken(shown)).toEqual([
      `8 minutes to Iceberg Fuels, 2.9 kilometres, arrival 4:09 PM NT, ${FROM}`,
      `Final arrival at Puffin Plaza Mall, 4:27 PM NT, ${FROM}`,
      'Not known if on time: arrive by 5:00 PM NT today',
    ]);
    const menu = menuNotes(view({ offRoute: true, deadline: DEADLINE }));
    expect(menu[0]).toMatch(new RegExp(`^ETA .+, ${FROM}$`));
    expect(menu[1]).toBe('Not known if on time: arrive by 5:00 PM NT today');
  });

  it('is so without a deadline, and also when rerouting failed or is paused', () => {
    for (const patch of [{}, { notice: 'reroute_failed' as const }, { reroutingPaused: true }]) {
      expect(colour(bar({ offRoute: true, ...patch }))).toBe('open');
      cleanup();
    }
  });

  it('keeps the warnings: tight stays in words, and a missed deadline stays red', () => {
    const tight = bar({ offRoute: true, ...deadline('at_risk', 2) });
    expect(colour(tight)).toBe('open');
    expect(words(tight, '.wf-chip > .wf-trip-short')).toEqual(['Tight: 2 min to spare']);
    cleanup();
    for (const [status, short] of [
      ['late', '7 min late for 5:45 PM'],
      ['deadline_passed', 'Deadline passed at 5:45 PM'],
    ] as const) {
      const shown = bar({ offRoute: true, ...deadline(status, -7) });
      expect(colour(shown)).toBe('late');
      expect(words(shown, '.wf-chip > .wf-trip-short')).toEqual([short]);
      cleanup();
    }
  });
});

it('a stop whose time is not known', () => {
  const shown = bar({ ...deadline('late', -12), eta: { ...ETA, stopTimeUnknown: true } });
  expect(seen(shown).at(-1)).toBe('Without the time at some stops.');
  expect(spoken(shown).at(-1)).toBe(STOP_TIME_UNKNOWN);
});

it('has the deadline alone while the route is lost, and nothing without one', () => {
  expect(seen(bar({ eta: null, deadline: DEADLINE }))).toHaveLength(1);
  cleanup();
  const shown = bar({ eta: null });
  expect(seen(shown)).toEqual([]);
  expect(shown.querySelector('.wf-trip-due')?.childNodes).toHaveLength(0);
});

it.each([
  [1, 4, '1 min', '0 m', '1 minute to Iceberg Fuels, 0 metres'],
  [1, 347, '1 min', '350 m', '1 minute to Iceberg Fuels, 350 metres'],
  [2, 994, '2 min', '990 m', '2 minutes to Iceberg Fuels, 990 metres'],
  [2, 997, '2 min', '1.0 km', '2 minutes to Iceberg Fuels, 1.0 kilometres'],
  [60, 74_000, '1 h 0 min', '74.0 km', '1 hour to Iceberg Fuels, 74.0 kilometres'],
  [72, 84_000, '1 h 12 min', '84.0 km', '1 hour 12 minutes to Iceberg Fuels, 84.0 kilometres'],
  [125, 180_000, '2 h 5 min', '180.0 km', '2 hours 5 minutes to Iceberg Fuels, 180.0 kilometres'],
])('writes %s min and %s m', (minutes, meters, short, distance, full) => {
  const shown = bar({ eta: { ...ETA, next: { ...ETA.next!, minutes, meters } } });
  expect(seen(shown).slice(0, 2)).toEqual([short, `${distance}4:09 PM`]);
  expect(spoken(shown)[0]).toBe(`${full}, arrival 4:09 PM NT`);
});

it('the colours of the minutes can be read on the bar: at least 4.5 to 1', () => {
  const token = (name: string) =>
    new RegExp(`${name}: #([0-9a-f]{6});`).exec(css('styles/tokens.css'))![1]!;
  const light = (hex: string) => {
    const [r, g, b] = [0, 2, 4].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  for (const [tone, name] of [
    ['good', '--wf-accent'],
    ['risk', '--wf-warning'],
    ['late', '--wf-danger'],
  ] as const) {
    const styled = rule(css('styles/trip.css'), `.wf-trip-minutes--${tone}`);
    expect(styled).toContain(`color: var(${name})`);
    const contrast = (light(token('--wf-surface')) + 0.05) / (light(token(name)) + 0.05);
    expect(contrast, tone).toBeGreaterThanOrEqual(4.5);
  }
});

it('names the two ends of the line where the names of all do not fit', () => {
  const names = ['Iceberg Fuels', 'Tim Hortons', 'Signal Hill'].map((name) => ({
    name,
    category: null,
  }));
  const ends = (seq: number) => {
    const shown = render(
      <TripBar view={view({ nextStop: { ...next.stop!, seq }, stopCount: 3 })} names={names}>
        {null}
      </TripBar>,
    );
    const [first] = shown.querySelectorAll<HTMLElement>('.wf-trip-progress-ends > span');
    // Under its own dot: a third of the line for each stop.
    expect(parseFloat(first?.style.flexBasis ?? '')).toBeCloseTo(((seq + 1) / 3) * 100, 1);
    const found = words(shown, '.wf-trip-progress-ends > span');
    cleanup();
    return found;
  };
  expect(ends(0)).toEqual(['Iceberg Fuels', 'Signal Hill']);
  expect(ends(1)).toEqual(['Tim Hortons', 'Signal Hill']);
  expect(ends(2)).toEqual(['Signal Hill']);
});
