// The figures of the eval report, from made-up results.
import { describe, expect, it } from 'vitest';
import { CASES } from '../eval/cases.js';
import {
  NOT_RECORDED,
  expectedOf,
  markdown,
  summarize,
  type ExpectedStep,
  type Recorded,
  type RunInfo,
} from '../eval/figures.js';

const step = (change: Partial<ExpectedStep> = {}): ExpectedStep => ({
  question: false,
  refusals: [],
  failure: false,
  ...change,
});
const result = (caseId: string, change: Partial<Recorded> = {}): Recorded => ({
  caseId,
  pass: true,
  reason: 'ok',
  kinds: ['plan'],
  latenciesMs: [100],
  costUsd: 0.02,
  usageComplete: true,
  modelCalls: 2,
  modelCallsPerStep: [2],
  toolCalls: ['record_intent:ok', 'search_places:ok', 'solve_constraints:ok'],
  expected: [step()],
  ...change,
});
/** As the files before this change have it. */
function old(caseId: string, change: Partial<Recorded> = {}): Recorded {
  const rest = result(caseId, change);
  delete rest.expected;
  return rest;
}
const all = (results: Recorded[]) => summarize(results).at(-1);

const INFO: RunInfo = {
  mode: 'live',
  n: 1,
  startedAt: new Date('2026-01-02T03:04:05Z'),
  model: 'made-up',
  promptVersion: 'v0',
};
/** The cells of one row, by the heading of the column. */
function rowOf(label: string, results: Recorded[], info = INFO): Record<string, string> {
  const rows = markdown(info, results, 'abc1234')
    .split('\n')
    .filter((line) => line.startsWith('| '))
    .map((line) => line.slice(2, -2).split(' | '));
  const cells = rows.find(([first]) => first === label);
  if (!cells) throw new Error(`no row ${label}`);
  expect(cells).toHaveLength(rows[0]?.length ?? 0);
  return Object.fromEntries((rows[0] ?? []).map((heading, i) => [heading, cells[i] ?? '']));
}

describe('task success, latency and cost', () => {
  it('counts for each case and in total', () => {
    const results = [
      result('A', { latenciesMs: [100, 300], costUsd: 0.01 }),
      result('A', { pass: false, reason: 'wrong', latenciesMs: [200], costUsd: 0.03 }),
      result('B', { latenciesMs: [900], costUsd: 0.05 }),
    ];
    const [a, b, total] = summarize(results);
    expect(a).toMatchObject({ caseId: 'A', runs: 2, passed: 1, turns: 3, p50Ms: 200, p95Ms: 300 });
    expect(a?.meanCostUsd).toBeCloseTo(0.02);
    expect(b).toMatchObject({ caseId: 'B', runs: 1, passed: 1 });
    expect(total).toMatchObject({ caseId: 'All', runs: 3, passed: 2, p50Ms: 200, p95Ms: 900 });
    expect(total?.meanCostUsd).toBeCloseTo(0.03);
    expect(rowOf('A', results)).toMatchObject({ 'Task success': '1/2 (50%)' });
  });
});

describe('tool calls', () => {
  it('counts the refusals by code', () => {
    const toolCalls = ['record_intent:x_code', 'search_places:y_code', 'record_intent:ok'];
    const results = [result('A', { toolCalls }), result('B', { toolCalls: ['ask_user:y_code'] })];
    expect(all(results)?.toolCalls).toEqual({
      accepted: 1,
      refused: { x_code: 1, y_code: 2 },
      provoked: {},
    });
    expect(rowOf('All', results)).toMatchObject({
      'Tool calls accepted': '1/4 (25%)',
      'Refused, by code': '3: y_code 2, x_code 1',
      'Refused on purpose, by code': '0',
    });
  });

  it('counts those that the case provokes apart, and any more of them as refused', () => {
    const provoking = result('A', {
      toolCalls: ['record_intent:x_code', 'record_intent:x_code', 'record_intent:ok'],
      expected: [step({ refusals: ['x_code'] })],
    });
    // The same code in a case that does not provoke it.
    const other = result('B', { toolCalls: ['record_intent:x_code', 'record_intent:ok'] });
    expect(all([provoking, other])?.toolCalls).toEqual({
      accepted: 2,
      refused: { x_code: 2 },
      provoked: { x_code: 1 },
    });
    expect(rowOf('A', [provoking, other])).toMatchObject({
      'Tool calls accepted': '1/2 (50%)',
      'Refused on purpose, by code': '1: x_code 1',
    });
  });
});

describe('questions', () => {
  const asked = { kinds: ['clarification'] };
  it('has one figure for each kind of mistake', () => {
    const results = [
      result('A', { ...asked, expected: [step({ question: true })] }),
      result('A', { expected: [step({ question: true })] }), // should have asked
      result('B', asked), // should not have asked
      result('B'),
      result('B'),
      // Both are fine here, so it counts in neither figure.
      result('C', { ...asked, expected: [step({ question: null })] }),
    ];
    expect(all(results)?.questions).toEqual({
      askedWhenExpected: { count: 1, of: 2 },
      notAskedWhenNotExpected: { count: 2, of: 3 },
    });
    expect(rowOf('C', results)).toMatchObject({
      'Asked when a question was expected': 'n/a',
      'Not asked when none was expected': 'n/a',
    });
  });

  it('judges each turn by its own step', () => {
    const twoTurns = result('A', {
      kinds: ['clarification', 'plan'],
      expected: [step({ question: true }), step()],
    });
    expect(all([twoTurns])?.questions).toEqual({
      askedWhenExpected: { count: 1, of: 1 },
      notAskedWhenNotExpected: { count: 1, of: 1 },
    });
  });
});

describe('failures', () => {
  it('counts a run with a fallback or an error in any turn once, by reason', () => {
    const results = [
      result('A', { kinds: ['fallback:ai_timeout', 'plan'], expected: [step(), step()] }),
      result('A', {
        kinds: ['fallback:ai_timeout', 'fallback:ai_timeout'],
        expected: [step(), step()],
      }),
      result('B', { kinds: ['rejected:some_error'], expected: [step({ failure: true })] }),
      // No plan, but an answer all the same.
      result('B', { kinds: ['cannot_plan:no_verified_place'] }),
    ];
    expect(all(results)?.failures).toEqual({
      runs: 3,
      reasons: { ai_timeout: 2, some_error: 1 },
      asExpected: 1,
    });
    expect(rowOf('All', results)['Fallback or error, by reason']).toBe(
      '3/4 (75%): ai_timeout 2, some_error 1; expected: 1',
    );
  });
});

describe('a results file from before a figure existed', () => {
  it('says "not recorded" where it has no data, and gives the rest', () => {
    const results = [
      old('A', { toolCalls: ['record_intent:x_code', 'record_intent:ok'] }),
      old('A', { kinds: ['fallback:ai_unavailable'] }),
    ];
    expect(all(results)).toMatchObject({
      toolCalls: { accepted: 4, refused: { x_code: 1 }, provoked: NOT_RECORDED },
      questions: NOT_RECORDED,
      failures: { runs: 1, asExpected: NOT_RECORDED },
    });
    expect(rowOf('A', results)).toMatchObject({
      'Task success': '2/2 (100%)',
      'Tool calls accepted': '4/5 (80%)',
      'Refused on purpose, by code': NOT_RECORDED,
      'Asked when a question was expected': NOT_RECORDED,
      'Not asked when none was expected': NOT_RECORDED,
      'Fallback or error, by reason': '1/2 (50%): ai_unavailable 1; expected: not recorded',
    });
  });

  it('says so too without the tool calls or the usage', () => {
    const bare = old('A');
    delete bare.toolCalls;
    delete bare.usageComplete;
    expect(all([bare])).toMatchObject({ toolCalls: NOT_RECORDED, usageComplete: NOT_RECORDED });
    expect(rowOf('A', [bare])).toMatchObject({
      'Tool calls accepted': NOT_RECORDED,
      'Mean cost per run (observed usage)': '$0.0200 (whether complete: not recorded)',
    });
  });

  it('gives no figure from a part of the runs', () => {
    expect(all([result('A'), old('B')])).toMatchObject({ questions: NOT_RECORDED });
  });
});

describe('what a step expects', () => {
  const expectedIn = (id: string, live: boolean) =>
    CASES.find((testCase) => testCase.id === id)?.steps.map((own) => expectedOf(own, live));

  it('expects a question, none, or leaves it open', () => {
    const questions = (id: string) => expectedIn(id, true)?.map(({ question }) => question);
    expect(questions('AMB-1')).toEqual([true, false]);
    expect(questions('CAT-2')).toEqual([null]); // may ask or plan
    expect(questions('TR-1')).toEqual([false, null]); // the second step asks no model
  });

  it('takes the refusals of the script as provoked in fake runs only', () => {
    expect(expectedIn('ORD-3', false)?.[0]?.refusals).toEqual([
      'wrong_stop_order',
      'intent_required',
    ]);
    expect(expectedIn('ORD-3', true)?.[0]?.refusals).toEqual([]);
    const provoking = CASES.filter(({ steps }) =>
      steps.some((own) => expectedOf(own, true).refusals.length > 0),
    );
    expect(provoking.map(({ id }) => id)).toEqual(['UNREAD-1', 'LEAVE-1', 'START-7']);
  });

  it('knows where a fallback or an error is right', () => {
    expect(expectedIn('TO-1', false)?.map(({ failure }) => failure)).toEqual([true]);
    expect(expectedIn('SEL-1', false)?.map(({ failure }) => failure)).toEqual([
      false,
      ...Array<boolean>(5).fill(true),
    ]);
    expect(expectedIn('HP-1', false)?.map(({ failure }) => failure)).toEqual([false]);
  });
});

it('marks a case as unseen in its row and among the failures, but not the total', () => {
  const results = [
    result('A'),
    result('B', { unseen: true, pass: false, reason: 'made up' }),
  ] satisfies Recorded[];
  expect(summarize(results).map(({ unseen }) => unseen)).toEqual([undefined, true, undefined]);
  expect(rowOf('B (unseen)', results)['Task success']).toBe('0/1 (0%)');
  expect(markdown(INFO, results, 'abc1234')).toContain('- B (unseen): made up');
});

describe('trip changes', () => {
  const change = (caseId: string, own: Partial<Recorded> = {}) =>
    result(caseId, {
      ...{
        group: 'trip_change',
        kinds: ['proposal', 'confirmed'],
        toolCalls: ['record_change:ok'],
      },
      expected: [step({ question: null }), step({ question: null })],
      ...own,
    });
  const refusal = (kind: string) =>
    change('R', { kinds: [kind], expected: [step({ question: null, refusal: 'cannot_change' })] });
  /** The text of the report from the heading of the group on. */
  const partOf = (results: Recorded[], info = INFO) =>
    markdown(info, results, 'abc1234').split('### Trip changes')[1];

  it('are a table of their own, and leave the figures of planning as they were', () => {
    const planning = [result('A'), result('B', { pass: false, reason: 'made up' })];
    const [before] = markdown(INFO, planning, 'abc1234').split('Failures:');
    const both = markdown(INFO, [...planning, change('C')], 'abc1234');
    expect(both.startsWith(before ?? '?')).toBe(true);
    expect(rowOf('All', planning)['Task success']).toBe('1/2 (50%)');
    const all = partOf([...planning, change('C')])
      ?.split('\n')
      .find((line) => /^\| All/.test(line));
    expect(all).toContain('| 1/1 (100%) |');
  });

  it('have no figure for questions, and one for refusals', () => {
    const row = rowOf('All', [refusal('cannot_change'), refusal('proposal'), change('C')]);
    expect(row).toMatchObject({
      'Asked when a question was expected': 'not applicable',
      'Not asked when none was expected': 'not applicable',
      'Refused correctly': '1/2 (50%)',
    });
    expect(rowOf('C', [change('C')])['Refused correctly']).toBe('n/a');
    expect(partOf([change('C')])).toContain('this flow never asks one');
  });

  it('that were not run are said, and never counted', () => {
    const info = { ...INFO, changesNotRun: 7 };
    const part = partOf([result('A')], info);
    expect(part).toContain('7 trip change cases were NOT run: they need the test database');
    expect(part).not.toContain('| All');
    expect(partOf([result('A')])).toBeUndefined();
  });
});
