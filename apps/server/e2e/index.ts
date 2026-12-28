// The API of the browser tests (e2e/): the normal app on the test database, with a scripted model and
// invented places. It is not part of the build, which compiles src alone. It reads no .env, and every
// key below is a dummy.
import { createApp, type AppDeps } from '../src/app.js';
import { systemClock } from '../src/clock.js';
import { loadConfig } from '../src/config.js';
import { createDb } from '../src/db.js';
import { createLogger } from '../src/logger.js';
import { LiveTripStore } from '../src/refs/liveTripStore.js';
import { OfferStore } from '../src/refs/offerStore.js';
import { PlaceNameCache } from '../src/refs/placeNameCache.js';
import { RefStore } from '../src/refs/refStore.js';
import { SolveStore } from '../src/refs/solveStore.js';
import { SuggestionStore } from '../src/refs/suggestionStore.js';
import { serve } from '../src/server.js';
import migrateTestDatabase from '../test/globalSetup.js';
import { API_PORT, WEB_ORIGIN } from '../../../e2e/ports.js';
import { HeldMaps } from './heldMaps.js';
import { ScriptedModel } from './model.js';
import { E2E_PLACES, JAM } from './places.js';

// Neither fake needs it. Should anything ever call a provider from here, it fails.
globalThis.fetch = () => Promise.reject(new Error('The test server makes no network calls'));

migrateTestDatabase();

const config = loadConfig({
  NODE_ENV: 'development',
  PORT: String(API_PORT),
  LOG_LEVEL: 'error',
  DATABASE_URL: process.env.TEST_DATABASE_URL,
  SESSION_SECRET: 'browser-tests-only-session-secret-0123456789',
  WEB_ORIGIN,
  GOOGLE_MAPS_SERVER_KEY: 'unused-in-tests',
  ANTHROPIC_API_KEY: 'unused-in-tests',
  MODEL_PRICE_INPUT_USD_PER_MTOK: '2',
  MODEL_PRICE_OUTPUT_USD_PER_MTOK: '10',
  // All tests share one address. The limits per session stay as they are.
  RATE_LIMIT_PER_MIN: '10000',
  // The links of the fake photos lead to a Google host.
  PLACE_PHOTOS_ENABLED: 'false',
});

const maps = new HeldMaps({ places: E2E_PLACES });
maps.routeSlowdown = ({ origin }) =>
  'location' in origin && origin.location.lat === JAM.lat && origin.location.lng === JAM.lng
    ? 30
    : 1;

const deps: AppDeps = {
  config,
  db: createDb(config.DATABASE_URL),
  logger: createLogger(config.LOG_LEVEL),
  maps,
  model: new ScriptedModel(),
  refs: new RefStore(),
  offers: new OfferStore(),
  solves: new SolveStore(),
  names: new PlaceNameCache(),
  suggestions: new SuggestionStore(),
  live: new LiveTripStore(),
  clock: systemClock,
};
serve(createApp({ ...deps, simulatedClosures: true }), deps);
