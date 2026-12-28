// What every entry point of the server does: read the configuration, connect, listen, shut down.
import type { Express } from 'express';
import { planningMemory, type AppDeps } from './app.js';
import { AnthropicModelAdapter } from './ai/model/anthropic.js';
import { warmUpModel } from './ai/warmup.js';
import { systemClock } from './clock.js';
import { loadConfig, modelPrices, type Config } from './config.js';
import { createDb } from './db.js';
import { loadRootDotenv } from './loadDotenv.js';
import { createLogger } from './logger.js';
import { GoogleMapsAdapter } from './maps/google.js';
import { LiveTripStore } from './refs/liveTripStore.js';
import { OfferStore } from './refs/offerStore.js';
import { PlaceNameCache } from './refs/placeNameCache.js';
import { RefStore } from './refs/refStore.js';
import { SolveStore } from './refs/solveStore.js';
import { SuggestionStore } from './refs/suggestionStore.js';
import { RetentionService, startPurgeJob } from './services/retention.js';

const SWEEP_INTERVAL_MS = 60_000;

/** Ends the process with the names of the variables that are wrong. */
export function readConfig(): Config {
  loadRootDotenv();
  try {
    return loadConfig(process.env);
  } catch (err) {
    console.error(err instanceof Error ? err.message : 'Invalid configuration');
    process.exit(1);
  }
}

/** The real providers, the database and the empty stores. */
export function createDeps(config: Config): AppDeps {
  const logger = createLogger(config.LOG_LEVEL);
  return {
    config,
    db: createDb(config.DATABASE_URL),
    logger,
    maps: new GoogleMapsAdapter({ apiKey: config.GOOGLE_MAPS_SERVER_KEY, logger }),
    model: new AnthropicModelAdapter({
      apiKey: config.ANTHROPIC_API_KEY,
      model: config.ANTHROPIC_MODEL,
    }),
    refs: new RefStore({ maxTotal: config.REF_STORE_MAX_ENTRIES }),
    offers: new OfferStore(),
    solves: new SolveStore(),
    names: new PlaceNameCache(),
    suggestions: new SuggestionStore(),
    live: new LiveTripStore(),
    clock: systemClock,
  };
}

/** Listens, and runs the jobs that go with it. */
export function serve(app: Express, deps: AppDeps): void {
  const { config, db, logger, model, refs, offers, solves, names, suggestions, live, clock } = deps;
  setInterval(() => {
    [refs, offers, solves, names, suggestions, live].forEach((store) => store.sweep());
  }, SWEEP_INTERVAL_MS).unref();
  startPurgeJob(
    new RetentionService({
      db,
      live,
      forgetPlanning: planningMemory(deps),
      clock,
      logger,
      abandonAfterMin: config.ABANDON_AFTER_MIN,
    }),
    config.PURGE_INTERVAL_MIN,
    logger,
  );

  const server = app.listen(config.PORT, () => {
    logger.info({ port: config.PORT }, 'wayfinder api listening');
  });
  if (config.AI_ENABLED) void warmUpModel(model, logger, modelPrices(config));

  function shutdown(signal: string): void {
    logger.info({ signal }, 'shutting down');
    server.close(() => {
      void db.$disconnect().finally(() => process.exit(0));
    });
  }
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}
