// npm run eval:fake            every case, scripted model, no network; runs in CI, writes nothing
// npm run eval:fake -- --record   the same, kept in results/, report.md and the eval tables
// npm run eval:live -- --n 3   the live cases with the real model and fake maps, then the unseen
//                              ones; manual, costs money, always kept
// Only the trip change cases need a database, the test database. Without it they are left out, and
// the run says so. In CI that is a failure.
// ... --only NAME-3,UNSEEN-2   these cases alone
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { AnthropicModelAdapter } from '../src/ai/model/anthropic.js';
import { PROMPT_VERSION } from '../src/ai/prompts/planner.js';
import { modelPrices } from '../src/config.js';
import { parseEnv } from '../src/env.js';
import { loadRootDotenv } from '../src/loadDotenv.js';
import { CASES } from './cases.js';
import { runClosureCases } from './closures.js';
import { isTripChange, labelOf, notRun } from './figures.js';
import { runCase, type CaseResult, type LiveModel } from './harness.js';
import { writeReport } from './report.js';
import type { UnseenCase } from './situation.js';
import { isCi, openTestDatabase } from './testDatabase.js';
import { CHANGE_CASES, CHANGE_PROMPT_VERSION, runChangeCase } from './tripChanges.js';

const { values } = parseArgs({
  options: {
    mode: { type: 'string' },
    n: { type: 'string' },
    record: { type: 'boolean' },
    only: { type: 'string' },
  },
});
const args = z
  .object({
    mode: z.enum(['fake', 'live']),
    n: z.coerce.number().int().min(1).max(20).default(1),
    record: z.boolean().default(false),
    only: z
      .string()
      .optional()
      .transform((ids) => ids?.split(',')),
  })
  .parse(values);

loadRootDotenv();
/** Set only when the run is kept. Checked first, so a live run cannot end without its record. */
const databaseUrl =
  args.record || args.mode === 'live'
    ? parseEnv(z.object({ DATABASE_URL: z.url() }), process.env).DATABASE_URL
    : null;

/** Every outbound request is recorded; only the Claude API, in live mode, gets through. */
const hosts: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const { host } = new URL(input instanceof Request ? input.url : input);
  hosts.push(host);
  if (args.mode === 'live' && host === 'api.anthropic.com') return realFetch(input, init);
  return Promise.reject(new Error('network access is blocked in evals'));
};

function liveModel(): LiveModel {
  const env = parseEnv(
    z.object({
      ANTHROPIC_API_KEY: z.string().min(1),
      ANTHROPIC_MODEL: z.string().min(1).default('claude-sonnet-5-5'),
      MODEL_PRICE_INPUT_USD_PER_MTOK: z.coerce.number().nonnegative(),
      MODEL_PRICE_OUTPUT_USD_PER_MTOK: z.coerce.number().nonnegative(),
      MODEL_PRICE_CACHE_WRITE_USD_PER_MTOK: z.coerce.number().nonnegative().optional(),
      MODEL_PRICE_CACHE_READ_USD_PER_MTOK: z.coerce.number().nonnegative().optional(),
    }),
    process.env,
  );
  return {
    model: new AnthropicModelAdapter({ apiKey: env.ANTHROPIC_API_KEY, model: env.ANTHROPIC_MODEL }),
    prices: modelPrices(env),
  };
}

const startedAt = new Date();
const live = args.mode === 'live' ? liveModel() : null;
const results: CaseResult[] = [];
/** Loaded in live mode only: no fake run may ever try them. */
const unseen = live ? (await import('./unseen.js')).UNSEEN_CASES : [];
const chosen: UnseenCase[] = [...CASES.filter((c) => !live || c.live), ...unseen].filter(
  ({ id }) => args.only?.includes(id) ?? true,
);
const changes = CHANGE_CASES.filter((c) => !live || c.live).filter(
  ({ id }) => args.only?.includes(id) ?? true,
);
const known = [...chosen, ...changes].map(({ id }) => id);
const unknown = args.only?.filter((id) => !known.includes(id)) ?? [];
if (unknown.length > 0) throw new Error(`no such case in this mode: ${unknown.join(', ')}`);
/** Opened first, so that a wrong database stops the run before anything else happens. */
const opened = changes.length > 0 ? await openTestDatabase(process.env) : null;
const leftOut = opened && 'missing' in opened ? changes.length : 0;
if (opened && 'missing' in opened) console.log(`${notRun(leftOut)}. ${opened.missing}\n`);

function keep(result: CaseResult, run: number): void {
  results.push(result);
  const verdict = result.pass ? 'PASS' : 'FAIL';
  console.log(
    `${verdict} ${labelOf(result)} run ${run} [${result.kinds.join(', ')}] ${result.reason}`,
  );
}
for (const testCase of chosen) {
  const mark = unseen.includes(testCase) && !testCase.known ? { unseen: true as const } : {};
  for (let run = 1; run <= args.n; run++) {
    keep({ ...(await runCase(testCase, live, () => hosts.splice(0))), ...mark }, run);
  }
}
if (opened && 'db' in opened) {
  try {
    for (const testCase of changes)
      for (let run = 1; run <= args.n; run++)
        keep(await runChangeCase(testCase, opened, live, () => hosts.splice(0)), run);
  } finally {
    await opened.db.$disconnect();
  }
}
if (databaseUrl) {
  await writeReport(
    {
      mode: args.mode,
      n: args.n,
      startedAt,
      model: live?.model.model ?? 'fake-model',
      promptVersion: PROMPT_VERSION,
      changePromptVersion: CHANGE_PROMPT_VERSION,
      changesNotRun: leftOut,
    },
    results,
    databaseUrl,
  );
}
/** No model takes part in these, so they run in fake mode only and are not kept. */
const closures = args.mode === 'live' || args.only ? true : await runClosureCases();

const passed = (group: readonly CaseResult[]) =>
  `${group.filter(({ pass }) => pass).length} of ${group.length} runs passed`;
console.log('');
if (chosen.length > 0)
  console.log(`Planning: ${passed(results.filter((result) => !isTripChange(result)))}`);
if (args.mode === 'fake' && !args.only) console.log(`Closures: ${closures ? 'passed' : 'FAILED'}`);
if (leftOut > 0) console.log(notRun(leftOut));
else if (changes.length > 0) console.log(`Trip changes: ${passed(results.filter(isTripChange))}`);
const isComplete = leftOut === 0 || !isCi(process.env);
if (!isComplete) console.log('This is a failure in CI.');
process.exitCode = closures && isComplete && results.every((result) => result.pass) ? 0 : 1;
