// CP2 findings F03, F04, F05 and F16: nothing late is accepted, nothing is left running, retries
// are counted per operation, and unknown usage is not reported as zero.
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import type { FakeToolCall } from '../src/ai/model/fake.js';
import { FakeMapsAdapter } from '../src/maps/fake.js';
import type { SearchTextArgs } from '../src/maps/types.js';
import { SEARCH, SOLVE, expectKind, fuelTrip, intent, planner, toolCodes } from './aiHelpers.js';

/** Blocks the event loop, so the deadline timer cannot fire. */
function block(ms: number): void {
  const end = performance.now() + ms;
  while (performance.now() < end);
}

describe('[F03] the deadline is absolute', () => {
  const DEADLINE = 80;

  it('discards a plan whose last maps call finished late while the timer was blocked', async () => {
    class SlowRoute extends FakeMapsAdapter {
      override async computeRoute(...args: Parameters<FakeMapsAdapter['computeRoute']>) {
        const route = await super.computeRoute(...args);
        block(DEADLINE + 20);
        return route;
      }
    }
    const script = [{ tools: [intent(), SEARCH] }, { tools: [SOLVE] }];
    const context = planner({ maps: new SlowRoute(), script, deadlineMs: DEADLINE });
    const response = expectKind(await context.run(), 'fallback');
    expect(response.reason).toBe('ai_timeout');
    expect(response.suggestedQuery).toBe('Puffin Plaza');
    expect(context.proposals.created).toHaveLength(0);
  });

  it('discards verified routes that come back after the fallback', async () => {
    // Ignores cancellation, like a provider that answers anyway.
    class LateRoutes extends FakeMapsAdapter {
      finished = 0;
      override async computeRoute(...[args]: Parameters<FakeMapsAdapter['computeRoute']>) {
        const route = await super.computeRoute(args);
        if (args.intermediates.length > 0) await sleep(200);
        this.finished += 1;
        return route;
      }
    }
    const maps = new LateRoutes();
    const { run, proposals, refs } = planner({ maps, script: fuelTrip(), deadlineMs: 120 });
    const response = await run();
    expect(expectKind(response, 'fallback').reason).toBe('ai_timeout');
    const [before, held, calls] = [structuredClone(response), refs.size, maps.calls.length];
    await sleep(250);
    expect(maps.finished).toBe(3); // the direct route and both plans did come back
    expect(response).toEqual(before);
    expect([refs.size, maps.calls.length]).toEqual([held, calls]);
    expect(proposals.created).toHaveLength(0);
  });

  it('issues no refs, and runs nothing more, once the time is up', async () => {
    class SlowSearch extends FakeMapsAdapter {
      override async searchText(...args: Parameters<FakeMapsAdapter['searchText']>) {
        const places = await super.searchText(...args);
        block(DEADLINE + 20);
        return places;
      }
    }
    const { run, refs, model } = planner({
      maps: new SlowSearch(),
      script: fuelTrip(),
      deadlineMs: DEADLINE,
    });
    expect(expectKind(await run(), 'fallback').reason).toBe('ai_timeout');
    expect(refs.size).toBe(0);
    expect(model.requests).toHaveLength(1);
  });
});

describe('[F04] a finished turn leaves no work behind', () => {
  it('refuses a batch over the tool limit before starting any of it', async () => {
    const maps = new FakeMapsAdapter();
    maps.delay(30);
    const script = [{ tools: [intent(), ...Array<typeof SEARCH>(8).fill(SEARCH)] }];
    const { run, refs } = planner({ maps, script });
    expect(expectKind(await run(), 'fallback').reason).toBe('ai_invalid_output');
    await sleep(80);
    expect(maps.calls).toHaveLength(0);
    expect(refs.size).toBe(0);
  });

  it('cancels the other calls when one fails unexpectedly', async () => {
    class Broken extends FakeMapsAdapter {
      override searchText(args: SearchTextArgs, signal?: AbortSignal) {
        if (args.query === 'gas station') return Promise.reject(new TypeError('bug'));
        return super.searchText(args, signal);
      }
    }
    const maps = new Broken();
    const { run, refs } = planner({
      maps,
      script: [
        { tools: [intent(['fuel', 'coffee']), SEARCH] },
        {
          tools: () => {
            maps.delay(30);
            return [SOLVE];
          },
        },
      ],
    });
    expect(expectKind(await run(), 'fallback').reason).toBe('ai_unavailable');
    const held = refs.size;
    await sleep(80);
    expect(refs.size).toBe(held);
  });
});

describe('[F05] attempts are counted per operation', () => {
  it('runs identical calls in one reply once', async () => {
    const maps = new FakeMapsAdapter();
    maps.failNext(99);
    const script = [{ tools: [intent(), SEARCH, SEARCH, SEARCH, SEARCH, SEARCH] }, { text: 'x' }];
    const response = await planner({ maps, script: [...script, { text: 'x' }] }).run();
    expect(maps.calls).toHaveLength(1);
    expect(toolCodes(response).filter((c) => c === 'search_places:duplicate_call')).toHaveLength(4);
  });

  it('stops after the first attempt and two retries', async () => {
    // Unusable answers: a second outage would end the turn before this limit is reached.
    const maps = new FakeMapsAdapter();
    const search = (...before: FakeToolCall[]) => ({
      tools: () => {
        maps.malformedNext();
        return [...before, SEARCH];
      },
    });
    const script = [search(intent()), search(), search(), search()];
    const response = await planner({ maps, script }).run();
    expect(maps.calls).toHaveLength(3);
    expect(toolCodes(response).at(-1)).toBe('search_places:retry_limit');
  });
});

describe('[F16] usage that was never reported', () => {
  const stuck = { delayMs: 5_000 };
  const traceOf = async (opts: Parameters<typeof planner>[0]) => (await planner(opts).run()).trace;

  it('is marked, and known usage is kept', async () => {
    expect(await traceOf({ script: fuelTrip() })).toMatchObject({ usageComplete: true });
    expect(await traceOf({ script: [stuck], deadlineMs: 50 })).toMatchObject({
      modelCalls: 1,
      inputTokens: 0,
      usageComplete: false,
    });
    const [first] = fuelTrip();
    expect(await traceOf({ script: [first ?? {}, stuck], deadlineMs: 50 })).toMatchObject({
      modelCalls: 2,
      inputTokens: 1000,
      usageComplete: false,
    });
    expect(await traceOf({ script: [{ errorStatus: 529 }, ...fuelTrip()] })).toMatchObject({
      modelCalls: 3,
      inputTokens: 2000,
      usageComplete: false,
    });
  });
});
