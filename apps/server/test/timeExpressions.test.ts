// The typed reading of times, and what it lets the model record. The first tables come from the
// tests of the earlier checks for numbers and days, which this reading replaced.
import { describe, expect, it } from 'vitest';
import { groundRequest } from '../src/ai/requestGrounding.js';
import { clockValue, readTimes, type TimeSpan } from '../src/ai/timeExpressions.js';
import { toConstraints } from '../src/ai/tools/execute.js';
import { ToolArgs } from '../src/ai/tools/definitions.js';
import { TIME_ZONE, intent } from './aiHelpers.js';

const MORNING = Date.parse('2026-12-19T12:00:00.000Z'); // 08:30 in St. John's
const EVENING = Date.parse('2026-12-19T21:30:00.000Z'); // 18:00

const only = <T extends TimeSpan['type']>(text: string, type: T) =>
  readTimes(text).spans.filter((s): s is Extract<TimeSpan, { type: T }> => s.type === type);
const clocks = (text: string, now = MORNING, day: 'today' | 'tomorrow' = 'today') =>
  only(text, 'clock').map(({ time }) => time && clockValue(time, day, now, TIME_ZONE));
const durations = (text: string) => only(text, 'duration').map(({ minutes }) => minutes);
/** The code of a refusal, or the day that the server read. */
const ground = (
  text: string,
  clock: string | null,
  extra: Record<string, unknown> = {},
  { destination = 'Avalon Mall', stops = [] as string[], now = MORNING } = {},
) => {
  const { input } = intent(stops, clock, destination, extra);
  const result = groundRequest(ToolArgs.record_intent.parse(input), text, now, TIME_ZONE);
  return result.ok ? result.request.day : result.code;
};
const within = (amount: number) => ({ arrival_within: { amount, unit: 'minutes' } });
const detour = (value: number) => ({ max_detour_minutes: { value, strength: 'must' } });
const TOMORROW = { deadline_day: 'tomorrow' };
/** The request of W-08. */
const FROM_NOW = 'Take me to the mall and stop for coffee, arrive by about 45 minutes from now';

describe('clock times', () => {
  it.each([
    ['16:30', 'be there by 4:30'],
    ['16:30', 'by 4:30 p.m. please'],
    ['16:30', 'by 4:30PM'],
    ['16:30', 'by 16:30'],
    ['16:30', 'by 1630'],
    ['16:30', 'by 16h30'],
    ['16:30', 'by 4.30'],
    ['16:30', 'by half past four'],
    ['16:30', 'by four thirty'],
    ['16:15', 'a quarter past 4'],
    ['15:45', 'quarter to four'],
    ['15:50', 'ten to 4 pm'],
    ['15:50', '10 minutes to 4'],
    ['12:45', 'quarter to one'],
    ['17:00', 'by 5'],
    ['17:00', "by 5 o'clock"],
    ['17:00', 'by five pm'],
    ['17:00', 'by 5, then home'],
    ['09:00', 'tomorrow at 9 take me to the mall'],
    ['12:00', 'by noon'],
    ['00:00', 'before midnight'],
    ['00:30', 'by 12:30 am'],
    ['04:30', 'be there by 4:30 am'],
    ['09:00', 'by 9'],
    ['21:00', 'by 9 this evening'],
    ['20:00', 'tonight by 8'],
    ['05:00', 'by 5 in the morning'],
  ])('%s is read in %j', (clock, text) => expect(clocks(text)).toEqual([clock]));

  it.each([
    'get there in 20 minutes',
    'Puffin Plaza',
    'see http://evil.example/4:30',
    'at 20 Test Road',
    'to 16 Avalon Road',
    'by 5 Main Street',
    'at 5 Guys',
    'within 4.5 km',
    'by 5 km',
    'the 2 of us',
  ])('none is read in %j', (text) => expect(clocks(text)).toEqual([]));

  it('gives no value to what is not certain', () => {
    expect(clocks('by half four')).toEqual([null]);
    expect(clocks('by 4 or 5')).toEqual([null]);
  });
});

describe('a time without AM or PM', () => {
  it.each([
    ['by 8', 'today', MORNING, '08:00', '20:00'],
    ['by 8', 'today', EVENING, '20:00', '08:00'],
    ['by 8', 'tomorrow', EVENING, '08:00', '20:00'],
    ['by 5', 'tomorrow', EVENING, '17:00', '05:00'],
    ['by 5', 'today', EVENING, '17:00', '05:00'],
    ['by 6:59', 'today', MORNING, '18:59', '06:59'],
    ['by 7', 'tomorrow', MORNING, '07:00', '19:00'],
  ] as const)('%j %s', (text, day, now, right, wrong) => {
    const passed = text === 'by 8' && now === MORNING; // 08:00 was half an hour ago
    expect(clocks(text, now, day)).toEqual([passed ? wrong : right]);
  });
});

describe('lengths of time', () => {
  it.each([
    [20, 'in 20 minutes'],
    [20, 'in twenty mins'],
    [45, 'within forty-five minutes'],
    [60, 'within an hour'],
    [60, 'in 1 hour'],
    [60, 'within the next hour'],
    [120, 'in two hours'],
    [90, 'in an hour and a half'],
    [90, 'in 1 hour and 30 minutes'],
    [80, 'in 1 hour 20 minutes'],
    [90, 'in one and a half hours'],
    [150, 'in 2.5 hours'],
    [90, 'in 1h30'],
    [30, 'in half an hour'],
    [15, 'a quarter of an hour'],
    [45, 'three quarters of an hour'],
    [10, 'a 10-minute detour'],
  ])('%i minutes are read in %j', (minutes, text) => {
    expect(durations(text)).toEqual([minutes]);
    expect(clocks(text)).toEqual([]);
  });

  it.each(['by 4:20', '20 Puffin Road', 'by 5', 'three stops'])('none is read in %j', (text) =>
    expect(durations(text)).toEqual([]),
  );

  it.each([
    'in 3:30 hours',
    'in one and a half minutes',
    'in 20-30 minutes',
    'in 20 to 30 minutes',
    'in a few minutes',
    'in a couple of hours',
  ])('%j has no certain value', (text) => expect(durations(text)).toEqual([null]));
});

describe('roles', () => {
  const roles = (text: string) =>
    readTimes(text).spans.map((span) =>
      span.type === 'day'
        ? `day ${span.day}`
        : `${span.role}${'category' in span && span.category ? ` ${span.category}` : ''} ${span.text}`,
    );
  it.each<[string, string[]]>([
    [
      'in 20 minutes with at most 5 minutes of detour',
      ['arrival_relative 20 minutes', 'detour 5 minutes'],
    ],
    [
      'Maximum detour 5 minutes, arrive in 20 minutes',
      ['detour 5 minutes', 'arrival_relative 20 minutes'],
    ],
    ['no more than 10 minutes out of my way', ['detour 10 minutes']],
    ['only 5 extra minutes', []],
    ['gas must not add more than 5 minutes', ['detour 5 minutes']],
    ['add 5 minutes at coffee', ['dwell coffee 5 minutes']],
    ['coffee 30 minutes before the mall', ['unknown 30 minutes']],
    ['Avalon Mall, I have 40 minutes', ['arrival_relative 40 minutes']],
    ['I have 40 minutes, take me to the Avalon Mall', ['arrival_relative 40 minutes']],
    ['I have 40 minutes for coffee', ['dwell coffee 40 minutes']],
    ['I have 40 minutes, for coffee', ['unknown 40 minutes']],
    ['I have 40 minutes for a quick coffee', ['unknown 40 minutes']],
    ['For coffee I have 40 minutes', ['unknown 40 minutes']],
    ['I have 40 minutes at the pharmacy', ['dwell pharmacy 40 minutes']],
    ['I have 40 minutes between meetings', ['unknown 40 minutes']],
    ['add at most 5 minutes', ['detour 5 minutes']],
    ['Get gas, but add at most 5 minutes to the trip', ['detour 5 minutes']],
    ['add 5 minutes at the pharmacy', ['dwell pharmacy 5 minutes']],
    ['add at most 5 minutes at the pharmacy', ['dwell pharmacy 5 minutes']],
    ['add at most 5 minutes at the big pharmacy', ['unknown 5 minutes']],
    ['At the pharmacy add at most 5 minutes', ['unknown 5 minutes']],
    ['add 5 minutes', ['unknown 5 minutes']],
    ['stop for coffee for 30 minutes', ['dwell coffee 30 minutes']],
    ['spend 30 minutes at coffee', ['dwell coffee 30 minutes']],
    ['a 30-minute coffee stop', ['dwell coffee 30-minute']],
    ['get gas and spend 20 minutes at the pharmacy', ['dwell pharmacy 20 minutes']],
    ['Get gas and be at Puffin Plaza in 5 minutes', ['arrival_relative 5 minutes']],
    [
      'Get me to the Avalon Mall in 20 minutes with stops for gas, coffee and a pharmacy',
      ['arrival_relative 20 minutes'],
    ],
    [
      'stop for coffee for 30 minutes, be there in 40 minutes',
      ['dwell coffee 30 minutes', 'arrival_relative 40 minutes'],
    ],
    ['I have 40 minutes to get there', ['arrival_relative 40 minutes']],
    ['the meeting takes 45 minutes', ['unknown 45 minutes']],
    ['leaving in 10 minutes', ['other 10 minutes']],
    ['be there by 5, they close at 6', ['arrival_clock 5', 'event 6']],
    ['gas before 5 and the mall by 6', ['other 5', 'arrival_clock 6']],
    ['by noon tomorrow', ['arrival_clock noon', 'day tomorrow']],
    // "From now" (W-08): an arrival after "by" or a word of arriving, never after leaving.
    [FROM_NOW, ['arrival_relative 45 minutes']],
    ['arrive by 45 minutes from now', ['arrival_relative 45 minutes']],
    ['arrive about 45 minutes from now', ['arrival_relative 45 minutes']],
    ['arrive around 45 minutes from now', ['arrival_relative 45 minutes']],
    ['get there 45 minutes from now', ['arrival_relative 45 minutes']],
    ['be there 45 minutes from now', ['arrival_relative 45 minutes']],
    ['Take me to the mall by 45 minutes from now', ['arrival_relative 45 minutes']],
    ['get me there half an hour from now', ['arrival_relative half an hour']],
    ['arrive by 1 hour and 15 minutes from now', ['arrival_relative 1 hour and 15 minutes']],
    ['gas, then the mall by 45 minutes from now', ['arrival_relative 45 minutes']],
    ['leave 45 minutes from now', ['unknown 45 minutes']],
    ['it closes 45 minutes from now', ['unknown 45 minutes']],
    ['it opens 45 minutes from now', ['unknown 45 minutes']],
    ['arrive at the mall and leave 45 minutes from now', ['unknown 45 minutes']],
    ['stop for coffee for 45 minutes', ['dwell coffee 45 minutes']],
    // When, not how long.
    ['stop for coffee 45 minutes from now', ['unknown 45 minutes']],
    ['at most 5 minutes of detour from now', ['detour 5 minutes']],
    ['arrive 20-30 minutes from now', ['arrival_relative 20-30 minutes']],
    // Not read: the cue is a name or a comma, so these stay unknown and are quoted as unused.
    ['Take me to the mall, 45 minutes from now', ['unknown 45 minutes']],
    ['I need to be at the mall 45 minutes from now', ['unknown 45 minutes']],
    ['Take me to the mall about 45 minutes from now', ['unknown 45 minutes']],
  ])('%j', (text, expected) => expect(roles(text)).toEqual(expected));

  it('gives no value to a range from now', () => {
    expect(durations('arrive 20-30 minutes from now')).toEqual([null]);
  });

  it('never reads one word twice', () => {
    const texts = [
      'by half past four tomorrow, 1 hour 20 minutes at coffee, 10 minutes to 4 on Monday',
      'twenty five past four thirty minutes an hour and a half past 4:30 pm Mon 12/21',
    ];
    for (const text of texts) {
      const { spans } = readTimes(text);
      const sorted = [...spans].sort((a, b) => a.from - b.from);
      expect(spans.length).toBeGreaterThan(1);
      sorted
        .slice(1)
        .forEach((span, i) => expect(span.from).toBeGreaterThanOrEqual(sorted[i]?.to ?? 0));
    }
  });
});

describe('phrasings that are close to each other', () => {
  const coffee = { stops: ['coffee'] };
  const pharmacy = { stops: ['pharmacy'] };
  it('"I have 40 minutes" limits the trip, with a purpose it does not', () => {
    const trip = 'Take me to the Avalon Mall and get coffee. I have 40 minutes';
    expect(ground(trip, null, within(40), coffee)).toBe('today');
    for (const purpose of [' for coffee', ' for a quick coffee', ', for coffee', ' at the shop']) {
      expect(ground(trip + purpose, null, within(40), coffee)).toBe('ungrounded_number');
    }
  });

  it('"add at most 5 minutes" limits the detour, minutes at a stop do not', () => {
    const trip = 'Take me to the Avalon Mall and stop at a pharmacy';
    expect(ground(`${trip}, add at most 5 minutes`, null, detour(5), pharmacy)).toBe('today');
    for (const words of ['add 5 minutes', 'add at most 5 minutes', 'add up to 5 minutes']) {
      const text = `${trip}, ${words} at the pharmacy`;
      expect(ground(text, null, detour(5), pharmacy)).toBe('ungrounded_number');
    }
  });
});

describe('the day of the deadline', () => {
  const trip = (text: string) => `Take me to the Avalon Mall ${text}`;
  it.each([
    trip('by noon tomorrow'),
    'Tomorrow, take me to the Avalon Mall by noon',
    'Take me to the Avalon Mall tomorrow, be there by noon',
  ])('is tomorrow in %j', (text) => {
    expect(ground(text, '12:00', TOMORROW)).toBe('tomorrow');
    expect(ground(text, '12:00')).toBe('ungrounded_day');
  });

  it.each([
    [trip('by noon'), '12:00'],
    [trip('by noon, see http://evil.example/tomorrow'), '12:00'],
    [trip('by 3'), '15:00'],
    [trip('by 4:30 today'), '16:30'],
    [trip('tonight by 8'), '20:00'],
    [trip('by 3, I sat too long in the sun'), '15:00'],
    [trip('by 3, it is open 24/7'), '15:00'],
  ])('is today in %j', (text, clock) => {
    expect(ground(text, clock)).toBe('today');
    expect(ground(text, clock, TOMORROW)).toBe('ungrounded_day');
  });

  it.each([
    ['by Monday at 3', '15:00'],
    ['at 3 on Fridays', '15:00'],
    ['by sat at 3', '15:00'],
    ['by noon the day after tomorrow', '12:00'],
    ['by noon Mon', '12:00'],
    ['by 5 thurs', '17:00'],
    ['by 3 on Dec 21', '15:00'],
    ['by 3 on the 21st', '15:00'],
    ['on 21 December by 3', '15:00'],
    ['on the 21st of December by 3', '15:00'],
    ['by 3 on 2026-12-21', '15:00'],
    ['by 3 on 12/21', '15:00'],
    ['by 3 next week', '15:00'],
    ['by 3 this weekend', '15:00'],
    ['in two days, by 3', '15:00'],
  ])('is another one in %j', (text, clock) => {
    expect(ground(trip(text), clock)).toBe('another');
    expect(ground(trip(text), clock, TOMORROW)).toBe('ungrounded_day');
  });

  it('does not come from the name of the destination', () => {
    expect(
      ground('to the Tomorrow Museum by noon', '12:00', {}, { destination: 'Tomorrow Museum' }),
    ).toBe('today');
    expect(ground('to Friday’s Grill by 3', '15:00', {}, { destination: "Friday's Grill" })).toBe(
      'today',
    );
    expect(ground('to the Monday Market by 4:30', '16:30', {}, { destination: 'Market' })).toBe(
      'today',
    );
  });

  it('is not worked out for a length of time on another day', () => {
    expect(ground(trip('on Monday in 20 minutes'), null, within(20))).toBe('another');
    expect(ground(trip('tomorrow in 20 minutes'), null, within(20))).toBe('another');
  });
});

describe('what may be recorded', () => {
  const TEXT = 'Take me to the Avalon Mall';
  it.each<[string, string, string | null, object]>([
    ['a clock from a length of time', `${TEXT} in 20 minutes`, '20:00', {}],
    ['a length of time from a clock', `${TEXT} by 4:20`, null, within(20)],
    ['a detour as the deadline', `${TEXT}, 5 minutes detour`, null, within(5)],
    ['the deadline as a detour', `${TEXT} in 20 minutes`, null, detour(20)],
    ['one span for two fields', `${TEXT} in 20 minutes`, null, { ...within(20), ...detour(20) }],
    ['a closing time', `${TEXT}, it closes at 6`, '18:00', {}],
    ['half four', `${TEXT} by half four`, '16:30', {}],
    ['the wrong half of the day', `${TEXT} by 5`, '05:00', {}],
    ['the first of two deadlines for the stop', `${TEXT} by 6 and get gas before 5`, '17:00', {}],
  ])('not %s', (_what, text, clock, extra) =>
    expect(ground(text, clock, extra as Record<string, unknown>)).toBe('ungrounded_number'),
  );

  it('a single time without any cue', () => {
    expect(ground('Avalon Mall 4:30', '16:30')).toBe('today');
  });

  it('names the times that nothing uses', () => {
    const { input } = intent([], null, 'Avalon Mall');
    const parsed = ToolArgs.record_intent.parse(input);
    const result = groundRequest(
      parsed,
      `${TEXT} by 4:30, the film is 2 hours long, they close at 9`,
      MORNING,
      TIME_ZONE,
    );
    expect(result).toMatchObject({ ok: true, request: { unused: ['4:30', '2 hours'] } });
  });
});

describe('a time inside a name (review 9)', () => {
  /** What the server makes of a record, with the names that the model gave. */
  const read = (
    text: string,
    clock: string | null,
    {
      destination = 'Avalon Mall',
      stops = [] as object[],
      ...extra
    }: Record<string, unknown> & {
      destination?: string;
      stops?: object[];
    } = {},
  ) => {
    const { input } = intent([], clock, destination, { stops, ...extra });
    return groundRequest(ToolArgs.record_intent.parse(input), text, MORNING, TIME_ZONE);
  };
  const cafe = (place_query: string) => ({ category: 'coffee', strength: 'must', place_query });
  const HIGH_NOON = 'Stop at High Noon Cafe and go to Avalon Mall';

  it.each([
    [HIGH_NOON, 'High Noon Cafe', 'Avalon Mall'],
    // "Get" and "be there" make a clock a time of arrival, but not one in a name.
    ['Get coffee at High Noon Cafe and go to Avalon Mall', 'High Noon Cafe', 'Avalon Mall'],
    // Nothing in this name but a time and a kind of stop.
    ['Stop at the Noon Cafe and go to Avalon Mall', 'Noon Cafe', 'Avalon Mall'],
    ['Stop for coffee and be at the Midnight Diner', 'coffee', 'Midnight Diner'],
  ])('is no deadline: %s', (text, stop, destination) => {
    const clock = text.includes('Midnight') ? '00:00' : '12:00';
    const stops = [cafe(stop)];
    expect(read(text, clock, { destination, stops })).toMatchObject({ code: 'ungrounded_number' });
    // Without a deadline it is fine, and nobody is told that a time was not used.
    expect(read(text, null, { destination, stops })).toMatchObject({
      ok: true,
      request: { unused: [] },
    });
  });

  it('leaves the real deadline beside it', () => {
    const stops = [cafe('High Noon Cafe')];
    expect(read(`${HIGH_NOON} by 5 pm`, '17:00', { stops })).toMatchObject({ ok: true });
    expect(read(`${HIGH_NOON} by 5 pm`, '12:00', { stops })).toMatchObject({
      message: expect.stringContaining('The app reads 17:00 there.') as string,
    });
    // Without a cue, the only time outside the name still counts.
    expect(read(`${HIGH_NOON} 5 pm`, '17:00', { stops })).toMatchObject({ ok: true });
  });

  it.each([
    ['Take me to Avalon Mall tomorrow by 5 pm', 'Avalon Mall tomorrow'],
    ['Take me to Avalon Mall tomorrow by 5 pm', 'Avalon Mall tomorrow by 5 pm'],
    ['Take me to Avalon Mall by 5 pm tomorrow', 'Avalon Mall by 5 pm tomorrow'],
    ['Take me to Avalon Mall tomorrow by 5 p.m.', 'Avalon Mall tomorrow by 5 p.m.'],
    // Cut off between the day and the time, or copied with what follows (second review, R2).
    ['Take me to Avalon Mall tomorrow by 5 pm', 'Avalon Mall tomorrow by'],
    ['Take me to Avalon Mall tomorrow, by 5 pm', 'Avalon Mall tomorrow, by'],
    ['Take me to Avalon Mall tomorrow by 5 pm please', 'Avalon Mall tomorrow by 5 pm please'],
  ])(
    '"tomorrow by 5 pm" is not part of a destination: %s, recorded as "%s"',
    (text, destination) => {
      expect(read(text, '17:00', { destination })).toMatchObject({ code: 'ungrounded_day' });
      expect(read(text, '17:00', { destination, ...TOMORROW })).toMatchObject({
        ok: true,
        request: { day: 'tomorrow' },
      });
      expect(read(text, null, { destination })).toMatchObject({
        ok: true,
        request: { unused: [expect.stringContaining('5 p')] },
      });
    },
  );

  it.each([
    ['Take me to Avalon Mall by 5 pm please', 'Avalon Mall by 5 pm please'],
    ['Take me to Avalon Mall by 5 pm, thanks', 'Avalon Mall by 5 pm, thanks'],
    ['Take me to Avalon Mall by 5 pm today', 'Avalon Mall by 5 pm today'],
    ['Take me to Avalon Mall by 5 pm please', 'Avalon Mall by'],
  ])(
    '[second review, R2] a deadline copied with the name still counts: %s',
    (text, destination) => {
      expect(read(text, '17:00', { destination })).toMatchObject({
        ok: true,
        request: { day: 'today', unused: [] },
      });
      // Left out, it is told to the user.
      expect(read(text, null, { destination })).toMatchObject({
        ok: true,
        request: { unused: ['5 pm'] },
      });
    },
  );

  it('[second review, R2] "tomorrow at" is cut off in the same way', () => {
    const text = 'Take me to Avalon Mall tomorrow at 5 pm';
    const destination = 'Avalon Mall tomorrow at';
    expect(read(text, '17:00', { destination })).toMatchObject({ code: 'ungrounded_day' });
    expect(read(text, '17:00', { destination, ...TOMORROW })).toMatchObject({
      ok: true,
      request: { day: 'tomorrow' },
    });
    // Whatever was recorded, the answer is the one for the name alone.
    expect(read(text, null, { destination })).toEqual(read(text, null));
  });

  it('a day with "on" before it is not part of a destination either', () => {
    const text = 'Take me to Avalon Mall by 5 pm on Friday';
    expect(read(text, '17:00', { destination: 'Avalon Mall by 5 pm on Friday' })).toMatchObject({
      request: { day: 'another' },
    });
  });

  it.each([
    ['to the Tomorrow Museum by noon', 'Tomorrow Museum'],
    ['to Ruby Tuesday by noon', 'Ruby Tuesday'],
    ['to High Noon by noon', 'High Noon'],
    ['to High Noon please, by noon', 'High Noon please'],
    ['to the Drive In by noon', 'Drive In'],
  ])('a name that has a day or a time in it stays whole: %s', (text, destination) => {
    expect(read(text, '12:00', { destination })).toMatchObject({
      ok: true,
      request: { day: 'today' },
    });
  });
});

describe('refusals name what can be sent (W-08)', () => {
  const TEXT = 'Take me to the Avalon Mall';
  /** The message of a refusal, or "ok". */
  const message = (text: string, clock: string | null, extra: Record<string, unknown> = {}) => {
    const { input } = intent([], clock, 'Avalon Mall', extra);
    const result = groundRequest(ToolArgs.record_intent.parse(input), text, MORNING, TIME_ZONE);
    return result.ok ? 'ok' : `${result.code}: ${result.message}`;
  };
  const visit = (category: string, minutes: number, place_query: string | null = null) => ({
    stops: [{ category, strength: 'must', place_query, dwell_minutes: minutes }],
  });
  const clock = (end: string) =>
    `ungrounded_number: arrival_deadline_local does not match user_request. ${end}`;
  const length = (end: string) =>
    `ungrounded_number: arrival_within does not match user_request. ${end}`;
  const stay = (end: string) =>
    `ungrounded_number: dwell_minutes does not match user_request. ${end}`;
  const NO_LENGTH = 'The app reads no length of time for arriving there. Record null.';
  const NO_VISIT = 'The app reads no length of visit for this stop. Record null for it.';

  it.each<[string, string, string | null, object, string]>([
    // arrival_deadline_local
    [
      'a readable arrival time',
      `${TEXT} by 4:20`,
      '16:00',
      {},
      clock('The app reads 16:20 there.'),
    ],
    [
      'two readable times',
      `${TEXT}, be there by 5 or by 6`,
      '19:00',
      {},
      clock('The app reads 17:00 or 18:00 there.'),
    ],
    [
      'only a length',
      `${TEXT} in 20 minutes`,
      '20:00',
      {},
      clock('The app reads no arrival time there. Use arrival_within.'),
    ],
    [
      'only a length from now',
      FROM_NOW,
      '09:15',
      {},
      clock('The app reads no arrival time there. Use arrival_within.'),
    ],
    [
      'half four',
      `${TEXT}, arrive by half four`,
      '16:30',
      {},
      clock('The app reads no arrival time there. Record null.'),
    ],
    [
      '4 or 5',
      `${TEXT}, arrive by 4 or 5`,
      '17:00',
      {},
      clock('The app reads no arrival time there. Record null.'),
    ],
    [
      'a departure',
      `${TEXT}, leave at 5`,
      '17:00',
      {},
      clock('The app reads no arrival time there. Record null.'),
    ],
    // arrival_within
    [
      'a readable length',
      `${TEXT} in 20 minutes`,
      null,
      within(25),
      length('The app reads 20 minutes there.'),
    ],
    [
      'two readable lengths',
      `${TEXT} in 20 minutes or in 30 minutes`,
      null,
      within(25),
      length('The app reads 20 or 30 minutes there.'),
    ],
    ['a range', `${TEXT}, arrive in 20-30 minutes`, null, within(25), length(NO_LENGTH)],
    ['a few minutes', `${TEXT}, arrive in a few minutes`, null, within(5), length(NO_LENGTH)],
    [
      'a departure from now',
      `${TEXT}, leave 45 minutes from now`,
      null,
      within(45),
      length(NO_LENGTH),
    ],
    ['a clock time', `${TEXT} by 4:20`, null, within(20), length(NO_LENGTH)],
    // dwell_minutes
    [
      'a range at a stop',
      `${TEXT} in 20 minutes, spend 20-30 minutes at coffee`,
      null,
      { ...within(20), ...visit('coffee', 25) },
      stay(NO_VISIT),
    ],
    [
      'a brand that was not recorded',
      `${TEXT}, 30 minutes at Tims`,
      null,
      visit('coffee', 30),
      stay(NO_VISIT),
    ],
    [
      'another stop',
      `${TEXT}, spend 30 minutes at the pharmacy`,
      null,
      visit('coffee', 30),
      stay(NO_VISIT),
    ],
    [
      'another value',
      `${TEXT}, spend 30 minutes at coffee`,
      null,
      visit('coffee', 25),
      stay('The app reads 30 minutes of visit for this stop.'),
    ],
  ])('%s', (_what, text, recorded, extra, expected) => {
    const got = message(text, recorded, extra as Record<string, unknown>);
    expect(got).toBe(expected);
    // Each one names a value the app read, the other field, or null.
    expect(got).toMatch(
      /(The app reads [^.]*\d[^.]*there\.|Use arrival_within\.|Record null( for it)?\.|for this stop\.)$/,
    );
  });

  it('accepts null where nothing can be read, and quotes the words as unused', () => {
    for (const text of [`${TEXT}, arrive by half four`, `${TEXT}, arrive in 20-30 minutes`]) {
      const { input } = intent([], null, 'Avalon Mall', { deadline_strength: 'must' });
      const result = groundRequest(ToolArgs.record_intent.parse(input), text, MORNING, TIME_ZONE);
      expect(result.ok && result.request.unused.length).toBe(1);
    }
  });

  it('takes "45 minutes from now" as a deadline 45 minutes after the request', () => {
    const { input } = intent(['coffee'], null, 'the mall', {
      ...within(45),
      deadline_strength: 'prefer',
    });
    const parsed = ToolArgs.record_intent.parse(input);
    const result = groundRequest(parsed, FROM_NOW, MORNING, TIME_ZONE);
    if (!result.ok) throw new Error(result.message);
    expect(result.request.unused).toEqual([]);
    const { deadline } = toConstraints(parsed, result.request, MORNING, TIME_ZONE);
    expect(deadline?.value.instantMs).toBe(MORNING + 45 * 60_000);
    expect(deadline?.value.localTime).toBe('09:15');
  });
});
