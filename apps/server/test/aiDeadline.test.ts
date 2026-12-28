import { describe, expect, it } from 'vitest';
import { Category, localTime, twelveHour } from '@wayfinder/shared';
import {
  compareDeadline,
  relabel,
  resolveClockDeadline,
  resolveRelativeDeadline,
} from '../src/ai/deadlineCheck.js';
import { estimateStopDuration } from '../src/ai/stopDuration.js';
import { SEARCH, SOLVE, expectKind, intent, planner, toolCodes } from './aiHelpers.js';

const timeZone = 'America/St_Johns';
const now = Date.parse('2026-12-19T17:30:00.000Z'); // 14:00 in St. John's
const MIN = 60_000;

/** Reads a clock time and compares it at the same moment, as a planning turn does. */
const checkDeadline = (args: {
  localTime: string;
  nowMs: number;
  arrivalMs: number;
  drivingSeconds: number;
  timeZone: string;
}) => compareDeadline(resolveClockDeadline(args.localTime, args.nowMs, args.timeZone), args);

/** Deadline 15:00, one hour away. */
const check = (travelMs: number, drivingSeconds = 600, deadline = '15:00') =>
  checkDeadline({
    localTime: deadline,
    nowMs: now,
    arrivalMs: now + travelMs,
    drivingSeconds,
    timeZone,
  });

describe('deadline check', () => {
  it('treats a margin equal to the 5 minute buffer as on time, and just below as at risk', () => {
    expect(check(55 * MIN)).toMatchObject({ status: 'on_time', marginMinutes: 5 });
    expect(check(55 * MIN + 1)).toMatchObject({ status: 'at_risk', marginMinutes: 4 });
  });

  it('uses 10% of the driving time when that is larger', () => {
    const drivingSeconds = 100 * 60;
    expect(check(50 * MIN, drivingSeconds).status).toBe('on_time');
    expect(check(50 * MIN + 1, drivingSeconds).status).toBe('at_risk');
  });

  it('is at risk with no margin and late below it', () => {
    expect(check(60 * MIN)).toMatchObject({ status: 'at_risk', marginMinutes: 0 });
    expect(check(60 * MIN + 1)).toMatchObject({ status: 'late', marginMinutes: -1 });
  });

  it('reports a deadline before now as passed', () => {
    expect(check(10 * MIN, 600, '13:59').status).toBe('deadline_passed');
    expect(check(10 * MIN, 600, '14:00').status).toBe('late');
  });

  it('says how the deadline was read', () => {
    expect(check(0, 600, '16:30').display).toBe('4:30 PM NT today');
    expect(check(0, 600, '04:30').display).toBe('4:30 AM NT today');
    expect([twelveHour('00:05'), twelveHour('12:00')]).toEqual(['12:05 AM', '12:00 PM']);
  });

  it('uses the zone’s own day and offset, in summer and across a clock change', () => {
    expect(localTime(now, timeZone)).toBe('14:00');
    const at = (nowIso: string, deadline: string, arrivalIso: string) =>
      checkDeadline({
        localTime: deadline,
        nowMs: Date.parse(nowIso),
        arrivalMs: Date.parse(arrivalIso),
        drivingSeconds: 0,
        timeZone,
      }).marginMinutes;
    // 23:00 on July 1 in St. John's is already July 2 in UTC.
    expect(at('2026-07-02T01:30:00Z', '23:30', '2026-07-02T02:00:00Z')).toBe(0);
    // Clocks go forward on 8 March 2026: 01:00 is UTC-3:30, 04:00 is UTC-2:30.
    expect(at('2026-03-08T04:30:00Z', '04:00', '2026-03-08T06:30:00Z')).toBe(0);
  });

  const onDay = (nowIso: string, localTime: string, travelMin = 0) => {
    const nowMs = Date.parse(nowIso);
    const arrivalMs = nowMs + travelMin * MIN;
    return checkDeadline({ localTime, nowMs, arrivalMs, drivingSeconds: 0, timeZone });
  };

  it('[F12] refuses a time the clocks skip', () => {
    // 01:30 on 8 March 2026; at 02:00 the clocks jump to 03:00.
    for (const skipped of ['02:00', '02:30', '02:59']) {
      expect(onDay('2026-03-08T05:00:00Z', skipped)).toMatchObject({
        status: 'unresolvable_time',
        marginMinutes: null,
      });
    }
    expect(onDay('2026-03-08T05:00:00Z', '03:00')).toMatchObject({ marginMinutes: 30 });
  });

  it('[F12] reads a repeated time as its earliest occurrence still ahead', () => {
    // 1 November 2026: 01:30 comes at 04:00Z (UTC-2:30) and again at 05:00Z (UTC-3:30).
    const before = onDay('2026-11-01T03:30:00Z', '01:30', 45);
    expect(before).toMatchObject({ status: 'late', marginMinutes: -15 }); // not the later one
    expect(before.display).toBe('1:30 AM NT today (first of two, because the clocks go back)');
    const between = onDay('2026-11-01T04:40:00Z', '01:30', 10);
    expect(between).toMatchObject({ status: 'on_time', marginMinutes: 10 });
    expect(between.display).toContain('second of two');
    expect(onDay('2026-11-01T05:01:00Z', '01:30').status).toBe('deadline_passed');
  });
});

describe('a deadline tomorrow', () => {
  const at11 = Date.parse('2026-12-19T14:30:00.000Z');

  it('is that clock time on the next day', () => {
    expect(resolveClockDeadline('12:00', at11, timeZone, 'tomorrow')).toEqual({
      localTime: '12:00',
      display: '12:00 PM tomorrow NT',
      dateMs: Date.UTC(2026, 11, 20),
      instantMs: at11 + 25 * 60 * MIN,
    });
    const newYearsEve = Date.parse('2026-12-31T14:30:00.000Z');
    expect(resolveClockDeadline('12:00', newYearsEve, timeZone, 'tomorrow').instantMs).toBe(
      newYearsEve + 25 * 60 * MIN,
    );
  });

  it('follows the clocks of that day', () => {
    // Noon on 7 March 2026; the clocks skip from 2:00 to 3:00 that night.
    const before = Date.parse('2026-03-07T15:30:00.000Z');
    const tomorrow = (time: string) => resolveClockDeadline(time, before, timeZone, 'tomorrow');
    expect(tomorrow('12:00').instantMs).toBe(before + 23 * 60 * MIN);
    expect(tomorrow('02:30').instantMs).toBeNull();
  });

  it('is never worked out for another day', () => {
    const deadline = resolveClockDeadline('15:00', at11, timeZone, 'another');
    expect(deadline.display).toBe('3:00 PM NT on another day');
    const trip = { nowMs: at11, arrivalMs: at11 + MIN, drivingSeconds: 60 };
    expect(compareDeadline(deadline, trip)).toMatchObject({
      status: 'unresolvable_time',
      marginMinutes: null,
    });
  });
});

describe('a deadline counted from now', () => {
  it('is added by the server and cut to the minute that is shown', () => {
    expect(resolveRelativeDeadline(20, now + 45_000, timeZone)).toEqual({
      localTime: '14:20',
      display: '2:20 PM NT today',
      dateMs: expect.any(Number) as number,
      instantMs: now + 20 * MIN,
    });
  });

  it('may fall on the next day', () => {
    const late = Date.parse('2026-12-20T03:20:00.000Z'); // 23:50
    expect(resolveRelativeDeadline(30, late, timeZone)).toMatchObject({
      localTime: '00:20',
      display: '12:20 AM tomorrow NT',
      instantMs: late + 30 * MIN,
    });
  });
});

describe('a deadline some time later', () => {
  const late = Date.parse('2026-12-20T03:20:00.000Z'); // 23:50
  const day = 24 * 60 * MIN;

  it('is named from that moment, and stays the same instant', () => {
    const deadline = resolveClockDeadline('12:00', late, timeZone, 'tomorrow');
    const at = (nowMs: number) => relabel(deadline, nowMs, timeZone);
    expect(at(late).display).toBe('12:00 PM tomorrow NT');
    expect(at(late + 20 * MIN).display).toBe('12:00 PM NT today');
    expect(at(late + day + 20 * MIN).display).toBe('12:00 PM NT yesterday');
    expect(at(late + 3 * day).display).toBe('12:00 PM NT on another day');
    expect(at(late + 20 * MIN).instantMs).toBe(deadline.instantMs);
  });

  it('keeps saying which of two it is', () => {
    const before = Date.parse('2026-11-01T02:20:00.000Z'); // 23:50, the clocks go back at 2:00
    const deadline = resolveClockDeadline('01:30', before, timeZone, 'tomorrow');
    const after = relabel(deadline, before + 20 * MIN, timeZone).display;
    expect(after).toBe('1:30 AM NT today (first of two, because the clocks go back)');
  });

  it('is not worked out for a length of time on another day', () => {
    const deadline = resolveRelativeDeadline(20, late, timeZone, 'another');
    expect(deadline).toMatchObject({ localTime: null, instantMs: null, onAnotherDay: true });
    expect(relabel(deadline, late + day, timeZone)).toBe(deadline);
  });
});

describe('stop durations', () => {
  it('has the approved fixed estimate for every category', () => {
    const table = Object.fromEntries(Category.options.map((c) => [c, estimateStopDuration(c)]));
    expect(table).toEqual({
      fuel: 7,
      coffee: 10,
      pharmacy: 10,
      grocery: 15,
      restaurant: 30,
      ev_charging: 25,
      parking: 0,
      atm: 3,
    });
  });
});

// W-08. A deadline the server cannot read is left out of the plan and said so, never shown as met.
describe('a deadline that was not read', () => {
  const PLAZA = 'Take me to Puffin Plaza and get gas';
  const unread = (deadline_strength: 'must' | 'prefer' = 'must') =>
    intent(['fuel'], null, 'Puffin Plaza', { deadline_strength });
  const NOTE = (words: string) => `A time in your request wasn't used: '${words}'`;

  it.each([
    [`${PLAZA}, be there by half four`, 'half four'],
    [`${PLAZA}, I need to be at Puffin Plaza 45 minutes from now`, '45 minutes'],
    [`${PLAZA}, arrive in 20-30 minutes`, '20-30 minutes'],
    [`${PLAZA}, leave 45 minutes from now`, '45 minutes'],
  ])('%j has no deadline and names the words', async (text, words) => {
    const { run } = planner({ script: [{ tools: [unread(), SEARCH] }, { tools: [SOLVE] }] });
    const plan = expectKind(await run({ text }), 'plan');
    const shown = [plan, ...plan.alternatives];
    for (const variant of shown) {
      expect(variant.deadline).toBeUndefined();
      expect(variant.constraintSummary.map(({ kind }) => kind)).not.toContain('deadline');
    }
    expect(JSON.stringify(plan)).not.toMatch(/on_time|at_risk|deadline_passed/);
    expect(plan.notes).toContain(NOTE(words));
  });

  it('never makes a deadline of a departure', async () => {
    for (const [text, recorded] of [
      [`${PLAZA}, leave 45 minutes from now`, { arrival_within: { amount: 45, unit: 'minutes' } }],
      [`${PLAZA}, leave at 5`, { arrival_deadline_local: '17:00' }],
    ] as const) {
      const record = intent(['fuel'], null, 'Puffin Plaza', {
        ...recorded,
        deadline_strength: 'must',
      });
      const { run } = planner({
        script: [{ tools: [record, SEARCH] }, { tools: [unread(), SEARCH] }, { tools: [SOLVE] }],
      });
      const plan = expectKind(await run({ text }), 'plan');
      expect(toolCodes(plan)[0]).toBe('record_intent:ungrounded_number');
      expect(plan.deadline).toBeUndefined();
    }
  });
});

describe('a refusal that the model can follow', () => {
  const SLOW = 2_500; // each model call, as measured live (3.2 to 4.2 s)

  it('ends in a plan with the note when the length cannot be read', async () => {
    const text = 'Take me to Puffin Plaza and get gas, arrive in 20-30 minutes';
    const guessed = intent(['fuel'], null, 'Puffin Plaza', {
      arrival_within: { amount: 25, unit: 'minutes' },
    });
    const unread = intent(['fuel'], null, 'Puffin Plaza', { deadline_strength: 'prefer' });
    const { run, resultsBefore } = planner({
      script: [
        { tools: [guessed, SEARCH], delayMs: SLOW },
        { tools: [unread, SEARCH], delayMs: SLOW },
        { tools: [SOLVE], delayMs: SLOW },
      ],
    });
    const started = performance.now();
    const plan = expectKind(await run({ text }), 'plan');
    expect(performance.now() - started).toBeLessThan(8_500);
    expect(resultsBefore(1)[0]).toMatchObject({
      code: 'ungrounded_number',
      message:
        'arrival_within does not match user_request. The app reads no length of time for arriving there. Record null.',
    });
    expect(plan.trace.modelCalls).toBe(3);
    expect(plan.deadline).toBeUndefined();
    expect(plan.notes).toContain("A time in your request wasn't used: '20-30 minutes'");
  }, 15_000);

  it('accepts "45 minutes from now" at the first record', async () => {
    const text = 'Take me to Puffin Plaza and get gas, arrive by about 45 minutes from now';
    const record = intent(['fuel'], null, 'Puffin Plaza', {
      arrival_within: { amount: 45, unit: 'minutes' },
      deadline_strength: 'prefer',
    });
    const { run } = planner({
      script: [
        { tools: [record, SEARCH], delayMs: SLOW },
        { tools: [SOLVE], delayMs: SLOW },
      ],
    });
    const plan = expectKind(await run({ text }), 'plan');
    expect(toolCodes(plan)).toEqual([
      'record_intent:ok',
      'search_places:ok',
      'solve_constraints:ok',
    ]);
    expect(plan.deadline?.display).toBe('9:15 AM NT today'); // 45 minutes after 8:30
    expect(plan.notes).toEqual([]);
  }, 15_000);
});
