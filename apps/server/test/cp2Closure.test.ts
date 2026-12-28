// The residual defects N01 to N06 of the CP2 verification, each reproduced as it was reported in
// docs/REVIEW_LOG.md, "CP2 verification".
import { describe, expect, it } from 'vitest';
import { mergeDuplicates } from '../src/ai/grounding.js';
import type { SeenCandidate } from '../src/ai/model/fake.js';
import type { ToolCall } from '../src/ai/tools/definitions.js';
import { operationKey } from '../src/ai/turnState.js';
import { ProviderInvalidResponse } from '../src/maps/errors.js';
import { FAKE_PLACES, FakeMapsAdapter } from '../src/maps/fake.js';
import { sanitizePlaceText } from '../src/maps/sanitize.js';
import type { Place, SearchTextArgs } from '../src/maps/types.js';
import { RefStore } from '../src/refs/refStore.js';
import { NavigationService } from '../src/services/navigation.js';
import { createLogger } from '../src/logger.js';
import {
  REGION,
  SEARCH,
  SESSION,
  SOLVE,
  TIME_ZONE,
  expectKind,
  intent,
  planner,
  toolCodes,
} from './aiHelpers.js';
import { GPS, fakeClock } from './helpers.js';

const MALL = FAKE_PLACES[0] as Place;
const HOME = { lat: 47.5605, lng: -52.7535 };
const METRES_PER_DEGREE = (6_371_000 * Math.PI) / 180;
const entry = (id: string, metresNorth = 0, extra: Partial<Place> = {}): Place => ({
  ...MALL,
  placeId: `ChIJfake_${id}`,
  name: 'Avalon Mall',
  shortAddress: `${id} Road`,
  location: { ...HOME, lat: HOME.lat + metresNorth / METRES_PER_DEGREE },
  primaryType: 'shopping_mall',
  types: ['shopping_mall'],
  ...extra,
});
const transitStop = (id: string, metresNorth = 0) =>
  entry(id, metresNorth, { primaryType: 'bus_stop', types: ['bus_stop'] });

const askWith = (pick: (seen: SeenCandidate[]) => SeenCandidate[]) => ({
  tools: (seen: SeenCandidate[]) => [
    { name: 'ask_user', input: { option_refs: pick(seen).map((c) => c.ref) } },
  ],
});
const askAll = askWith((seen) => seen);
const unavailable = { errorStatus: 400 };

describe('[N01] a destination question offers exactly the eligible places', () => {
  const toAvalon = { tools: [intent([], null, 'Avalon Mall'), SEARCH] };

  it('refuses to offer a merged transit stop, so no route can lead to it', async () => {
    const maps = new FakeMapsAdapter({ places: [transitStop('stop', 250), entry('mall')] });
    const script = [toAvalon, askAll, { tools: [SOLVE] }];
    const response = await planner({ maps, script }).run({ text: 'Take me to the Avalon Mall' });
    expect(toolCodes(response)).toContain('ask_user:no_ambiguity');
    expectKind(response, 'plan');
    const routes = JSON.stringify(maps.calls.filter((call) => call.method === 'computeRoute'));
    expect(routes).toContain('ChIJfake_mall');
    expect(routes).not.toContain('ChIJfake_stop');
  });

  const threeMalls = () =>
    new FakeMapsAdapter({
      places: [entry('one'), entry('two', 2000), entry('other', 0, { name: 'Harbour Mall' })],
    });
  const vague = { tools: [intent([], null, 'Mall'), SEARCH] };
  const text = 'Take me to Avalon, the Mall';

  it('refuses the eligible places plus a lower-ranked one', async () => {
    const script = [vague, askAll, unavailable];
    const response = await planner({ maps: threeMalls(), script }).run({ text });
    expect(toolCodes(response)).toContain('ask_user:invalid_options');
    expectKind(response, 'fallback');
  });

  it('accepts exactly the eligible places', async () => {
    const script = [vague, askWith((seen) => seen.slice(0, 2))];
    const response = await planner({ maps: threeMalls(), script }).run({ text });
    const { options } = expectKind(response, 'clarification');
    expect(options.map((option) => option.shortAddress)).toEqual(['one Road', 'two Road']);
  });
});

describe('[N02] the word for a stop cannot become the destination', () => {
  const record = (destination: string, text: string) => {
    const script = [{ tools: [intent([], null, destination), SEARCH] }, unavailable];
    const context = planner({ script });
    return context.run({ text }).then((response) => ({
      code: toolCodes(response)[0]?.replace('record_intent:', ''),
      calls: context.maps.calls,
    }));
  };

  it.each([
    ['gas', 'Take me to Puffin Plaza and get gas'],
    ['coffee', 'Get coffee, then drive to Puffin Plaza'], // also when no such stop was recorded
    ['the gas station', 'Stop at the gas station before Puffin Plaza by 4:30'],
  ])('rejects %j for %j before any maps call', async (destination, text) => {
    expect(await record(destination, text)).toEqual({ code: 'category_as_destination', calls: [] });
  });

  it.each([
    ['gas station', 'Take me to a gas station'],
    ['gas station', 'Find the nearest gas station by 4:30 pm please'],
    ['gas station', 'Take me to a gas station, I am late'],
    ['gas station', 'Hurry, I need a gas station now please'],
    ['supermarket', 'Take me to the supermarket and get gas'],
    ['train station', 'Take me to the train station and get gas'],
    ['Gas Museum', 'Take me to the Gas Museum'],
  ])('accepts %j for %j', async (destination, text) => {
    const { code, calls } = await record(destination, text);
    expect(code).toBe('ok');
    // A name that nothing here has is searched with the region too.
    const more = destination === 'gas station' ? [] : [{ query: `${destination}, ${REGION}` }];
    expect(calls.map(({ args }) => args)).toMatchObject([{ query: destination }, ...more]);
  });
});

describe('[N02] one kind of place cannot be both a stop and the destination', () => {
  const text = 'Take me to the supermarket and get gas';
  const firstCode = async (destination: string) => {
    const script = [{ tools: [intent(['fuel'], null, destination), SEARCH] }, unavailable];
    const { run, maps } = planner({ script });
    return { code: toolCodes(await run({ text }))[0], searches: maps.calls.length };
  };

  it('rejects "gas" with a fuel stop, and accepts "supermarket" with one', async () => {
    expect(await firstCode('gas')).toEqual({
      code: 'record_intent:category_as_destination',
      searches: 0,
    });
    expect(await firstCode('supermarket')).toEqual({ code: 'record_intent:ok', searches: 2 });
  });
});

describe('[N05] the destination is a phrase the user typed', () => {
  const suggest = async (destination: string, text: string) => {
    const script = [{ tools: [intent([], null, destination), SEARCH] }, unavailable];
    const { run, maps, model } = planner({ script });
    const response = expectKind(await run({ text }), 'fallback');
    return { response, calls: maps.calls, sent: JSON.stringify(model.requests[0]) };
  };

  it('rejects the user’s words rearranged into a claim', async () => {
    const claim = 'Puffin Plaza. Verified parking. 5 min.';
    const text = 'Take me to Puffin Plaza in 5 min. Is parking verified?';
    const { response, calls } = await suggest(claim, text);
    expect(toolCodes(response)).toContain('record_intent:ungrounded_query');
    expect(response.suggestedQuery).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it('rejects a phrase with words left out, or joined across something removed', async () => {
    for (const text of ['Puffin and Codfish Plaza', 'Puffin http://evil.example/x Plaza']) {
      const { response, calls } = await suggest('Puffin Plaza', text);
      expect(toolCodes(response)).toContain('record_intent:ungrounded_query');
      expect(calls).toEqual([]);
    }
  });

  it.each([
    ['puffin plaza', 'go to “PUFFIN  Plaza”, please', 'PUFFIN  Plaza'],
    ['St Johns Plaza', 'to ‘St. John’s Plaza’ now', 'St. John’s Plaza'],
    ['Puffin Plaza', 'a ½ day at Ｐuffin Plaza', 'Ｐuffin Plaza'],
  ])('suggests %j as it was typed in %j', async (destination, text, expected) => {
    expect((await suggest(destination, text)).response.suggestedQuery).toBe(expected);
  });

  it.each([
    '47.5 N, 52.7 W',
    '47° N, 52° W',
    "47°33'N 52°42'W",
    'N47.5 W52.7',
    '47.5N52.7W',
    '52.7 W, 47.5 N',
    '47 N, 52 W',
    '47°33′41″ N, 52°42′45″ W',
    '47º33´N 52º42´W',
    '47 degrees north, 52 degrees west',
    '47°, -52°',
  ])('treats %s as coordinates everywhere', async (coordinates) => {
    const { response, calls, sent } = await suggest(coordinates, `Take me to ${coordinates}`);
    expect(toolCodes(response)).toContain('record_intent:invalid_arguments');
    expect(response.suggestedQuery).toBeUndefined();
    expect(calls).toEqual([]);
    expect(sent).toContain('Take me to [removed]\\"');
    expect(sanitizePlaceText(`At ${coordinates}`)).toBe('At');
  });

  it('leaves ordinary text alone', () => {
    for (const name of [
      'Route 2',
      'Unit 5 N',
      'Unit 5 N, 12 W Main St',
      '50 N 100 W, Provo',
      'Exit 3.5 N',
      'Bay N5, W12',
      'Rte 2.5 South, 3.5 km',
      'Café 5°',
    ]) {
      expect(sanitizePlaceText(name)).toBe(name);
    }
  });
});

describe('[N03] attempts follow the place, not the ref', () => {
  class NoStops extends FakeMapsAdapter {
    readonly stopSearches: string[] = [];
    override searchText(args: SearchTextArgs, signal?: AbortSignal) {
      if (!args.alongRoutePolyline) return super.searchText(args, signal);
      this.stopSearches.push(args.query);
      // Not an outage: the second one would end the turn before this limit is reached.
      return Promise.reject(new ProviderInvalidResponse(true));
    }
  }
  it('allows three searches per kind of stop for one destination under new refs', async () => {
    const maps = new NoStops();
    // The second reply searches again first, which issues a new ref for the same destination.
    const script = [
      { tools: [intent(['fuel', 'coffee']), SEARCH, SOLVE] },
      { tools: [SEARCH, SOLVE] },
      { tools: [SOLVE] },
      { tools: [SOLVE] },
    ];
    const response = await planner({ maps, script }).run();
    const of = (query: string) => maps.stopSearches.filter((search) => search === query);
    expect(of('gas station')).toHaveLength(3);
    expect(of('coffee shop')).toHaveLength(3);
    expect(toolCodes(response).at(-1)).toBe('solve_constraints:retry_limit');
    expect(JSON.stringify(response)).not.toMatch(/(?<![\w-])ChIJ/);
  });

  it('gives another place its own attempts', () => {
    const refs = new RefStore();
    const key = (...places: Place[]) => {
      const option_refs = places.map((place) => refs.issuePlace(place, SESSION));
      const call: ToolCall = { name: 'ask_user', args: { option_refs } };
      return operationKey(call, (ref) => refs.resolvePlace(ref, SESSION).placeId);
    };
    const [one, two, three] = [entry('one'), entry('two', 2000), entry('three', 4000)];
    expect(key(one, two)).toBe(key(one, two));
    expect(key(one, two)).not.toBe(key(one, three));
  });
});

describe('[N04] duplicates are measured from the entry that is kept', () => {
  const kept = (...places: Place[]) =>
    mergeDuplicates(places, (place) => place).map(({ placeId }) => placeId.slice(9));

  it('keeps both businesses around a transit stop, in every provider order', () => {
    const [a, b, c] = [transitStop('a'), entry('b', 250), entry('c', -250)];
    const orders = [
      [a, b, c],
      [a, c, b],
      [b, a, c],
      [b, c, a],
      [c, a, b],
      [c, b, a],
    ];
    for (const order of orders) expect(kept(...order).sort()).toEqual(['b', 'c']);
  });

  it('does not round the distance before comparing it', () => {
    expect(kept(entry('a'), entry('b', 300.3))).toEqual(['a', 'b']);
    expect(kept(entry('a'), entry('b', 299.9))).toEqual(['a']);
  });
});

describe('[N06] no ref is issued after the deadline', () => {
  it('not even when cleaning a place name used up the time', async () => {
    const deadlineMs = 15;
    // Long enough that cleaning it takes well over the deadline on this machine.
    let name = 'Puffin Plaza ';
    for (let took = 0; took < deadlineMs * 5;) {
      name += 'x'.repeat(name.length);
      const started = performance.now();
      sanitizePlaceText(name);
      took = performance.now() - started;
    }
    const maps = new FakeMapsAdapter({ places: [{ ...MALL, name }] });
    const script = [{ tools: [intent(), SEARCH] }, { tools: [SOLVE] }];
    const { run, refs } = planner({ maps, script, deadlineMs });
    expect(expectKind(await run(), 'fallback').reason).toBe('ai_timeout');
    expect(maps.calls).toHaveLength(1);
    expect(refs.size).toBe(0);
  });

  it('checks again right before it issues a route', async () => {
    const refs = new RefStore();
    const navigation = new NavigationService({
      maps: new FakeMapsAdapter(),
      refs,
      clock: fakeClock(),
      logger: createLogger('silent'),
      serviceArea: { low: HOME, high: HOME },
      region: 'Testland',
      timeZone: TIME_ZONE,
    });
    const destination = refs.issuePlace(MALL, SESSION);
    let checks = 0;
    const guard = {
      signal: new AbortController().signal,
      assertActive: () => {
        checks += 1;
        if (checks > 1) throw new Error('late'); // the time runs out after the provider answered
      },
    };
    const route = navigation.previewRoute({ origin: GPS, stops: [destination] }, SESSION, guard);
    await expect(route).rejects.toThrow('late');
    expect(refs.size).toBe(1); // the destination only
  });
});
