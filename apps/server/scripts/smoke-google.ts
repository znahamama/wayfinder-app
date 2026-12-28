// Gate A1: proves the Google Maps Platform slice our architecture depends on (server key),
// and that the browser key is restricted. Distances and durations are printed to the console
// only; the evidence file keeps booleans and counts (D15).
import { z } from 'zod';
import { loadRootDotenv } from '../src/loadDotenv.js';
import { parseEnv } from '../src/env.js';
import {
  computeRouteMatrix,
  computeRoutes,
  geocode,
  textSearch,
  type ProviderResponse,
} from '../src/providers/google/client.js';
import { classifyKeyRestriction } from './keyRestriction.js';
import {
  printTable,
  providerCode,
  writeEvidence,
  type CheckRecord,
  type ReasonCode,
} from './evidence.js';

loadRootDotenv();
const env = parseEnv(
  z.object({
    GOOGLE_MAPS_SERVER_KEY: z.string().min(1),
    VITE_GOOGLE_MAPS_BROWSER_KEY: z.string().min(1),
  }),
  process.env,
);
const serverKey = env.GOOGLE_MAPS_SERVER_KEY;

// ---- response schemas (only the fields we read) ----
const Place = z.object({
  id: z.string(),
  accessibilityOptions: z.unknown().optional(),
  currentOpeningHours: z.unknown().optional(),
  fuelOptions: z.unknown().optional(),
  priceLevel: z.unknown().optional(),
});
const TextSearchBody = z.object({ places: z.array(Place).optional() });
const Route = z.object({
  distanceMeters: z.number().optional(),
  duration: z.string().optional(), // e.g. "754s"
  polyline: z.object({ encodedPolyline: z.string() }).optional(),
  legs: z.array(z.unknown()).optional(),
});
const RoutesBody = z.object({ routes: z.array(Route).optional() });
const MatrixBody = z.array(
  z.object({
    originIndex: z.number().optional(), // proto3 JSON omits zero values
    destinationIndex: z.number().optional(),
    status: z.object({ code: z.number().optional() }).optional(),
    condition: z.string().optional(),
  }),
);
const GeocodeBody = z.object({
  status: z.string(),
  results: z.array(z.object({ place_id: z.string() })).optional(),
});
const GoogleErrorBody = z.object({
  error: z.object({
    message: z.string().optional(),
    status: z.string().optional(), // e.g. PERMISSION_DENIED
    details: z.array(z.object({ reason: z.string().optional() }).loose()).optional(),
  }),
});

const PLACE_MASK = [
  'places.id',
  'places.displayName',
  'places.location',
  'places.accessibilityOptions',
  'places.currentOpeningHours',
  'places.fuelOptions',
  'places.priceLevel',
].join(',');
const ROUTE_MASK =
  'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline,routes.legs';
const MATRIX_MASK = 'originIndex,destinationIndex,status,condition,distanceMeters,duration';

const records: CheckRecord[] = [];
const consoleOnly = new Map<string, string>(); // human-readable extras, never written to evidence

/**
 * Google's machine-readable failure code, for diagnosis: the ErrorInfo reason (for example
 * API_KEY_SERVICE_BLOCKED), else the RPC status (PERMISSION_DENIED), else the Geocoding
 * status field (REQUEST_DENIED). Never the human-readable message.
 */
function googleReason(res: ProviderResponse): string | undefined {
  const err = GoogleErrorBody.safeParse(res.body);
  if (err.success) {
    const reason = err.data.error.details?.map((d) => d.reason).find((r) => providerCode(r));
    return providerCode(reason) ?? providerCode(err.data.error.status);
  }
  const geo = GeocodeBody.safeParse(res.body);
  return geo.success && geo.data.status !== 'OK' ? providerCode(geo.data.status) : undefined;
}

function base(check: string, res: ProviderResponse): Omit<CheckRecord, 'pass' | 'reason'> {
  const providerReason = googleReason(res);
  return {
    check,
    status: res.status,
    latencyMs: res.latencyMs,
    ...(providerReason ? { providerReason } : {}),
  };
}

function transportReason(res: ProviderResponse): ReasonCode | null {
  if (res.failure) return res.failure;
  if (res.status === null || res.status < 200 || res.status >= 300) return 'http_error';
  return null;
}

function skipped(check: string): void {
  records.push({
    check,
    pass: false,
    status: null,
    latencyMs: null,
    reason: 'skipped_dependency_failed',
  });
}

function seconds(duration: string | undefined): number | null {
  const m = duration?.match(/^(\d+(?:\.\d+)?)s$/);
  return m?.[1] ? Number(m[1]) : null;
}

async function findPlace(check: string, textQuery: string): Promise<string | null> {
  const res = await textSearch(serverKey, { textQuery, fieldMask: PLACE_MASK });
  const fail = transportReason(res);
  if (fail) {
    records.push({ ...base(check, res), pass: false, reason: fail });
    return null;
  }
  const parsed = TextSearchBody.safeParse(res.body);
  if (!parsed.success) {
    records.push({ ...base(check, res), pass: false, reason: 'invalid_response' });
    return null;
  }
  const first = parsed.data.places?.[0];
  records.push({
    ...base(check, res),
    pass: Boolean(first),
    reason: first ? 'ok' : 'no_results',
    counts: { results: parsed.data.places?.length ?? 0 },
    flags: { placeIdPresent: Boolean(first?.id) },
  });
  return first?.id ?? null;
}

type RouteOutcome = { polyline: string | null };

async function routeCheck(
  check: string,
  args: Parameters<typeof computeRoutes>[1],
  expectedLegs: number,
): Promise<RouteOutcome> {
  const res = await computeRoutes(serverKey, args);
  const fail = transportReason(res);
  if (fail) {
    records.push({ ...base(check, res), pass: false, reason: fail });
    return { polyline: null };
  }
  const parsed = RoutesBody.safeParse(res.body);
  const route = parsed.success ? parsed.data.routes?.[0] : undefined;
  if (!route) {
    records.push({
      ...base(check, res),
      pass: false,
      reason: parsed.success ? 'no_results' : 'invalid_response',
    });
    return { polyline: null };
  }
  const legs = route.legs?.length ?? 0;
  const durationSec = seconds(route.duration);
  const polyline = route.polyline?.encodedPolyline ?? null;
  const ok =
    Boolean(polyline) &&
    (route.distanceMeters ?? 0) > 0 &&
    (durationSec ?? 0) > 0 &&
    legs === expectedLegs;
  records.push({
    ...base(check, res),
    pass: ok,
    reason: ok ? 'ok' : 'unexpected_shape',
    counts: { legs },
    flags: {
      polylinePresent: Boolean(polyline),
      distancePresent: (route.distanceMeters ?? 0) > 0,
      durationPresent: (durationSec ?? 0) > 0,
    },
  });
  consoleOnly.set(
    check,
    `distance ${((route.distanceMeters ?? 0) / 1000).toFixed(1)} km, duration ${Math.round((durationSec ?? 0) / 60)} min`,
  );
  return { polyline };
}

async function main(): Promise<void> {
  console.log('smoke:google — server key: set, browser key: set (values never printed)\n');

  // 1. Text Search for origin and destination
  const originId = await findPlace(
    '1a places.searchText origin',
    "Memorial University of Newfoundland, St. John's",
  );
  const destId = await findPlace('1b places.searchText destination', "Avalon Mall, St. John's");

  // 2. Direct route
  let polyline: string | null = null;
  if (originId && destId) {
    ({ polyline } = await routeCheck(
      '2 routes.computeRoutes direct',
      { origin: { placeId: originId }, destination: { placeId: destId }, fieldMask: ROUTE_MASK },
      1,
    ));
  } else skipped('2 routes.computeRoutes direct');

  // 3. Search along the route (also answers A2: attribute coverage)
  let gasId: string | null = null;
  if (polyline) {
    const check = '3 places.searchText along route';
    const res = await textSearch(serverKey, {
      textQuery: 'gas station',
      fieldMask: PLACE_MASK,
      alongRoutePolyline: polyline,
    });
    const fail = transportReason(res);
    const parsed = TextSearchBody.safeParse(res.body);
    if (fail) records.push({ ...base(check, res), pass: false, reason: fail });
    else if (!parsed.success)
      records.push({ ...base(check, res), pass: false, reason: 'invalid_response' });
    else {
      const places = parsed.data.places ?? [];
      gasId = places[0]?.id ?? null;
      const withField = (
        f: 'accessibilityOptions' | 'currentOpeningHours' | 'fuelOptions' | 'priceLevel',
      ) => places.filter((p) => p[f] !== undefined).length;
      records.push({
        ...base(check, res),
        pass: places.length > 0,
        reason: places.length > 0 ? 'ok' : 'no_results',
        counts: {
          results: places.length,
          withAccessibilityOptions: withField('accessibilityOptions'),
          withCurrentOpeningHours: withField('currentOpeningHours'),
          withFuelOptions: withField('fuelOptions'),
          withPriceLevel: withField('priceLevel'),
        },
      });
    }
  } else skipped('3 places.searchText along route');

  // 4. Route with the gas station as one intermediate waypoint: expect 2 legs
  if (originId && destId && gasId) {
    await routeCheck(
      '4 routes.computeRoutes via waypoint',
      {
        origin: { placeId: originId },
        destination: { placeId: destId },
        intermediates: [{ placeId: gasId }],
        fieldMask: ROUTE_MASK,
      },
      2,
    );
  } else skipped('4 routes.computeRoutes via waypoint');

  // 5. 3x3 route matrix
  if (originId && destId && gasId) {
    const check = '5 routes.computeRouteMatrix 3x3';
    const points = [{ placeId: originId }, { placeId: gasId }, { placeId: destId }];
    const res = await computeRouteMatrix(serverKey, {
      origins: points,
      destinations: points,
      fieldMask: MATRIX_MASK,
    });
    const fail = transportReason(res);
    const parsed = MatrixBody.safeParse(res.body);
    if (fail) records.push({ ...base(check, res), pass: false, reason: fail });
    else if (!parsed.success)
      records.push({ ...base(check, res), pass: false, reason: 'invalid_response' });
    else {
      const elements = parsed.data;
      const succeeded = elements.filter(
        (e) => (e.status?.code ?? 0) === 0 && e.condition === 'ROUTE_EXISTS',
      ).length;
      const ok = elements.length === 9 && succeeded === 9;
      records.push({
        ...base(check, res),
        pass: ok,
        reason: ok ? 'ok' : 'unexpected_shape',
        counts: { elements: elements.length, succeeded },
        flags: { allSucceeded: succeeded === elements.length && elements.length > 0 },
      });
    }
  } else skipped('5 routes.computeRouteMatrix 3x3');

  // 6. Geocoding
  {
    const check = '6 geocoding';
    const res = await geocode(serverKey, "Avalon Mall, St. John's, NL");
    const fail = transportReason(res);
    const parsed = GeocodeBody.safeParse(res.body);
    if (fail) records.push({ ...base(check, res), pass: false, reason: fail });
    else if (!parsed.success)
      records.push({ ...base(check, res), pass: false, reason: 'invalid_response' });
    else {
      const ok = parsed.data.status === 'OK' && Boolean(parsed.data.results?.[0]?.place_id);
      records.push({
        ...base(check, res),
        pass: ok,
        reason: ok ? 'ok' : parsed.data.status === 'ZERO_RESULTS' ? 'no_results' : 'http_error',
        counts: { results: parsed.data.results?.length ?? 0 },
        flags: { placeIdPresent: ok },
      });
    }
  }

  // 7. The browser key must NOT work server-side for the Routes API.
  {
    const check = '7 browser key rejected by Routes';
    const res = await computeRoutes(env.VITE_GOOGLE_MAPS_BROWSER_KEY, {
      origin: { address: "St. John's, NL" },
      destination: { address: 'Mount Pearl, NL' },
      fieldMask: 'routes.distanceMeters',
    });
    // Pass only on 403 + PERMISSION_DENIED + an allow-listed reason (scripts/keyRestriction.ts).
    records.push({
      check,
      status: res.status,
      latencyMs: res.latencyMs,
      ...classifyKeyRestriction(res),
      flags: { rejected: res.status !== null && res.status >= 400 },
    });
  }

  printTable(records, (r): Record<string, string> => {
    const note = consoleOnly.get(r.check);
    return note ? { consoleOnly: note } : {};
  });
  const file = writeEvidence({ script: 'smoke-google', checks: records });
  const failed = records.filter((r) => !r.pass).length;
  console.log(`\nEvidence: ${file}`);
  console.log(failed === 0 ? 'RESULT: all checks passed' : `RESULT: ${failed} check(s) FAILED`);
  process.exitCode = failed === 0 ? 0 : 1;
}

main().catch((err: unknown) => {
  console.error('smoke:google crashed:', err instanceof Error ? err.message : 'unknown error');
  process.exitCode = 1;
});
