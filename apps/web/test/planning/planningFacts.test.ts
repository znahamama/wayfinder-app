// What is known of a request while it is planned: the rules in the comment of PlanStep, in every
// order the server can send, and what each row of the panel says about it.
import { describe, expect, it } from 'vitest';
import type { PlanStep, PlanTurnRequest } from '@wayfinder/shared';
import { INITIAL, askReducer, type AskAction } from '../../src/askState';
import { ApiError } from '../../src/api';
import {
  NO_FACTS,
  settledPlace,
  withStep,
  type PlanningFacts,
} from '../../src/planning/planningFacts';
import { planningRows } from '../../src/planning/planningRows';
import { COMPARING, FOUND, ROAD, SIGNAL_HILL, STOPS, UNDERSTOOD } from './lineStream';

const after = (...steps: PlanStep[]): PlanningFacts => steps.reduce(withStep, NO_FACTS);
const AVALON = { name: 'Avalon Mall', location: { lat: 47.5605, lng: -52.7541 } };
const TWO: PlanStep = { kind: 'destination', places: [SIGNAL_HILL, AVALON] };

describe('withStep', () => {
  it('collects one step after the other', () => {
    expect(after(UNDERSTOOD, FOUND, ROAD, STOPS, COMPARING)).toEqual({
      understood: UNDERSTOOD,
      places: [SIGNAL_HILL],
      road: ROAD.kind === 'direct_route' && ROAD.encodedPolyline,
      stops: STOPS.kind === 'stop_places' && STOPS.places,
      comparing: true,
    });
  });

  it('replaces an earlier step of the same kind', () => {
    const road: PlanStep = { kind: 'direct_route', encodedPolyline: '??' };
    const stops: PlanStep = {
      kind: 'stop_places',
      places: [{ category: 'coffee', location: AVALON.location }],
    };
    const facts = after(UNDERSTOOD, FOUND, ROAD, STOPS, road, stops);
    expect(facts.road).toBe('??');
    expect(facts.stops).toEqual(stops.places);
    expect(facts.places).toEqual([SIGNAL_HILL]);
  });

  it('clears the road, the stops and the comparison with a new destination', () => {
    expect(after(UNDERSTOOD, FOUND, ROAD, STOPS, COMPARING, TWO)).toEqual(after(UNDERSTOOD, TWO));
  });

  it('clears everything after the request when that comes again', () => {
    const again: PlanStep = { ...UNDERSTOOD };
    expect(after(UNDERSTOOD, FOUND, ROAD, STOPS, COMPARING, again)).toEqual(after(UNDERSTOOD));
  });

  it('is the same whichever of the road, the stops and the comparison comes first', () => {
    const expected = after(UNDERSTOOD, FOUND, ROAD, STOPS, COMPARING);
    for (const order of [
      [ROAD, COMPARING, STOPS],
      [STOPS, ROAD, COMPARING],
      [STOPS, COMPARING, ROAD],
      [COMPARING, ROAD, STOPS],
      [COMPARING, STOPS, ROAD],
    ]) {
      expect(after(UNDERSTOOD, FOUND, ...order)).toEqual(expected);
    }
  });

  it('does not change the facts it was given', () => {
    const facts = Object.freeze(after(UNDERSTOOD, FOUND));
    withStep(facts, ROAD);
    expect(facts.road).toBeNull();
    expect(NO_FACTS.understood).toBeNull();
  });

  it('settles on one place only', () => {
    expect(settledPlace(NO_FACTS)).toBeNull();
    expect(settledPlace(after(TWO))).toBeNull();
    expect(settledPlace(after(TWO, FOUND))).toBe(SIGNAL_HILL);
  });
});

describe('the state of the request', () => {
  const request: PlanTurnRequest = { text: 'to A', origin: { kind: 'place', ref: 'o' } };
  const sent = (id: string): AskAction => ({ type: 'sent', id, request });
  const stepped = (id: string, step: PlanStep): AskAction => ({ type: 'stepped', id, step });
  const run = (...actions: AskAction[]) => actions.reduce(askReducer, INITIAL);

  it('has the facts of the pending request only', () => {
    expect(run(sent('1'), stepped('1', FOUND)).facts).toEqual(after(FOUND));
    expect(run(sent('1'), sent('2'), stepped('1', FOUND)).facts).toEqual(NO_FACTS);
    expect(run(sent('1'), stepped('1', FOUND), sent('2')).facts).toEqual(NO_FACTS);
  });

  it.each<[string, AskAction]>([
    ['the answer', { type: 'answered', id: '1', response: { kind: 'plan' } as never }],
    ['an error', { type: 'failed', id: '1', error: new ApiError('no_route', '') }],
    ['an edit', { type: 'edited', text: 'to B' }],
    ['a cancel', { type: 'cleared' }],
  ])('forgets them with %s, and a late step changes nothing', (_, end) => {
    const ended = run(sent('1'), stepped('1', FOUND), end);
    expect(ended.facts).toEqual(NO_FACTS);
    expect(askReducer(ended, stepped('1', ROAD))).toBe(ended);
  });
});

describe('planningRows', () => {
  const NOW = new Date('2026-12-19T18:00:00.000Z');
  /** "done Read your request" for each row. */
  const rows = (...steps: PlanStep[]) =>
    planningRows(after(...steps), NOW).map(({ state, text, place }) =>
      [state, text, place].filter(Boolean).join(' '),
    );
  const only = (patch: object): PlanStep => ({ ...UNDERSTOOD, ...patch });
  const plain = only({ stops: [] });

  it('begins with the request alone, without a row for stops', () => {
    expect(rows()).toEqual([
      'doing Reading your request',
      'waiting Finding your destination',
      'waiting Checking times',
    ]);
  });

  it('goes on row by row as the steps come', () => {
    const DONE = ['done Read your request', 'done Found Signal Hill'];
    expect(rows(UNDERSTOOD)).toEqual([
      'done Read your request',
      'doing Finding your destination',
      'waiting Finding stops on the way',
      'waiting Checking times',
    ]);
    const looking = [...DONE, 'doing Finding stops on the way', 'waiting Checking times'];
    expect(rows(UNDERSTOOD, FOUND)).toEqual(looking);
    expect(rows(UNDERSTOOD, FOUND, ROAD)).toEqual(looking);
    const found = [...DONE, 'done Found places for gas'];
    expect(rows(UNDERSTOOD, FOUND, ROAD, STOPS)).toEqual([...found, 'waiting Checking times']);
    expect(rows(UNDERSTOOD, FOUND, ROAD, STOPS, COMPARING)).toEqual([
      ...found,
      'doing Checking times',
    ]);
  });

  it('counts the places while it is open which one is meant', () => {
    expect(rows(UNDERSTOOD, TWO)).toEqual([
      'done Read your request',
      'doing 2 places match',
      'waiting Finding stops on the way',
      'waiting Checking times',
    ]);
  });

  it('has no row for stops when the request has none', () => {
    expect(rows(plain, FOUND, ROAD, COMPARING)).toEqual([
      'done Read your request',
      'done Found Signal Hill',
      'doing Checking times',
    ]);
  });

  it('names the deadline, as the plan will', () => {
    const late = only({ stops: [], arriveByIso: '2026-12-19T20:30:00.000Z' });
    expect(rows(late).at(-1)).toBe('waiting Checking every plan against 5:00 PM NT');
    expect(rows(late, FOUND, COMPARING).at(-1)).toBe(
      'doing Checking every plan against 5:00 PM NT',
    );
  });

  it('names only the kinds of stops that were found, and has no tick without any', () => {
    const two = only({ stops: [{ category: 'fuel' }, { category: 'coffee' }] });
    expect(rows(two, FOUND, STOPS)[2]).toBe('done Found places for gas');
    const both: PlanStep = {
      kind: 'stop_places',
      places: [
        { category: 'coffee', location: AVALON.location },
        { category: 'fuel', location: AVALON.location },
      ],
    };
    expect(rows(two, FOUND, both)[2]).toBe('done Found places for gas and coffee');
    expect(rows(two, FOUND, COMPARING)[2]).toBe('waiting Finding stops on the way');
  });

  it('uses the words of the user for a stop with a name', () => {
    const named = only({ stops: [{ category: 'fuel', typed: 'the Irving' }] });
    expect(rows(named, FOUND, STOPS)[2]).toBe('done Found places for the Irving');
  });

  it('never shows the last row as done', () => {
    for (const steps of [[], [UNDERSTOOD], [UNDERSTOOD, FOUND, ROAD, STOPS, COMPARING]]) {
      expect(planningRows(after(...steps), NOW).at(-1)?.state).not.toBe('done');
    }
  });
});
