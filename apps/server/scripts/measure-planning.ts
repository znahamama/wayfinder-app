// How long a planning turn takes with the real model and real Google, and where the time goes.
// Runs whole turns in this process, without HTTP and without the database. Metrics only.
import { FakeProposals } from '../src/services/fakeProposals.js';
import { AnthropicModelAdapter } from '../src/ai/model/anthropic.js';
import type { ModelAdapter, ModelTurn } from '../src/ai/model/types.js';
import { runPlanTurn } from '../src/ai/orchestrator.js';
import { warmUpModel } from '../src/ai/warmup.js';
import { systemClock } from '../src/clock.js';
import { modelPrices } from '../src/config.js';
import { createLogger } from '../src/logger.js';
import { GoogleMapsAdapter } from '../src/maps/google.js';
import type { MapsProvider } from '../src/maps/types.js';
import { OfferStore } from '../src/refs/offerStore.js';
import { RefStore } from '../src/refs/refStore.js';
import { SolveStore } from '../src/refs/solveStore.js';
import { readConfig } from '../src/server.js';
import { NavigationService } from '../src/services/navigation.js';
import { printTable, writeEvidence, type CheckRecord } from './evidence.js';

const RUNS = 5;
const TEXTS = [
  'Avalon Mall, stop for gas and coffee',
  'Avalon Mall and gas',
  'Avalon Mall by noon tomorrow',
];
/** A public place: Memorial University. */
const ORIGIN = { kind: 'coords', lat: 47.5738, lng: -52.7329, accuracyM: 10 } as const;

type Span = [start: number, end: number];

/** Total length, with overlaps counted once. */
function covered(spans: readonly Span[]): number {
  let total = 0;
  let until = -Infinity;
  for (const [start, end] of spans.toSorted((a, b) => a[0] - b[0])) {
    if (end <= until) continue;
    total += end - Math.max(start, until);
    until = end;
  }
  return total;
}

async function timed<T>(spans: Span[], work: () => Promise<T>): Promise<T> {
  const start = performance.now();
  try {
    return await work();
  } finally {
    spans.push([start, performance.now()]);
  }
}

const config = readConfig();
const logger = createLogger('silent');
const google: Span[] = [];
const replies: Span[] = [];
const usages: ModelTurn['usage'][] = [];

const realMaps = new GoogleMapsAdapter({ apiKey: config.GOOGLE_MAPS_SERVER_KEY, logger });
const maps = new Proxy<MapsProvider>(realMaps, {
  get(target, name) {
    const method: unknown = Reflect.get(target, name);
    if (typeof method !== 'function') return method;
    return (...args: unknown[]) =>
      timed(google, () => Reflect.apply(method, target, args) as Promise<unknown>);
  },
});
const realModel = new AnthropicModelAdapter({
  apiKey: config.ANTHROPIC_API_KEY,
  model: config.ANTHROPIC_MODEL,
});
const model: ModelAdapter = {
  model: realModel.model,
  createTurn: async (request) => {
    const turn = await timed(replies, () => realModel.createTurn(request));
    usages.push(turn.usage);
    return turn;
  },
};

const clock = systemClock;
const refs = new RefStore();
const navigation = new NavigationService({
  maps,
  refs,
  clock,
  logger,
  serviceArea: config.SERVICE_AREA_BIAS,
  region: config.SERVICE_AREA_REGION,
  timeZone: config.TIMEZONE,
});
const deps = {
  enabled: true,
  model,
  navigation,
  refs,
  offers: new OfferStore(),
  solves: new SolveStore(),
  proposals: new FakeProposals({ refs, clock, timeZone: config.TIMEZONE }),
  clock,
  logger,
  timeZone: config.TIMEZONE,
  prices: modelPrices(config),
  preferences: { load: () => Promise.resolve([]) },
};

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
const lengthOf = ([start, end]: Span) => Math.round(end - start);

await warmUpModel(realModel, logger, deps.prices); // as at boot
const records: CheckRecord[] = [];
for (let run = 1; run <= RUNS; run++) {
  for (const text of TEXTS) {
    for (const list of [google, replies, usages]) list.length = 0;
    const input = { userId: 'measure', sessionId: `measure-${run}`, text, origin: ORIGIN };
    const answer = await runPlanTurn(deps, input);
    const { kind, trace } = answer;
    records.push({
      check: `run ${run}: ${text}`,
      pass: kind === 'plan',
      status: null,
      latencyMs: trace.latencyMs,
      reason: kind === 'plan' ? 'ok' : 'unexpected_shape',
      counts: {
        modelCalls: trace.modelCalls,
        ...Object.fromEntries(replies.map((span, i) => [`model${i + 1}Ms`, lengthOf(span)])),
        googleMs: Math.round(covered(google)),
        // Google time that no model call hides.
        googleAloneMs: Math.round(covered([...google, ...replies]) - covered(replies)),
        googleRequests: trace.mapsCalls.requests,
        matrixElements: trace.mapsCalls.matrixElements,
        routes: trace.mapsCalls.routes,
        failedTools: trace.toolCalls.filter(({ ok }) => !ok).length,
        inputTokens: trace.inputTokens,
        cacheWriteTokens: sum(usages.map((usage) => usage.cacheWriteTokens)),
        cacheReadTokens: sum(usages.map((usage) => usage.cacheReadTokens)),
        outputTokens: trace.outputTokens,
        microUsd: Math.round(trace.estimatedCostUsd * 1e6),
      },
      flags: { usageComplete: trace.usageComplete },
    });
  }
}
printTable(records);
console.log(
  `Evidence: ${writeEvidence({ script: 'measure-planning', model: realModel.model, checks: records })}`,
);
