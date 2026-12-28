// CP2 finding F06: a selection counts only if the user was really offered it, for this request.
import { describe, expect, it } from 'vitest';
import { FAKE_PLACES, FakeMapsAdapter } from '../src/maps/fake.js';
import type { Place, SearchTextArgs } from '../src/maps/types.js';
import { ProviderInvalidResponse } from '../src/maps/errors.js';
import { SESSION, SOLVE, TEXT, expectKind, intent, planner, toolCodes } from './aiHelpers.js';
import { fakeClock } from './helpers.js';

const [MALL, COLLEGE, ICEBERG] = FAKE_PLACES as [Place, Place, Place];
const REJECTED = { status: 400, code: 'invalid_selection' };

function setup(opts: Parameters<typeof planner>[0] = {}) {
  const clock = fakeClock();
  const context = planner({ clock, ...opts });
  const { refs, offers } = context;
  const issue = (place: Place) => refs.issuePlace(place, SESSION);
  const ref = issue(MALL);
  const offerId = offers.create([ref, issue(COLLEGE)], TEXT, SESSION, 0);
  return {
    ...context,
    clock,
    issue,
    ref,
    offerId,
    good: { offerId, slot: 'destination' as const, ref },
  };
}

describe('[F06] selections', () => {
  it('are refused before any model call unless they match a real offer', async () => {
    const { run, model, clock, issue, good, offers } = setup({ script: [] });
    const foreignOffer = offers.create([good.ref], TEXT, 'another-session', 0);
    const second = offers.create([good.ref], TEXT, SESSION, 0);
    const attempts = [
      { selections: [{ ...good, ref: issue(MALL) }] }, // same session, never offered
      { selections: [{ ...good, offerId: 'of_forged' }] },
      { selections: [{ ...good, offerId: foreignOffer }] },
      { selections: [{ ...good, slot: 'stop' as const }] },
      { selections: [good], text: 'Take me somewhere else' },
      { selections: [good, { ...good, offerId: second }] }, // two destinations
    ];
    for (const attempt of attempts) {
      await expect(run({ text: TEXT, ...attempt })).rejects.toMatchObject(REJECTED);
    }
    clock.advance(15 * 60_000);
    await expect(run({ text: TEXT, selections: [good] })).rejects.toMatchObject(REJECTED);
    expect(model.requests).toHaveLength(0);
  });

  it('(A1 d) are always eligible, however little they match the request', async () => {
    const { run, offers, issue } = setup({
      script: [{ tools: [intent(), SOLVE] }],
    });
    const college = issue(COLLEGE);
    const offerId = offers.create([college], TEXT, SESSION, 0);
    const response = await run({
      text: '  take me to PUFFIN plaza, and get gas! ', // the same request
      selections: [{ offerId, slot: 'destination', ref: college }],
    });
    expect(expectKind(response, 'plan').stops[0]?.name).toBe('Codfish College');
  });

  it('never name a stop: those are chosen by the solver', async () => {
    const { run, offers, issue, model } = setup({ script: [] });
    const stop = issue(ICEBERG);
    const offerId = offers.create([stop], TEXT, SESSION, 0);
    const selections = [{ offerId, slot: 'stop' as const, ref: stop }];
    await expect(run({ text: TEXT, selections })).rejects.toMatchObject(REJECTED);
    expect(model.requests).toHaveLength(0);
  });

  it('[F05] a success elsewhere does not reset the attempts of a failing search', async () => {
    class NoFuel extends FakeMapsAdapter {
      fuelSearches = 0;
      override searchText(args: SearchTextArgs, signal?: AbortSignal) {
        if (args.query !== 'gas station') return super.searchText(args, signal);
        this.fuelSearches += 1;
        // Not an outage: the second one would end the turn before this limit is reached.
        return Promise.reject(new ProviderInvalidResponse(true));
      }
    }
    const maps = new NoFuel();
    const again = { tools: [SOLVE] };
    const { run, good } = setup({
      maps,
      script: [{ tools: [intent(['fuel', 'coffee']), SOLVE] }, again, again, again],
    });
    const response = await run({ text: TEXT, selections: [good] });
    expect(maps.fuelSearches).toBe(3);
    // The coffee search succeeded at once and was not repeated.
    expect(maps.calls.filter((call) => call.method === 'searchText')).toHaveLength(1);
    expect(toolCodes(response).at(-1)).toBe('solve_constraints:retry_limit');
  });
});
