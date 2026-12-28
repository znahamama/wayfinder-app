// The reader of a planning turn told in lines: whatever way the bytes are cut, each valid step is
// told once and in order, only the last line decides, and the request is never sent a second time.
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HealthResponse,
  PLAN_TURN_LINES_TYPE,
  type PlanStep,
  type PlanTurnRequest,
  type PlanTurnResponse,
} from '@wayfinder/shared';
import { getJson, planTurn, resetSession } from '../src/api';
import { readLines } from '../src/lib/readLines';
import { mallClarification } from './fixtures/increment2';
import {
  COMPARING,
  FOUND,
  ROAD,
  UNDERSTOOD,
  answerLine,
  lineStream,
  stepLine,
} from './planning/lineStream';

const REQUEST: PlanTurnRequest = { text: 'to the mall', origin: { kind: 'place', ref: 'o' } };
const ANSWER = mallClarification();

afterEach(() => {
  resetSession();
  vi.unstubAllGlobals();
});

/** The turn against this response. Every request to the assistant is counted. */
function turn(response: Response | Promise<Response>, signal = new AbortController().signal) {
  const asked: RequestInit[] = [];
  vi.stubGlobal('fetch', (path: string, init: RequestInit) => {
    if (!path.endsWith('/ai/plan-turn')) return Promise.resolve(Response.json({}));
    asked.push(init);
    return Promise.resolve(response);
  });
  const steps: PlanStep[] = [];
  const result = planTurn(REQUEST, signal, (step) => steps.push(step)).then(
    (answer: PlanTurnResponse) => ({ answer }),
    (error: unknown) => ({ error }),
  );
  return { asked, steps, result };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const LINES = [stepLine(UNDERSTOOD), stepLine(FOUND), stepLine(COMPARING), answerLine(ANSWER)];

describe('planTurn', () => {
  it('asks for lines and accepts plain JSON too', async () => {
    const { asked, result } = turn(Response.json(ANSWER));
    expect(await result).toEqual({ answer: ANSWER });
    const accept = new Headers(asked[0]?.headers).get('Accept');
    expect(accept).toContain(PLAN_TURN_LINES_TYPE);
    expect(accept).toContain('application/json');
  });

  it('tells each step when its line is complete, before the answer', async () => {
    const stream = lineStream();
    const { steps, result, asked } = turn(stream.response);
    const text = `${stepLine(UNDERSTOOD)}\n`;
    stream.text(text.slice(0, 40));
    await settle();
    expect(steps).toEqual([]);
    stream.text(text.slice(40));
    await settle();
    expect(steps).toEqual([UNDERSTOOD]);
    stream.step(FOUND);
    await settle();
    expect(steps).toEqual([UNDERSTOOD, FOUND]);
    // The answer counts at once. The stream does not have to end first.
    stream.answer(ANSWER);
    expect(await result).toEqual({ answer: ANSWER });
    expect(asked).toHaveLength(1);
  });

  it('reads several lines that come at once, and a last line without a line break', async () => {
    const stream = lineStream();
    const { steps, result } = turn(stream.response);
    stream.text(LINES.join('\n'));
    stream.end();
    expect(await result).toEqual({ answer: ANSWER });
    expect(steps).toEqual([UNDERSTOOD, FOUND, COMPARING]);
  });

  it('reads the same whatever way the bytes are cut, also inside a letter', async () => {
    const cafe: PlanStep = {
      ...UNDERSTOOD,
      kind: 'understood',
      destination: 'Café Bérubé 🍁',
      stops: [],
      arriveByIso: null,
      timeZone: 'America/St_Johns',
    };
    const bytes = new TextEncoder().encode(`${stepLine(cafe)}\n${answerLine(ANSWER)}\n`);
    for (const size of [1, 2, 3, 7]) {
      const stream = lineStream();
      const { steps, result } = turn(stream.response);
      for (let i = 0; i < bytes.length; i += size) stream.bytes(bytes.slice(i, i + size));
      stream.end();
      expect(await result, `${size} bytes`).toEqual({ answer: ANSWER });
      expect(steps, `${size} bytes`).toEqual([cafe]);
    }
  });

  it('ignores a line that is no valid step, and goes on', async () => {
    const stream = lineStream();
    const { steps, result } = turn(stream.response);
    stream.text(
      [
        stepLine({ kind: 'weather', sunny: true }),
        stepLine({ kind: 'destination', places: [] }),
        stepLine({ ...ROAD, encodedPolyline: '' }),
        '{"type":"step","step":{"kind":',
        'null',
        '',
        stepLine(FOUND),
        answerLine(ANSWER),
      ].join('\n'),
    );
    stream.end();
    expect(await result).toEqual({ answer: ANSWER });
    expect(steps).toEqual([FOUND]);
  });

  it.each([
    ['ends', (stream: ReturnType<typeof lineStream>) => stream.end()],
    ['breaks off', (stream: ReturnType<typeof lineStream>) => stream.fail()],
  ])('is "could not be reached" when it %s without a last line', async (_, stop) => {
    const stream = lineStream();
    const { result, asked } = turn(stream.response);
    stream.step(UNDERSTOOD);
    await settle();
    stop(stream);
    expect(await result).toMatchObject({ error: { code: 'unreachable' } });
    await settle();
    expect(asked).toHaveLength(1);
  });

  it('fails with the error of the last line', async () => {
    const stream = lineStream();
    const { steps, result, asked } = turn(stream.response);
    stream.step(UNDERSTOOD);
    const error = { code: 'provider_timeout' as const, message: 'Google took too long' };
    stream.line({ type: 'error', error });
    expect(await result).toMatchObject({
      error: { code: 'provider_timeout', message: 'Google took too long.' },
    });
    expect(steps).toEqual([UNDERSTOOD]);
    expect(asked).toHaveLength(1);
  });

  it('fails as before on an error that comes instead of lines', async () => {
    const error = { code: 'ref_not_found', message: 'Search again' };
    const { result } = turn(Response.json({ error }, { status: 404 }));
    expect(await result).toMatchObject({
      error: { code: 'ref_not_found', message: 'Search again.' },
    });
  });

  it('tells nothing more once it was cancelled', async () => {
    const stream = lineStream();
    const controller = new AbortController();
    const { steps, result, asked } = turn(stream.response, controller.signal);
    stream.step(UNDERSTOOD);
    await settle();
    controller.abort();
    stream.step(FOUND);
    stream.answer(ANSWER);
    expect(await result).toHaveProperty('error');
    expect(steps).toEqual([UNDERSTOOD]);
    expect(asked).toHaveLength(1);
  });

  it('changes nothing for the other requests', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json({ status: 'ok', db: 'ok' })));
    expect(await getJson('/api/v1/health', HealthResponse)).toEqual({ status: 'ok', db: 'ok' });
  });
});

describe('readLines', () => {
  it('lets the stream go when the reader stops in the middle', async () => {
    const stream = lineStream();
    stream.text('one\ntwo\n');
    const { body } = stream.response;
    for await (const line of readLines(body!)) {
      expect(line).toBe('one');
      break;
    }
    expect(body!.locked).toBe(false);
  });
});
