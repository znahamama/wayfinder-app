// The figures of a run, worked out from what each case recorded. Nothing here runs a case, so the
// same code reads the results files of earlier runs (table.ts). README.md, "Figures", says what each
// one means.
import type { EvalStep } from './cases.js';
import type { CaseResult } from './harness.js';

export const NOT_RECORDED = 'not recorded';
type NotRecorded = typeof NOT_RECORDED;
/** Trip changes have no questions, so a share of them would be a made-up figure. */
export const NOT_APPLICABLE = 'not applicable';
type NotApplicable = typeof NOT_APPLICABLE;

/** What a case expects of one step. Kept with the result, because cases change. */
export type ExpectedStep = {
  /** True: a question. False: none. Null: both are fine, or the model is not asked at all. */
  question: boolean | null;
  /** The error codes that the case provokes on purpose. */
  refusals: string[];
  /** A fallback or an error is the right answer. */
  failure: boolean;
  /** Trip changes only: the refusal that is the right answer, as `kinds` has it. */
  refusal?: string;
};

/** A result as a file has it. A file from before a field was added does not have it. */
export type Recorded = Omit<CaseResult, 'toolCalls' | 'usageComplete' | 'expected'> &
  Partial<Pick<CaseResult, 'toolCalls' | 'usageComplete' | 'expected'>>;

export type RunInfo = {
  mode: 'fake' | 'live';
  n: number;
  startedAt: Date;
  model: string;
  promptVersion: string;
  /** Of the sentence that changes a trip. Absent in files from before these cases. */
  changePromptVersion?: string;
  /** Trip change cases that were left out, because there was no test database. */
  changesNotRun?: number;
};

/** How often, by error code or reason. */
type Counts = Record<string, number>;
type Share = { count: number; of: number };

export type CaseSummary = {
  caseId: string;
  unseen?: true;
  runs: number;
  passed: number;
  turns: number;
  /** `accepted` and `refused` are all calls but those that the case provokes on purpose. */
  toolCalls: { accepted: number; refused: Counts; provoked: Counts | NotRecorded } | NotRecorded;
  questions:
    { askedWhenExpected: Share; notAskedWhenNotExpected: Share } | NotRecorded | NotApplicable;
  /** Trip changes only: requests that must be refused, and were, for the right reason. */
  refusedCorrectly?: Share;
  /** Runs with a fallback or an error in any turn. `asExpected`: the case wants every one of them. */
  failures: { runs: number; reasons: Counts; asExpected: number | NotRecorded };
  p50Ms: number;
  p95Ms: number;
  meanCostUsd: number;
  /** False when some model call never reported its usage, so the real cost is higher. */
  usageComplete: boolean | NotRecorded;
};

export function expectedOf({ rerank, expect }: EvalStep, live: boolean): ExpectedStep {
  const { kinds = [], rejected, toolErrors = [], provokesLive = [] } = expect;
  const mayAsk = kinds.includes('clarification');
  const withoutModel = rerank !== undefined || rejected !== undefined;
  return {
    question: withoutModel || (mayAsk && kinds.length > 1) ? null : mayAsk,
    refusals: [...(live ? provokesLive : toolErrors)],
    failure: rejected !== undefined || kinds.includes('fallback'),
  };
}

/** The one sentence for cases that were left out. They count as neither passed nor failed. */
export const notRun = (cases: number) =>
  `${cases} trip change case${cases === 1 ? ' was' : 's were'} NOT run: ${cases === 1 ? 'it needs' : 'they need'} the test database`;

export const isTripChange = ({ group }: Pick<CaseResult, 'group'>) => group === 'trip_change';

/** The case as people read it: one that nothing was tuned to says so. */
export const labelOf = ({ caseId, unseen }: Pick<CaseResult, 'caseId' | 'unseen'>) =>
  unseen ? `${caseId} (unseen)` : caseId;

export function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)] ?? 0;
}

const afterColon = (text: string) => text.slice(text.indexOf(':') + 1);
const count = (counts: Counts, key: string) => (counts[key] = (counts[key] ?? 0) + 1);

/** A figure needs its data from every run: a part of them would look like all of them. */
const allHave = (results: readonly Recorded[], field: 'toolCalls' | 'usageComplete' | 'expected') =>
  results.every((result) => result[field] !== undefined);

function toolFigures(results: readonly Recorded[]): CaseSummary['toolCalls'] {
  if (!allHave(results, 'toolCalls')) return NOT_RECORDED;
  const knowsPurpose = allHave(results, 'expected');
  let accepted = 0;
  const refused: Counts = {};
  const provoked: Counts = {};
  for (const { toolCalls = [], expected = [] } of results) {
    // Each one that the case provokes explains one refusal. Any more are not on purpose.
    const onPurpose = knowsPurpose ? expected.flatMap(({ refusals }) => refusals) : [];
    for (const code of toolCalls.map(afterColon)) {
      const at = onPurpose.indexOf(code);
      if (code === 'ok') accepted += 1;
      else if (at < 0) count(refused, code);
      else count(provoked, onPurpose.splice(at, 1).join());
    }
  }
  return { accepted, refused, provoked: knowsPurpose ? provoked : NOT_RECORDED };
}

function questionFigures(results: readonly Recorded[]): CaseSummary['questions'] {
  if (!allHave(results, 'expected')) return NOT_RECORDED;
  const turns = results.flatMap(({ kinds, expected = [] }) =>
    expected.map(({ question }, i) => ({ question, asked: kinds[i] === 'clarification' })),
  );
  const share = (wanted: boolean): Share => {
    const own = turns.filter(({ question }) => question === wanted);
    return { count: own.filter(({ asked }) => asked === wanted).length, of: own.length };
  };
  return { askedWhenExpected: share(true), notAskedWhenNotExpected: share(false) };
}

function refusalFigure(results: readonly Recorded[]): Share {
  const wanted = results.flatMap(({ kinds, expected = [] }) =>
    expected.flatMap(({ refusal }, i) => (refusal ? [kinds[i] === refusal] : [])),
  );
  return { count: wanted.filter(Boolean).length, of: wanted.length };
}

function failureFigures(results: readonly Recorded[]): CaseSummary['failures'] {
  const reasons: Counts = {};
  let runs = 0;
  let asExpected = 0;
  for (const { kinds, expected } of results) {
    const failed = kinds.flatMap((kind, i) =>
      /^(fallback|rejected):/.test(kind)
        ? [{ reason: afterColon(kind), isExpected: expected?.[i]?.failure === true }]
        : [],
    );
    if (failed.length === 0) continue;
    runs += 1;
    if (failed.every(({ isExpected }) => isExpected)) asExpected += 1;
    for (const reason of new Set(failed.map((turn) => turn.reason))) count(reasons, reason);
  }
  return { runs, reasons, asExpected: allHave(results, 'expected') ? asExpected : NOT_RECORDED };
}

function summarizeCase(caseId: string, results: readonly Recorded[]): CaseSummary {
  const latencies = results.flatMap((result) => result.latenciesMs);
  return {
    caseId,
    // Not on the row of all cases.
    ...(results.every((result) => result.unseen) && { unseen: true as const }),
    runs: results.length,
    passed: results.filter((result) => result.pass).length,
    turns: latencies.length,
    toolCalls: toolFigures(results),
    ...(results.every(isTripChange)
      ? { questions: NOT_APPLICABLE, refusedCorrectly: refusalFigure(results) }
      : { questions: questionFigures(results) }),
    failures: failureFigures(results),
    p50Ms: percentile(latencies, 0.5),
    p95Ms: percentile(latencies, 0.95),
    meanCostUsd: results.reduce((sum, result) => sum + result.costUsd, 0) / results.length,
    usageComplete: allHave(results, 'usageComplete')
      ? results.every((result) => result.usageComplete)
      : NOT_RECORDED,
  };
}

/** One summary for each case, then one for all of them. Planning and trip changes go in apart. */
export function summarize(results: readonly Recorded[]): CaseSummary[] {
  const ids = [...new Set(results.map((result) => result.caseId))];
  return [
    ...ids.map((id) =>
      summarizeCase(
        id,
        results.filter((result) => result.caseId === id),
      ),
    ),
    summarizeCase('All', results),
  ];
}

// ---- as Markdown ----

const HEADINGS = [
  ...['Case', 'Mode', 'n', 'Task success'],
  ...['Tool calls accepted', 'Refused, by code', 'Refused on purpose, by code'],
  ...['Asked when a question was expected', 'Not asked when none was expected'],
  ...['Fallback or error, by reason', 'p50 ms', 'p95 ms'],
  'Mean cost per run (observed usage)',
];

const shareCell = ({ count: part, of }: Share) =>
  of === 0 ? 'n/a' : `${part}/${of} (${Math.round((100 * part) / of)}%)`;

const total = (counts: Counts) => Object.values(counts).reduce((sum, n) => sum + n, 0);

/** The most frequent first. */
const listOf = (counts: Counts) =>
  Object.entries(counts)
    .sort(([a, n], [b, m]) => m - n || a.localeCompare(b))
    .map(([key, n]) => `${key} ${n}`)
    .join(', ');

const countsCell = (counts: Counts | NotRecorded) => {
  if (counts === NOT_RECORDED) return NOT_RECORDED;
  return total(counts) === 0 ? '0' : `${total(counts)}: ${listOf(counts)}`;
};

function toolCells(tools: CaseSummary['toolCalls']): string[] {
  if (tools === NOT_RECORDED) return [NOT_RECORDED, NOT_RECORDED, NOT_RECORDED];
  const { accepted, refused, provoked } = tools;
  const share = { count: accepted, of: accepted + total(refused) };
  return [shareCell(share), countsCell(refused), countsCell(provoked)];
}

function failureCell({ runs, failures }: CaseSummary): string {
  const share = shareCell({ count: failures.runs, of: runs });
  if (failures.runs === 0) return share;
  return `${share}: ${listOf(failures.reasons)}; expected: ${failures.asExpected}`;
}

function costCell({ meanCostUsd, usageComplete }: CaseSummary, mode: RunInfo['mode']): string {
  if (mode === 'fake') return 'n/a';
  const cost = `$${meanCostUsd.toFixed(4)}`;
  if (usageComplete === NOT_RECORDED) return `${cost} (whether complete: ${NOT_RECORDED})`;
  return usageComplete ? cost : `at least ${cost}`;
}

const row = (cells: readonly (string | number)[]) => `| ${cells.join(' | ')} |`;

function questionCells(questions: CaseSummary['questions']): string[] {
  if (typeof questions === 'string') return [questions, questions];
  return [shareCell(questions.askedWhenExpected), shareCell(questions.notAskedWhenNotExpected)];
}

/** The same columns for both groups. Trip changes have one more, for their refusals. */
function table(mode: RunInfo['mode'], results: readonly Recorded[]): string[] {
  const changes = results.every(isTripChange);
  const own = (cell: string) => (changes ? [cell] : []);
  const headings = [...HEADINGS.slice(0, 9), ...own('Refused correctly'), ...HEADINGS.slice(9)];
  const rows = summarize(results).map((summary) => {
    const { questions, refusedCorrectly, runs, passed, p50Ms, p95Ms } = summary;
    return row([
      ...[labelOf(summary), mode, runs, shareCell({ count: passed, of: runs })],
      ...[...toolCells(summary.toolCalls), ...questionCells(questions)],
      ...own(refusedCorrectly ? shareCell(refusedCorrectly) : NOT_RECORDED),
      ...[failureCell(summary), p50Ms, p95Ms, costCell(summary, mode)],
    ]);
  });
  return [row(headings), row(headings.map(() => '---')), ...rows, ''];
}

function tripChangePart(info: RunInfo, changes: readonly Recorded[]): string[] {
  const { changePromptVersion: prompt, changesNotRun = 0 } = info;
  if (changes.length === 0 && changesNotRun === 0) return [];
  const about = `Prompt ${prompt ?? NOT_RECORDED}. The columns about questions are not applicable: this flow never asks one. It proposes, says why it cannot, or falls back to the buttons. Times are those of the sentences alone.`;
  return [
    ...['### Trip changes', ''],
    ...(changesNotRun > 0 ? [`**${notRun(changesNotRun)}.**`, ''] : []),
    ...(changes.length > 0 ? [about, '', ...table(info.mode, changes)] : []),
  ];
}

export function markdown(info: RunInfo, results: readonly Recorded[], sha: string): string {
  const planning = results.filter((result) => !isTripChange(result));
  const failures = results.filter((r) => !r.pass).map((r) => `- ${labelOf(r)}: ${r.reason}`);
  return [
    '',
    `## ${info.mode}, ${info.startedAt.toISOString()}`,
    '',
    `Model ${info.model}, prompt ${info.promptVersion}, git ${sha}. README.md, "Figures", explains the columns.`,
    '',
    ...(planning.length > 0 ? table(info.mode, planning) : []),
    ...tripChangePart(info, results.filter(isTripChange)),
    ...(failures.length > 0 ? ['Failures:', '', ...failures, ''] : []),
  ].join('\n');
}
