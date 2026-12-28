// Server configuration: validated once at startup, fails fast with variable names only.
import { z } from 'zod';
import type { ModelPrices } from './ai/trace.js';
import { parseEnv, type EnvSource } from './env.js';

/** "south,west,north,east" in degrees. */
const ServiceArea = z.string().transform((value, ctx) => {
  const parts = value.split(',').map((part) => (part.trim() === '' ? NaN : Number(part)));
  const [south, west, north, east] = parts;
  if (
    parts.length !== 4 ||
    south === undefined ||
    west === undefined ||
    north === undefined ||
    east === undefined ||
    !(south >= -90 && south < north && north <= 90) ||
    !(west >= -180 && west < east && east <= 180)
  ) {
    ctx.addIssue({ code: 'custom', message: 'must be south,west,north,east' });
    return z.NEVER;
  }
  return { low: { lat: south, lng: west }, high: { lat: north, lng: east } };
});

const PricePerMtok = z.coerce.number().nonnegative().optional();

const TimeZone = z.string().refine((zone) => {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}, 'must be an IANA time zone');

/** The start of the value in .env.example, which everybody can read. */
const EXAMPLE_SECRET = 'replace-with-at-least';

/** See docs/DECISIONS.md, D9. A shorter time is for development and tests only. */
const ABANDON_AFTER_MIN_DEFAULT = 120;

const BaseConfig = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.url(),
  SESSION_SECRET: z.string().min(32, 'must be at least 32 characters'),
  WEB_ORIGIN: z.url(),
  RATE_LIMIT_PER_MIN: z.coerce.number().int().positive().default(60),
  /** Per-session limit shared by the AI-free search and route endpoints. */
  SEARCH_RATE_LIMIT_PER_MIN: z.coerce.number().int().positive().default(30),
  /** Per session: suggestions while typing. Picking one counts as a search. */
  SUGGEST_RATE_LIMIT_PER_MIN: z.coerce.number().int().positive().default(20),
  /** GPS samples per trip. The web app sends one every 3 s. */
  LOCATION_RATE_LIMIT_PER_MIN: z.coerce.number().int().positive().default(30),
  /** Per session: one bucket for deciding on a plan, one for starting, moving on and ending a trip. */
  ACTION_RATE_LIMIT_PER_MIN: z.coerce.number().int().positive().default(30),
  /**
   * How many reverse proxies stand in front. 0: none, and X-Forwarded-For is ignored. Too high a
   * number would let a client choose the address that the IP limit counts.
   */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
  /** An active trip without an accepted GPS sample for this long is ended. */
  ABANDON_AFTER_MIN: z.coerce.number().int().positive().default(ABANDON_AFTER_MIN_DEFAULT),
  /** Minutes between two runs of the purge job. */
  PURGE_INTERVAL_MIN: z.coerce.number().int().positive().max(1440).default(10),
  /**
   * The area this deployment serves (default: the Avalon Peninsula, NL). App configuration, not a
   * user location: it only biases text searches that have no origin, and is never an origin itself.
   */
  SERVICE_AREA_BIAS: ServiceArea.prefault('46.6,-54.2,48.2,-52.6'),
  /** The region of that area, as people write it. Added to a name that a search does not find. */
  SERVICE_AREA_REGION: z.string().min(1).default('Newfoundland and Labrador'),
  // Both provider keys are required at boot so a misconfigured deployment fails at startup,
  // not on the first maps or AI call.
  GOOGLE_MAPS_SERVER_KEY: z.string().min(1),
  ANTHROPIC_API_KEY: z.string().min(1),
  ANTHROPIC_MODEL: z.string().min(1).default('claude-sonnet-5-5'),
  /** False turns the AI path off: every AI turn answers with the fallback immediately. */
  AI_ENABLED: z.stringbool().default(true),
  /** Per-session limit for AI turns. */
  AI_RATE_LIMIT_PER_MIN: z.coerce.number().int().positive().default(10),
  /** Per-session limit for AI planning turns in an hour. Ranking again is not one. */
  PLAN_TURNS_PER_HOUR: z.coerce.number().int().positive().default(60),
  /** Required when AI is enabled. Prices change, so they are configuration, never code. */
  MODEL_PRICE_INPUT_USD_PER_MTOK: PricePerMtok,
  MODEL_PRICE_OUTPUT_USD_PER_MTOK: PricePerMtok,
  /** Prompt cache. Unset: worked out from the input price, as for claude-sonnet-5-5. */
  MODEL_PRICE_CACHE_WRITE_USD_PER_MTOK: PricePerMtok,
  MODEL_PRICE_CACHE_READ_USD_PER_MTOK: PricePerMtok,
  /** Arrival deadlines are read, and every time is shown, as local time in this zone. */
  TIMEZONE: TimeZone.default('America/St_Johns'),
  /** The fault that the development server (dev/) starts with. Not read by the built server. */
  FAULT_INJECT: z
    .string()
    .optional()
    .transform((value) => value || undefined),
  /** Development server only: it honours the X-Fault-Inject header. */
  FAULT_INJECTION_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  /** Place photos for display (D18). Off: no photo is offered, and the photo routes answer 404. */
  PLACE_PHOTOS_ENABLED: z.stringbool().default(true),
  /** Street names for the user's position (UX-02). Off: every label is null, without a Google call. */
  LOCATION_LABELS_ENABLED: z.stringbool().default(true),
  /** Suggestions while typing (UX-03). Off: every list is empty, without a Google call. */
  PLACE_SUGGESTIONS_ENABLED: z.stringbool().default(true),
  /** Requests to both photo routes, per session. Over it they answer 404, like any photo failure. */
  PHOTO_RATE_LIMIT_PER_MIN: z.coerce.number().int().positive().default(60),
  /** Billed Place Photos calls per session and hour. Credit-only requests do not count. */
  PHOTO_MEDIA_CALLS_PER_HOUR: z.coerce.number().int().positive().default(120),
  /** Cap on server-issued refs held in memory across all sessions; the oldest go first. */
  REF_STORE_MAX_ENTRIES: z.coerce.number().int().positive().default(50_000),
});

const ConfigSchema = BaseConfig.superRefine((config, ctx) => {
  const production = config.NODE_ENV === 'production';
  if (production && config.ABANDON_AFTER_MIN < ABANDON_AFTER_MIN_DEFAULT) {
    const message = 'must be at least 120 in production';
    ctx.addIssue({ code: 'custom', path: ['ABANDON_AFTER_MIN'], message });
  }
  if (production && config.FAULT_INJECT) {
    const message = 'must not be set in production';
    ctx.addIssue({ code: 'custom', path: ['FAULT_INJECT'], message });
  }
  if (production && config.SESSION_SECRET.includes(EXAMPLE_SECRET)) {
    ctx.addIssue({ code: 'custom', path: ['SESSION_SECRET'], message: 'is the example value' });
  }
  if (!config.AI_ENABLED) return;
  for (const name of [
    'MODEL_PRICE_INPUT_USD_PER_MTOK',
    'MODEL_PRICE_OUTPUT_USD_PER_MTOK',
  ] as const) {
    if (config[name] === undefined) {
      ctx.addIssue({ code: 'custom', path: [name], message: 'required when AI_ENABLED' });
    }
  }
});

export type Config = z.infer<typeof ConfigSchema>;

export function loadConfig(env: EnvSource): Config {
  return parseEnv(ConfigSchema, env);
}

/**
 * Price of the 5-minute prompt cache for claude-sonnet-5-5, as multiples of the input price (see
 * DECISIONS). Writes cost the same multiple for every model, reads do not.
 */
const CACHE_WRITE_FACTOR = 1.25;
const CACHE_READ_FACTOR = 0.05;

/** Both prices are guaranteed whenever AI is enabled; disabled turns cost nothing. */
export function modelPrices(
  config: Pick<
    Config,
    | 'MODEL_PRICE_INPUT_USD_PER_MTOK'
    | 'MODEL_PRICE_OUTPUT_USD_PER_MTOK'
    | 'MODEL_PRICE_CACHE_WRITE_USD_PER_MTOK'
    | 'MODEL_PRICE_CACHE_READ_USD_PER_MTOK'
  >,
): ModelPrices {
  const inputUsdPerMtok = config.MODEL_PRICE_INPUT_USD_PER_MTOK ?? 0;
  return {
    inputUsdPerMtok,
    outputUsdPerMtok: config.MODEL_PRICE_OUTPUT_USD_PER_MTOK ?? 0,
    cacheWriteUsdPerMtok:
      config.MODEL_PRICE_CACHE_WRITE_USD_PER_MTOK ?? inputUsdPerMtok * CACHE_WRITE_FACTOR,
    cacheReadUsdPerMtok:
      config.MODEL_PRICE_CACHE_READ_USD_PER_MTOK ?? inputUsdPerMtok * CACHE_READ_FACTOR,
  };
}
