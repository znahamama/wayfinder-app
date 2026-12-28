// @vitest-environment jsdom
// A closed road ahead in the real App: the card that comes by itself, the decision, what the trip
// card says meanwhile, and the control that makes a closure, which exists in development only.
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeadlineStatus, NavigationView, RoadClosure } from '@wayfinder/shared';
import { deadlineText } from '../../src/navigationBanners';
import {
  withoutDetails,
  inDetails,
  etaInMenu,
  fakeDevice,
  fakeServer,
  hasButton,
  mountApp,
  openTrip,
  pass,
  press,
  refusal,
  route,
  text,
  unmountApp,
  type FakeServer,
} from '../navigationHelpers';

vi.hoisted(() => {
  vi.stubEnv('VITE_GOOGLE_MAPS_BROWSER_KEY', 'test-key');
  vi.stubEnv('VITE_ENABLE_GPS_SIM', 'true');
});
vi.mock('@vis.gl/react-google-maps', () => ({
  __resetModuleState: () => undefined,
  APIProvider: (props: { children: ReactNode }) => props.children,
  Map: (props: { children: ReactNode }) => <div>{props.children}</div>,
  AdvancedMarker: (props: { title: string }) => <i data-marker={props.title} />,
  Polyline: (props: { strokeColor: string }) => <i data-line={props.strokeColor} />,
  useMap: () => null,
  useMapsLibrary: () => null,
}));

const PROPOSAL = '9d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f';
const LINE = '_p~iF~ps|U_ulLnnqC_mqNvxq`@';
const NOTICE = 'Water main <img src=x onerror=alert(1)>';
const closure = (patch: Partial<RoadClosure> = {}): RoadClosure => ({
  id: '6d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f',
  source: 'simulated',
  reportedIso: '2026-12-19T19:30:20.000Z',
  notice: NOTICE,
  encodedPolyline: LINE,
  place: 'ahead',
  aheadM: 1_400,
  state: 'offered',
  message: null,
  tooLate: false,
  canSearch: false,
  offer: {
    proposal: {
      proposalId: PROPOSAL,
      planDigest: 'a'.repeat(64),
      expiresAt: '2026-12-19T20:00:00.000Z',
    },
    turnOffInM: 950,
    detour: {
      asOfIso: '2026-12-19T19:30:20.000Z',
      arrivalIfOpenIso: '2026-12-19T19:57:00.000Z',
      arrivalIso: '2026-12-19T19:59:00.000Z',
      extraMinutes: 2,
      extraMeters: 1_040,
      deadline: { display: '5:00 PM NT today', status: 'on_time', marginMinutes: 31 },
      encodedPolyline: LINE,
      notes: [
        'Your stops and their order stay the same.',
        'The opening hours of your stops and the destination were not checked again.',
      ],
    },
  },
  ...patch,
});
const without = (state: RoadClosure['state'], patch: Partial<RoadClosure> = {}) =>
  closure({ state, offer: null, ...patch });

let server: FakeServer;
let answers: Record<string, () => Response>;
const now = (patch: Partial<NavigationView>) => {
  server.nav = { ...server.nav, ...patch };
};
const calls = (part: string) => server.requests.filter(({ path }) => path.includes(part));
const lines = (colour: string) => document.querySelectorAll(`[data-line="${colour}"]`).length;
const BLUE = '#378add';
const BROWN = '#9a5b07';

async function open(shown: RoadClosure | null, patch: Partial<NavigationView> = {}) {
  now({ ...(shown && { closure: shown }), ...patch });
  mountApp();
  await openTrip('Open navigation');
  await vi.dynamicImportSettled(); // the simulator panel
  await pass();
}
beforeEach(() => {
  fakeDevice();
  server = fakeServer('active');
  // As the server does: every later answer knows of the position that the simulator has sent.
  server.onSample = (sample) => {
    now({ lastSeq: sample.seq });
    return { ...server.nav, route: undefined };
  };
  answers = {
    confirm: () => {
      const taken = without('taken', { place: 'off_route' });
      now({ routeRevision: 2, route: route(2), notice: 'way_round', closure: taken });
      return Response.json({ tripId: server.nav.tripId, status: 'active', revision: 2 });
    },
    reject: () => {
      now({ closure: without('kept', { canSearch: true }) });
      return Response.json({ proposalId: PROPOSAL, status: 'rejected' });
    },
    search: () => {
      now({ closure: closure() });
      return Response.json(server.nav);
    },
    'simulated-closure': () => {
      now({ closure: closure() });
      return Response.json(server.nav);
    },
  };
  const recorded = globalThis.fetch.bind(globalThis);
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    const answer = await recorded(path, init);
    return answers[path.split('/').at(-1) ?? '']?.() ?? answer;
  });
});
afterEach(unmountApp);

describe('the one sentence of the card', () => {
  const offer = closure().offer!;
  const offered = (patch: Partial<typeof offer.detour>, changed?: string) =>
    closure({
      offer: { ...offer, ...(changed && { changed }), detour: { ...offer.detour, ...patch } },
    });
  const due = (status: DeadlineStatus, marginMinutes: number | null) => ({
    deadline: { display: '4:20 PM NT today', status, marginMinutes },
  });
  const sentence = () => document.querySelector('.wf-closure-card .wf-trip-sentence');
  const TOLD = 'No way round was found. Each of the 3 routes checked goes through the closed part.';

  it.each<[string, RoadClosure, string, string | null]>([
    [
      'longer',
      offered({}),
      'The way round takes 2 min longer. You arrive at 4:29 PM, still on time.',
      null,
    ],
    [
      ...(['no deadline', offered({ deadline: null })] as const),
      ...(['The way round takes 2 min longer. You arrive at 4:29 PM.', null] as const),
    ],
    [
      ...(['the same time', offered({ extraMinutes: 0 })] as const),
      ...([
        'The way round takes the same time. You arrive at 4:29 PM, still on time.',
        null,
      ] as const),
    ],
    [
      ...(['quicker', offered({ extraMinutes: -3 })] as const),
      ...(['The way round is 3 min quicker. You arrive at 4:29 PM, still on time.', null] as const),
    ],
    [
      ...(['tight', offered(due('at_risk', 2))] as const),
      'The way round takes 2 min longer. You arrive at 4:29 PM, but it is tight: 2 min to spare.',
      null,
    ],
    [
      ...(['late', offered(due('late', -7))] as const),
      'The way round takes 2 min longer. You arrive at 4:29 PM, 7 min late for 4:20 PM.',
      '7 min late for 4:20 PM',
    ],
    [
      ...([
        'changed',
        offered(due('late', -7), 'Not taken yet: the reason of the server.'),
      ] as const),
      'Not taken yet: this has changed. The way round takes 2 min longer. You arrive at 4:29 PM, 7 min late for 4:20 PM.',
      '7 min late for 4:20 PM',
    ],
    [
      ...(['looking', without('searching')] as const),
      ...(['Looking for a way round. Your trip goes on meanwhile.', null] as const),
    ],
    [
      ...(['none', without('none', { message: TOLD, canSearch: true })] as const),
      ...(['No way round was found. Your route has not changed.', null] as const),
    ],
    [
      ...(['none, too late', without('none', { message: TOLD, tooLate: true })] as const),
      ...(['No way round was found. It may be too late to turn off.', null] as const),
    ],
    [
      ...([
        'failed',
        without('failed', { message: 'Google did not answer.', canSearch: true }),
      ] as const),
      ...(['The search for a way round failed. Your route has not changed.', null] as const),
    ],
    [
      'a reason that the page does not know stays word for word',
      without('none', { message: 'Your next stop is on the closed part.' }),
      ...(['Your next stop is on the closed part.', null] as const),
    ],
  ])('%s', async (_, shown, words, red) => {
    await open(shown);
    const card = document.querySelector('.wf-closure-card');
    expect(document.querySelectorAll('.wf-closure-card .wf-trip-sentence')).toHaveLength(1);
    expect(sentence()?.textContent).toBe(words);
    expect(sentence()?.querySelector('.wf-trip-late')?.textContent ?? null).toBe(red);
    expect(withoutDetails(card)).toContain('Simulated for testing, not real');
    expect(withoutDetails(card).includes('Not while driving')).toBe(shown.offer !== null);
    // What was made shorter is complete below, and so is everything that the digest covers.
    for (const said of [shown.message, shown.offer?.changed]) {
      if (said) expect(card?.textContent).toContain(said);
    }
    if (shown.offer) {
      const { deadline, notes } = shown.offer.detour;
      for (const part of [
        ...['If the road were open4:27 PM NT', 'With the way round4:29 PM NT', 'Difference'],
        ...['1.0 km more', 'Figures of 4:00 PM NT.', ...notes],
        ...(deadline ? [deadlineText({ deadline })!] : []),
      ]) {
        expect(inDetails(card)).toContain(part);
      }
    }
  });

  it('says "just ahead" when the car is almost there', async () => {
    await open(closure({ aheadM: 3 }));
    expect(document.querySelector('.wf-closure-card h2')?.textContent).toBe(
      'Road closed just ahead',
    );
  });
});

describe('a way round is offered', () => {
  it('shows by itself what is closed, who says so, the cost, the deadline and the stops', async () => {
    await open(closure());
    const card = document.querySelector('.wf-closure-card');
    // In view: where, that it is not real, what it costs, and that it is not for the driver.
    const seen = withoutDetails(card);
    expect(seen).toBe(
      'Road closed in 1.4 kmSimulated for testing, not real' +
        'The way round takes 2 min longer. You arrive at 4:29 PM, still on time.' +
        'Not checked: the hours of your stops and the destination.' +
        'Not while driving. Ask a passenger or stop first.Take the way roundKeep my routeDetails',
    );
    // Everything else that the digest covers, word for word.
    for (const words of [
      'Figures of 4:00 PM NT.',
      'This closure was made for testing. It is not real.',
      'Simulated report of 4:00 PM NT',
      'If the road were open4:27 PM NT',
      'With the way round4:29 PM NT',
      'Difference2 min later, 1.0 km more',
      'On time: arrive by 5:00 PM NT today, 31 min to spare',
      'Your stops and their order stay the same.',
      'the way round in blue',
    ])
      expect(inDetails(card)).toContain(words);
    // Words from outside are text, never markup.
    expect(inDetails(card)).toContain(`Its notice says: “${NOTICE}”`);
    expect(document.querySelector('img[src=x]')).toBeNull();
    expect([lines(BLUE), lines(BROWN)]).toEqual([1, 1]);
    expect(document.querySelector('[data-marker="Road closed (simulated)"]')).not.toBeNull();
    expect(calls('/confirm')).toHaveLength(0);
  });

  it('takes it once, also with a double click, and then shows the new route alone', async () => {
    await open(closure());
    const button = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'Take the way round',
    );
    button?.click();
    button?.click();
    await pass();
    expect(calls('/confirm')).toHaveLength(1);
    expect(calls('/confirm')[0]).toMatchObject({ body: { planDigest: 'a'.repeat(64) } });
    expect(calls('/confirm')[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(text()).not.toContain('Road closed in');
    const said = [...document.querySelectorAll('.wf-banner')].map((b) => b.textContent);
    expect(said).toEqual(['New route: it goes round the closed part']);
    expect(text()).not.toContain('New route ready');
    expect(text().split(said[0] ?? '')).toHaveLength(3); // the banner, and the live region
    expect(text()).not.toContain('if the road were open');
    expect([lines(BLUE), lines(BROWN)]).toEqual([0, 1]);
  });

  it('"Keep my route" keeps it, says that it goes through, and can ask again', async () => {
    await open(closure());
    await press('Keep my route');
    expect(calls('/reject')).toHaveLength(1);
    expect(calls('/confirm')).toHaveLength(0);
    expect(text()).toContain('Your route goes through a simulated closure, 1.4 km ahead.');
    expect(text()).toContain('Times if the road were open');
    expect(text()).toContain('Final arrival 4:27 PM NT, if the road were open'); // for a screen reader
    await press('Look for a way round');
    expect(calls('/closure/search')).toHaveLength(1);
    expect(hasButton('Take the way round')).toBe(true);
  });

  it('says why nothing was changed, and shows the newer figures', async () => {
    await open(closure());
    const why = 'Not taken yet: with this way round you would now arrive 9 minutes later.';
    answers.confirm = () => {
      const { offer } = closure();
      if (offer) now({ closure: closure({ offer: { ...offer, changed: why } }) });
      return Response.json({ kind: 'not_taken', message: why });
    };
    await press('Take the way round');
    const card = document.querySelector('.wf-closure-card');
    expect(card?.querySelector('[role=alert]')?.textContent).toBe(
      'Not taken yet: this has changed. The way round takes 2 min longer. You arrive at 4:29 PM, still on time.',
    );
    expect(inDetails(card)).toContain(why);
    expect(text().split(why)).toHaveLength(2); // once
    expect(hasButton('Take the way round')).toBe(true);
  });

  it('shows a failure with a retry under the same key', async () => {
    await open(closure());
    const works = answers.confirm;
    answers.confirm = () => refusal(503, 'maps_unavailable');
    await press('Take the way round');
    expect(hasButton('Take the way round')).toBe(true);
    if (works) answers.confirm = works;
    await press('Retry');
    const [first, second] = calls('/confirm');
    expect(second?.key).toBe(first?.key);
    expect(text()).not.toContain('Road closed in');
  });
});

describe('what else the user sees', () => {
  it('waits for a search also when no position comes', async () => {
    await open(without('searching'));
    expect(text()).toContain('Looking for a way round. Your trip goes on meanwhile.');
    now({ closure: closure() });
    await pass(1_000);
    expect(hasButton('Take the way round')).toBe(true);
  });

  it('tells "none found" and an outage apart', async () => {
    const message = 'No way round was found. There may be one that the app did not find.';
    await open(without('none', { message, canSearch: true }));
    const card = document.querySelector('.wf-closure-card');
    expect(withoutDetails(card)).toContain(
      'No way round was found. Your route has not changed.Look again',
    );
    expect(inDetails(card)).toContain(message);
    now({ closure: without('failed', { message: 'Google did not answer.', canSearch: true }) });
    await pass(60_000);
    expect(withoutDetails(card)).toContain('The search for a way round failed.');
    expect(inDetails(card)).toContain('Google did not answer.');
    await press('Try again');
    expect(hasButton('Take the way round')).toBe(true);
  });

  it('no time on the trip card looks certain while a closure is ahead', async () => {
    const deadline = {
      ...{ display: '5:00 PM NT today', status: 'on_time' as const, marginMinutes: 33 },
      worseAfterReroute: false,
    };
    await open(without('searching'), { deadline });
    expect(text()).toContain('Times if the road were open');
    expect(text()).toContain('Final arrival 4:27 PM NT, if the road were open'); // for a screen reader
    expect(text()).toContain('33 min to spare, if the road were open');
    expect(text()).toContain('arrival 4:09 PM NT, if the road were open'); // for a screen reader
    expect(await etaInMenu()).toContain('as of 4:00 PM NT), if the road were open');
  });

  it.each(['behind', 'off_route', 'unknown'] as const)('is quiet when it is %s', async (place) => {
    await open(without('open', { place, aheadM: null }));
    expect(text()).not.toMatch(/Road closed in|if the road were open|goes through/);
    expect(text()).toMatch(/simulated closure is (behind|not on)|no route to compare/);
  });

  it('at a stop only says that the route goes through it', async () => {
    await open(closure(), { arrived: true });
    expect(text()).toContain('Your route goes through a simulated closure');
    expect(hasButton('Take the way round')).toBe(false);
  });
});

describe('the development control', () => {
  it('says how far ahead it will be, closes the road, and says where to turn off', async () => {
    await open(null);
    expect(text()).toContain('It will begin 1,400 m ahead of the car and be 200 m long.');
    await press('Close the road (simulated)');
    expect(calls('/simulated-closure')[0]?.body).toEqual({ aheadM: 1_400 });
    expect(text()).toContain(
      'The simulated closure begins 1,400 m ahead. The way round turns off in 950 m.',
    );
    expect(text()).toContain('Road closed in 1.4 km');
    expect(hasButton('Open the road again')).toBe(true);
  });

  it('says when it is too late to turn off, and shows the refusal of the server', async () => {
    await open(without('none', { message: 'None.', tooLate: true, aheadM: 120 }));
    expect(text()).toContain('begins 120 m ahead. It may be too late to turn off.');
    answers['simulated-closure'] = () => refusal(409, 'invalid_transition');
    await press('Close the road (simulated)');
    expect(text()).toContain('invalid_transition');
  });
});
