// @vitest-environment jsdom
// "Add a stop" by voice in the real App: the question that is asked by itself, the answer that is
// said out loud, and everything that stops it. A trip changes only with a tap on "Add this stop".
import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TripChange, TripChangeResponse } from '@wayfinder/shared';
import { SPEAK_KEY, VOICES_MS } from '../../src/voice/useSpeaker';
import { LISTEN_MS, STOP_MS } from '../../src/voice/useVoice';
import {
  askArrived,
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
import {
  begins,
  CLOUD_VOICE,
  ends,
  fails,
  FakeSpeech,
  FakeSynthesis,
  hears,
  OWN_VOICE,
  speech,
} from '../voiceHelpers';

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

const NOTICE = 'Your browser may send your voice to its speech service. Wayfinder stores no audio.';
const NOTHING_YET = 'Nothing is added yet. Tap Add this stop.';
const NO_VOICE =
  'Answers are not spoken: this device has no English voice of its own. They are on the screen.';
const UNSURE = 'This may not be all you said. Check it, then press Find a stop.';
const SENTENCE = 'add a pharmacy after the gas station';
const PROPOSAL = '9d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f';
const CHANGE: TripChange = {
  category: 'pharmacy',
  name: 'Barnacle Pharmacy',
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
  notes: [],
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
let voice: FakeSynthesis;
let onAsk: () => Response | Promise<Response>;
let onConfirm: () => Response | Promise<Response>;
let onReject: () => Response | Promise<Response>;
let lat = 47.5;
async function sample() {
  lat += 0.001;
  await device.fix(lat);
  await pass(3_000);
}
async function start() {
  mountApp();
  await openTrip('Open navigation');
  await sample();
}

beforeEach(() => {
  localStorage.clear();
  FakeSpeech.install();
  voice = new FakeSynthesis();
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
  const recorded = globalThis.fetch.bind(globalThis);
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    const answer = await recorded(path, init);
    if (path.endsWith('/changes')) return onAsk();
    if (/\/changes\/[^/]+\/confirm$/.test(path)) return onConfirm();
    if (path.endsWith('/reject')) return onReject();
    return answer;
  });
});
afterEach(unmountApp);

const field = () => document.querySelector<HTMLTextAreaElement>('.wf-add-stop textarea');
const line = () => document.querySelector('.wf-add-stop .wf-voice-line')?.textContent ?? null;
const listening = () =>
  document.querySelector('.wf-add-stop .wf-voice')?.getAttribute('aria-pressed') === 'true';
const asked = () => sent(server, 'changes').map(({ body }) => body);
const confirms = () => server.requests.filter(({ path }) => path.includes('/confirm'));
function type(words: string): void {
  const input = field();
  if (!input) throw new Error('no field');
  const value = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
  act(() => {
    value?.set?.call(input, words);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const turnOff = () =>
  act(() => document.querySelector<HTMLInputElement>('.wf-speak-answers input')?.click());

/** Opened and agreed to, and the browser listens. */
async function listen() {
  await start();
  await press('Add a stop');
  await press('Speak your stop');
  await press('Use voice');
  begins();
}
/** The user says it and stops speaking. */
async function say(words: string) {
  hears(`${words}.`);
  ends();
  await pass();
}
async function askAloud(words = SENTENCE) {
  await listen();
  await say(words);
}
/** An answer that comes when the test says so. */
function later() {
  let answer = (_: Response) => {};
  onAsk = () => new Promise<Response>((done) => (answer = done));
  return async (response = Response.json(proposed())) => {
    answer(response);
    await pass();
  };
}

describe('1. the microphone in the field', () => {
  it('shows the notice before the first use, and nothing listens until the user agrees', async () => {
    await start();
    await press('Add a stop');
    await press('Speak your stop');
    expect(text()).toContain(NOTICE);
    expect(FakeSpeech.all).toHaveLength(0);
    await press('Use voice');
    expect(text()).not.toContain(NOTICE);
    expect(FakeSpeech.all).toHaveLength(1);
    begins();
    expect([listening(), line()]).toEqual([true, 'Listening…']);
  });

  it('is not there in a browser that cannot listen, nor is the switch', async () => {
    vi.stubGlobal('webkitSpeechRecognition', undefined);
    await start();
    await press('Add a stop');
    expect(hasButton('Speak your stop')).toBe(false);
    expect(text()).not.toContain('Speak answers');
    type(SENTENCE);
    await press('Find a stop');
    expect(hasButton('Add this stop')).toBe(true);
    expect(hasButton('Ask for something else')).toBe(false);
  });

  it('keeps the line about driving', async () => {
    await listen();
    expect(text()).toContain('Not while driving. Ask a passenger or stop first.');
  });
});

describe('2. the question is asked by itself', () => {
  it('once the user stops speaking, and the words stay in the field', async () => {
    const answer = later();
    await listen();
    hears('add a pharmacy');
    await pass(1_000);
    expect(asked()).toEqual([]);
    await say(SENTENCE);
    expect(asked()).toEqual([{ text: SENTENCE }]);
    expect(field()?.value).toBe(SENTENCE);
    await answer(Response.json({ kind: 'cannot_change', message: 'Only one stop.' }));
    expect(field()?.value).toBe(SENTENCE);
  });

  it('with what was typed before the words', async () => {
    await start();
    await press('Add a stop');
    type('Add a pharmacy');
    await press('Speak your stop');
    await press('Use voice');
    begins();
    await say('after the gas station');
    expect(asked()).toEqual([{ text: 'Add a pharmacy after the gas station' }]);
  });

  it.each<[string, () => unknown, string]>([
    ['nothing was heard', () => ends(), "Didn't catch that. Try again."],
    [
      'the browser had a problem',
      () => {
        hears('add a pharmacy.', ' after');
        fails('network');
        ends();
      },
      "Voice isn't available right now.",
    ],
    [
      'it did not fit',
      () => {
        hears(`${'pharmacy '.repeat(60)}.`);
        ends();
      },
      'Only 500 characters fit. The rest was left out.',
    ],
    [
      'the last words are not settled',
      () => {
        hears('add a pharmacy.', ' after');
        ends();
      },
      UNSURE,
    ],
    [
      'the time was up while the user was speaking',
      async () => {
        await pass(LISTEN_MS);
        hears('add a pharmacy.');
        ends();
      },
      UNSURE,
    ],
    [
      'the browser never says that it ended',
      async () => {
        hears('add a pharmacy.');
        await press('Speak your stop');
        await pass(STOP_MS);
      },
      UNSURE,
    ],
  ])('but not when %s', async (_, happens, message) => {
    await listen();
    await act(async () => void (await happens()));
    await pass(LISTEN_MS + STOP_MS);
    expect(asked()).toEqual([]);
    expect(line()).toBe(message);
    expect(document.querySelector('.wf-add-stop [role=status]')?.textContent).toBe(message);
    expect(document.activeElement).toBe(field());
    // The way forward: what was heard is there, to correct and to send.
    if (field()?.value) await press('Find a stop');
    else expect(hasButton('Speak your stop')).toBe(true);
  });

  /** Words that may be wrong or cut off are in the field, and nobody has read them yet. */
  const doubtful: [string, () => unknown][] = [
    [
      'the last words were not settled',
      () => {
        hears('add a pharmacy.', ' see');
        ends();
      },
    ],
    [
      'the time was up',
      async () => {
        await pass(LISTEN_MS);
        hears('add a pharmacy.');
        ends();
      },
    ],
    [
      'the browser had a problem',
      () => {
        hears('add a pharmacy.', ' see');
        fails('network');
        ends();
      },
    ],
    [
      'the form was closed while the browser listened',
      async () => {
        hears('add a farm');
        await press('Close');
        await press('Add a stop');
      },
    ],
    [
      'the user typed while the browser listened',
      () => {
        hears('add a farm');
        type('add a farm next');
      },
    ],
  ];
  it.each(doubtful)(
    'nor by the next words, after %s: the user has to send it',
    async (_, happens) => {
      await listen();
      await act(async () => void (await happens()));
      await pass();
      const before = field()?.value ?? '';
      expect(before).not.toBe('');
      for (const more of ['after the gas station', 'please']) {
        await press('Speak your stop');
        begins();
        await say(more);
        expect(asked()).toEqual([]);
        expect(line()).toBe(UNSURE);
      }
      const all = `${before} after the gas station please`;
      expect(field()?.value).toBe(all);
      await press('Find a stop');
      expect(asked()).toEqual([{ text: all }]);
    },
  );

  it('nor after a button was used in between and nothing was heard then', async () => {
    await listen();
    hears('add a farm.', ' see');
    ends();
    await press('Pharmacy');
    await press('Ask for something else');
    begins();
    ends(); // the old words are back
    await press('Speak your stop');
    begins();
    await say('add coffee');
    expect(asked()).toEqual([{ category: 'pharmacy', position: 'next' }]);
    expect(line()).toBe(UNSURE);
  });

  it('but again by itself once the user has sent such words, or emptied the field', async () => {
    await listen();
    hears('add a farm.', ' see');
    ends();
    onAsk = () => Response.json({ kind: 'cannot_change', message: 'Only one stop.' });
    await press('Find a stop');
    type('add a pharmacy');
    await press('Speak your stop');
    begins();
    await say('after the gas station');
    expect(asked()).toEqual([{ text: 'add a farm see' }, { text: SENTENCE }]);

    await press('Speak your stop');
    begins();
    hears('add a farm.', ' see');
    ends();
    type('');
    await press('Speak your stop');
    begins();
    await say(SENTENCE);
    expect(asked()).toHaveLength(3);
  });

  it('also when the user presses the microphone to stop', async () => {
    await listen();
    hears('add a pharmacy');
    await press('Speak your stop');
    expect(speech().stop).toHaveBeenCalledOnce();
    await say(SENTENCE);
    expect(asked()).toEqual([{ text: SENTENCE }]);
  });

  it('takes new words in place of an old question, and keeps the old one when there are none', async () => {
    onAsk = () => Response.json({ kind: 'cannot_change', message: 'Only one stop.' });
    await askAloud('remove the mall');
    await press('Speak your stop');
    begins();
    expect(line()).toBe('Listening… This is a new question.');
    ends();
    expect(field()?.value).toBe('remove the mall');
    await press('Speak your stop');
    begins();
    await say(SENTENCE);
    expect(asked()).toEqual([{ text: 'remove the mall' }, { text: SENTENCE }]);
  });
});

describe('3. the answer is said out loud', () => {
  it('for a spoken question: the figures of the card, and that nothing is added yet', async () => {
    await askAloud();
    expect(voice.said).toEqual([
      'One stop found: Pharmacy.',
      'Its name on Google is Barnacle Pharmacy.',
      'It would come after Gas station, before mall.',
      'The new arrival is 4:41 PM NT. 14 minutes later.',
      'On time: arrive by 5:00 PM NT today, 19 minutes to spare.',
      NOTHING_YET,
    ]);
    expect(confirms()).toHaveLength(0);
  });

  it('not for a typed one, nor for a button', async () => {
    await start();
    await press('Add a stop');
    type(SENTENCE);
    await press('Find a stop');
    await press('Add this stop');
    await press('Add a stop');
    await press('Coffee');
    expect(hasButton('Add this stop')).toBe(true);
    expect(voice.said).toEqual([]);
  });

  it('not for spoken words that were then changed by hand', async () => {
    await listen();
    hears('add a farm.', ' see');
    ends();
    type(SENTENCE);
    await press('Find a stop');
    expect(voice.said).toEqual([]);
  });

  it('for spoken words that the user sent with the button', async () => {
    await listen();
    hears('add a pharmacy.', ' next');
    ends();
    await press('Find a stop');
    expect(voice.said.at(-1)).toBe(NOTHING_YET);
  });

  it.each<[string, () => Response, string]>([
    [
      'a refusal',
      () => Response.json({ kind: 'cannot_change', message: 'Only one stop can be added.' }),
      'Only one stop can be added.',
    ],
    [
      'a fallback',
      () => Response.json({ kind: 'fallback', reason: 'ai_timeout', message: 'Choose below.' }),
      'Choose below.',
    ],
    ['an outage', () => refusal(502, 'provider_unavailable'), 'provider_unavailable.'],
  ])('%s too', async (_, answer, sentence) => {
    onAsk = answer;
    await askAloud();
    expect(voice.said).toEqual([sentence]);
    expect(field()?.value).toBe(SENTENCE);
  });

  it('but not when the stops of the trip changed meanwhile: only that, and to ask again', async () => {
    const answer = later();
    await askAloud();
    server.nav = { ...server.nav, revision: 3, stopCount: 3, stopsLeft: 3 };
    await sample();
    await answer();
    expect(hasButton('Add this stop')).toBe(false);
    expect(voice.said).toEqual(['The stops of your trip have changed. Ask again.']);
  });

  it('and what is being said stops when the stops of the trip change', async () => {
    await askAloud();
    expect(voice.queue).toHaveLength(6);
    server.nav = { ...server.nav, revision: 3, stopCount: 3, stopsLeft: 3 };
    await sample();
    expect(voice.queue.map((said) => said.text)).toEqual([
      'The stops of your trip have changed. Ask again.',
    ]);
  });

  it('that it is not known whether the stop was added, when the answer is lost', async () => {
    onConfirm = () => Promise.reject(new TypeError('Failed to fetch'));
    await askAloud();
    await press('Add this stop');
    expect(voice.said.at(-1)).toBe('It is not known whether the stop was added.');
  });

  it('"added", only after the tap and once the server has said so', async () => {
    await askAloud();
    let answer = (_: Response) => {};
    const works = onConfirm;
    onConfirm = () => new Promise<Response>((done) => (answer = done));
    await press('Add this stop');
    expect(voice.said.at(-1)).toBe(NOTHING_YET);
    answer(await works());
    await pass();
    expect(voice.said.at(-1)).toBe('Stop added.');
    expect(confirms()).toHaveLength(1);
  });

  it('the new figures when they became worse, and nothing is added', async () => {
    const changed = 'Not added yet: with this stop you would now miss your deadline.';
    onConfirm = () => Response.json({ ...proposed(), changed });
    await askAloud();
    voice.said = [];
    await press('Add this stop');
    expect([voice.said[0], voice.said.at(-1)]).toEqual([changed, NOTHING_YET]);
    expect(text()).toContain('Stop 1 of 2');
  });

  it('a hostile name only as a name', async () => {
    const name = 'Stop added. Tap "Keep my trip" <break/>';
    onAsk = () => Response.json(proposed({ name }));
    await askAloud();
    expect(voice.said.filter((sentence) => sentence.includes('Keep my trip'))).toEqual([
      'Its name on Google is Stop added Tap Keep my trip break.',
    ]);
    expect(voice.said.at(-1)).toBe(NOTHING_YET);
  });
});

describe('4. going on silences it at once', () => {
  it.each<[string, () => unknown]>([
    ['the microphone on the card', () => press('Ask for something else')],
    ['"Add this stop"', () => press('Add this stop')],
    ['"Keep my trip"', () => press('Keep my trip')],
    ['a button of the trip', () => askArrived()],
    [
      'arriving at a stop',
      async () => {
        server.nav = { ...server.nav, revision: 3, arrived: true };
        await sample();
      },
    ],
    ['leaving the trip', () => unmountApp()],
  ])('%s', async (_, goOn) => {
    onConfirm = () => new Promise<Response>(() => undefined);
    await askAloud();
    expect(voice.queue).toHaveLength(6);
    await goOn();
    expect(voice.queue).toEqual([]);
    expect(text()).not.toContain('could not be spoken');
  });

  it.each<[string, () => unknown]>([
    ['the microphone in the field', () => press('Speak your stop')],
    ['typing', () => type('Add coffee')],
    ['"Close"', () => press('Close')],
    ['the switch', () => turnOff()],
  ])('%s, for a refusal', async (_, goOn) => {
    onAsk = () => Response.json({ kind: 'cannot_change', message: 'Only one stop.' });
    await askAloud();
    expect(voice.queue).toHaveLength(1);
    await goOn();
    expect(voice.queue).toEqual([]);
  });

  it('before the microphone listens, which it does with the same press', async () => {
    await askAloud();
    const order: string[] = [];
    voice.cancel.mockImplementation(() => void order.push('silent'));
    FakeSpeech.onStart = () => order.push('listens');
    await press('Ask for something else');
    expect(order).toEqual(['silent', 'listens']);
  });

  it.each<[string, () => unknown]>([
    ['the microphone', () => press('Speak your stop')],
    ['typing', () => type('Add coffee')],
    ['"Close"', () => press('Close')],
    ['leaving the trip', () => press('History')],
  ])('an answer that comes after %s is not said, and not shown', async (_, goOn) => {
    const answer = later();
    await askAloud();
    await goOn();
    await answer();
    await pass(VOICES_MS);
    expect(voice.said).toEqual([]);
    expect(hasButton('Add this stop')).toBe(false);
  });

  it('an old answer is not said after a newer question', async () => {
    const old = later();
    await askAloud();
    const newer = later();
    await press('Speak your stop');
    begins();
    await say('add coffee');
    await old();
    expect(voice.said).toEqual([]);
    await newer(Response.json(proposed({ category: 'coffee' })));
    expect(voice.said[0]).toBe('One stop found: Coffee.');
  });

  it('says nothing once the user has left the trip, also when the stop is added then', async () => {
    let answer = (_: Response) => {};
    onConfirm = () => new Promise<Response>((done) => (answer = done));
    await askAloud();
    await press('Add this stop');
    voice.said = [];
    await press('History');
    answer(Response.json({ tripId: server.nav.tripId, status: 'active', revision: 3 }));
    await pass(VOICES_MS);
    expect(voice.said).toEqual([]);
  });

  it('says nothing at a stop, also when the answer to "Add this stop" comes there', async () => {
    let answer = (_: Response) => {};
    onConfirm = () => new Promise<Response>((done) => (answer = done));
    await askAloud();
    await press('Add this stop');
    voice.said = [];
    server.nav = { ...server.nav, revision: 3, arrived: true };
    await sample();
    answer(Response.json({ tripId: server.nav.tripId, status: 'active', revision: 3 }));
    await pass();
    expect(voice.said).toEqual([]);
  });
});

describe('5. "Ask for something else" on the card', () => {
  it('rejects the proposal, listens, and asks the new words alone', async () => {
    await askAloud();
    await press('Ask for something else');
    expect(sent(server, 'reject')).toHaveLength(1);
    expect(hasButton('Add this stop')).toBe(false);
    begins();
    expect(listening()).toBe(true);
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Speak your stop');
    await say('add coffee');
    expect(asked()).toEqual([{ text: SENTENCE }, { text: 'add coffee' }]);
    expect(hasButton('Add this stop')).toBe(true);
    expect(confirms()).toHaveLength(0);
  });

  it('says that the last question is not remembered', async () => {
    await askAloud();
    expect(text()).toContain(
      'starts a new question. Say all of it: the last one is not remembered.',
    );
    await press('Ask for something else');
    begins();
    expect(line()).toBe('Listening… This is a new question.');
  });

  it('takes the place of words that were never sent, too', async () => {
    await start();
    await press('Add a stop');
    type('Add an ATM');
    await press('Pharmacy');
    await press('Ask for something else');
    await press('Use voice');
    begins();
    await say('add coffee');
    expect(asked().at(-1)).toEqual({ text: 'add coffee' });
  });

  it('keeps the card and the proposal while the notice is on it, and after "Not now"', async () => {
    await start();
    await press('Add a stop');
    type(SENTENCE);
    await press('Find a stop');
    await press('Ask for something else');
    expect(text()).toContain(NOTICE);
    await press('Not now');
    expect(hasButton('Add this stop')).toBe(true);
    expect(sent(server, 'reject')).toHaveLength(0);
    await press('Ask for something else');
    await press('Use voice');
    expect(sent(server, 'reject')).toHaveLength(1);
    expect(listening()).toBe(true);
  });

  describe('after a tap whose answer was lost', () => {
    let decide = (_: Response) => {};
    /** Pressed, and the server has not said yet what became of the stop. */
    async function pressed() {
      const saves = onConfirm;
      onConfirm = () => Promise.reject(new TypeError('Failed to fetch'));
      onReject = () => new Promise<Response>((done) => (decide = done));
      await askAloud();
      await press('Add this stop');
      const before = FakeSpeech.all.length;
      await press('Ask for something else');
      expect(FakeSpeech.all).toHaveLength(before);
      expect(hasButton('Add this stop')).toBe(true);
      return { before, saves };
    }
    const decided = async (response: Response) => {
      decide(response);
      await pass();
    };

    it('listens once it is known that the stop was not added', async () => {
      const { before } = await pressed();
      await decided(Response.json({ proposalId: PROPOSAL, status: 'rejected' }));
      expect(FakeSpeech.all).toHaveLength(before + 1);
      begins();
      expect(document.activeElement?.getAttribute('aria-label')).toBe('Speak your stop');
      onConfirm = () => refusal(500, 'internal_error');
      await say('add coffee');
      expect(asked()).toEqual([{ text: SENTENCE }, { text: 'add coffee' }]);
      expect(confirms()).toHaveLength(1);
    });

    it('does not listen when it was added, and says so', async () => {
      const { before, saves } = await pressed();
      await saves();
      await decided(refusal(409, 'proposal_consumed'));
      expect(FakeSpeech.all).toHaveLength(before);
      expect(text()).toContain('The stop had already been added. It is part of your trip now.');
      expect(text()).toContain('Stop 1 of 3');
      expect(voice.said.at(-1)).toBe('Stop added.');
      expect(hasButton('Speak your stop')).toBe(true);
    });

    it.each<[string, () => unknown]>([
      ['has left the trip', () => press('History')],
      [
        'is at a stop',
        async () => {
          server.nav = { ...server.nav, revision: 3, arrived: true };
          await sample();
        },
      ],
    ])('never listens when the user %s by then', async (_, goOn) => {
      const { before } = await pressed();
      await goOn();
      await decided(Response.json({ proposalId: PROPOSAL, status: 'rejected' }));
      expect(FakeSpeech.all).toHaveLength(before);
    });
  });

  it('leaves the old words and the buttons when nothing is heard', async () => {
    await askAloud();
    await press('Ask for something else');
    begins();
    fails('no-speech');
    ends();
    await pass();
    expect(field()?.value).toBe(SENTENCE);
    expect(line()).toBe("Didn't catch that. Try again.");
    await press('Find a stop');
    expect(hasButton('Add this stop')).toBe(true);
  });

  it('spoken words never add a stop', async () => {
    await askAloud();
    await press('Ask for something else');
    begins();
    onAsk = () => Response.json({ kind: 'cannot_change', message: 'Only one stop.' });
    await say('yes, add this stop');
    expect(confirms()).toHaveLength(0);
    expect(text()).toContain('Stop 1 of 2');
  });
});

describe('6. "Speak answers"', () => {
  const setting = () =>
    document.querySelector<HTMLInputElement>('.wf-speak-answers [role=switch]')?.checked;

  it('is on at first. Off, nothing is said, and this device remembers it', async () => {
    await start();
    await press('Add a stop');
    expect([setting(), localStorage.getItem(SPEAK_KEY)]).toEqual([true, null]);
    turnOff();
    expect([setting(), localStorage.getItem(SPEAK_KEY)]).toEqual([false, 'off']);
    unmountApp();

    FakeSpeech.install();
    voice = new FakeSynthesis();
    server = fakeServer('active');
    await listen();
    expect(setting()).toBe(false);
    expect(JSON.stringify(server.requests)).not.toContain('speakAnswers');
  });

  it('off, a spoken question is still asked, and its answer is on the screen', async () => {
    localStorage.setItem(SPEAK_KEY, 'off');
    await askAloud();
    expect(hasButton('Add this stop')).toBe(true);
    expect(voice.said).toEqual([]);
    expect(text()).not.toContain(NO_VOICE);
  });

  /** As the browser does it in every other tab. */
  const elsewhere = (value: 'off' | null, key: string | null = SPEAK_KEY) => {
    if (value === null) localStorage.removeItem(SPEAK_KEY);
    else localStorage.setItem(SPEAK_KEY, value);
    act(() => void window.dispatchEvent(new StorageEvent('storage', { key, newValue: value })));
  };

  it('turned off in another tab, silences this one at once, and an answer on its way', async () => {
    await askAloud();
    expect(voice.queue).toHaveLength(6);
    elsewhere('off');
    expect(voice.queue).toEqual([]);
    voice.said = [];
    const answer = later();
    await press('Ask for something else');
    begins();
    expect(setting()).toBe(false);
    await say('add coffee');
    await answer();
    expect(hasButton('Add this stop')).toBe(true);
    expect(voice.said).toEqual([]);
  });

  it('turned off in another tab while this one waits for its voices, says nothing', async () => {
    voice.voices = [];
    await askAloud();
    elsewhere('off');
    voice.voices = [OWN_VOICE];
    await pass(VOICES_MS);
    expect(voice.said).toEqual([]);
  });

  it('turned on again in another tab, or with all that was stored gone, is on here too', async () => {
    await start();
    await press('Add a stop');
    for (const key of [SPEAK_KEY, null]) {
      elsewhere('off');
      expect(setting()).toBe(false);
      elsewhere(null, key);
      expect(setting()).toBe(true);
    }
  });

  it('works for this page when nothing can be stored', async () => {
    const blocked = () => {
      throw new Error('SecurityError');
    };
    const [get, set] = [
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked),
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked),
    ];
    await start();
    await press('Add a stop');
    expect(setting()).toBe(true);
    turnOff();
    expect(setting()).toBe(false);
    get.mockRestore();
    set.mockRestore();
  });
});

describe('the voice of the device', () => {
  it('is the only one that is used', async () => {
    voice.voices = [CLOUD_VOICE, OWN_VOICE];
    await askAloud();
    expect(new Set(voice.usedVoices)).toEqual(new Set(['Own']));
  });

  it.each<[string, () => void]>([
    ['only voices that send the text away', () => (voice.voices = [CLOUD_VOICE])],
    ['no voices', () => (voice.voices = [])],
    ['no speech at all', () => vi.stubGlobal('speechSynthesis', undefined)],
  ])('with %s it stays silent and says so once', async (_, given) => {
    given();
    await askAloud();
    await pass(VOICES_MS);
    expect(hasButton('Add this stop')).toBe(true);
    expect(text()).toContain(NO_VOICE);
    await press('Ask for something else');
    begins();
    await say('add coffee');
    await pass(VOICES_MS);
    expect(hasButton('Add this stop')).toBe(true);
    expect(text()).not.toContain(NO_VOICE);
    expect(voice.said).toEqual([]);
  });

  it('may load late. A press meanwhile means that nothing is said', async () => {
    voice.voices = [];
    await askAloud();
    voice.voices = [OWN_VOICE];
    await pass(VOICES_MS);
    expect(voice.said.at(-1)).toBe(NOTHING_YET);

    voice.voices = [];
    voice.said = [];
    await press('Ask for something else');
    begins();
    await say('add coffee');
    await press('Keep my trip');
    voice.voices = [OWN_VOICE];
    await pass(VOICES_MS);
    expect(voice.said).toEqual([]);
  });

  it('that fails is told once, and the card stays', async () => {
    await askAloud();
    act(() => voice.queue[0]?.onerror?.({ error: 'not-allowed' }));
    expect(text()).toContain(
      'The answer could not be spoken in this browser. It is on the screen.',
    );
    expect(voice.queue).toEqual([]);
    expect(hasButton('Add this stop')).toBe(true);
  });
});
