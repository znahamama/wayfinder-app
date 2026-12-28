// Builds the Express app without listening, so tests (Supertest) and index.ts share the same wiring.
import express, { type Express } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import type { Logger } from 'pino';
import { API_BASE } from './apiBase.js';
import { modelPrices, type Config } from './config.js';
import type { ModelAdapter } from './ai/model/types.js';
import type { Clock } from './clock.js';
import type { Db } from './db.js';
import type { MapsProvider } from './maps/types.js';
import type { LiveTripStore } from './refs/liveTripStore.js';
import type { OfferStore } from './refs/offerStore.js';
import type { PlaceNameCache } from './refs/placeNameCache.js';
import type { RefStore } from './refs/refStore.js';
import type { SolveStore } from './refs/solveStore.js';
import type { SuggestionStore } from './refs/suggestionStore.js';
import { ClosureService } from './services/closures.js';
import { LocationLabels } from './services/locationLabel.js';
import { NavigationService } from './services/navigation.js';
import { PhotoCalls, PhotoService } from './services/photos.js';
import { PlaceNames } from './services/placeNames.js';
import { PlaceSuggestions } from './services/placeSuggestions.js';
import { PreferenceService } from './services/preferences.js';
import { ProposalService } from './services/proposals.js';
import { RetentionService } from './services/retention.js';
import { StartReader } from './services/startInText.js';
import { CHANGE_LIMIT_MS, TripChangeService } from './services/tripChanges.js';
import { TripNavigationService } from './services/tripNavigation.js';
import { TripService } from './services/trips.js';
import { createHttpLogger } from './logger.js';
import { requestId } from './middleware/requestId.js';
import { csrfGuard } from './middleware/csrfGuard.js';
import { generalRateLimit, sessionRateLimit } from './middleware/rateLimit.js';
import { SESSION_COOKIE, cookieOptions } from './session/cookie.js';
import { sessionMiddleware } from './session/middleware.js';
import { aiRouter } from './routes/ai.js';
import { closuresRouter } from './routes/closures.js';
import { healthRouter } from './routes/health.js';
import { locationRouter } from './routes/location.js';
import { meRouter } from './routes/me.js';
import { navigationRouter } from './routes/navigation.js';
import { photosRouter } from './routes/photos.js';
import { preferencesRouter } from './routes/preferences.js';
import { proposalsRouter } from './routes/proposals.js';
import { startRouter } from './routes/start.js';
import { testRouter } from './routes/testRoutes.js';
import { tripChangesRouter } from './routes/tripChanges.js';
import { tripNavigationRouter } from './routes/tripNavigation.js';
import { tripsRouter } from './routes/trips.js';
import { errorHandler, notFound } from './errors.js';

export interface AppDeps {
  config: Config;
  db: Db;
  logger: Logger;
  maps: MapsProvider;
  model: ModelAdapter;
  refs: RefStore;
  offers: OfferStore;
  solves: SolveStore;
  names: PlaceNameCache;
  suggestions: SuggestionStore;
  live: LiveTripStore;
  clock: Clock;
  /** Counts Google's photo calls. Tests pass their own to read it. */
  photoCalls?: PhotoCalls;
  /** The time limit of a change of a trip. Shortened in tests only. */
  changeLimitMs?: number;
  /** Mounts the simulated closed road. For the development and the test servers, never src/index.ts. */
  simulatedClosures?: true;
}

/** Drops the plans and routes of a session that begin at the position of the user. */
export function planningMemory({ refs, solves }: Pick<AppDeps, 'refs' | 'solves'>) {
  return (sessionId: string): void => {
    solves.forget(sessionId);
    refs.forgetGpsRoutes(sessionId);
  };
}

export function createApp(deps: AppDeps): Express {
  const { config, db, logger, maps, model, clock } = deps;
  const { refs, offers, solves, names, suggestions, live } = deps;
  const secureCookie = config.NODE_ENV === 'production';
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.TRUST_PROXY_HOPS);

  app.use(requestId);
  app.use(createHttpLogger(logger));
  // This server sends JSON only, so a browser that opens an answer may load nothing for it.
  const none = ["'none'"];
  const directives = { defaultSrc: none, baseUri: none, formAction: none, frameAncestors: none };
  app.use(helmet({ contentSecurityPolicy: { useDefaults: false, directives } }));
  const webOrigin = new URL(config.WEB_ORIGIN).origin;
  app.use(cors({ origin: webOrigin, credentials: true, exposedHeaders: ['Retry-After'] }));
  // Before any body is read, so that a flood of bad bodies is limited too.
  app.use(generalRateLimit(config.RATE_LIMIT_PER_MIN));
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  // Health needs no session: probes must not create users.
  app.use(API_BASE, healthRouter(db));

  // CSRF runs before the session so rejected cross-site mutations create no rows.
  app.use(csrfGuard(config.WEB_ORIGIN));
  app.use(
    sessionMiddleware({
      db,
      secret: config.SESSION_SECRET,
      secureCookie,
      clock,
    }),
  );

  app.use(
    API_BASE,
    meRouter({
      db,
      closeSession: (sessionId) =>
        [refs, offers, solves, names, suggestions, live].forEach((s) => s.close(sessionId)),
      clearCookie: (res) => res.clearCookie(SESSION_COOKIE, cookieOptions(secureCookie)),
    }),
  );
  const placeNames = new PlaceNames({ maps, names });
  const preferences = new PreferenceService({ db, clock, refs, names: placeNames });
  app.use(API_BASE, preferencesRouter(preferences, config.ACTION_RATE_LIMIT_PER_MIN));
  const navigation = new NavigationService({
    maps,
    refs,
    clock,
    logger,
    serviceArea: config.SERVICE_AREA_BIAS,
    region: config.SERVICE_AREA_REGION,
    timeZone: config.TIMEZONE,
  });
  // D18: photos for display only. Answers are marked after they are complete, so the model and the
  // digest never see a photo field, and nothing waits for Google's photos.
  const photos = new PhotoService({
    maps,
    refs,
    logger,
    enabled: config.PLACE_PHOTOS_ENABLED,
    calls: deps.photoCalls ?? new PhotoCalls(),
  });
  app.use(
    API_BASE,
    photosRouter(photos, {
      perMinute: config.PHOTO_RATE_LIMIT_PER_MIN,
      mediaCallsPerHour: config.PHOTO_MEDIA_CALLS_PER_HOUR,
    }),
  );
  app.use(
    API_BASE,
    navigationRouter(
      navigation,
      refs,
      new PlaceSuggestions({
        maps,
        navigation,
        suggestions,
        enabled: config.PLACE_SUGGESTIONS_ENABLED,
      }),
      {
        searchesPerMinute: config.SEARCH_RATE_LIMIT_PER_MIN,
        suggestionsPerMinute: config.SUGGEST_RATE_LIMIT_PER_MIN,
      },
      photos,
    ),
  );
  // Its own bucket, so that labels cannot use up searches.
  app.use(
    API_BASE,
    locationRouter(
      new LocationLabels({ maps, enabled: config.LOCATION_LABELS_ENABLED }),
      sessionRateLimit(config.SEARCH_RATE_LIMIT_PER_MIN),
    ),
  );
  // Asked while the user is writing, so it has a bucket of its own too, of the size of typing.
  app.use(
    API_BASE,
    startRouter(
      new StartReader({ navigation, preferences, refs }),
      refs,
      sessionRateLimit(config.SUGGEST_RATE_LIMIT_PER_MIN),
    ),
  );
  const proposals = new ProposalService({ db, refs, clock, timeZone: config.TIMEZONE });
  app.use(
    API_BASE,
    proposalsRouter(
      proposals,
      {
        creationsPerMinute: config.SEARCH_RATE_LIMIT_PER_MIN,
        decisionsPerMinute: config.ACTION_RATE_LIMIT_PER_MIN,
      },
      (owner, proposalId) => closures.kept(owner, proposalId),
    ),
  );
  const forgetPlanning = planningMemory(deps);
  const retention = new RetentionService({
    db,
    live,
    forgetPlanning,
    clock,
    logger,
    abandonAfterMin: config.ABANDON_AFTER_MIN,
  });
  const trips = new TripService({
    db,
    names: placeNames,
    live,
    forgetPlanning,
    timeZone: config.TIMEZONE,
    retention,
  });
  // One bucket for the views that ask Google for the names of places.
  const nameLookups = sessionRateLimit(config.SEARCH_RATE_LIMIT_PER_MIN);
  app.use(API_BASE, tripsRouter(trips, nameLookups));
  const tripNavigation = new TripNavigationService({
    db,
    maps,
    live,
    forgetPlanning,
    names: placeNames,
    clock,
    logger,
    retention,
  });
  app.use(
    API_BASE,
    tripNavigationRouter(tripNavigation, {
      samplesPerMinute: config.LOCATION_RATE_LIMIT_PER_MIN,
      actionsPerMinute: config.ACTION_RATE_LIMIT_PER_MIN,
      nameLookups,
    }),
  );
  const closures = new ClosureService({
    ...{ db, live, clock, logger, retention },
    limitMs: deps.changeLimitMs ?? CHANGE_LIMIT_MS,
    navigation: tripNavigation,
  });
  if (deps.simulatedClosures) {
    if (config.NODE_ENV === 'production') throw new Error('no simulated closures in production');
    tripNavigation.onView = (owner, trip) => closures.follow(owner, trip);
    app.use(API_BASE, closuresRouter(closures, config.ACTION_RATE_LIMIT_PER_MIN));
  }
  const changes = new TripChangeService({
    db,
    live,
    model,
    aiEnabled: config.AI_ENABLED,
    prices: modelPrices(config),
    places: navigation,
    routes: tripNavigation,
    names,
    placeNames,
    clock,
    logger,
    retention,
    preferences,
    limitMs: deps.changeLimitMs,
  });
  app.use(
    API_BASE,
    tripChangesRouter(
      changes,
      {
        perMinute: config.AI_RATE_LIMIT_PER_MIN,
        perHour: config.PLAN_TURNS_PER_HOUR,
        decisionsPerMinute: config.ACTION_RATE_LIMIT_PER_MIN,
      },
      closures,
    ),
  );
  app.use(
    API_BASE,
    aiRouter({
      planner: {
        enabled: config.AI_ENABLED,
        model,
        navigation,
        refs,
        offers,
        solves,
        proposals,
        clock,
        logger,
        timeZone: config.TIMEZONE,
        prices: modelPrices(config),
        preferences,
      },
      limitPerMinute: config.AI_RATE_LIMIT_PER_MIN,
      turnsPerHour: config.PLAN_TURNS_PER_HOUR,
      photos,
    }),
  );
  if (config.NODE_ENV === 'test') app.use(API_BASE, testRouter());

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
