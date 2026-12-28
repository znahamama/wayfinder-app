// Does the real model read "add one stop" right? Eight made-up sentences, five times each, through
// the same reading and the same checks as in the app. No maps, no database. Metrics only. The
// sentences run side by side, the runs of one sentence after each other.
import { AnthropicModelAdapter } from '../src/ai/model/anthropic.js';
import type { ModelTurn } from '../src/ai/model/types.js';
import { estimateCostUsd } from '../src/ai/trace.js';
import { readTripChange, type ChangeReading } from '../src/ai/tripChange.js';
import { canonicalJson } from '../src/canonicalJson.js';
import { modelPrices } from '../src/config.js';
import { readConfig } from '../src/server.js';
import { CHANGE_LIMIT_MS } from '../src/services/tripChanges.js';
import { printTable, writeEvidence, type CheckRecord } from './evidence.js';

const RUNS = 5;
const CASES: { check: string; text: string; expected: ChangeReading }[] = [
  {
    check: 'after, with a deadline',
    text: 'After the gas station, also stop at a pharmacy, but I still have to make my deadline.',
    expected: { kind: 'add', wish: { category: 'pharmacy', placement: 'after', anchor: 'fuel' } },
  },
  {
    check: 'before, in other words',
    text: 'Can we grab a coffee before we get gas?',
    expected: { kind: 'add', wish: { category: 'coffee', placement: 'before', anchor: 'fuel' } },
  },
  {
    check: 'last',
    text: 'I need an ATM, make it the last stop before we arrive.',
    expected: { kind: 'add', wish: { category: 'atm', placement: 'last' } },
  },
  {
    check: 'a stop by its brand alone',
    text: 'Add Tim Hortons after the gas station.',
    expected: {
      kind: 'add',
      wish: { category: 'coffee', name: 'Tim Hortons', placement: 'after', anchor: 'fuel' },
    },
  },
  {
    check: 'a kind and its name',
    text: 'Can we get groceries at the Sobeys on Merrymeeting Road next?',
    expected: {
      kind: 'add',
      wish: { category: 'grocery', name: 'Sobeys on Merrymeeting Road', placement: 'next' },
    },
  },
  {
    check: 'after a stop by its name',
    text: 'Add a pharmacy after Tim Hortons',
    expected: {
      kind: 'add',
      wish: { category: 'pharmacy', placement: 'after', anchorName: 'Tim Hortons' },
    },
  },
  {
    check: 'a kind that cannot be added',
    text: 'Add the Zorblax museum',
    expected: { kind: 'other_kind', name: 'Zorblax museum' },
  },
  {
    check: 'remove and add: refused',
    text: 'Take out the gas station and add a restaurant.',
    expected: { kind: 'unsupported' },
  },
];

const config = readConfig();
const model = new AnthropicModelAdapter({
  apiKey: config.ANTHROPIC_API_KEY,
  model: config.ANTHROPIC_MODEL,
});
const prices = modelPrices(config);

async function run({ check, text, expected }: (typeof CASES)[number], n: number) {
  const turns: ModelTurn[] = [];
  const started = performance.now();
  const signal = AbortSignal.timeout(CHANGE_LIMIT_MS);
  const reading = await readTripChange(model, text, signal, (turn) => turns.push(turn));
  const pass = canonicalJson(reading) === canonicalJson(expected);
  const cost = turns.reduce((sum, { usage }) => sum + estimateCostUsd(usage, prices), 0);
  const failed = reading.kind === 'failed' && reading.reason !== 'ai_invalid_output';
  const record: CheckRecord = {
    check: `${check}, run ${n}`,
    pass,
    status: turns.length > 0 ? 200 : null,
    latencyMs: Math.round(performance.now() - started),
    reason: pass ? 'ok' : failed ? 'api_error' : 'wrong_change',
    counts: { modelCalls: turns.length, microUsd: Math.round(cost * 1_000_000) },
    flags: { corrected: turns.length > 1 },
  };
  return record;
}

const checks = (
  await Promise.all(
    CASES.map(async (one) => {
      const records: CheckRecord[] = [];
      for (let n = 1; n <= RUNS; n++) records.push(await run(one, n));
      return records;
    }),
  )
).flat();
printTable(checks);
const latencies = checks.flatMap(({ latencyMs }) => latencyMs ?? []).sort((a, b) => a - b);
const median = latencies[Math.floor(latencies.length / 2)];
console.log(`latency ms: median ${median}, max ${latencies.at(-1)}`);
console.log(`passed: ${checks.filter(({ pass }) => pass).length}/${checks.length}`);
console.log(
  `Evidence: ${writeEvidence({ script: 'eval-trip-change', model: model.model, checks })}`,
);
process.exitCode = checks.every(({ pass }) => pass) ? 0 : 1;
