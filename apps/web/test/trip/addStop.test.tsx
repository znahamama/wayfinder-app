// @vitest-environment jsdom
// "Add a stop" in the real App: the sentence, the buttons, the card and the decision, while the
// trip goes on.
import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TripChange, TripChangeResponse } from '@wayfinder/shared';
import {
  withoutDetails,
  inDetails,
  isDriving,
  fakeDevice,
  fakeServer,
  hasButton,
  mountApp,
  openTrip,
  pass,
  press,
  refusal,
  route,
  sent,
  text,
  unmountApp,
  view,
  type FakeServer,
} from '../navigationHelpers';

vi.hoisted(() => {
  vi.stubEnv('VITE_GOOGLE_MAPS_BROWSER_KEY', 'test-key');
  vi.stubEnv('VITE_ENABLE_GPS_SIM', 'false');
});
vi.mock('@vis.gl/react-google-maps', () => ({
  __resetModuleState: () => undefined,
  APIProvider: (props: { children: ReactNode }) => props.children,
  Map: (props: { children: ReactNode }) => <div>{props.children}</div>,
  AdvancedMarker: () => null,
  Polyline: () => null,
  useMap: () => null,
  useMapsLibrary: () => null,
}));

const SENTENCE =
  'After the gas station, also stop at a pharmacy, but I still have to make my deadline.';
const PROPOSAL = '9d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f';
const CHANGE: TripChange = {
  category: 'pharmacy',
  name: 'Barnacle Pharmacy',
  shortAddress: '1 Barnacle Road',
  seq: 1,
  after: 'Gas station',
  before: 'mall',
  stopMinutes: 10,
  asOfIso: '2026-12-19T19:30:20.000Z',
  stopArrivalIso: '2026-12-19T19:50:00.000Z',
  hours: 'not_verified',
  arrivalBeforeIso: '2026-12-19T19:57:00.000Z',
  arrivalAfterIso: '2026-12-19T20:11:00.000Z',
  extraMinutes: 14,
  deadline: { display: '5:00 PM NT today', status: 'on_time', marginMinutes: 19 },
  conflict: null,
  notes: ['Requirements of your first plan, such as accessibility, were not checked.'],
  timeZone: 'America/St_Johns',
};
const proposed = (patch: Partial<TripChange> = {}): TripChangeResponse => ({
  kind: 'proposal',
  proposal: {
    proposalId: PROPOSAL,
    planDigest: 'a'.repeat(64),
    expiresAt: '2026-12-19T20:00:00.000Z',
  },
  change: { ...CHANGE, ...patch },
});

let device: ReturnType<typeof fakeDevice>;
let server: FakeServer;
let onAsk: () => Response | Promise<Response>;
let onConfirm: () => Response | Promise<Response>;
let onReject: () => Response | Promise<Response>;
const calls = (part: string) => server.requests.filter(({ path }) => path.includes(part));
let lat = 47.5;
async function sample() {
  lat += 0.001;
  await device.fix(lat);
  await pass(3_000);
}

beforeEach(async () => {
  device = fakeDevice();
  server = fakeServer('active');
  onAsk = () => Response.json(proposed());
  onConfirm = () => {
    server.nav = view({
      revision: 3,
      routeRevision: 2,
      route: { ...route(2), stops: [...route().stops, { seq: 2, lat: 43.3, lng: -126.5 }] },
      stopCount: 3,
      stopsLeft: 3,
    });
    return Response.json({ tripId: server.nav.tripId, status: 'active', revision: 3 });
  };
  onReject = () => Response.json({ proposalId: PROPOSAL, status: 'rejected' });
  // The helper's fetch, which records every request.
  const recorded = globalThis.fetch.bind(globalThis);
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    const answer = await recorded(path, init);
    if (path.endsWith('/changes')) return onAsk();
    if (/\/changes\/[^/]+\/confirm$/.test(path)) return onConfirm();
    if (path.endsWith('/reject')) return onReject();
    return answer;
  });
  mountApp();
  await openTrip('Open navigation');
  await sample();
});
afterEach(unmountApp);

const field = () => document.querySelector<HTMLTextAreaElement>('.wf-add-stop textarea');
function type(words: string): void {
  const input = field();
  if (!input) throw new Error('no field');
  const value = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
  act(() => {
    value?.set?.call(input, words);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function askFor(value = SENTENCE) {
  await press('Add a stop');
  type(value);
  await press('Find a stop');
}

describe('asking for a stop', () => {
  it('has an example that names a place', async () => {
    await press('Add a stop');
    expect(field()?.placeholder).toBe('Add Tim Hortons as the next stop');
  });

  it('sends the sentence and shows what the stop costs. Nothing is added yet', async () => {
    await press('Add a stop');
    expect(text()).toContain('Not while driving. Ask a passenger or stop first.');
    expect(document.activeElement).toBe(field());
    type(SENTENCE);
    await press('Find a stop');
    expect(sent(server, 'changes').map(({ body }) => body)).toEqual([{ text: SENTENCE }]);

    const card = document.querySelector('.wf-add-stop')?.textContent ?? '';
    for (const part of [
      'Not added yet: Pharmacy',
      'Barnacle Pharmacy',
      'After Gas station, before mall',
      '4:27 PM NT',
      '4:41 PM NT',
      '14 min later',
      '10 min stop',
      'On time: arrive by 5:00 PM NT today, 19 min to spare',
      'Hours not known',
      'such as accessibility, were not checked',
    ]) {
      expect(card).toContain(part);
    }
    // What decides is in view while "Details" is closed.
    const seen = withoutDetails(document.querySelector('.wf-add-stop'));
    for (const part of [
      'Not added yet: Pharmacy',
      'This stop adds 14 min. You arrive at 4:41 PM, still on time.',
      'Hours not known',
      'Not checked: the requirements of your first plan.',
      'Not while driving. Ask a passenger or stop first.',
    ]) {
      expect(seen).toContain(part);
    }
    expect(seen).not.toContain('PM NT');
    expect(calls('/confirm')).toHaveLength(0);
    expect(document.activeElement?.textContent).toContain('Barnacle Pharmacy');
  });

  it('names the day of each time after midnight', async () => {
    // Made on Saturday at 11:50 PM in St. John's.
    onAsk = () =>
      Response.json(
        proposed({
          asOfIso: '2026-12-20T03:20:00.000Z',
          arrivalBeforeIso: '2026-12-20T03:28:00.000Z',
          stopArrivalIso: '2026-12-20T03:31:00.000Z',
          arrivalAfterIso: '2026-12-20T03:45:00.000Z',
        }),
      );
    await askFor();
    const card = document.querySelector('.wf-add-stop')?.textContent ?? '';
    expect(card).toContain('Final arrival now11:58 PM NT');
    expect(card).toContain('With this stopSun 12:15 AM NT');
    expect(card).toContain('At this stop Sun 12:01 AM NT');
  });

  it('works with a button and a position, without a sentence', async () => {
    await press('Add a stop');
    await press('Pharmacy');
    await press('Keep my trip');
    await press('Add a stop');
    const last = [...document.querySelectorAll<HTMLInputElement>('input[type=radio]')].at(-1);
    act(() => last?.click());
    await press('Coffee');
    expect(sent(server, 'changes').map(({ body }) => body)).toEqual([
      { category: 'pharmacy', position: 'next' },
      { category: 'coffee', position: 'last' },
    ]);
  });

  it('that no place fits because of a preference is asked again without it, with one tap', async () => {
    onAsk = () =>
      Response.json({
        kind: 'cannot_change',
        message: 'The reason is your saved preference.',
        blockedBy: ['accessibility_need'],
      });
    await askFor();
    const dropped = 'Not used for this stop, as you asked: your saved accessibility need.';
    onAsk = () => Response.json(proposed({ notes: [dropped, ...CHANGE.notes] }));
    await press('Look again without your preferences');
    expect(sent(server, 'changes').map(({ body }) => body)).toEqual([
      { text: SENTENCE },
      { text: SENTENCE, withoutPreferences: ['accessibility_need'] },
    ]);
    expect(hasButton('Add this stop')).toBe(true);
    // Which need was left out is seen before the stop is added, and said once.
    const card = document.querySelector('.wf-add-stop');
    expect(withoutDetails(card)).toContain(dropped);
    expect(inDetails(card)).not.toContain(dropped);
  });

  it('says on the card that the new route goes through the closure, also when that is news', async () => {
    const through = 'This route goes through the simulated closure.';
    await askFor();
    expect(withoutDetails(document.querySelector('.wf-add-stop'))).not.toContain(through);
    const changed =
      'Not added yet: with this stop your route would now go through the simulated closure.';
    onConfirm = () =>
      Response.json({ ...proposed({ notes: [through, ...CHANGE.notes] }), changed });
    await press('Add this stop');
    const card = document.querySelector('.wf-add-stop');
    expect(withoutDetails(card)).toContain(through);
    expect(withoutDetails(card)).toContain('Not added yet: this has changed.');
    expect(inDetails(card)).toContain(changed);
    expect(hasButton('Add this stop')).toBe(true);
  });

  it('marks a stop that breaks the deadline, and still leaves the choice', async () => {
    const conflict = 'None of the 3 places that were compared keeps your deadline.';
    const deadline = { display: '4:30 PM NT today', status: 'late', marginMinutes: -11 } as const;
    onAsk = () => Response.json(proposed({ conflict, deadline }));
    await askFor();
    const card = document.querySelector('.wf-add-stop');
    // Said at once and in red. Which places were compared is under "Details".
    expect(card?.querySelector('[role=alert]')?.textContent).toBe(
      'This stop adds 14 min. You arrive at 4:41 PM, 11 min late for 4:30 PM.',
    );
    expect(card?.querySelector('.wf-trip-late')?.textContent).toBe('11 min late for 4:30 PM');
    expect(inDetails(card)).toContain(conflict);
    expect(inDetails(card)).toContain('Late: arrive by 4:30 PM NT today, 11 min over');
    expect(hasButton('Add this stop')).toBe(true);
    expect(hasButton('Keep my trip')).toBe(true);
  });

  it.each([
    [
      'the assistant fails',
      () => Response.json({ kind: 'fallback', reason: 'ai_timeout', message: 'Too slow.' }),
      'Too slow.',
    ],
    [
      'it is not one stop',
      () => Response.json({ kind: 'cannot_change', message: 'Only one stop.' }),
      'Only one stop.',
    ],
    ['Google fails', () => refusal(502, 'provider_unavailable'), 'provider_unavailable'],
  ])('keeps the text and the buttons when %s', async (_, answer, message) => {
    onAsk = answer;
    await askFor();
    expect(text()).toContain(message);
    expect(field()?.value).toBe(SENTENCE);
    expect(hasButton('Pharmacy')).toBe(true);
    onAsk = () => Response.json(proposed());
    await press('Pharmacy');
    expect(hasButton('Add this stop')).toBe(true);
  });

  it('lets the trip go on meanwhile', async () => {
    let answer = (_: Response) => {};
    onAsk = () => new Promise<Response>((done) => (answer = done));
    await askFor();
    expect(text()).toContain('Looking for a stop. Your trip goes on meanwhile.');
    const before = sent(server, 'location').length;
    await sample();
    await sample();
    expect(sent(server, 'location').length).toBe(before + 2);
    expect(isDriving()).toBe(true);
    answer(Response.json(proposed()));
    await pass();
    await sample();
    expect(hasButton('Add this stop')).toBe(true);
    expect(sent(server, 'location').length).toBe(before + 3);
  });
});

describe('changing the words after asking', () => {
  const NEWER = 'Add coffee on Water Street';
  const texts = () => sent(server, 'changes').map(({ body }) => body);

  it('takes away the Retry of the old words', async () => {
    onAsk = () => refusal(502, 'provider_unavailable');
    await askFor();
    expect(hasButton('Retry')).toBe(true);
    type(NEWER);
    expect(hasButton('Retry')).toBe(false);
    onAsk = () => Response.json(proposed());
    await press('Find a stop');
    expect(texts()).toEqual([{ text: SENTENCE }, { text: NEWER }]);
  });

  it('takes away the search without preferences for the old words', async () => {
    onAsk = () =>
      Response.json({
        kind: 'cannot_change',
        message: 'The reason is your saved preference.',
        blockedBy: ['accessibility_need'],
      });
    await askFor();
    expect(hasButton('Look again without your preferences')).toBe(true);
    type(NEWER);
    expect(hasButton('Look again without your preferences')).toBe(false);
  });

  it('drops an answer to the old words that comes later', async () => {
    let answer = (_: Response) => {};
    onAsk = () => new Promise<Response>((done) => (answer = done));
    await askFor();
    type(NEWER);
    answer(Response.json(proposed()));
    await pass();
    expect(hasButton('Add this stop')).toBe(false);
    expect(field()?.value).toBe(NEWER);
    onAsk = () => Response.json(proposed());
    await press('Find a stop');
    expect(texts()).toEqual([{ text: SENTENCE }, { text: NEWER }]);
    expect(hasButton('Add this stop')).toBe(true);
  });

  it('drops an answer to a button that comes later, and its Retry too', async () => {
    for (const late of [Response.json(proposed()), refusal(502, 'provider_unavailable')]) {
      let answer = (_: Response) => {};
      onAsk = () => new Promise<Response>((done) => (answer = done));
      if (!field()) await press('Add a stop');
      type('');
      await press('Pharmacy');
      type(NEWER);
      expect(text()).not.toContain('Looking for a stop');
      answer(late);
      await pass();
      expect(hasButton('Add this stop')).toBe(false);
      expect(hasButton('Retry')).toBe(false);
      expect(field()?.value).toBe(NEWER);
    }
  });

  it('keeps words that were never sent when a stop from a button is added', async () => {
    await press('Add a stop');
    type(NEWER);
    await press('Pharmacy');
    await press('Add this stop');
    await press('Add a stop');
    expect(field()?.value).toBe(NEWER);
  });

  it('clears the words when a button was used in their place', async () => {
    onAsk = () => Response.json({ kind: 'fallback', reason: 'ai_timeout', message: 'Too slow.' });
    await askFor();
    onAsk = () => Response.json(proposed());
    await press('Pharmacy');
    await press('Add this stop');
    await press('Add a stop');
    expect(field()?.value).toBe('');
  });
});

describe('deciding', () => {
  it('"Add this stop" confirms what was shown, once, and fetches the trip', async () => {
    await askFor();
    const button = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'Add this stop',
    );
    act(() => {
      button?.click();
      button?.click();
    });
    await pass();
    const confirms = calls('/confirm');
    expect(confirms).toHaveLength(1);
    expect(confirms[0]).toMatchObject({
      body: { planDigest: 'a'.repeat(64) },
      key: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
    });
    expect(text()).toContain('Stop 1 of 3');
    expect(hasButton('Add a stop')).toBe(true);
    expect(document.getElementById('wf-announce')?.textContent).toContain('Stop added');
  });

  it('"Keep my trip" rejects the proposal and changes nothing', async () => {
    await askFor();
    await press('Keep my trip');
    expect(sent(server, 'reject')).toHaveLength(1);
    expect(calls('/confirm')).toHaveLength(0);
    expect(text()).toContain('Stop 1 of 2');
    expect(hasButton('Add a stop')).toBe(true);
  });

  it('says that the trip has changed, and asks again with the same text', async () => {
    const message = 'The trip has changed. Ask again';
    onConfirm = () => refusal(409, 'trip_changed', { message });
    await askFor();
    await press('Add this stop');
    expect(text()).toContain(`${message}.`);
    expect(hasButton('Add this stop')).toBe(false);
    expect(field()?.value).toBe(SENTENCE);
    await press('Find a stop');
    expect(hasButton('Add this stop')).toBe(true);
  });

  it('keeps the card when Google fails, and tries again with the same key', async () => {
    const works = onConfirm;
    onConfirm = () => refusal(502, 'provider_unavailable');
    await askFor();
    await press('Add this stop');
    expect(hasButton('Add this stop')).toBe(true);
    onConfirm = works;
    await press('Retry');
    const keys = calls('/confirm').map(({ key }) => key);
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(1);
    expect(text()).toContain('Stop 1 of 3');
  });
});

describe('figures that became worse before the decision', () => {
  const CHANGED =
    'Not added yet: with this stop you would now miss your deadline. When you asked, the arrival was 4:41 PM NT. Now it is 5:06 PM NT.';
  const SECOND = '1d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f';
  const worse = (): TripChangeResponse => {
    const card = proposed({ arrivalAfterIso: '2026-12-19T20:36:00.000Z', extraMinutes: 39 });
    if (card.kind !== 'proposal') throw new Error('no proposal');
    return { ...card, proposal: { ...card.proposal, proposalId: SECOND }, changed: CHANGED };
  };

  it('shows the new figures with the reason, and adds the stop only on a second yes', async () => {
    const works = onConfirm;
    onConfirm = () => Response.json(worse());
    await askFor();
    await press('Add this stop');
    const card = document.querySelector('.wf-add-stop');
    const told = card?.querySelector('[role=alert]')?.textContent;
    expect(told).toContain('Not added yet: this has changed. This stop adds 39 min.');
    expect(told).toContain('You arrive at 5:06 PM');
    expect(inDetails(card)).toContain(CHANGED);
    expect(text()).toContain('Stop 1 of 2'); // the trip is as it was
    onConfirm = works;
    await press('Add this stop');
    const asked = calls('/confirm');
    expect(asked.map(({ path }) => path.split('/').at(-2))).toEqual([PROPOSAL, SECOND]);
    expect(new Set(asked.map(({ key }) => key)).size).toBe(2);
    expect(text()).toContain('Stop 1 of 3');
  });

  it('says that the place is closed by now, and keeps the words', async () => {
    const message = 'Not added: this place will be closed when you get there now.';
    onConfirm = () => Response.json({ kind: 'cannot_change', message });
    await askFor();
    await press('Add this stop');
    expect(text()).toContain(message);
    expect(hasButton('Add this stop')).toBe(false);
    expect(field()?.value).toBe(SENTENCE);
  });
});

describe('a tap whose answer was lost', () => {
  const UNKNOWN = 'It is not known whether this stop was added: the answer did not arrive.';
  const ALREADY = 'The stop had already been added. It is part of your trip now.';
  const card = () => document.querySelector('.wf-add-stop')?.textContent ?? '';
  const lost = () => Promise.reject(new TypeError('Failed to fetch'));
  /** Tapped once, and the answer is `failure`. */
  async function tapped(failure: () => Response | Promise<Response> = lost) {
    const saves = onConfirm;
    onConfirm = failure;
    await askFor();
    await press('Add this stop');
    await pass(2_000); // a request that is still being processed is asked for a few times
    return saves;
  }
  const button = (label: string) =>
    [...document.querySelectorAll('button')].find((b) => b.textContent === label);

  it.each<[string, () => Response | Promise<Response>]>([
    ['no answer', lost],
    ['a fault of the server', () => refusal(500, 'internal_error')],
    ['a fault of the database', () => refusal(503, 'db_unavailable')],
    ['one that is still being processed', () => refusal(409, 'idempotency_in_progress')],
  ])('is said on the card: %s', async (_, failure) => {
    await tapped(failure);
    expect(card()).toContain(UNKNOWN);
    expect(text()).not.toContain('Not added yet');
    // Refused before anything was tried again: still nobody knows.
    onConfirm = () => refusal(429, 'rate_limited');
    await press('Retry');
    expect(card()).toContain(UNKNOWN);
  });

  it('is not said when the server answered that nothing was saved', async () => {
    await tapped(() => refusal(502, 'provider_unavailable'));
    expect(card()).toContain('Not added yet');
    expect(text()).not.toContain('It is not known');
    await press('Keep my trip');
    expect(hasButton('Add a stop')).toBe(true);
  });

  it('"Keep my trip" finds out first. Not added: the trip is as it was', async () => {
    await tapped();
    let answer = (_: Response) => {};
    onReject = () => new Promise<Response>((done) => (answer = done));
    await press('Keep my trip');
    expect(card()).toContain(UNKNOWN);
    for (const label of ['Add this stop', 'Keep my trip']) {
      expect(button(label)?.disabled).toBe(true);
    }
    answer(Response.json({ proposalId: PROPOSAL, status: 'rejected' }));
    await pass();
    expect(hasButton('Add a stop')).toBe(true);
    expect(text()).not.toContain(ALREADY);
    expect(text()).toContain('Stop 1 of 2');
    expect(calls('/confirm')).toHaveLength(1); // a wish to keep the trip never saves anything
  });

  it('"Keep my trip" says so when the stop was added, and shows the trip with it', async () => {
    const saves = await tapped();
    await saves(); // on the server
    onReject = () => refusal(409, 'proposal_consumed');
    await press('Keep my trip');
    expect(text()).toContain(ALREADY);
    expect(text()).toContain('Stop 1 of 3');
    await press('Add a stop');
    expect(field()?.value).toBe('');
    expect(text()).not.toContain(ALREADY);
  });

  it.each(['proposal_superseded', 'proposal_expired', 'proposal_not_found'])(
    '"Keep my trip" goes on when the stop can never be added: %s',
    async (code) => {
      await tapped();
      onReject = () => refusal(409, code);
      await press('Keep my trip');
      expect(hasButton('Add a stop')).toBe(true);
      expect(text()).not.toContain(ALREADY);
    },
  );

  it('stays unknown when that cannot be found out either, and Retry finds out, not adds', async () => {
    await tapped();
    onReject = lost;
    await press('Keep my trip');
    expect(card()).toContain(UNKNOWN);
    onReject = () => refusal(409, 'proposal_consumed');
    await press('Retry');
    expect(sent(server, 'reject')).toHaveLength(2);
    expect(calls('/confirm')).toHaveLength(1);
    expect(text()).toContain(ALREADY);
  });

  it('is decided by a second tap, with the same key', async () => {
    const saves = await tapped();
    onConfirm = saves;
    await press('Add this stop');
    expect(new Set(calls('/confirm').map(({ key }) => key)).size).toBe(1);
    expect(text()).toContain('Stop 1 of 3');
    expect(text()).not.toContain('It is not known');
  });

  it('is said at a stop too, while it is not known there', async () => {
    await tapped();
    server.nav = { ...server.nav, revision: 3, arrived: true };
    await sample();
    expect(text()).toContain(UNKNOWN);
    expect(hasButton('Retry')).toBe(true);
  });
});

describe('an answer that no longer fits the trip', () => {
  const CHANGED = 'The stops of your trip have changed, so that answer no longer fits.';
  /** Another tab adds a stop of its own, and this one hears of it. */
  const otherTab = async () => {
    server.nav = { ...server.nav, revision: 3, stopCount: 3, stopsLeft: 3 };
    await sample();
  };

  it('is not shown when the stops changed while it was on its way', async () => {
    let answer = (_: Response) => {};
    onAsk = () => new Promise<Response>((done) => (answer = done));
    await askFor();
    await otherTab();
    answer(Response.json(proposed()));
    await pass();
    expect(hasButton('Add this stop')).toBe(false);
    expect(text()).toContain(`${CHANGED} Your words are still here: ask again.`);
    expect(field()?.value).toBe(SENTENCE);
    onAsk = () => Response.json(proposed());
    await press('Find a stop');
    expect(text()).not.toContain(CHANGED);
    expect(hasButton('Add this stop')).toBe(true);
  });

  it('goes when this page hears of the change only after it was shown', async () => {
    await askFor();
    await otherTab();
    expect(hasButton('Add this stop')).toBe(false);
    expect(text()).toContain(CHANGED);
  });

  it('stays after a reroute, which changes no stop', async () => {
    await askFor();
    server.nav = { ...server.nav, routeRevision: 2, route: route(2) };
    await sample();
    expect(hasButton('Add this stop')).toBe(true);
  });

  it('stays while nobody knows whether it was this stop that was added', async () => {
    onConfirm = () => Promise.reject(new TypeError('Failed to fetch'));
    await askFor();
    await press('Add this stop');
    await otherTab();
    expect(text()).toContain('It is not known whether this stop was added');
    expect(text()).not.toContain(CHANGED);
  });
});

describe('a card whose time is over', () => {
  const OVER = 'These figures are too old to add this stop.';
  const short = () => {
    const answer = proposed();
    if (answer.kind !== 'proposal') throw new Error('no proposal');
    // A minute after its figures. Both times are the server's: the clock here can be wrong.
    const expiresAt = '2026-12-19T19:31:20.000Z';
    return Response.json({ ...answer, proposal: { ...answer.proposal, expiresAt } });
  };
  const add = () =>
    [...document.querySelectorAll('button')].find((b) => b.textContent === 'Add this stop');

  it('cannot be tapped any more, and the same question can be asked again', async () => {
    onAsk = short;
    await askFor();
    await pass(58_000);
    expect(add()?.disabled).toBe(false);
    expect(text()).not.toContain(OVER);
    await pass(2_000);
    expect(add()?.disabled).toBe(true);
    expect(text()).toContain(OVER);
    await press('Ask again');
    expect(sent(server, 'changes').map(({ body }) => body)).toEqual([
      { text: SENTENCE },
      { text: SENTENCE },
    ]);
    expect(add()?.disabled).toBe(false);
    expect(text()).not.toContain(OVER);
  });

  it('sends nothing when the device slept and the tap comes first', async () => {
    onAsk = short;
    await askFor();
    vi.setSystemTime(Date.now() + 61_000); // no timer has run
    await press('Add this stop');
    expect(calls('/confirm')).toHaveLength(0);
    expect(text()).toContain(OVER);
  });

  it('has no Retry left either', async () => {
    onAsk = short;
    onConfirm = () => refusal(502, 'provider_unavailable');
    await askFor();
    await press('Add this stop');
    expect(hasButton('Retry')).toBe(true);
    await pass(60_000);
    expect(hasButton('Retry')).toBe(false);
    expect(text()).toContain(OVER);
  });

  it('can still be found out about when its answer was lost', async () => {
    onAsk = short;
    onConfirm = () => Promise.reject(new TypeError('Failed to fetch'));
    await askFor();
    await press('Add this stop');
    await pass(60_000);
    expect(add()?.disabled).toBe(true);
    expect(hasButton('Ask again')).toBe(false);
    onConfirm = () => refusal(409, 'proposal_expired');
    await press('Retry');
    expect(hasButton('Add this stop')).toBe(false);
    expect(field()?.value).toBe(SENTENCE);
  });
});

describe('arriving before the decision', () => {
  const MISSED = 'Not added: you arrived first. Your trip has not changed.';
  const NOT_YOURS = 'Not added: you arrived first. It is not part of your trip.';
  const arrive = async (patch: Partial<typeof server.nav> = {}) => {
    server.nav = { ...server.nav, revision: 3, arrived: true, ...patch };
    await sample();
  };

  it('says that nothing was added, and keeps the text for after the stop', async () => {
    await askFor();
    await arrive();
    expect(hasButton('Add this stop')).toBe(false);
    expect(text()).toContain(`${MISSED} Your words are kept: ask again after you continue.`);
    server.nav = { ...server.nav, revision: 4, arrived: false };
    await sample();
    expect(text()).toContain(`${MISSED} Your words are still here: ask again.`);
    expect(field()?.value).toBe(SENTENCE);
    await press('Find a stop');
    expect(text()).not.toContain(MISSED);
    expect(hasButton('Add this stop')).toBe(true);
  });

  it('says so too when the arrival comes while the stop is looked for', async () => {
    onAsk = () => new Promise<Response>(() => undefined);
    await askFor();
    await arrive();
    expect(text()).toContain(MISSED);
  });

  it('says so when the server noticed the arrival first', async () => {
    onConfirm = () => refusal(409, 'trip_changed', { message: 'The trip has changed. Ask again' });
    await askFor();
    await press('Add this stop');
    await arrive();
    expect(text()).toContain(MISSED);
  });

  /** Another tab added a stop of its own. */
  const OTHER_STOP = { stopCount: 3, stopsLeft: 3 };
  const goOn = async () => {
    server.nav = { ...server.nav, revision: server.nav.revision + 1, arrived: false };
    await sample();
  };
  const lost = () => Promise.reject(new TypeError('Failed to fetch'));
  const added = () => Response.json({ tripId: server.nav.tripId, status: 'active', revision: 3 });
  const keys = () => calls('/confirm').map(({ key }) => key);

  it('keeps the text when another tab added a stop', async () => {
    await askFor();
    await arrive(OTHER_STOP);
    expect(text()).toContain(NOT_YOURS);
    await goOn();
    expect(field()?.value).toBe(SENTENCE);
    expect(calls('/confirm')).toHaveLength(0); // nobody tapped "Add this stop"
  });

  it('asks with the same key when the answer was lost, and finds that the stop was added', async () => {
    onConfirm = lost;
    await askFor();
    await press('Add this stop');
    onConfirm = added;
    await arrive(OTHER_STOP);
    expect(keys()).toHaveLength(2);
    expect(new Set(keys()).size).toBe(1);
    expect(text()).not.toContain(MISSED);
    expect(text()).not.toContain(NOT_YOURS);
    await goOn();
    expect(hasButton('Add this stop')).toBe(false);
    await press('Add a stop');
    expect(field()?.value).toBe('');
  });

  it.each(['trip_changed', 'proposal_superseded'])(
    'keeps the text when the answer was lost and the stop was not added: %s',
    async (code) => {
      onConfirm = lost;
      await askFor();
      await press('Add this stop');
      onConfirm = () => refusal(409, code);
      await arrive(OTHER_STOP);
      expect(text()).toContain(NOT_YOURS);
      await goOn();
      expect(field()?.value).toBe(SENTENCE);
    },
  );

  it('claims nothing while the answer is unknown, and leaves a Retry', async () => {
    onConfirm = lost;
    await askFor();
    await press('Add this stop');
    await arrive();
    await sample();
    expect(keys()).toHaveLength(2); // once by itself, and not again and again
    expect(text()).not.toContain(MISSED);
    onConfirm = () => refusal(409, 'trip_changed');
    await press('Retry');
    expect(new Set(keys()).size).toBe(1);
    expect(text()).toContain(MISSED);
  });
});

it('is not offered at a stop', async () => {
  server.nav = { ...server.nav, revision: 3, arrived: true };
  await sample();
  expect(hasButton('Add a stop')).toBe(false);
});
