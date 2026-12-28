// @vitest-environment jsdom
// The start that the request names: it goes into the start field in front of the user, and "Plan trip"
// goes on with it. With the real App and a server that waits for the test.
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fuelCafePlan } from '../fixtures/increment2';
import {
  addStyles,
  hasButton,
  mountApp,
  pass,
  press,
  text,
  unmountApp,
} from '../navigationHelpers';
import { START_DELAY_MS, START_TIMEOUT_MS } from '../../src/useStartInWords';
import { hasStartWords, startWords } from '../../src/lib/startWords';
import { FakeSpeech, begins, ends, hears } from '../voiceHelpers';
import { START, composer, field, pickPlace, planningApi, type } from './planningHelpers';
import { key } from './suggestHelpers';

vi.hoisted(() => vi.stubEnv('VITE_GOOGLE_MAPS_BROWSER_KEY', 'test-key'));
vi.mock('@vis.gl/react-google-maps', async () => (await import('../map/mapMock')).mapMock());

const REF = `pl_${'w'.repeat(22)}`;
const OTHER = `pl_${'o'.repeat(22)}`;
const place = (ref: string, name: string, shortAddress = `${name} Road`) => ({
  ref,
  name,
  shortAddress,
  openNow: null,
  accessibility: { wheelchairParking: null, wheelchairEntrance: null },
  fuelTypes: null,
  location: { lat: 47.5738, lng: -52.7329 },
});
const MUN = place(REF, 'Memorial University');
const found = (one = MUN, typed = one.name) => ({ kind: 'place', typed, place: one });
const TRIP = 'Take me from Memorial University to the Avalon Mall';

/** The server wants to be left alone for a while. */
class RefusedOnce {
  constructor(readonly headers: Record<string, string>) {}
}

let api: ReturnType<typeof planningApi>;
let asked: string[];
/** What the server says about the start. A test replaces it. */
let answer: (text: string) => object | Promise<object> | null;
let positions: number;
let device: { denied: boolean };
beforeEach(async () => {
  api = planningApi(fuelCafePlan());
  asked = [];
  answer = () => found();
  const planning = globalThis.fetch as unknown as (p: string, i?: RequestInit) => Promise<Response>;
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (!path.endsWith('/places/start')) return planning(path, init);
    const words = (JSON.parse(init?.body as string) as { text: string }).text;
    asked.push(words);
    const body = await answer(words);
    if (body instanceof RefusedOnce) {
      const error = { code: 'rate_limited', message: 'Slow down' };
      return Response.json({ error }, { status: 429, headers: body.headers });
    }
    return body ? Response.json(body) : Response.json({}, { status: 503 });
  });
  positions = 0;
  device = { denied: false };
  const geolocation = {
    getCurrentPosition: (ok: PositionCallback, bad: PositionErrorCallback) => {
      positions += 1;
      if (device.denied) {
        const error = { code: 1, PERMISSION_DENIED: 1, TIMEOUT: 3 };
        return act(() => bad(error as GeolocationPositionError));
      }
      const coords = { latitude: 47.5, longitude: -52.7, accuracy: 10 };
      act(() => ok({ coords } as GeolocationPosition));
    },
  };
  Object.defineProperty(navigator, 'geolocation', { value: geolocation, configurable: true });
  mountApp();
  addStyles();
  await pass();
});
afterEach(() => {
  unmountApp();
  vi.unstubAllGlobals();
});

const row = () => document.querySelector('.wf-origin');
const live = () => row()?.querySelector('.wf-origin-summary');
const line = () => row()?.querySelector('.wf-start-line')?.textContent ?? '';
const started = () => live()?.querySelector('q')?.textContent ?? null;
const turns = () => api.sent('/ai/plan-turn').map(({ body }) => body as Record<string, unknown>);
const options = () => [...document.querySelectorAll('[role=option]')].map((o) => o.textContent);
const start = () => field('Search for a starting place');
async function write(words: string): Promise<void> {
  type(composer(), words);
  await pass(START_DELAY_MS);
}
/** An answer that waits until the test lets it go. */
function held(body: object = found()) {
  let go: () => void = () => undefined;
  const waits = new Promise<object>((resolve) => (go = () => resolve(body)));
  answer = () => waits;
  return async () => {
    go();
    await pass();
  };
}

describe('one place', () => {
  it('fills the start field once the user has stopped writing', async () => {
    type(composer(), TRIP);
    await pass(START_DELAY_MS - 1);
    expect(asked).toEqual([]);
    expect(started()).toBeNull();
    await pass(1);
    expect(asked).toEqual([TRIP]);
    expect(started()).toBe('Memorial University');
    expect(row()?.textContent).toContain('from your words');
    expect(row()?.querySelector('.wf-origin-new')).not.toBeNull();
    expect(hasButton('Change')).toBe(true);
    // Heard once: by the row itself, without the small words.
    const saying = [...document.querySelectorAll('[role=status], [aria-live]')].filter((part) =>
      part.textContent.includes('Memorial University'),
    );
    expect(saying).toEqual([live()]);
    expect(live()?.textContent).not.toContain('from your words');
    // The pin of the start.
    expect(document.querySelector('.wf-start-pill')).not.toBeNull();
    expect(turns()).toEqual([]);
    expect(positions).toBe(0);
  });

  it('is what "Plan trip" plans from', async () => {
    await write(TRIP);
    await press('Plan trip');
    expect(turns()).toMatchObject([{ text: TRIP, origin: { kind: 'place', ref: REF } }]);
    expect(hasButton('Review trip')).toBe(true);
  });

  it('is asked for once, whatever is written after it', async () => {
    await write('Take me from Memorial University');
    await write('Take me from Memorial University to');
    await write(TRIP);
    await write(`${TRIP} and stop for coffee, by 5`);
    expect(asked).toHaveLength(1);
    expect(started()).toBe('Memorial University');
  });

  it('comes from an example', async () => {
    const words =
      'Take me from Memorial University to the Avalon Mall and stop for coffee on the way';
    await press(words);
    await pass(START_DELAY_MS);
    expect(asked).toEqual([words]);
    expect(started()).toBe('Memorial University');
  });

  it('goes when the words go, and changes when they change', async () => {
    await write(TRIP);
    answer = () => found(place(OTHER, 'The Rooms'));
    await write('Take me from The Rooms to the Avalon Mall');
    expect(started()).toBe('The Rooms');
    await write('Take me to the Avalon Mall');
    expect(started()).toBeNull();
    expect(start()).not.toBeNull();
    // Known already.
    await write(TRIP);
    expect(started()).toBe('Memorial University');
    expect(asked).toHaveLength(2);
  });

  it('is no longer the start when the words say something else about it', async () => {
    answer = (words) => (words.includes('gift') ? { kind: 'none' } : found());
    await write('from Memorial University');
    expect(started()).toBe('Memorial University');
    await write('a gift from Memorial University');
    expect(started()).toBeNull();
  });

  it('drops an answer to words that are gone', async () => {
    const arrive = held();
    await write(TRIP);
    await write('Take me to the Avalon Mall');
    await arrive();
    expect(started()).toBeNull();
  });
});

it('is found in spoken words too', async () => {
  unmountApp();
  FakeSpeech.install();
  const planning = answer;
  const fetched = vi.fn((path: string, init?: RequestInit) => {
    if (!path.endsWith('/places/start')) return Promise.resolve(Response.json({}, { status: 503 }));
    asked.push((JSON.parse(init?.body as string) as { text: string }).text);
    return Promise.resolve(Response.json(planning('')));
  });
  vi.stubGlobal('fetch', fetched);
  mountApp();
  await pass();
  await press('Speak your trip');
  await press('Use voice');
  begins();
  hears('take me from');
  await pass(200);
  hears('take me from Memorial University to the mall.');
  ends();
  await pass(START_DELAY_MS);
  expect(asked).toEqual(['take me from Memorial University to the mall']);
  expect(started()).toBe('Memorial University');
});

describe('nothing to ask', () => {
  it.each([
    'Take me to the Avalon Mall',
    'I need to be there 20 minutes from now',
    'Meet me at the mall',
    'Take me from',
  ])('for %s', async (words) => {
    await write(words);
    expect(asked).toEqual([]);
    expect(row()?.querySelector('input')).not.toBeNull();
  });
});

describe('the position of the device', () => {
  beforeEach(() => (answer = () => ({ kind: 'device' })));
  const HERE = 'Take me from here to the Avalon Mall';

  it('is never asked for while writing, only by "Plan trip"', async () => {
    await write(HERE);
    expect(live()?.textContent).toContain('Your location, when you plan');
    expect(positions).toBe(0);
    await press('Plan trip');
    await pass();
    expect(positions).toBe(1);
    expect(turns()).toMatchObject([
      { text: HERE, origin: { kind: 'coords', lat: 47.5, lng: -52.7 } },
    ]);
  });

  it('says why there is none, and sends nothing', async () => {
    device.denied = true;
    await write(HERE);
    await press('Plan trip');
    await pass();
    expect(text()).toContain('Location access was denied.');
    expect(turns()).toEqual([]);
    expect(positions).toBe(1);
    expect(hasButton('Plan trip')).toBe(true);
    expect(start()).not.toBeNull();
  });

  it('gives way to a place that is picked instead', async () => {
    await write(HERE);
    await press('Change');
    await pickPlace('Search for a starting place', 'Memorial University');
    expect(line()).toContain('Your words say your location.');
    await press('Use it');
    expect(positions).toBe(1);
    expect(started()).toBeNull();
    expect(live()?.textContent).toContain('Your location');
  });
});

describe('several places', () => {
  const STADIUM = place(OTHER, 'Memorial Stadium');
  const TEXT = 'Take me from Memorial to the Avalon Mall';
  beforeEach(
    () => (answer = () => ({ kind: 'several', typed: 'Memorial', places: [MUN, STADIUM] })),
  );

  it('are asked about in the row, with the list open', async () => {
    composer()?.focus();
    await write(TEXT);
    expect(start().placeholder).toBe('Which Memorial do you mean?');
    expect(line()).toBe('Which Memorial do you mean?');
    expect(options()).toEqual([
      'Memorial UniversityMemorial University Road',
      'Memorial StadiumMemorial Stadium Road',
    ]);
    expect(document.activeElement).toBe(composer()); // nothing takes the focus while writing
    act(() => document.querySelectorAll<HTMLElement>('[role=option]')[1]?.click());
    await pass();
    expect(started()).toBe('Memorial Stadium');
    await press('Plan trip');
    expect(turns()).toMatchObject([{ origin: { ref: OTHER } }]);
  });

  it('make "Plan trip" ask, and send nothing', async () => {
    await write(TEXT);
    type(composer(), `${TEXT} now`); // closes the list
    expect(options()).toEqual([]);
    await press('Plan trip');
    expect(turns()).toEqual([]);
    expect(document.activeElement).toBe(start());
    expect(options()).toHaveLength(2);
    const key = (name: string) =>
      act(() => {
        start().dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
      });
    key('ArrowDown');
    key('ArrowDown');
    key('Enter');
    await pass();
    expect(started()).toBe('Memorial Stadium');
    // A choice alone sends nothing.
    expect(turns()).toEqual([]);
  });
});

describe('one place that is not named in full', () => {
  const HILL = place(REF, 'Memorial University of Newfoundland - Signal Hill Campus');
  const typed = 'Memorial University of Newfoundland';

  it('is asked about, and never set by itself', async () => {
    answer = () => ({ kind: 'several', typed, places: [HILL] });
    await write(`Take me from ${typed} to the Avalon Mall`);
    expect(started()).toBeNull();
    expect(start().placeholder).toBe('Did you mean this place?');
    expect(line()).toBe('Did you mean this place?');
    expect(options()).toHaveLength(1);
    await press('Plan trip');
    expect(turns()).toEqual([]);
    expect(document.activeElement).toBe(start());
    await key(start(), 'ArrowDown');
    await key(start(), 'Enter');
    expect(started()).toBe(HILL.name);
    await press('Plan trip');
    expect(turns()).toMatchObject([{ origin: { ref: REF } }]);
  });
});

describe('the first of several entries for one institution', () => {
  const SECOND = place(OTHER, 'Memorial University', '100 Elizabeth Ave');
  beforeEach(() => (answer = () => ({ ...found(), others: [SECOND] })));

  it('is set without a question, and "Change" offers the other ones', async () => {
    await write(TRIP);
    expect(started()).toBe('Memorial University');
    expect(line()).toBe('');
    expect(options()).toEqual([]);
    await press('Change');
    expect(started()).toBeNull();
    expect(document.activeElement).toBe(start());
    expect(options()).toEqual(['Memorial University100 Elizabeth Ave']);
    // The first one is still a press away.
    expect(line()).toContain('Your words say Memorial University.');
    expect(hasButton('Use it')).toBe(true);
    await key(start(), 'ArrowDown');
    await key(start(), 'Enter');
    expect(started()).toBe('Memorial University');
    expect(line()).toBe('');
    await press('Plan trip');
    expect(turns()).toMatchObject([{ text: TRIP, origin: { ref: OTHER } }]);
  });

  it('is what "Use it" brings back', async () => {
    await write(TRIP);
    await press('Change');
    await press('Use it');
    expect(started()).toBe('Memorial University');
    await press('Plan trip');
    expect(turns()).toMatchObject([{ origin: { ref: REF } }]);
  });
});

it('lets the user type on in the field while the list is open', async () => {
  const places = [place(OTHER, 'National War Memorial'), place(REF, 'Memorial Stadium')];
  answer = () => ({ kind: 'several', typed: 'Memorial', places });
  await write('Take me from Memorial to the Avalon Mall');
  start().focus();
  expect(options()).toHaveLength(2);
  type(start(), 'Memorial Univ');
  expect(start().value).toBe('Memorial Univ');
  expect(document.activeElement).toBe(start());
  expect(options()).toEqual([]); // nothing of the question is in the way
  type(start(), 'Memorial University');
  await key(start(), 'Enter');
  expect(document.querySelectorAll('.candidates button')).toHaveLength(1);
});

describe('a place that is typed while the question is open', () => {
  const TEXT = 'Take me from Memorial to the Avalon Mall';
  const WAR = place(OTHER, 'National War Memorial');
  beforeEach(() => (answer = () => ({ kind: 'several', typed: 'Memorial', places: [WAR, WAR] })));

  it('answers it when its name has the words', async () => {
    await write(TEXT);
    await pickPlace('Search for a starting place', 'Memorial University');
    expect(started()).toBe('Memorial University');
    expect(line()).toBe('');
    expect(row()?.textContent).toContain('from your words');
    await press('Plan trip');
    expect(turns()).toMatchObject([{ text: TEXT, origin: { kind: 'place', ref: START } }]);
    expect(turns()).toHaveLength(1);
  });

  it('goes with the words, like a start from the list', async () => {
    await write(TEXT);
    await pickPlace('Search for a starting place', 'Memorial University');
    await write('Take me to the Avalon Mall');
    expect(started()).toBeNull();
  });

  it('is a conflict when its name does not have them', async () => {
    await write(TEXT);
    await pickPlace('Search for a starting place', 'Avalon Mall');
    expect(started()).toBe('Avalon Mall');
    expect(line()).toBe('Your words say Memorial.Use it');
    await press('Plan trip');
    expect(turns()).toEqual([]);
    expect(document.activeElement?.textContent).toBe('Use it');
  });

  it.each([
    ['Memorial', 'Memorial University', true],
    ['the memorial', 'Memorial University', true],
    ['Cafe Montreal', 'Café Montréal', true],
    ['McDonalds', "McDonald's", true],
    ['Memorial', 'Avalon Mall', false],
    ['Memorial Library', 'Memorial University', false],
    ['Mem', 'Memorial University', false],
    ['the', 'The Rooms', false],
  ])('%s, %s: %s', (typed, name, fits) => expect(hasStartWords(typed, name)).toBe(fits));
});

describe('a trip that would end at the device', () => {
  const WORDS = "A trip can't end at your live location yet. Type the address or a place near you.";
  const TEXT = 'Take me from Memorial University to my location';
  const note = () => document.querySelector('.wf-composer [role=status]')?.textContent;
  beforeEach(() => {
    answer = (words) => (/to my location/.test(words) ? { kind: 'to_device' } : found());
  });

  it('is told in one line, and nothing is sent to the assistant', async () => {
    await write(TEXT);
    expect(note()).toBe(WORDS);
    expect(composer()?.value).toBe(TEXT);
    await press('Plan trip');
    expect(turns()).toEqual([]);
    expect(positions).toBe(0);
    expect(document.activeElement).toBe(composer());
    expect(document.querySelector('.wf-composer .wf-start-line--asks')).not.toBeNull();
    const described = composer()?.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(described)?.textContent).toBe(WORDS);
    // Other words: the line goes at once, and the trip is planned.
    type(composer(), TRIP);
    expect(note()).toBe('');
    await pass(START_DELAY_MS);
    expect(started()).toBe('Memorial University');
    await press('Plan trip');
    expect(turns()).toMatchObject([{ text: TRIP, origin: { ref: REF } }]);
  });

  it('is asked about without a start in the words too, and with one that is set', async () => {
    await pickPlace('Search for a starting place', 'Memorial University');
    await write('Take me to my location');
    expect(asked).toEqual(['Take me to my location']);
    expect(note()).toBe(WORDS);
    expect(started()).toBe('Memorial University');
    await press('Plan trip');
    expect(turns()).toEqual([]);
  });

  it('keeps the start that came from the words before', async () => {
    await write('Take me from Memorial University');
    await write(TEXT);
    expect(note()).toBe(WORDS);
    expect(started()).toBe('Memorial University');
  });

  it('is found out by "Plan trip" pressed at once', async () => {
    type(composer(), TEXT);
    await press('Plan trip');
    await pass();
    expect(note()).toBe(WORDS);
    expect(turns()).toEqual([]);
  });

  it('is as without it when the server cannot say', async () => {
    answer = () => null;
    await pickPlace('Search for a starting place', 'Memorial University');
    await write('Take me to my location');
    expect(note()).toBe('');
    await press('Plan trip');
    expect(turns()).toHaveLength(1);
  });

  it.each(['Bring me something here', 'Take me to my house', 'Here is what I want'])(
    'is not even asked about: %s',
    async (words) => {
      await write(words);
      expect(asked).toEqual([]);
    },
  );
});

describe('no place', () => {
  it('for a word that is not saved: what to do, in one line', async () => {
    answer = () => ({ kind: 'not_saved', typed: 'home' });
    await write('Take me from home to the Avalon Mall');
    const words = 'Home is not saved yet. Type the address, or save it in Preferences.';
    expect(line()).toBe(words);
    await press('Plan trip');
    expect(line()).toBe(words);
    expect(document.activeElement).toBe(start());
    expect(
      document.getElementById(start().getAttribute('aria-describedby') ?? '')?.textContent,
    ).toBe(words);
    expect(turns()).toEqual([]);
    // Typed by hand, as the line says.
    await pickPlace('Search for a starting place', 'Memorial University');
    expect(line()).toBe('');
    await press('Plan trip');
    expect(turns()).toMatchObject([{ origin: { ref: START } }]);
  });

  it('is looked for again after a visit to Preferences', async () => {
    answer = () => ({ kind: 'not_saved', typed: 'home' });
    await write('Take me from home to the Avalon Mall');
    await press('Preferences');
    answer = () => ({ kind: 'saved', typed: 'home', place: place(REF, '12 Elm Rd') });
    await press('Back to planning');
    await pass();
    expect(started()).toBe('12 Elm Rd');
    expect(asked).toHaveLength(2);
  });

  it('for a name that nothing has', async () => {
    answer = () => ({ kind: 'not_found', typed: 'Zzqqxx Hall' });
    await write('Take me from Zzqqxx Hall to the Avalon Mall');
    expect(line()).toBe('No place was found for "Zzqqxx Hall". Type another start here.');
    await press('Plan trip');
    expect(turns()).toEqual([]);
  });
});

describe('"Plan trip" too early', () => {
  it('waits, shows that it works, and goes on by itself', async () => {
    const arrive = held();
    type(composer(), TRIP);
    await press('Plan trip');
    expect(asked).toEqual([TRIP]); // at once, without waiting for a pause
    const button = document.querySelector('[form=composer]');
    expect(button?.textContent).toBe('Finding your start…');
    expect(button?.getAttribute('aria-busy')).toBe('true');
    expect(turns()).toEqual([]);
    await press('Finding your start…');
    await arrive();
    expect(asked).toHaveLength(1);
    expect(turns()).toMatchObject([{ text: TRIP, origin: { ref: REF } }]);
    expect(turns()).toHaveLength(1);
  });

  it('is forgotten when the user writes on', async () => {
    const arrive = held();
    type(composer(), TRIP);
    await press('Plan trip');
    type(composer(), `${TRIP} by 5`);
    await arrive();
    await pass(START_DELAY_MS);
    expect(started()).toBe('Memorial University');
    expect(turns()).toEqual([]);
    expect(hasButton('Plan trip')).toBe(true);
  });

  it.each([
    ['fails', () => (answer = () => null), 0],
    ['takes too long', () => void held(), START_TIMEOUT_MS],
  ])('is as without it when the answer %s', async (_, set, wait) => {
    set();
    type(composer(), TRIP);
    await press('Plan trip');
    await pass(wait);
    expect(line()).toBe('Add where you are starting from.');
    expect(document.activeElement).toBe(start());
    expect(turns()).toEqual([]);
    await pickPlace('Search for a starting place', 'Memorial University');
    await press('Plan trip');
    expect(turns()).toMatchObject([{ origin: { ref: START } }]);
    expect(asked).toHaveLength(1);
  });
});

describe('an answer that did not come', () => {
  const ADD = 'Add where you are starting from.';
  const EXAMPLE =
    'Take me from Memorial University to the Avalon Mall and stop for coffee on the way';
  const fails = () => (answer = () => null);
  const works = () => (answer = () => found());
  const limited = (seconds?: string) => {
    const headers: Record<string, string> = seconds ? { 'Retry-After': seconds } : {};
    answer = () => new RefusedOnce(headers);
  };

  it('is asked for again by "Plan trip", which waits and goes on by itself', async () => {
    fails();
    await write(TRIP);
    expect(asked).toHaveLength(1);
    expect(started()).toBeNull();
    const arrive = held();
    await press('Plan trip');
    expect(asked).toHaveLength(2);
    expect(document.querySelector('[form=composer]')?.textContent).toBe('Finding your start…');
    expect(turns()).toEqual([]);
    await arrive();
    expect(turns()).toMatchObject([{ text: TRIP, origin: { ref: REF } }]);
  });

  it('is never asked for by itself: one question for each press', async () => {
    fails();
    await write(TRIP);
    await pass(60_000);
    expect(asked).toHaveLength(1);
    for (const n of [2, 3]) {
      await press('Plan trip');
      await pass(60_000);
      expect(asked).toHaveLength(n);
      expect(line()).toBe(ADD);
    }
    expect(turns()).toEqual([]);
  });

  it('is asked for again after it took too long', async () => {
    held();
    await write(TRIP);
    await pass(START_TIMEOUT_MS);
    works();
    await press('Plan trip');
    expect(asked).toHaveLength(2);
    expect(turns()).toMatchObject([{ origin: { ref: REF } }]);
  });

  it('is asked for again when the same words are written again', async () => {
    fails();
    await write(TRIP);
    works();
    type(composer(), ''); // shorter than the pause, so nothing else was asked about
    await write(TRIP);
    expect(asked).toEqual([TRIP, TRIP]);
    expect(started()).toBe('Memorial University');
  });

  it('is asked for again when the same example is chosen again', async () => {
    fails();
    await press(EXAMPLE);
    await pass(START_DELAY_MS);
    expect(asked).toHaveLength(1);
    works();
    await press(EXAMPLE);
    await pass(START_DELAY_MS);
    expect(asked).toHaveLength(2);
    expect(started()).toBe('Memorial University');
    // An answer is an answer: nothing more is asked.
    await press(EXAMPLE);
    await pass(START_DELAY_MS);
    expect(asked).toHaveLength(2);
  });

  it.each([
    ['the time that the server names', '42', 42],
    ['a minute when it names none', undefined, 60],
  ])('waits after a rate limit for %s', async (_, header, seconds) => {
    limited(header);
    await write(TRIP);
    expect(asked).toHaveLength(1);
    works();
    await press('Plan trip'); // too early: nothing is sent, and the user is told as before
    expect(asked).toHaveLength(1);
    expect(line()).toBe(ADD);
    // Nor for other words.
    await write('Take me from The Rooms to the Avalon Mall');
    expect(asked).toHaveLength(1);
    await pass(seconds * 1000);
    expect(asked).toHaveLength(1);
    await press('Plan trip');
    expect(asked).toHaveLength(2);
    expect(turns()).toHaveLength(1);
  });

  it('is not needed any more with a start picked by hand', async () => {
    fails();
    await write(TRIP);
    await pickPlace('Search for a starting place', 'Memorial University');
    await press('Plan trip');
    expect(asked).toHaveLength(1);
    expect(turns()).toMatchObject([{ origin: { ref: START } }]);
  });
});

describe('a start that was picked by hand', () => {
  const ROOMS = 'Take me from The Rooms to the Avalon Mall';
  beforeEach(() => (answer = () => found(place(OTHER, 'The Rooms'))));

  it('wins over the words, and one line asks', async () => {
    await pickPlace('Search for a starting place', 'Memorial University');
    await write(ROOMS);
    expect(started()).toBe('Memorial University');
    expect(line()).toBe('Your words say The Rooms.Use it');
    await press('Plan trip');
    expect(turns()).toEqual([]);
    expect(document.activeElement?.textContent).toBe('Use it');
    expect(document.querySelector('.wf-start-line--asks')).not.toBeNull();
    await press('Use it');
    expect(started()).toBe('The Rooms');
    expect(line()).toBe('');
    expect(document.activeElement?.textContent).toBe('Change');
    await press('Plan trip');
    expect(turns()).toMatchObject([{ origin: { ref: OTHER } }]);
  });

  it('stays when the words go', async () => {
    await pickPlace('Search for a starting place', 'Memorial University');
    await write(ROOMS);
    await write('Take me to the Avalon Mall');
    expect(started()).toBe('Memorial University');
    expect(line()).toBe('');
    await press('Plan trip');
    expect(turns()).toMatchObject([{ origin: { ref: START } }]);
  });

  it('is not filled in again after "Change", but offered', async () => {
    await write(ROOMS);
    await press('Change');
    expect(started()).toBeNull();
    expect(line()).toBe('Your words say The Rooms.Use it');
    await write(`${ROOMS} by 5`);
    expect(started()).toBeNull();
    await pickPlace('Search for a starting place', 'Memorial University');
    expect(started()).toBe('Memorial University');
    expect(line()).toBe('Your words say The Rooms.Use it');
  });

  it('is not taken away while it is being typed', async () => {
    type(composer(), ROOMS);
    start().focus();
    type(start(), 'Memo');
    await pass(START_DELAY_MS);
    expect(start().value).toBe('Memo');
    expect(line()).toBe('Your words say The Rooms.Use it');
  });

  describe('and the words that name it', () => {
    const NAME = 'Memorial University';
    const AT = { lat: 47.5738, lng: -52.7329 };
    const MEMORIAL = 'Take me from Memorial to the Avalon Mall';
    const STREET = '230 Elizabeth Ave';
    /** What the search by hand finds. */
    const byHand = (more: object) => {
      const others = globalThis.fetch;
      vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
        if (!path.endsWith('/places/search')) return others(path, init);
        const known = { ...place(START, NAME), shortAddress: undefined };
        return Response.json({ candidates: [{ ...known, ...more }] });
      });
    };
    /** `metres` to the north of the place picked by hand. */
    const inWords = (ref: string, shortAddress: string | undefined, metres = 0) => ({
      ...place(ref, NAME),
      shortAddress,
      location: { ...AT, lat: AT.lat + metres / 111_195 },
    });
    const pickAndWrite = async () => {
      await pickPlace('Search for a starting place', NAME);
      await write(MEMORIAL);
    };

    it('is no other one when it is the same place, and goes with the ref for the words', async () => {
      byHand({ shortAddress: STREET });
      answer = () => ({ kind: 'place', typed: 'Memorial', place: inWords(REF, STREET, 3) });
      await pickAndWrite();
      expect(line()).toBe('');
      await press('Plan trip');
      expect(turns()).toMatchObject([{ origin: { ref: REF } }]);
    });

    it('goes with its own ref, wherever that is in the list', async () => {
      byHand({ shortAddress: STREET });
      const places = [inWords(OTHER, STREET), inWords(START, STREET)];
      answer = () => ({ kind: 'several', typed: 'Memorial', places });
      await pickAndWrite();
      expect(line()).toBe('');
      await press('Plan trip');
      expect(turns()).toMatchObject([{ origin: { ref: START } }]);
    });

    it.each<[string, object, ReturnType<typeof inWords>]>([
      ['no address is known', {}, inWords(REF, undefined)],
      ['one address is not known', { shortAddress: STREET }, inWords(REF, undefined)],
      ['the address is another one', { shortAddress: STREET }, inWords(REF, '1 Arctic Ave')],
      ['it is somewhere else', { shortAddress: STREET }, inWords(REF, STREET, 400)],
      [
        'where it is is not known',
        { shortAddress: STREET, location: undefined },
        inWords(REF, STREET),
      ],
    ])('asks when %s, and replaces nothing', async (_, picked, named) => {
      byHand(picked);
      answer = () => ({ kind: 'place', typed: 'Memorial', place: named });
      await pickAndWrite();
      expect(started()).toBe(NAME);
      expect(line()).toBe(`Your words say ${NAME}.Use it`);
      await press('Plan trip');
      expect(turns()).toEqual([]);
    });
  });
});

describe('a saved place, after a visit to Preferences', () => {
  const HOME = 'Take me from home to the Avalon Mall';
  const saved = (one: ReturnType<typeof place>) => ({ kind: 'saved', typed: 'home', place: one });
  const at = (ref: string, name: string, lat: number) => ({
    ...place(ref, name),
    location: { lat, lng: -52.7329 },
  });
  const ELM = at(REF, '12 Elm Rd', 47.5);
  const OAK = at(OTHER, '9 Oak St', 47.6);
  const visit = async (then: () => object | Promise<object> | null) => {
    await press('Preferences');
    answer = then;
    await press('Back to planning');
    await pass();
  };
  beforeEach(async () => {
    answer = () => saved(ELM);
    await write(HOME);
    expect(started()).toBe('12 Elm Rd');
  });

  it('is the new one when "home" was changed, and that is planned from', async () => {
    await visit(() => saved(OAK));
    expect(asked).toEqual([HOME, HOME]);
    expect(started()).toBe('9 Oak St');
    expect(line()).toBe('');
    await press('Plan trip');
    expect(turns()).toMatchObject([{ text: HOME, origin: { ref: OTHER } }]);
  });

  it('is gone when "home" was deleted, also from words that are written back later', async () => {
    await visit(() => ({ kind: 'not_saved', typed: 'home' }));
    expect(started()).toBeNull();
    expect(line()).toBe('Home is not saved yet. Type the address, or save it in Preferences.');
    await write('Take me to the Avalon Mall');
    await write(HOME);
    expect(started()).toBeNull();
    await press('Plan trip');
    expect(turns()).toEqual([]);
  });

  it('is asked about when its word fits several places now', async () => {
    await visit(() => ({ kind: 'several', typed: 'home', places: [OAK, MUN] }));
    expect(started()).toBeNull();
    expect(options()).toHaveLength(2);
  });

  it('stays in view meanwhile and is not set again when it is the same, and "Plan trip" waits', async () => {
    let go: (body: object) => void = () => undefined;
    const before = live();
    // The same place has another ref each time that it is looked up.
    await visit(() => new Promise<object>((resolve) => (go = resolve)));
    expect(started()).toBe('12 Elm Rd');
    await press('Plan trip');
    expect(turns()).toEqual([]);
    go(saved({ ...ELM, ref: OTHER }));
    await pass();
    expect(live()).toBe(before);
    expect(turns()).toMatchObject([{ origin: { ref: REF } }]);
  });

  it('is not used when the server cannot say, and "Plan trip" asks again', async () => {
    await visit(() => null);
    expect(started()).toBeNull();
    answer = () => saved(OAK);
    await press('Plan trip');
    expect(turns()).toMatchObject([{ origin: { ref: OTHER } }]);
  });

  it('follows too when the trip is made by hand meanwhile', async () => {
    await press('Pick stops yourself');
    await visit(() => saved(OAK));
    expect(started()).toBe('9 Oak St');
  });

  it('leaves a start alone that was picked by hand', async () => {
    await press('Change');
    await pickPlace('Search for a starting place', 'Memorial University');
    await visit(() => ({ kind: 'not_saved', typed: 'home' }));
    expect(started()).toBe('Memorial University');
    await visit(() => saved(OAK));
    expect(started()).toBe('Memorial University');
    expect(line()).toBe('Your words say 9 Oak St.Use it');
  });
});

it('asks nothing again after a visit to Preferences when the start is no saved place', async () => {
  await write(TRIP);
  const before = live();
  await press('Preferences');
  await press('Back to planning');
  await pass();
  expect(asked).toEqual([TRIP]);
  expect(started()).toBe('Memorial University');
  expect(live()).toBe(before);
});

describe('the words that are asked about', () => {
  it.each([
    ['from Memorial University to the mall', 'memorial university'],
    ["I'm at St. John's Airport, take me home", "st john's airport"],
    ['starting at The Rooms', 'the rooms'],
    ['from Port to Port Pharmacy to the mall', 'port to port pharmacy'],
    ['from Memorial and stop for gas', 'memorial'],
    ['from Memorial University I need gas', 'memorial university'],
    ['from Memorial University we’d like gas', 'memorial university'],
    ['from the hotel I am staying at', 'the hotel i am staying at'],
  ])('%s', (words, phrase) => {
    expect(startWords(words)?.phrase).toBe(phrase);
  });
  it.each(['take me to the mall', '20 minutes from now', 'at the mall', 'from'])(
    'are none in: %s',
    (words) => {
      expect(startWords(words)).toBeNull();
    },
  );
});
