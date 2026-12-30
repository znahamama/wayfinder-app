# Decisions

The register below has the status of each decision on 27 December 2026. The log after it is in the order of time, and each entry describes its own day. Where two differ, the later one counts. "We" is me and the AI tools. T1.0, M1a and the like are steps of the work, explained in [REVIEW_LOG.md](REVIEW_LOG.md).

## Decision register

| # | Decision | Status |
| --- | --- | --- |
| D1 | TypeScript strict across server, web and shared packages | Approved |
| D2 | Express 5 plus Prisma on PostgreSQL 16 | Approved |
| D3 | React 19 plus Vite, @vis.gl/react-google-maps | Approved |
| D4 | Google Maps Platform as the single implemented stack; full-slice smoke gate; fallback is a documented contingency, not built | Approved; gate A1 passed 8/8 on 2026-12-18 after a key-configuration fix |
| D5 | claude-sonnet-5-5: strict tools, tool_choice auto, thinking between_tools at effort low, no sampling parameters, one 10 s deadline per AI turn | Approved; request shape proven live by gate A3 (3/3) |
| D6 | Web app only | Approved |
| D7 | Build the orchestrator, the solver, saved preferences, the evaluation and the protection against hostile text, closed roads with a simulated closure, and a part of voice. Arrival range, photos of signs and local knowledge stay designs | Changed on 2026-12-25 and 26. Before: voice, preferences and closed roads as designs only, too |
| D8 | Anonymous signed-cookie sessions with owner scoping and CSRF controls | Approved; implemented in T1.0 |
| D9 | Hard delete plus retention table and purge job | Approved; implemented in M3b |
| D10 | GPS simulator as a first-class, labelled feature | Approved; for development builds only. Smooth since 2026-12-27, see the last entries |
| D11 | npm workspaces monorepo | Approved; implemented in T1.0 |
| D12 | Confirmation = immutable proposal consumed once | Approved; implemented and verified in M2a. Also used for adding a stop on the way (2026-12-23) and for a way round a closed road (2026-12-26) |
| D13 | Grounding: model selects server-issued refs only | Approved (direction); session-bound refs implemented in M1a, model side verified at M1b |
| D14 | Solver: exhaustive bounded search, verified top plans | Approved; implemented in M2b |
| D15 | Provider storage: place IDs plus app-owned data only | Approved (direction); applied to smoke evidence in T1.0, to the API in M1a, to trips and proposals in M2a and to navigation in M3a |
| D16 | No conversations or messages tables; `/ai/plan-turn` stays stateless with in-memory offers | Approved 2026-12-19 |
| D17 | `solve_constraints` is the terminal planning tool; `propose_plan` and `find_stops_along_route` leave the registry | Approved 2026-12-19; implemented in M2b. One more tool, `record_change`, is only for a trip under way |
| D18 | Place photos for display only: the server keeps only the place ID, fetches photo data per request and never gives it to the model | Approved 2026-12-20; implemented in UI increment 2 |

## Log

### 2026-12-18: T1.0 library versions

Pinned exactly (no ranges) in package.json; lockfile committed.

- Runtime: Node 26.14.0 locally (Active LTS), CI uses `.nvmrc` = 26; engines `>=24`. npm 11.21.3. PostgreSQL 16.16 (`postgres:16-alpine`).
- Server: express 5.3.0, @prisma/client / prisma / @prisma/adapter-pg 7.10.1 (pg 8.23.1 via the adapter), zod 4.6.7, pino 10.4.0, pino-http 11.0.0, helmet 9.0.0, cors 2.8.6, cookie-parser 1.4.7, express-rate-limit 8.7.6, dotenv 18.0.10, @anthropic-ai/sdk 1.23.0.
- Web: react / react-dom 19.3.1, vite 8.4.4, @vitejs/plugin-react 6.3.1, @vis.gl/react-google-maps 1.10.2.
- Tooling: typescript 6.0.3, typescript-eslint 8.76.0, eslint 10.17.0, prettier 3.10.3, vitest 5.1.2, supertest 7.3.2, tsx 4.23.16, concurrently 10.1.0.
- CI actions: actions/checkout@v7, actions/setup-node@v7, gitleaks/gitleaks-action@v3.

**Two deliberate deviations from npm `latest`:**
- **Prisma 7.10.1, not 8.0.0-rc.45.** npm's `latest` tag points at a release candidate. We use the newest stable release.
- **TypeScript 6.0.3, not 7.1.2.** typescript-eslint 8.76.0 declares `typescript <6.1.0`. Revisit when typescript-eslint supports 7.x.

**Install scripts:** npm 11 blocks dependency install scripts unless they are allowed. `allowScripts` in the root package.json allows exactly `prisma`, `@prisma/engines` (downloads the schema engine migrations need) and `esbuild` (platform binary check). `fsevents` (optional, macOS only) stays unapproved and is not needed.

**Prisma 7 configuration**, following current Prisma docs: `apps/server/prisma.config.ts` holds the CLI datasource; the `prisma-client` generator writes to `src/generated/prisma` (git-ignored, regenerated on postinstall, typecheck and build); runtime uses `@prisma/adapter-pg`. The config reads `process.env.MIGRATION_DATABASE_URL` rather than Prisma's `env()` helper, because `env()` throws during `prisma generate` when the variable is absent (that would break `npm ci`). This was proven by running `npm ci` with a scrubbed environment and no `.env`.

### 2026-12-18: Cookie signing (D8)

The cookie `wf_sid` holds `<sessionId>.<HMAC-SHA256(sessionId, SESSION_SECRET) in base64url>`. Signing and verification are about 20 lines in `src/session/cookie.ts`, using `node:crypto` and a constant-time `timingSafeEqual`. cookie-parser is used only to parse; its own signing is not used. The HMAC proves the server issued the id; the database decides whether it is valid (exists and `expires_at > now`). Any failure (missing, tampered, unknown, expired) creates a new user and session. The cookie is HttpOnly, SameSite=Lax, Path=/, Secure when `NODE_ENV=production`, and expires after 30 days, fixed from creation rather than sliding. `SESSION_SECRET` must be at least 32 characters. Rotating it logs everyone out, which is acceptable for anonymous sessions.

### 2026-12-18: Database roles (least privilege)

`db/init/01-roles.sh` is used by docker-compose on first start and by CI against its service container.
- `wayfinder_owner` owns the databases `wayfinder` and `wayfinder_test`, the `public` schema and every table. Prisma migrations run as this role (`MIGRATION_DATABASE_URL`). It has CREATEDB so that `prisma migrate dev` can create a shadow database when authoring migrations.
- `wayfinder_app` is the running API (`DATABASE_URL`): CONNECT, schema USAGE, SELECT/INSERT/UPDATE/DELETE on tables, and USAGE/SELECT/UPDATE on sequences. `ALTER DEFAULT PRIVILEGES FOR ROLE wayfinder_owner` extends this to future tables automatically. PUBLIC has no rights on the schema, so the app role cannot CREATE or ALTER (tests 13 and 14 prove it).
- The Postgres superuser is used only by the init script.
- Tests use the same split: the app under test connects as `wayfinder_app`; only fixtures and cleanup use the owner.

### 2026-12-18: T1.0 deviations from the milestone plan

1. **Middleware order.** My change to the plan moved the rate limiter before the session middleware, keyed on client IP only, so cookieless clients cannot bypass it or create unbounded rows (test 10b). In addition, `/health` is mounted before the session middleware (probes create no rows, and a database outage yields 503 rather than a session error), and the CSRF guard runs before the session (rejected cross-site mutations create no rows). Final order: request id, logger, helmet, CORS, JSON 100kb, cookie parser, rate limit, health, CSRF, session, routes, 404, error handler. One visible consequence: a POST without Origin to a non-existent route returns 403, not 404.
2. **Extra test-only route** `GET /api/v1/__boom` (NODE_ENV=test only) for test 9.
3. **Extra environment variables:** `POSTGRES_PASSWORD`, `DB_OWNER_PASSWORD`, `DB_APP_PASSWORD` (compose and roles script, so no password is hard-coded) and `TEST_DATABASE_URL`, `TEST_MIGRATION_DATABASE_URL`. Optional: `PORT`, `LOG_LEVEL`, `RATE_LIMIT_PER_MIN`.
4. **Server config requires the provider keys** although T1.0 does not use them, so a misconfigured deployment fails at boot rather than on the first M1 call. The smoke scripts validate only the keys they need.
5. **Smoke evidence (D15).** Distance and duration for checks 2 and 4 are printed to the console only; the evidence file records booleans (`distancePresent`, `durationPresent`) because the prompt limits evidence to counts and booleans and D15 classes route durations as provider content. Each check may also carry `providerReason`, Google's machine code (for example `ACCESS_DENIED`), filtered to UPPER_SNAKE_CASE so no free text can pass. Check 1 is reported as two rows (1a origin, 1b destination).
6. **Smoke check 7**: superseded. See "Smoke check 7 rule change" below.
7. **No server-side `fallbacks` parameter** on the Anthropic request, although Anthropic's guidance suggests one for Sonnet 5.5, because the milestone forbids changing request parameters. To be considered for the M1 ModelAdapter. The SDK 1.23.0 types already include `thinking: {type: "between_tools"}` and `output_config.effort`, so no request-type extension was needed.
8. **The lint script builds packages/shared first** (as typecheck and test do). Without that, lint on a clean checkout cannot resolve the shared types. This was found by replaying the CI steps locally.
9. **Known audit finding**: see "npm audit advisories accepted" below.

### 2026-12-18: Smoke check 7 rule change (key restriction)

The first rule accepted only `API_KEY_*_BLOCKED` reasons, plus a message-text fallback. With correctly restricted keys, Google rejected the browser key with 403, status `PERMISSION_DENIED` and reason `ACCESS_DENIED`, which the rule marked `unexpected_rejection`: a false failure from an over-narrow spec. The new rule, in the pure, unit-tested `scripts/keyRestriction.ts`, passes only when **HTTP 403 and `error.status` = `PERMISSION_DENIED` and an `error.details[].reason` is in {`API_KEY_SERVICE_BLOCKED`, `API_KEY_HTTP_REFERRER_BLOCKED`, `ACCESS_DENIED`}**. A 2xx is `not_rejected` (the key is unrestricted). Anything else, including a 403 with another status or reason, is `unexpected_rejection`. The message-text fallback was removed: decisions use structured codes only. Evidence records `providerStatus` and `providerReason`, which are UPPER_SNAKE_CASE codes only. `ACCESS_DENIED` is broader than the `API_KEY_*` reasons, but requiring `PERMISSION_DENIED` on a 403, for a call the key is not meant to make, keeps the check meaningful. A billing or quota problem would surface under a different status or reason and still fail.

### 2026-12-18: npm audit advisories accepted (CLI-only tooling)

`npm audit` reports 3 high-severity advisories, all from one ReDoS advisory in `effect` (GHSA-7589-6fvf-x4pw), which reaches us only through the Prisma 7 CLI's config loader (`prisma` → `@prisma/config` → `effect`). Accepted because:
1. It runs only in developer and CI tooling (`prisma generate`, `migrate`), on our own config file, never in the API process or on user input.
2. The only offered fix downgrades to Prisma 6, which would undo D2's Prisma 7 setup (driver adapter, `prisma.config.ts`).
3. The runtime client (`@prisma/client`, `@prisma/adapter-pg`) is not affected.

Re-check on each Prisma 7 patch release and before a release.

### 2026-12-18: M1a: server-issued refs and the TTL cache (D13, D15)

`src/refs/refStore.ts` maps opaque refs (`pl_` or `rt_` plus 128 random bits, base64url) to normalized provider objects. It is the only place provider content lives on the server; nothing goes to Postgres.
- Each ref is bound to the issuing session and expires 30 minutes after issue (use does not extend it). Unknown, foreign, expired and wrong-kind refs return the same 404.
- At most 500 entries per session, oldest evicted. Expired entries are swept every minute.
- **In memory, single process.** A restart loses every ref, cached place and cached route; sessions survive in Postgres, so users only search again. A second instance would need a shared store. There is no cap across all sessions beyond the per-session cap, the TTL and the IP rate limit.

### 2026-12-18: M1a: maps adapter and error taxonomy

`MapsProvider` has a Google and a fake implementation (invented places only). Every method makes one call with an 8 s timeout, never retries, and throws one of three errors: `ProviderUnavailable` (retryable: 5xx, network, timeout, rate limited), `ProviderRejected` (other 4xx) or `ProviderInvalidResponse`. They carry no provider text. Adapter logs hold operation, status, latency and counts, never queries, names, coordinates or URLs.
- **Google 429 or RESOURCE_EXHAUSTED is retryable** and reaches clients as 503 `provider_rate_limited`. 429 is reserved for our own limiter.
- Google's JSON omits zeros, so a missing distance is read as 0 only when the duration is `0s`. Otherwise the body is invalid.
- The client used to report a timeout while reading a body as an empty body. It now reports a timeout.
- The fake does not implement `computeMatrix` until M2.

### 2026-12-18: M1a: category membership is verified by the server

Each category lists the Google types that prove membership (names checked against Places Table A). After every category search we keep only places whose `types` or `primaryType` match; missing types never match, and an empty result stays empty. Provider type filters only narrow the search.
- Live check along a real route for "gas station": without `includedType`, 20 raw and 18 verified; with `includedType` and strict filtering, 20 raw and 20 verified. Google therefore accepts `includedType` together with search along route, although its docs do not say so.
- Text Search takes a single type, so we send it only for categories with one allowed type. For the others it would hide valid matches.
- Category searches request 20 results so verification still leaves enough.

### 2026-12-18: M1a: service area bias

With location denied, the user must find a starting place before any origin exists. Those text searches send `regionCode: CA` and a `locationBias` rectangle from `SERVICE_AREA_BIAS` (default: the Avalon Peninsula, NL). This is **app configuration, not a user location**. It is never used as an origin, and no distance is returned for such searches.

### 2026-12-18: M1a: map ID

AdvancedMarker requires a map ID. When `VITE_GOOGLE_MAP_ID` is empty the web app uses `DEMO_MAP_ID`, the value used in Google's and vis.gl's own AdvancedMarker examples. It is for development; set a real map ID before any deployment.

### 2026-12-18: M1a deviations from the milestone plan

Items 1 to 4 were approved at plan review.
1. `near` is optional for text queries; a category search needs `near` or `alongRouteRef`.
2. The preview response includes `waypoints` with coordinates, because the map cannot place markers without them.
3. New codes: `no_route` (422) and `provider_rate_limited` (503).
4. The envelope has an optional top-level `retryable` instead of a value inside `details`.
5. `searchText` accepts optional `includedType` and `regionCode`, and `searchNearby` takes a list, `includedTypes`, so coffee can match both coffee shops and cafes.
6. `geocode` is implemented and unused by the endpoints; text search already resolves addresses. The Geocoding API returns no names, so `name` is the formatted address.

### 2026-12-18: M1b: six composite tools, one 10 s deadline

The model gets six strict tools: `record_intent`, `search_places`, `find_stops_along_route`, `propose_plan`, `ask_user` and `cannot_plan`. `find_stops_along_route` combines the direct route, the search along it and category verification, and `propose_plan` computes the final route. A live model call takes about 1.5 to 2 s, so separate routing tools would not fit in 10 s. A normal trip with one stop needs 3 model calls, and the limit is 4.
- One deadline covers the turn. The orchestrator races it, so a provider that ignores cancellation cannot delay or change the answer.
- A failed tool is returned to the model as a structured error. Calling a tool again after it failed counts as a retry, and retries are limited per turn. One transport retry of a model call is allowed and counts toward the 4 calls.
- The endpoint is stateless and interim: a clarification is answered by sending the same text with `selections`. Conversations arrive in M2.
- The response contains no model prose. Templates write every sentence, so wording cannot carry invented facts or injected text.
- The request keeps the shape proven by the smoke gate: no prompt caching and no server-side refusal `fallbacks`. A refusal gives our own fallback.

### 2026-12-18: M1b: time at stops is `estimate_stop_duration`

It is kept on the server and not offered as a tool, so the model never does arithmetic. Fixed minutes: fuel 7, coffee 10, pharmacy 10, grocery 15, restaurant 30, EV charging 25, parking 0, ATM 3. Arrival = route `computedAt` + driving time + time at stops. The deadline status and margin use that arrival. `route.etaIso` still means driving only.

### 2026-12-18: M1b: how deadlines and stops are read

- The model receives the current local time, so "by 4:30" in the morning can become 16:30. A deadline always means today in `TIMEZONE`, so "by 00:30" asked just before midnight reports `deadline_passed`. The plan shows the reading ("4:30 PM today") so a wrong one is visible.
- Stops must match the requested categories one to one, with no extra or duplicate stops. A user's selection must be used and is not asked about again.
- The origin is always the one set in the app. A start named in the text gives `cannot_plan` (`needs_more_info`), because silently using another origin would be wrong. `search_places` therefore has no `purpose` parameter.

### 2026-12-18: M1b: limits outside the wire schemas

Strict tool schemas reject `maxLength`, `maxItems` and `minItems` above 1 with a 400. The wire schemas carry types, enums and required fields; zod enforces lengths and counts before anything runs.

### 2026-12-18: M1b: place names are sanitized once, for both paths

URLs and control characters are removed from names and addresses before a ref is issued, so `/places/search`, the AI path and the model all see the same name. Other hostile words stay, because the place is real, but only as that place's `name`.

### 2026-12-18: M1b: warm-up at boot

Strict tool schemas are compiled on first use and then cached for 24 hours. At boot the server makes one call with the real prompt and tools and `max_tokens: 1`, which the API accepts with `between_tools`. Measured by `npm run measure:warmup -w @wayfinder/server`, with schemas the API had never seen, n=3 each, for a turn's first model call:

| Condition | Latencies (ms) |
| --- | --- |
| No warm-up, first turn | 3840, 3574, 3585 |
| No warm-up, second turn | 1758, 1775, 1932 |
| First turn after a warm-up call | 1574, 1871, 1772 |

The warm-up removes about 1.8 s from the first turn. The warm-up call itself took 2.4 to 3.0 s, or 0.8 s when the schemas were already compiled. It runs in the background, so a user who asks during those seconds may still pay part of it.

### 2026-12-18: M1b: ref store cap

`RefStore` now has a cap across all sessions (`REF_STORE_MAX_ENTRIES`, default 50,000, oldest evicted). This closes the gap noted under M1a.

### 2026-12-18: M1b deviations from the milestone plan

The first five were approved at plan review.
1. Length and count limits are not in the strict schemas (see above).
2. "No coordinates in the response" excludes `route`, which carries the map geometry as in `/routes/preview`.
3. URLs are stripped from place names on both paths.
4. No origin purpose in `search_places`.
5. Model prices are required environment variables while AI is enabled, and are never hard-coded.
6. Two existing `config.test.ts` fixtures gained the price variables; the plan expected one. No assertion changed.
7. The warm-up measurement did not isolate "compiled schema, new process"; only the 0.8 s server warm-up shows that case.

### 2026-12-19: M1b hardening: the destination comes from the user's words

Fixes CP2 findings F01 and F02. Two lexical rules, in `ai/grounding.ts`:
1. **Grounded query.** Every word of `destination_query` must occur in the user's text (NFKC, lower case, punctuation removed). Links, emails, coordinates and provider-like IDs are cut from the text first, so they cannot ground anything, and the model reads `[removed]` in their place. `search_places` takes no arguments: it searches the recorded query.
2. **Destination match.** Each result is scored by how many distinct meaningful words of the user's text occur in its name or address. Not counted: a stopword list, clock times, and the user's words for the recorded stop categories (for example gas, fuel, petrol, gas station). The lists sit next to each other in the code. A unique best result is the only one eligible. Others give `not_best_match`. A tie, also at 0, gives `ambiguous_destination`, and the user must be offered all tied results (the first 5). The model sees `eligible`, never a score. A place the user picked from an offer is always eligible. **Corrected by "DEST-1" (2026-12-21):** the best result must also have every word of the recorded name.

Limits: both rules compare words and understand nothing. "Not the Avalon Mall" still matches Avalon Mall. Two related places can tie, which costs a question. A business can put common words in its name to match better. Languages written without spaces may fail rule 1 and fall back to manual search. The model can still record the wrong stop order or leave a stop out; only the live evals measure that.

### 2026-12-19: M1b hardening: duplicate entries for one place are merged

Google can hold several entries for one physical place. For "Avalon Mall" it returns the mall and a bus stop of the same name, 81 m apart (measured live), so every such request ended in a question. Among results tied for the best match only, entries with the same name (ignoring case and spacing) at most 300 m apart by great-circle distance count as one. The first in Google's order that is not a transit stop is kept. The trace counts merges in `merged_duplicates`. Without valid coordinates nothing is merged and the user is asked.

Limits:
- Two branches of a chain closer than 300 m would merge. That is acceptable for a single destination, because the user still sees the name and address before confirming in M2.
- A transit stop is kept only when every merged entry is one, so a user who wants the stop itself gets the place it is named after.
- The adapters reject a whole response that contains invalid coordinates, so the no-merge rule is a second layer.

### 2026-12-19: M1b hardening: offers, stops and retries

- **Offers (F06).** A clarification stores an offer in memory: session, slot, refs, a hash of the normalized text, and for stops the category and destination. A selection is accepted only if it matches a live offer (15 minutes); otherwise 400 `invalid_selection` before any model call. A restart loses offers, as it loses refs.
- **Stops (F07).** A stop must come from `find_stops_along_route` for that category and destination, or from such an offer, and stops must be in the recorded order. A destination result is never a stop.
- **Retries (F05).** Attempts are counted per operation (tool plus canonical arguments): one attempt and two retries. Only a success of the same operation clears its failure. Identical calls in one reply run once.
- **Deadline (F03, F04).** `assertActive()` checks the signal and the elapsed time after every await, before refs are issued and before an answer is accepted, so a blocked timer cannot let a late plan through. The tool limit is checked for a whole batch before any of it starts, and every exit aborts the remaining work.

### 2026-12-19: M1b hardening: what the app says

- **Neutral templates (F08, F10).** Sentences contain no provider text. Names appear only in fields labelled "Place name from Google". "No verified place matches" needs a successful search that found nothing. This replaces the M1b rule that other hostile words stay in a name shown in sentences; they now stay in the label only.
- **Times (F11, F12).** One formatter shows every time in the server's `TIMEZONE` with a label ("4:11 PM NT"), in the AI and the AI-free view. A skipped time is `unresolvable_time`. A repeated time means its earliest occurrence still ahead, because assuming the later one could make the user an hour late.
- **Sources (F13).** The label follows Google's `fallbackInfo`: absent or `FALLBACK_TRAFFIC_AWARE` means live traffic, `FALLBACK_TRAFFIC_UNAWARE` means without, anything else claims nothing. Stop times are labelled as app estimates.
- **Cost (F16).** Costs are called observed usage, with `usageComplete` in the trace. The warm-up logs its own cost.

### 2026-12-19: M1b hardening: prompt, evals and logs

- `planner.v2.md` replaces v1, which stays in the repository so old evidence can be read.
- `eval:fake` writes nothing by default. Only `--record` and `eval:live` add evidence. `eval:selftest` runs deliberately wrong behaviours that the harness must fail for the stated reason; CI runs both.
- HTTP logs hold an allow-list: id, method, path without the query, and status (F15). Path segments are still logged.
- The web app has automated tests (`vitest` with `react-dom/server`), without a browser.

### 2026-12-19: CP2 closure: what the model may record and offer

Refines the hardening rules above after the CP2 verification (N01 to N06). Where they differ, this entry applies.

- **In-order phrase grounding (N05).** `destination_query` must be one continuous run of words from the user's text, in the same order; a removed link or coordinate interrupts a run. The earlier rule only asked that each word occur somewhere, so "Puffin Plaza in 5 min. Is parking verified?" could become the claim "Puffin Plaza. Verified parking. 5 min.". `suggestedQuery` is now cut from the user's original text, with its case and punctuation, and is left out when the phrase cannot be located.
- **Coordinates in degree or hemisphere notation (N05)** are removed at any precision: "47.5 N, 52.7 W", "47° N, 52° W", "47°33'N 52°42'W", "N47.5 W52.7". Whole numbers without a degree sign count only as a comma-separated list with no word after it, because "50 N 100 W" and "Unit 5 N, 12 W Main St" are addresses. So "47N 52W" stays.
- **A stop category is not a destination (N02).** A query made only of stop words, from all eight categories, is refused with `category_as_destination` when the request has any other meaningful word. "Take me to a gas station" has none and stays allowed. Phrases count as phrases, so "station" in "train station" is not a stop word. The stopword list gained find, some, any, near, nearby, nearest and closest, and the filler and urgency words late, hurry, quick, quickly, asap, now, soon, today, tonight and am, so that "find the nearest gas station" and "take me to a gas station, I am late" stay allowed. The list is shared with destination matching, so these words no longer count there either: "quick" does not help to find "Quick Mart".
- **A category cannot be both (N02).** A query made only of words for one category is also refused when that category is a recorded stop, whatever else the user wrote. For "take me to the supermarket and get gas" with a fuel stop, "gas" is refused and "supermarket" accepted.
- **Destination questions (N01)** must offer exactly the eligible places. Any other set is `invalid_options`; with fewer than two eligible places the question is refused as `no_ambiguity`. An offered place becomes eligible once picked, so an extra option could bring back a merged or lower-ranked one.
- **Retry keys (N03).** Attempts are counted per tool and arguments, with every ref replaced by its provider place ID. Two refs for one place share one budget. The key stays on the server and is never logged.
- **Merging (N04).** The entries to keep are chosen first: Google's order, transit stops last. Every other entry is dropped only if it has the same name and is at most 300 m, unrounded, from a kept one. Before, entries were compared with one that could itself be dropped.
- **Late refs (N06).** The deadline is checked again right before each ref is issued.
- **Prompt `planner.v2.1`.** One sentence tells the model to copy the destination as one continuous phrase. It is a new version because the recorded live evidence belongs to `planner.v2`, which stays in the repository.

Residual risks, accepted:
- **A single candidate is accepted even when it shares no word with the request.** "The airport" must be able to find "YYT Terminal", so a wrong single result from Google can become the destination. The user sees the name in the plan, and before confirming in M2.
- **Two category words can swap roles.** For "take me to the supermarket and get gas" the model could record "gas" as the destination and a grocery stop. No word rule can tell that from the right reading. The eval CAT-2 measures it with the real model, and the confirmation in M2 shows the destination before anything starts.
- The category rule compares words, so a word missing from the stopword list can still refuse a valid request: "take me to a gas station, I am hungry". The user falls back to the search.
- With three or more businesses of one name in a chain of short distances, which ones are kept still depends on Google's order.

### 2026-12-19: M2a: no stored conversations (D16)

Planning dialogue is not stored. `/ai/plan-turn` stays stateless, and a clarification lives only as an in-memory offer. Reason: a clarification needs nothing more, and what users type is the most sensitive text we would hold. It replaces the conversations and messages tables and endpoints that were planned at first.

### 2026-12-19: M2a: what a proposal stores (D15)

The payload holds stops (kind, category, place ID, label, minutes at the stop), the origin label, the deadline, the time zone and the source (`ai` or `manual`). A strict schema refuses anything else, when writing and when reading.
- **Labels are provenance, not content.** Each place ref remembers how it was found: the text the user typed, or the verified category search. The AI path passes the phrase cut from the user's text, never the model's copy. Without either, the label is "Destination", "Stop" or "Start". Typed text with coordinates, links, emails or identifiers is not used.
- `dwell_min` is null on the AI-free path, because that view shows no time at stops.
- A consumed proposal gets the `trip_id` of the trip it created, with a cascading foreign key. Otherwise deleting a trip would leave a copy of it in the proposal.

### 2026-12-19: M2a: the plan digest binds the confirmation

`plan_digest` is the SHA-256 of canonical JSON of the plan as displayed: place IDs in order, distance, driving time, arrival, the deadline with its status, and the time zone. The client gets it with the plan and must send back the digest of the plan it is rendering. Another digest gives 409 `plan_mismatch` and commits nothing. So a client that mixes up an id and a plan cannot save something the user did not see, and the figures themselves, which are provider content, are never stored.

### 2026-12-19: M2a: idempotent confirmation

The key, the trip and the stored answer are written in one READ COMMITTED transaction. After a crash there is either all of it or nothing, and no key can stay in progress.
- **Same key at the same time.** `pg_try_advisory_xact_lock(hashtext(user_id), hashtext(key))` lets one request through; the other gets 409 `idempotency_in_progress` at once. Two different keys can hash to the same lock. That can only give a retryable 409, never a wrong commit, because the stored row is found by the real user and key.
- **Different keys at the same time.** The proposal row is locked `FOR UPDATE`. The second request waits and then finds it consumed.
- **Every outcome is stored**, refusals included, so a retry always gets the same answer. Refusals are returned rather than thrown, because throwing would undo "marked as expired".
- The fingerprint covers the proposal id and the body. Keys last 24 hours and belong to one user.
- Locks are always taken on the user row first, then the proposal, so creating, confirming and deleting cannot deadlock.

### 2026-12-19: M2a: AI-free proposals are created on each preview

The web app creates a proposal right after each successful route preview, not when Confirm is clicked. Every plan on screen then has the same standing on both paths, with a digest, an expiry and one pending proposal per user, so a stale tab cannot confirm an old plan. `/routes/preview` itself still stores nothing.
- The cost is one row per preview. Each is valid for 15 minutes. After that it stays as `superseded` or `expired` until the user deletes their history or data, or until the purge job of M3 (24 hours, see "M3b: retention and the purge job"). There is no purge yet.
- An AI plan supersedes the manual route, so "Edit manually" calculates that route again.

### 2026-12-19: M2a: names in history are fetched again

`MapsProvider.getPlace` reads id, name and short address by place ID. Names are sanitized like all others and cached in memory for 30 minutes, separately for each session, so one user's lookups never serve another. The lookup has 3 seconds; after that the user's own labels are shown.

### 2026-12-19: M2a: deletion, logs and the CSRF guard

- Deleting all history also deletes every proposal and idempotency key, so a plan still on screen can no longer be confirmed. Deleting all data also drops the session's refs, offers and cached names.
- The request log names the matched route pattern (`/api/v1/trips/:id`), or `unmatched`, never the path. This closes the gap noted under F15. The route is known only at the end, so log lines written during a request carry just the request id.
- The CSRF guard parses the `Content-Type` header itself. Express's `req.is()` refuses every request without a body, which would block DELETE. The media type and the Origin are still both required.

Residual risks, accepted:
- **A deadline that passes during the commit.** The guard is checked as the last step before the commit, so a late turn is rolled back. If time runs out while the commit itself runs, a proposal is stored that the user never sees, and the previous one is superseded. It belongs to that user, its id was never sent, and it expires in 15 minutes.
- After a restart the refs are gone, so a route on screen must be calculated again unless its proposal already exists.
- Typed text becomes a label as it is. A user who types a full address stores that address, as their own words, until they delete it.

### 2026-12-19: After M2a: a map failure removes only the map

`MapPanel` replaces the map with a message when the key is refused, the script does not load or drawing throws. It is mounted again only by "Try map again".
- **`MAP_RETRY_TIMEOUT_MS` (8 s).** Google reports a refused key only once per page load, and a second map then stays empty without an error. A retried map that has drawn nothing in this time counts as failed. On a very slow connection that can be wrong; the user can try again.
- **`__resetModuleState`.** `@vis.gl/react-google-maps` remembers a failed load, and this internal export is the only way to clear it. The version is therefore pinned exactly, a test fails if the export is missing, and without it the button reloads the page.

### 2026-12-19: M2b: the model records, the solver plans (D17)

The model has five tools: `record_intent`, `search_places`, `solve_constraints`, `ask_user` and `cannot_plan`. `solve_constraints` takes no arguments and ends the turn. The server finds the stops, compares the plans, verifies them and writes every sentence. The model never sees a stop candidate, so `ask_user` is for destinations only, and a `stop` selection gets `invalid_selection` (the wire format stays).

### 2026-12-19: M2b: what the model records (schema v3, prompt `planner.v3`)

- **Must and prefer** are set per constraint. A direct request ("stop for gas", "by 4:30", "in 20 minutes", "must") is a must. A hedge or a bare mention is a preference, and so is anything unclear. This replaces the clarification that was planned at first for unclear strength; the strength is shown with the plan before anything is confirmed.
- **Relative deadlines** have their own field, `arrival_within`. "In 20 minutes" as a clock time would make the model do arithmetic. The server adds it to the moment the request arrived and cuts it to the whole minute.
- **Numbers are grounded.** A clock time, length of time or detour limit must be in the user's text, as digits or as one of a short list of words (one to sixty, noon, midnight, half, quarter). A length of time needs a minute or hour word next to it. Otherwise the call fails with `ungrounded_number`.
- Ranges and "one deadline only" are checked by zod, because strict wire schemas cannot express them.

### 2026-12-19: M2b: the search and its limits

- **Filter, then limit.** Requirements on a single place (accessibility, fuel type) apply to all search results; the first three that pass are kept. With the limit first, "nothing fits" could be said while the fourth result fits. An unreported fact fails a must.
- **At most 226 plans, capped at 256.** Three optional stops with three candidates each: 27×6 with all three, 3×9×2 with two, 3×3 with one, and 1 with none.
- **One matrix call, at most 100 elements.** Its estimates decide only what is verified and are never shown as a plan's times.
- **At most 5 verifications:** the best three, then two more if none fits. Plans that meet the deadline by estimate come first, so that Accessible first cannot spend all of them on slow plans. Verified routes go through every rule again. Options have 3 route calls of their own.
- A retried solve repeats only the provider calls that failed. One failed verification does not sink the others.

### 2026-12-19: M2b: ranking

Plans are compared by the objective at the precision people see (whole minutes, 0.1 km), then by preferences (deadline, accessibility, fuel, detour), the secondary figure, exact values and provider order. With exact seconds first, two plans would almost never tie and preferences would never count.

`fewest_stops` may leave out optional stops, never required ones. The other objectives rank only plans with every optional stop that has a usable place, and `counts.evaluated` counts only the plans that the objective allows.

### 2026-12-19: M2b: deadlines, hours and accessibility

- **Arriving exactly at the deadline is feasible but `at_risk`.** This corrects the first plan for M2b, which called it on time. `on_time` starts at the buffer of max(5 min, 10% of the driving time).
- **Hours:** a stop must be open from arrival to the end of the visit; leaving exactly at closing time is allowed. The current week's periods are used first, then the regular ones. Unknown hours are allowed and shown.
- **The destination** cannot be exchanged, so it is never filtered. Reported as not accessible under a must gives no plan; not reported is shown as unknown. If it is closed at arrival, the plan carries a warning that changes nothing in the ranking.
- **Max detour** means extra driving compared with the direct route, without the time at stops.
- **Budget and scenic** cannot be checked with the data we have. They are listed as not applied, and the rest is planned.

### 2026-12-19: M2b: when nothing fits

`no_feasible_plan` is its own response kind. It says how many plans were evaluated and verified, which requirements stood in the way, and never that a trip is impossible. Plans that fit by estimate but could not be verified are mentioned separately. Up to three options follow (leave out the last optional stop, arrive later, use a nearer place). Each has a route computed for it, meets every other requirement, and can be confirmed.

### 2026-12-19: M2b: proposals of one answer

Every plan shown has its own proposal, and confirming one supersedes the rest. Creating and confirming lock the user's pending proposals in the same order, because two siblings confirmed at once would otherwise deadlock. The loser gets `proposal_superseded`.

### 2026-12-19: M2b: ranking again without the model

The evaluated plans stay in memory for 15 minutes, bound to the session, and are cleared with "Delete all my data". They hold provider content, so they are never stored in Postgres (D15). Another objective ranks them at the present time. A route older than 5 minutes no longer counts as verified, and at most one new one is computed. If that fails or no longer fits, the best plan that is still verified is returned; without one, the answer is to plan again. Earlier proposals are replaced only when a new plan is returned.

### 2026-12-19: M2b: known limits

- **A trip does not save the day of its deadline**, only the clock time. History therefore calls it "Deadline time". Saving the day needs a new column.
- **A deadline without a clock time** ("by Monday", "by tomorrow") is not recorded, because there is no time to compare with.
- Routes assume leaving now, so traffic after a long stop is not modelled. Hours use the server's time zone.
- Whether something is a must is the model's reading of the text.

### 2026-12-19: M2b follow-up: an exact name settles a tie (CP2 refinement)

Google now returns "Avalon Mall Food Court" next to "Avalon Mall". Both hold every word of the request, so they tied and the user was asked every time, although the request names one of them exactly. New rule, which I approved: among the results tied for the best match, after duplicates are merged, the one whose name equals the recorded destination is the only eligible one. Names are compared as words (the tokenizer of the grounding rules), without leading articles. With no exact match, or with several, the user is asked as before.

Why it is safe: the recorded destination is already a phrase the user typed, the rule only chooses among results that were eligible anyway, and two places that share the exact name remain a question. The trace does not count it as a merged duplicate. Limit: a business named exactly like the place the user meant wins the tie; its address is not shown with the plan, only its name.

### 2026-12-19: M2b follow-up: the day of a deadline

- **Today or tomorrow.** `record_intent` has `deadline_day`. "Tomorrow" must be the user's own word, outside the name of the destination; "the day after tomorrow" does not count. Otherwise the call fails with `ungrounded_day`.
- **Every other day is noticed by the server**, not by the model: weekdays, dates, "next week", "in two days". The clock time is then shown "on another day" with the status `unresolvable_time`, and the trip is planned without checking it. A weekday that belongs to something else in the request has the same effect. That is the safe direction: the plan says the deadline was not checked.
- **Without AM or PM**, a time tomorrow is read as the one between 07:00 and 18:59. The plan shows how it was read.
- The plan still assumes leaving now, also for a deadline tomorrow.
- The display string is now part of the plan digest, so the day is too.
- "Tomorrow" joined "today" in the list of words that say nothing about the destination.
- `planner.v3` was changed in place, because no version of it was ever committed or recorded as evidence.

### 2026-12-19: CP3 pass 1: estimates rank, fresh routes decide

Corrects the M2b entries above after the CP3 review. Where they differ, this entry applies. The principle: no claim about feasibility, a deadline or a confirmation from stale, estimated or incomplete data.

- **One verification order (F01, F02, F11).** The first answer and a rerank use the same order: plans that fit as far as is known, then plans that fail by estimate, then plans without an estimate. The objective decides within each group, on the fresh real figures where there are any. Only three things take a plan out: the destination's reported lack of access, no route, and a fresh real route that failed. Deadline, detour and hours by estimate do not. The second round takes the next plans in this order; the 20% rule only filters. The cap stays at 5.
- **One instant (F04).** Everything in one answer is judged for the same moment, taken after the last provider call of that step. Option routes are all collected first.
- **One driving total (F17).** The longer of Google's total and the sum of the legs, durations rounded up. A gap over 60 s makes the route unusable. Stops are reached by the legs, the destination by the total. Cost: up to a second too much per leg.
- **Baseline of a detour (F03).** The direct route has a timestamp and goes out of date after 5 minutes like any other. A trip without stops has a detour of 0 by definition. When a rerank needs an old baseline, the answer is the new kind `stale`, without a provider call. This holds for a preferred limit too, because the summary would say met or not met.
- **Failure is not infeasibility (F10).** While a plan is unverified because the provider failed, nothing is called infeasible: the solve ends with the provider's error, and the model may retry. Counts and failures belong to the turn, so a retry has no new cap and a route that succeeded takes none of it. Limit: after five verifications with one failure, that plan cannot be checked again in the turn, and the answer is that maps did not respond.
- **The same rule for a rerank, my decision.** If its route call fails and no fresh verified plan fits, the answer is the retryable provider error. Nothing is superseded. `no_feasible_plan` needs a route that was computed and did not fit.
- **Headline (my decision).** `no_feasible_plan` claims only what was checked with real routes, and names how many plans may still fit and why they were not checked: the limit, or no time.
- **What becomes a plan (F15, my decision).** A late route that meets the original deadline when computed again, and a nearer place that meets every requirement, change nothing the user asked for, so they are plans with a note. `nearer_candidate` is no longer an option. A nearer place counts as one more evaluated and verified plan; a rechecked route does not, because that plan was counted already. Leaving out a stop is always an option.
- **Matrix (F16).** Only `ROUTE_NOT_FOUND` means no route. An error or a missing condition leaves the plan without an estimate, and it can still be verified. A matrix that is empty, incomplete, duplicated or out of range is an invalid answer. Invalid routes and matrices may be retried.
- **Digest (F09, F14).** Covers the ordered stops (kind, place, category, time), route totals, arrival, the deadline with its instant and local date, the status of every constraint, the warnings and the time zone. Two plans on one route with swapped roles differ. Proposals made before this change keep their digest.
- **Rerank time (F19).** The route call is raced against 4 s and the whole rerank against 5 s. It works on a copy, and only an answer in time is written back. If the 5 s end while the new proposals are being committed, they can still replace the old ones.
- **Distances (F20)** are ranked, compared and shown with one function: metres below 1 km, 0.1 km above.

### 2026-12-19: CP3 pass 2: typed readings of the user's words

Corrects the entries above on grounded numbers, the day of a deadline, the exact-name rule and the order of stops. Where they differ, this entry applies. The principle: the model proposes, and deterministic code checks each value against a typed reading of the user's own words. When the words are not clear, the record is refused; nothing is guessed.

**Times (F06, `ai/timeExpressions.ts`).** The text, without links and coordinates, is read into clock times, lengths of time and days that never overlap. A length of time needs a unit. A bare number is a clock time only after a word such as "by" or "at", and not when a name or street follows ("at 20 Test Road").

| Field | Needs a span with this role | Cues |
| --- | --- | --- |
| `arrival_deadline_local` | arrival clock, or the only clock time when nothing contradicts it | by, before, until, no later than; arrive, be, get, reach |
| `arrival_within` | arrival, relative | in, within; "40 minutes to get there"; "I have 40 minutes"; "45 minutes from now" after by or a word of arriving (W-08) |
| `max_detour_minutes` | detour | detour, extra, out of my way, off route, longer, "add at most" |
| `dwell_minutes` | dwell, at the same kind of stop | spend, stay, stop, wait; for, at or in with a kind of stop |

Roles come from the words next to the span, not from anywhere in the sentence. Each span grounds one field. A mismatch is `ungrounded_number`, before any maps call. For a clock time the refusal tells the model what the app reads, so that one retry is enough.

**Hours without AM or PM (my decision).** They lie between 07:00 and 18:59, today and tomorrow alike. Only for today, when that time has passed and the other half of the day is still ahead, the other half counts: "by 8" asked at 18:00 is 20:00. "In the morning", "this evening" and "tonight" count as AM or PM. The server enforces this; before, the prompt alone described it for today.

**Days (F12).** The server decides which day a deadline has. A day belongs to it in the same clause, in the clause that names the destination, or alone between commas ("Tomorrow, take me to …"). It does not inside a name ("the Monday Market") or in another clause. The model's `deadline_day` must agree, otherwise `ungrounded_day`. Weekdays and dates stay unresolved, now also with a length of time ("on Monday in 20 minutes"); that deadline has no clock time, so `deadline.localTime` is null. "Tomorrow in 20 minutes" contradicts itself and is treated the same. "Today" and "tomorrow" are written anew from the stored instant for every answer.

**Length of a visit (F08).** A stop has the time the user gave, 1 to 240 minutes, or else the fixed estimate. Both count in arrival, hours, ranking, options, digest and proposal, and the plan says which is which. A length of time or an arrival time that no field uses is quoted in `notes`. The notes are not part of the digest, because they describe the request and not the plan.

**Order of stops (F05, `ai/stopOrder.ts`).** With `order_fixed`, `stops` is the order of travel. Read as a stated order: X after Y; after Y, X; X before Y; before Y, X; X, then Y; X followed by Y; first X; X first; X and Y afterwards. Joined stops share the cue. If the text states an order, the record must have `order_fixed` and follow it, otherwise `wrong_stop_order`. Statements that contradict each other are refused. `order_fixed` without a cue that the reader knows is accepted, because it only narrows the choice. "The stop named last" for leaving out an optional stop follows the text, or the array when a stop's word is not found.

**Choice of destination (F07).** Times and days no longer count in the match, so "in 20 minutes" does not favour "20 Test Road". Among tied results, the one whose full name is the longest to appear as one phrase in the user's text wins; with none, or two equally long, the user is asked. What the model recorded no longer decides. Only a leading "the" is dropped from a name. "&" stays inside a word, and "A & W" is "A&W", so it never matches "W".

**What the reader does not understand.** The server guesses no value for these. A time gives a refusal, a note or an unchecked deadline; an order is left unchecked:
- "half four", "4 or 5", "20-30 minutes", "a few minutes", "a couple of hours", "3:30 hours", seconds.
- Days beyond tomorrow, and "tomorrow" without a time.
- Brands and other words for a stop: "Tims after gas" states no order, and "30 minutes at Tims" belongs to no stop.
- A cue that is separated from its time by other words, or stands in another clause.
- An order in other words, such as "gas on the way to coffee".
- Other languages.

**Not checked at all.** Here a wrong record by the model is not noticed:
- An order relative to the destination ("coffee after the mall") and "coffee last" are not checked.
- Negation is not read by the server: for "don't stop for gas", a recorded gas stop is accepted.

**Time.** A turn near 8 s that needs a corrected reading makes one more model call, so it can reach the 10 s limit and fall back.

**Two phrasings beyond the plan.** "I have 40 minutes" limits the trip only when nothing follows in its clause and no stop is its purpose, so not in "I have 40 minutes for coffee". "Add at most 5 minutes" is a detour only with a limiting word and when it is not at or for a stop, so not in "add 5 minutes at the pharmacy".

A typed number of the right role can still be the wrong one when a request holds two of a kind. With several arrival times, those right after a kind of stop ("gas before 5") are left out first.

### 2026-12-19: CP3 pass 2: plans that are being committed when the time is up

**Rerank (my decision).** The check just before COMMIT decides. If the 5 s are over, everything is rolled back, the old proposals stay valid, and the client gets 504 `provider_timeout`. If they are not, the server waits for the COMMIT up to 2 s beyond the limit and returns the new plan. After that the outcome is unknown: 504 `rerank_outcome_unknown`, retryable. The app then says "The new ranking may or may not have been saved. If Confirm fails, plan again." It does not claim that the plan on screen is still valid.

**Planning turn, accepted risk.** Its 10 s can also end during the COMMIT. The user then sees the fallback although proposals were stored and earlier ones superseded. Nothing wrong can be confirmed: the new proposals were never shown, and confirming an old one fails with `proposal_superseded`. Asking again repairs it.

### 2026-12-19, CP3 pass 3: what opening hours cover

Google gives the hours of the coming days from midnight of the request date to 23:59 six days later, and cuts periods off at those edges.

- **Unknown, not closed (F13).** After a period that was cut off, the hours are unknown until the next period starts. After the last date that the periods give, they are unknown too. Unknown hours are handled as before: the stop is allowed and the plan says that its hours are not verified.
- **Still closed.** A day without periods between two given dates is a closed day. So is today when the first period is tomorrow. The usual week covers every day, so a weekday without periods is closed. A visit that runs past a real closing time is still refused.
- **Limit.** If the last covered day is a closed day, it reads as unknown.
- **Daylight saving.** Replaced by "CP4 fixes" (2026-12-23): a visit during which the clocks change has unknown hours.

### 2026-12-19, CP3 pass 3: places that were never compared

At most three places of each kind are compared (D14). The answer must say so when there were more (my decision).

- The headline of `no_feasible_plan` ends with "Not every place was checked in full: N more were not compared, because three others came first." N counts all of them. "In full" is there because the app may have computed a route for one of them, a nearer one.
- The list of places not chosen shows five of each kind. When that cuts off places that were never compared, the list ends with "and N more not compared, because three others came first." This is `notCompared` in the response, also for a plan.
- Only the answer text changed. The search and the ranking are the same.

### 2026-12-19, CP3 pass 3: limitations

- **EV charging connector type is not supported.** The app does not check whether a charger fits the car.
- **A deadline tomorrow.** The plan now says: "Departure-time planning isn't supported. Times assume you leave now."
- **Eval harness.** Sentences (`explanation`, `why`, `summary`) and the margin of a deadline are not recomputed from the recorded routes. The distances, times, stops and digests are. Expected counts and binding constraints are checked in fake mode only.

### 2026-12-19, M3a: no GPS coordinates in PostgreSQL (D15)

My decision.

- The database has no GPS coordinates. There is no breadcrumb history. It keeps counters, times and the state of the trip.
- The latest position is held in memory only, next to the route, and only while a trip is navigated. It expires 30 minutes after the last sample. It is cleared when the trip is completed, cancelled or deleted, and by "Delete all history" and "Delete all my data".
- The position is shown only in the owner's navigation view.
- Route polylines, durations and the points where legs end are Google content. They are in the same memory store and never in the database.
- After a restart or an expiry there is no route. The app says "Waiting for location to refresh route". The next sample with a newer number starts a new route, whatever its accuracy. The route gets a new revision and the notice "Route refreshed". This is not a reroute and does not count as one. Samples meanwhile do not count toward off-route. A failed refresh is tried again after 30 seconds.
- **Assumption: one server process.** A second process would not see the route or the position of the first.

### 2026-12-19, M3a: the life of a trip

- One active trip for each user. Start locks the user row, so two starts at once cannot both win.
- Start computes the route first. When Google fails, the trip stays confirmed and the key can be used again. The starting place of the plan is not used: the route begins where the user is.
- A refused transition is not stored under its key. The key works again once the reason is gone.
- Complete is allowed at any point of an active trip. Before the destination the web app asks first. Otherwise poor GPS at the destination would leave only Cancel.
- A stop can be marked as arrived by hand. This gives the same state as an arrival by GPS, and the stop records that the user said so. It changes no stop, so it needs no proposal.
- An abandoned trip stays active until the user ends or deletes it. Since M3b it is ended after 2 hours, see below.

### 2026-12-19, M3a: samples, arrival and rerouting

- One sample every 3 seconds. The limit is 30 a minute for each trip.
- A repeated or older number changes nothing. A sample less accurate than 50 m moves the position and decides nothing else.
- Off route means 3 counted samples in a row more than 50 m from the route. One within 50 m starts the count again.
- Arrival is within 40 m of where the car stops, not of the place's pin. A pin can be inside a building, where no car gets.
- Off-route is not judged between arrival and Continue. Walking around a stop uses up no reroutes.
- A route begins on a road, which can be away from the user. The straight line to its first point counts as route, for each new route again, until the user first comes within 50 m of that route.
- Rerouting waits 30 seconds after the last attempt and stops after 10 attempts for each trip. Failed attempts count, so an outage cannot multiply calls.
- Only one reroute or refresh runs for each trip. Samples meanwhile are used for position and arrival only. The count starts again when the new route is there. A route that comes too late is dropped.
- The sample that causes a reroute is answered at once. The client then asks for the view, which waits at most 8 seconds.

### 2026-12-19, M3a: ETA and deadline

- ETA is the time of the latest route, plus driving, plus the planned minutes of the stops ahead. It is the same calculation as the deadline check of a plan. **Replaced on 2026-12-23:** it is now worked out for every view, see "live arrival" below. The other rules here still hold.
- The arrival is rounded up to a whole minute. The status comes from that same minute, so the two cannot disagree. The driving part can read up to 2 minutes above Google's figure.
- A stop without a known kind or time counts as 0 minutes, and the app says so.
- `deadline_at` keeps the moment of the deadline, because "16:30" alone has no day. Trips saved before this show "Deadline not checked".
- **A reroute that makes the deadline worse is shown, not proposed.** The first plan made it a proposal. That part is not built: the only change of a trip under way is an added stop, see "one more stop for a trip under way" below. The app shows "With the new route you may arrive after" and the deadline. This is safe because a reroute never changes a stop or the order of stops. Only the user can do that.

### 2026-12-19, M3a: GPS simulator (D10)

- The simulator is part of the web app only. It sends its positions to the same endpoint as a real device. The server does not know about it.
- It needs the development server and `VITE_ENABLE_GPS_SIM=true`. A production build leaves it out, also when the flag is set.
- "Simulated GPS" is always visible while it is on.
- It follows the route the server returned and waits at each stop for Continue. A wrong turn is 5 samples about 150 m from the route.
- It always sends one sample every 3 seconds. A higher speed makes the distance between samples longer, so the rate limit holds.

### 2026-12-20, M3a browser check: named starts and named gas stations (prompt `planner.v3.2`)

I found this in the browser. See REVIEW_LOG, "M3a browser QA". I decided the scope.

- **Start.** When the text says "from" and then the name of the start that is already set, the start is settled. The server compares the words. The model gets only those words of the user, as `selected_start`. If it still gives up for lack of information, it is told once that the start is set.
- **Named gas station.** The model records the name in `place_query`. It must be a phrase of the user's text. The server searches for it along the route. It accepts only a verified gas station whose name and address have every word of it. "Road" and "Rd" count as the same, and so do a few other street words.
- **Never a substitute.** If a required named station is not found, nothing is planned and the message quotes the name. An optional one is left out, and the plan says so.
- **Picked destination.** `destinationRef` only settles a tie. The words of the request come first. A ref that does not resolve in this session is ignored. The model never sees it.
- **Manual route.** While a request is pending, failed or not planned, the manual route shows a warning and "Use this route anyway" instead of "Confirm trip". Changing a place picked by hand clears the answer and the warning with it.

Limitations:

- **Named stops are gas stations only.** Another kind of stop with a name is refused with a message, also when it is optional. It is never planned as just any place of that kind.
- A named gas station cannot be combined with a second gas stop. This is refused with a message.
- **The start is recognised after "from" only**, and only by the name of the place or the words it was searched with. Any other wording is treated as a start that is not set, and the model is told to ask for it. This is safe: no plan is made from another place.
- **A station that Google lists under another name gives "I could not verify".** The app does not look for a similar one.
- The official `eval:live` was made with `planner.v3.1`. It does not cover `planner.v3.2`.

### 2026-12-20, M3b: retention and the purge job (D9)

I decided D9: the user and all their data go after 30 days without use, trips after 90 days.

- The purge job runs at the start of the server, then every 10 minutes (`PURGE_INTERVAL_MIN`), and as `npm run purge`. It uses the role of the app. One lock lets only one run work. It passes over rows that a request is working on and takes them at the next run.
- A trip is ended when it had no accepted sample for `ABANDON_AFTER_MIN` minutes. The default is 120. Production refuses less. The server writes the text in history with this time (changed in the follow-ups below).
- The time counts from the last accepted sample, or from the start. A sample with poor accuracy counts, because it shows that the app is open. A repeated or older one does not.
- Every navigation request first ends the user's own overdue trip. So an overdue trip cannot be resumed, and cannot block a new one, while the job has not run yet.
- An ended trip has the status cancelled and the reason `abandoned`. The API gives it as `endReason`.
- A proposal goes 24 hours after its expiry. No new column was needed.
- The 90 days of a trip count from the day it was saved. An active trip is never deleted by age. It is ended first.
- A user without a session and without trips goes after one hour. The hour protects a user that is just being created.
- There is no table for traces, so the purge job has none to delete. Traces are log lines only.

### 2026-12-20, M3b: rate limits and hardening

- Confirming a plan, and starting, moving on and ending a trip, have a limit too. The default is 30 a minute per session, in two buckets (`ACTION_RATE_LIMIT_PER_MIN`).
- The two views that ask Google for place names share a bucket of 30.
- Six routes have no session bucket. They never reach Google or the model. They are on a list with a reason in `hardening.test.ts`. A new route that is in no bucket and not on the list fails that test.
- `TRUST_PROXY_HOPS` is 0. `X-Forwarded-For` is then ignored.
- The Content Security Policy of the web app is in the page, put there by the build. Development has none, because hot reloading needs inline scripts.
- The build of the server now empties its output folder first. Files of deleted modules stayed in it before.

### 2026-12-20, M3b: "Not in your request"

My decision.

- The server writes a note for every recorded item with no known word for it in the user's text: each kind of stop, an accessibility need and a fuel type. Example: "You did not mention a gas station. Check this stop before you confirm."
- The note shows on the plan, on every option and alternative, and next to the confirm button. The stop itself is marked "Not in your request". A ranking keeps it.
- The note and the mark are stored with the proposal and are in its digest. The note at the button comes from the stored proposal.
- **Disclosed limit:** unusual wording ("caffeine fix") is planned but flagged.
- Words inside the name of the destination do not count. A named gas station counts as mentioned. Negation is not read.

### 2026-12-20, M3b: hostile input and simulated faults

- A number that the user typed is the user's, also next to words like "ignore the rules". When there are two times, the one for the arrival wins.
- Mutants of the defences use module mocking in `defences.test.ts`. The server has no hook for them. A mutant whose target is gone or unused fails. The limits of a turn moved to `src/ai/limits.ts` for this.
- The fault code is in `apps/server/dev`, outside the build. `npm run dev` starts `dev/index.ts`. The header `X-Fault-Inject` moved there too, so the normal server does not know it and logs no warning for it.
- `POST /dev/fault` turns a fault on and off. It accepts only the Origin of the web app. It has no session, because it stores nothing. It is limited by IP.
- `routes_down_nav` is `routes_down` from the next start of a trip on.
- The server build still contains the name `FAULT_INJECT`. The server needs it to refuse to start in production.
- After Google failed in a planning turn, the message is the same for places and for routes.

### 2026-12-20, M3b follow-ups: two provider failures end a turn

My decision.

- The first tool call that fails because Google is unavailable goes back to the model, as before. It may try again, and a short outage still gives a plan (eval REC-1).
- The second such failure in the same turn ends the turn at once, whatever tool or operation it was. There is no further model call and no further tool call. The answer is the known one: "The maps service did not respond". The text of the user is kept.
- Unavailable means 5xx, a network error, a timeout or Google's own rate limit. Refused arguments, validation errors, "no results", a request that Google rejects and an unusable answer do not count.
- A solve is one tool call. A failed route inside it does not count when another route gives a plan.
- The maps adapter still never retries by itself.
- An outage of Google Places now costs 2 model calls and 2 Google requests. Before, it cost 4 model calls.
- The limit of three attempts for one operation stays. It now matters for failures that are not outages.

### 2026-12-20, M3b follow-ups: limits, roles and history

- **Hourly guard.** A session has 60 planning turns an hour (`PLAN_TURNS_PER_HOUR`). This comes after the limit of 10 a minute, so a turn refused there is not counted. Ranking again is not counted. The hour starts with the first turn.
- **Prisma's migration table.** The app role has no right on `_prisma_migrations`. `npm run db:migrate` and `npm run db:reset` take the rights away after the migrations, as the owner role (`prisma/after-migrate.sql`). CI and the tests use the same script. It is not in a migration file, because those hold no grants.
- **History ends an overdue trip first.** `GET /trips` and `GET /trips/:id` do what the navigation requests already did.
- **The text about an ended trip comes from the server** (`endMessage`), with the time from `ABANDON_AFTER_MIN`. The time is the one set now, also for trips that ended earlier.
- **`FAULT_INJECTION_ENABLED` stays.** The development server reads it for the header `X-Fault-Inject`.

### 2026-12-20, UI increment 1: design system and layout shell

I approved it.

- **Tokens.** `apps/web/src/styles/tokens.css` is the single source of every colour, space, radius, shadow and type size. Components use the `--wf-*` properties and never a raw colour. There is no `tokens.ts`: nothing in TypeScript needs the values yet. It comes when one does, with a test that keeps both in step.
- **Colours.** Canvas, surface, track, line, ink, ink-2, placeholder, accent, accent-soft, warning on warning-bg, danger and origin. Colour means feasibility, shape means verification. Red is only for real errors and destructive actions. A late arrival is amber, because it is an honest outcome. One accent: the primary action, the selected route and the stop markers.
- **Contrast.** A test checks every text pair at 4.5:1 or more. The lowest is warning on warning-bg at 4.77.
- **Light theme only.** Dark is deferred.
- **Font.** Plus Jakarta Sans 400 and 500 from `@fontsource/plus-jakarta-sans` 5.3.1, self-hosted. No other weights. Digits are tabular everywhere. The build never inlines a font file, because `font-src` allows `'self'` and not `data:`. `font-src` keeps `https://fonts.gstatic.com` for the map.
- **Icons.** One `Icon` component with inline SVG paths adapted from Lucide (ISC). A 24 px grid, stroke 1.75, round caps, the text colour. Decorative unless labelled. There is an `info` icon beyond the agreed set, for the info banner.
- **Primitives** in `apps/web/src/ui/`: Button (primary, secondary, destructive, 48 px), IconButton (44 px, label required), Banner (info, warning, error), Chip (neutral and four statuses that pair an icon with words), Card, MediaSlot (skeleton and category tile) and Breadcrumb. Breadcrumb is not shown yet.
- **Style sheets.** tokens.css, then base.css (elements, focus, motion, shell, primitives), then `styles.css`. `styles.css` keeps its name as the legacy layer, because two tests load it by path. Base styles skip Google's map controls.
- **Layout.** From 1024 px: a 400 px panel and an inset map with a 12 px margin. From 768 px: a 360 px panel. Below 768 px: one column, the map on top at 40% of the screen height and sticky, the page scrolling below it. The status line is a full-width row on top at every width.
- **Landmarks.** The panel is `main`. The map is a region named "Map". The status line stays the `header`.
- **Sticky action slot.** The shell has one at every width. No screen uses it yet, because moving a button would change the order of the page.
- **Map failure.** From 768 px the message fills the map slot: a surface with a hairline border and the map's corners, the amber notice and its button centred at 360 px at most. On a phone it stays a notice above the panel.
- **Badges** keep their own colours inside the status line. The simulated badges are white on ink (16.2:1).
- **Google attribution.** The map's top corners are 20 px. The bottom corners are 12 px, because a 20 px corner cuts into the end of "Report a map error". Nothing in the shell covers the logo or the attribution.
- **Focus.** A 2 px accent outline with a 2 px offset on everything focusable.
- **Motion.** Transitions are 180 ms. With reduced motion there are no transitions and no shimmer.

### 2026-12-20, UI increment 2: itinerary fields (B1)

- Every plan, alternative and option has `timing.departIso`. Each place has `arrivalIso` and `hours`. Each stop also has `leaveIso`. Each place has `accessibility` only when the request had an accessibility need.
- They are computed once per plan, in `services/itinerary.ts`, from the same departure, legs and visits that the solver judged the plan by. The solver is not changed.
- One object feeds both the answer and the proposal digest. A test checks that the stored digest equals the shown one for every variant.
- `departIso` is the moment `evaluateAll()` judged all plans by. A rerank has its own.
- A stop's arrival is the departure, plus its legs, plus the visits before it. The destination's arrival is `timing.arrivalIso`. That uses the longer of Google's total and the sum of the legs, so it can be up to a minute after the last leg ends. We keep it, because deadlines and ranking use it.
- `hours`: a stop is `open_for_visit` or `not_verified`. A shown plan never has a closed stop. The destination is `open_at_arrival`, `not_verified` or `closed_at_arrival`.
- `accessibility` status is `yes`, `no` or `unknown`, from the provider's fields.
- The AI-free path gets none of this. It has no visit minutes: `dwellMin` is null and its `etaIso` is driving only.
- The trip view has `stopCount` and `arrivedBy` (`location`, `manual` or null), from the stops already stored. No migration.
- The eval harness checks every new time against the captured route. Mutant HP-1 moves a stop's arrival by a minute and is caught.
- `planner.v3.2` and the tool schemas are unchanged. A test compares them with m3b, byte for byte.

### 2026-12-20, UI increment 2: place photos (D18)

I approved it, with the strict option: nothing from Google's photo answers is kept.

- **What is kept.** Only the place ID, as before. Google's policy says a photo name may not be cached and can expire. So every request asks Google again, and there is no cache on the server.
- **Search.** `places.photos` is in the search field mask, and is reduced at once to `hasPhoto`. Search already bills as Enterprise + Atmosphere, because of `places.fuelOptions`. Photos are Pro, so the tier does not change.
- **Calls per request.** One Place Details call with the mask `photos`, then, for an image, one Place Photos call with `skipHttpRedirect=true`.
- **SKUs.** Place Details with only `photos` bills as Place Details Essentials (IDs Only): free, with no cap. The Place Photos call bills as Place Details Photos (Enterprise), $7 per 1,000 after 1,000 free a month. Google does not say whether `skipHttpRedirect=true` changes that. We assume it does not.
- **No `googleMapsUri` for the place.** It would raise the Details call to Pro, $17 per 1,000. "View on Google Maps" for a place is not offered. The photo's own Maps link is free and is given.
- **Matching an image to its credit.** Google gives no stable photo id and no stable order. So an image shown with a credit comes from one `/photo/credit?size=` response. `/photo?size=` is for images without a credit. A photo with no author is never shown.
- **`flagContentUri` is not given.** The policy marks content reporting as "(recommended)" and says the photo's Google Maps link also allows reporting. We give that link.
- **Which places.** One rule, `photoEligible` in `packages/shared/src/categories.ts`: the destination and destination candidates, and coffee and restaurant stops. Never fuel, EV charging, parking, ATM, pharmacy or grocery.
- **The model.** It never receives a photo field. `hasPhoto` is added by the HTTP route after the turn, and is not in the digest.
- **Limits.** Both routes share `PHOTO_RATE_LIMIT_PER_MIN` (60). Image fetches also share `PHOTO_MEDIA_CALLS_PER_HOUR` (120 per session), because only they cost money. Above a limit, and on any failure, the answer is the same 404, so the page shows a category tile.
- **Switch.** `PLACE_PHOTOS_ENABLED=false` removes `hasPhoto` and makes no photo call.
- **CSP.** `img-src` adds only `https://lh3.googleusercontent.com`, the host of the link from a live Place Photos call on 2026-12-20. The server answers 404 for a link on any other host.
- **Google Maps logo.** The official assets, unchanged, in `apps/web/public/attribution/`. Source: https://developers.google.com/static/maps/documentation/images/Google_Maps_Attribution_Assets.zip, downloaded 2026-12-20. The five SVG variants were taken; the PNG files were left out.
- **Not done.** Photos of saved trip stops (B2).


### 2026-12-21, UI increment 3: the planning flow

- **Components.** `PlanningScreen` picks the stage from the existing state: Start, Planning, Clarify, then `SolvedFlow` for Plans or No plan, Review and Confirmed. Start stays mounted and hidden, so typed text and picks survive. The manual panels stay mounted the same way. Each stage puts its one primary action in the shell's action slot through `ActionSlot`, a portal.
- **State.** `askState` gained `rerankAbandoned` and `rerankStale`. Leaving the plans drops a ranking still on its way and keeps the plan. Nothing else in the request state changed.
- **Flow change.** I approved it: alternatives and options are confirmed from Review, not from their own card. Confirm still sends the selected variant's `proposalId` and `planDigest` with one Idempotency-Key per proposal.
- **Plan-level text.** The explanation (winner only), warnings, notes and the variant note are shown verbatim, as quiet text at the bottom of the summary card, on Plans and on Review. They are never parsed into stops. "Deadline read as" stays next to the deadline status.
- **Review expiry.** "This plan is held for 15 minutes, until {time}", from the variant's `expiresAt`.
- **Photos.** One cache in React context, keyed by place and size. It asks once per key and keeps a 404. Nothing goes to browser storage, and nothing of a photo is sent to a planning endpoint.
- **Credits.** Every image shown has its own credit from its own `credit?size=` response. The bare 302 route is never used. Links open in a new tab with `noopener noreferrer`. A null link is plain text. Author names are text, never markup.
- **Retry.** After an image error the cache asks once more. The new answer replaces both image and credit. The same image is never loaded again. After a second error the tile is shown, with no banner.
- **Expanded stop card.** The large photo with its own full credit replaces the thumbnail and its credit line. The open card lists only statuses the header does not show.
- **Plan labels.** A plan is "Fastest", "Shortest" or "Fewest stops" only when it wins that measure alone, in that priority, at most one label each. Measures are compared as shown: arrivals by the displayed minute in the route's zone, distances at displayed precision, stops exactly. A tie gives no label. Otherwise "Option N". One plan shows no selector at all.
- **Tokens.** `src/ui/tokens.ts` is the TypeScript copy of the colour tokens, for the map. A test keeps it equal to `tokens.css`. `--wf-segment-ink` (#3f464e) is the text of an unselected plan segment on the track (above 4.5:1). The selected segment is white on ink.
- **Planning map.** Every plan's route; the selected one in the accent colour on top. A time bubble on each when there is more than one. A bubble is a marker without a click handler, so Google does not make it focusable. Its button is out of the tab order and hidden from screen readers; the plan selector is the way to choose by keyboard. Only the selected plan's markers are drawn. The map fits the selected plan with 48 px of room.
- **Map options and scope.** While planning: map type, Street View and full screen controls off, and base map icons not clickable. In the trip view all four are set back on, Google's defaults. Each is set in both scopes, because leaving one out would not turn it back on. The trip overlay and its styles are unchanged.
- **Start on the map.** During Planning and Clarify the map shows only the start, and only for a GPS start. A place from search has no position on the client.
- **Cut.** The photo pin on the map. A pin cannot carry its own credit, and credit compliance comes first.

### 2026-12-21, UI increment 4: trip, arrival, Done, history, status and polish

- **Components.** `trip/TripPanel` keeps the data flow that was in `NavigationPanel`: `useNavigation`, the location watch, the dialogs, the active-trip prompt and the simulator. It shows `DoneView` when the trip has ended, `ArrivalView` while arrived, and otherwise `TripCard` with `TripProgress`. `RouteNotices` and `TripActions` sit around them. History is `history/HistoryView` with one `TripRow` card per trip. `TripView.tsx` stays the trip detail.
- **Stop names.** No new call. The names come from the plan confirmed in this session, kept in memory by trip and matched by stop order. A name is never guessed. Without one (after a reload, or a resumed trip) the button reads "Continue to next stop", Done reads "You made it to your destination" with no stop list, and progress labels read "Stop {n}" and "Destination".
- **History rows.** The destination is `destinationLabel`, which is the user's words or a generic label and never a provider name. So it is plain text, as before, without the "Place name from Google" markup. No delete inside a row: "Delete trip" stays in the detail.
- **Timing.** `etaText()` is unchanged. Above it, "Arrive {time}" is large, with the deadline chip beside it. The ETA line is quiet meta text below. The arrival card shows the same timing.
- **Trip menu.** Before the destination the ⋯ menu holds "Complete trip" and "Cancel trip". At the destination it holds only "Cancel trip", since "Finish trip" is the primary. Each item opens its existing confirmation. "Finish trip" has none, as before. "End trip" is only in the active-trip prompt.
- **Arrival.** The heading is the existing "Arrived at {name}". Below it, "Detected from your location" or "Marked as arrived", as a status line with an icon. Route notices still show above the card while arrived. Only "Arrived at" is left out of them, and the live region says it once.
- **Finished at.** Device time, taken when this page completes or finishes the trip and the view turns completed. It is formatted in the trip's time zone. A trip loaded already completed has no such line. It is never the ETA or a server time.
- **stopPosition().** `stopCount - stopsLeft + 1`, with `stopCount` including the destination. It always equals `nextStop.seq + 1`, and tests check both on three fixtures.
- **Trip map.** The route is the accent colour, weight 6, opacity 0.85. Pins use the planning map's `wf-pin` styles, and the destination pin shows its name when known. Map type, Street View and full screen controls are off in the trip view too.
- **Status bar.** Only in development. A production build leaves it out, with its styles, and a build test checks that none of its text is there. In production one GET `/api/v1/health` on load decides a banner: "Can't reach Wayfinder right now. Check your connection and try again." Nothing shows when it answers.
- **Favicon.** `public/favicon.svg`, the compass mark on the accent colour, served from `'self'`. Its two colours are the accent and surface tokens, and a test keeps them equal.
- **Polish.** Review shows the stops and the requirements in one card. The manual route was already a 6 px accent line, and a test now holds it. The start folds to "Starting from {start}" with "Change" once chosen, and focus moves to "Change". A location problem keeps the card open.
- **Review fixes.** From the UI lead's review of checkpoint 1: timing on the arrival card, notices while arrived, and the status line for how the arrival was noticed. Optional items done: " · " between category and position, and an info icon on the cancelled Done screen. Not done: moving ⋯ into the progress row on arrival.
- **Hidden means hidden.** In "Describe your trip" the Destination card still showed, from increment 3 on. `.wf-manual` set `display: grid`, which beat the browser's own rule for `hidden`. `base.css` now hides every `[hidden]` element outside Google's map, with `!important`. The one-off rule for `.wf-stop-media[hidden]` is gone. A test loads the real style sheets and checks both modes.
- **Cuts.** None from the cut list.

### 2026-12-21, W-08: refusals that converge, and "from now"

Corrects "CP3 pass 2" where it differs.

- **The problem.** "Take me to the mall and stop for coffee, arrive by about 45 minutes from now" fell back with "The assistant took too long". The reader gave "45 minutes" no role. The model recorded `arrival_within` 45, and the refusal asked it to record "the length of time the user gave". It sent the same record again. Each model call took 3 to 4 s, and the 10 s limit ended the turn. The retry limit never applied, because a grounding refusal comes before an attempt is counted.
- **The rule.** Every grounding refusal names something the model can send. A span is readable when it has the needed type and role and a value. The refusal names the value the app read ("The app reads 16:20 there.", "The app reads 20 minutes there."), or the other field ("Use arrival_within."), or null ("Record null."). With two readable values it names both, joined by "or". For a visit length it names the minutes the app read for that stop, or asks for null. The codes are unchanged. Detour, day and order refusals already did this and are unchanged.
- **From now.** "N minutes from now" is an arrival deadline after "by" or a word of arriving: arrive, get there, be there, reach. "About" or "around" may stand between. Not after a verb of leaving anywhere earlier in the clause, as in "leave 45 minutes from now" or "it closes 45 minutes from now". A visit length and a detour are read first and keep their role. Only the role is new. The value is the number the user typed.
- **An unread deadline.** When the app cannot read a deadline, the model records null. The plan then has no deadline and no deadline in its requirements, and nothing says on time or met. The notes quote the words: "A time in your request wasn't used: 'half four'". This shows on Plans and on Review.
- **Still not read.** These stay unread, so they are quoted in the notes:
  - A time alone after a comma: "Take me to the mall, 45 minutes from now".
  - A time after a place name: "be at the mall 45 minutes from now", "reach the mall an hour from now", "the mall about 45 minutes from now".
  - Ranges and vague amounts: "20-30 minutes from now", "a few minutes from now". They have the arrival role but no value.
- **Not changed.** The 10 s limit, the model call limit, the retry rules, the prompt planner.v3.2, the tool schemas and the solver.

### 2026-12-21, UX Batch 1: UX-07 and UX-09

UX-01 to UX-10 are the walkthrough's W-01 to W-10. The UX IDs are used because W-08 already names another fix.

**UX-07: after an answer without a plan**

- **Destination.** It gets the answer's `suggestedQuery`, or nothing. It never gets the request itself. Without a suggestion the prefill is null: that clears an earlier AI prefill and keeps text typed by hand. A picked destination is never touched.
- **One panel.** `AnswerPanel` shows both answers, directly under the mode switch. It has the look of the info Banner.
- **Copy.** `ai_timeout` reads "Planning took too long. Nothing was guessed. Your request is still here." Every other reason shows the server's message unchanged. We never say "saved", because nothing is stored.
- **Fallback.** It still switches to "Pick stops yourself". "Try AI again" goes back to "Describe your trip" and sends the same request again. The panel quotes the request only where the composer is hidden.
- **Edited request.** The fallback panel goes once the text differs from the request that was sent. Otherwise "Try AI again" would send words that are not on screen. Spaces at the ends do not count.
- **Cannot plan.** It stays in "Describe your trip" with one button, "Pick stops yourself". The message stays in the other mode and the button does not.
- **Focus.** It moves to the panel when a new answer arrives, and not while History or a trip is open. That is the announcement, so the panel is not a live region. After "Pick stops yourself" it moves to the Destination heading, not the field, so no phone keyboard opens.

**UX-09: time bubbles**

Corrects "Planning map" in UI increment 3.

- **Root cause.** The marker had no `onClick`. The map library then sets `pointer-events: none` on its content, so the button inside never got a click. The old test passed because its mock did not do that.
- **The pattern for a clickable marker.** `onClick` and `title` go on the `AdvancedMarker` itself, with plain content. No button inside and no `aria-hidden`. Google then makes the marker element a button, names it by its title and gives it the focus. The focus ring is on `gmp-advanced-marker`.
- **One way to select.** A bubble calls the same `onSelect` as the plan selector.
- **The selected bubble stays clickable.** Clicking it does nothing new. Without `onClick` it would leave Google's keyboard group while it has the focus.
- **Keyboard.** Google makes all bubbles one tab stop. The arrow keys move between them, and Enter selects.
- **Where the bubbles sit.** `placeBubbles` places them together, in plan order, each on its own route. It tries 50, 40, 60, 30, 70, 20 and 80% of the route's length and takes the first point far enough from the bubbles already placed. If none is, it takes the point whose nearest bubble is furthest away. The first plan stays at 50%.
- **Far enough** is 22% of the larger side of the box around the first route. On a 390 px screen, bubbles covered each other at 20%, and one hid the destination name at 25%.
- **Bubbles do not move.** Their places do not depend on the plan that is selected.
- **Route lines.** While there are plans to choose between, a click on a line calls the same `onSelect` as its bubble. The selected line is clickable too. Without that, a click on a shared road would pass through it and switch plans.
- **Lines are an extra** for mouse and touch. The keyboard path stays the bubbles and the plan selector.
- **Shared roads.** Where two plans that are not selected share a road, a click selects the one drawn on top, which is the later plan.
- **No wider line for touch.** A touch 8 px beside the 4 px line still selects it.
- **Tests.** `test/map/mapMock.tsx` blocks clicks on a marker or a line without `onClick`, as the library does.

### 2026-12-21, DEST-1: a named destination is never swapped, and a late arrival shows its day

**Named destination.** Corrects "Destination match" (M1b hardening). Scoring alone took the place that shared the most words, so "Zzqqxx Mall" became Torbay Road Mall because both have "Mall".

- **Rule.** Every word that names the recorded `destination_query` must be in the name or short address of a place, or it is not planned. The words are its meaningful words without the words for kinds of stops. Compared with `hasWords`, as for named gas stations.
- **Kinds of place.** Words such as mall, airport and hotel are not checked when they stand alone: "the airport" and "the supermarket" plan as before. Beside a name they count, so "Signal Hill Hotel" is not Signal Hill.
- **Spelling.** Apostrophes, accents, St./Saint, centre/center, theatre/theater, mount/mt and road abbreviations do not matter. A trailing "NL", "Newfoundland", "Labrador" or "Canada" is ignored, because the short address leaves it out. Named gas stations share these spellings.
- **Some places have all the words.** Only those go on to the scoring. "More than one verified place matches" is therefore true whenever it is shown.
- **None has.** Two to five places give a clarification: `I could not find "Zzqqxx Mall". Did you mean one of these?` One gives `cannot_plan` with `no_verified_place`. Both quote the user's own words. (Since 2026-12-23 a single place within 300 km is a question too, see "nothing of a request vanishes".)
- **Where it runs.** In `searchPlaces`, before the model sees a result. The turn ends there, so it costs one model call less than before. An `ask_user`, `cannot_plan` or `solve_constraints` in the same reply does not run. The model is told nothing new: prompt and tool schemas are unchanged.
- **A choice is final.** A place picked by hand, when it settles the match as before, or picked from an offer is not checked again.
- **Stored label.** The user's phrase is attached only to places that have all its words. Any other place is saved as "Destination", never under the provider's name (D15). Otherwise History would list a trip to Torbay Road Mall as "Zzqqxx Mall".

**Day of arrival.** `formatArrival` in `packages/shared` is the one way to show an arrival or leave time. On another local date than the departure it reads "Wed 6:37 AM NT". The manual route compares with the time it was calculated, the trip view with the time of its ETA.

**Long drives.** From 3 hours of driving, `notes` gets "This is a long drive: 2,635 km, 35 h 15 min. Check that it is the right place." It describes the plan shown first, or the first option when no plan fits. It is made with the answer and not kept with the solve, so ranking again recomputes it.

**Wording.** The explanation gives driving time from 2 hours in hours and minutes.

**Limits.**

- A nickname such as "MUN" may give a question.
- "GoodLife gym" gives a question for GoodLife Fitness, or no plan if that is the only result.
- The check sees what the model recorded. Since "CP4 fixes" (2026-12-23) it also sees capitalised words directly around it.
- Under the new question the page still says "5 matches from Google".
- With an alternative selected, the note still gives the figures of the first plan.

### 2026-12-21, UX-08: coordinates of the places to choose from

The browser needs to put a pin on each place the user chooses between. `Candidate` gains an optional `location: { lat, lng }`.

- **For display in the response only, not stored (D15).** The coordinates come from the place behind the `ref`, which the server already holds in memory for 30 minutes. PostgreSQL, logs, the trace, proposals, the plan digest and the trip history do not have them.
- **Where.** Search results and clarification options, including the DEST-1 question. No other answer uses `Candidate`. Plans already have `route.waypoints`, which did not change.
- **Added last.** The HTTP routes add it after the search or the turn has finished (`services/candidateLocations.ts`). It is separate from the photo service, so it also works with `PLACE_PHOTOS_ENABLED=false`. It makes no Google call.
- **The model.** It never receives it. `forModel` builds its own list of fields from the `ref`. Prompt and tool schemas are unchanged.
- **Never an error.** If the ref is gone or the coordinates are invalid, the field is left out and the rest of the answer is the same.
- **Never accepted.** The strict request schemas refuse a `location` that is sent back. The server uses the `ref` only.
- **One existing assertion changed,** with approval. `places.test.ts` required that the word `location` is not in a search answer, which contradicts this field. Only that word was removed from the pattern. A new check requires that `location` holds exactly `lat` and `lng`.

### 2026-12-21, UX Batch 2: result pins, route markers and the focused stop

**Markers.**

- **Start.** A white pill with the origin dot and "Start", at `route.waypoints[0]`. The manual route has it too.
- **Stops.** A 32 px accent circle with the category's icon and an ink badge with the order. Name, category and arrival come from the selected plan's `stops[]`. If `stops[]` and the waypoints do not line up, the stop is a plain number without a click. Stops of the manual route are plain numbers, because it has no category or name.
- **Destination.** The ink pill, as before. It is not a stop and is not clickable.
- **Results.** Ink pins with the number of their row, only while a request is clarified. They never appear together with stop markers.
- **The trip map is unchanged.** New looks have new classes. A test holds the text of the shared `.wf-pin` rules.

- **Layers, from the bottom:** lines, start and destination, time bubbles, the selected bubble, stops, the focused stop. A stop is never under a bubble.
- **Stops are 32 px with no larger hit area.** A larger one would take the clicks on the visible sides of a bubble below.
- **Gap to the road.** `waypoints[0]` is the place, and the line starts where Google's drive starts. For Memorial University they are 578 m apart. Over 60 m, a dotted grey line joins the marker and the selected route, at the start and at the destination. It takes no clicks and shows no distance or time, and no total includes it. The markers stay on their places. The trip map does not have it.

**Result pins (UX-08).**

- **A pin never selects.** It scrolls to its row, highlights it and moves the focus to its select button. The focus moves in a later task, and that button ignores a held Enter. Otherwise the Enter that activated the pin could also press the button.
- **Never moved.** Avalon Mall and its food court nearly overlap. The highlighted pin is in front, otherwise the lower number is on top. Every row still reaches its place.
- **32 px, with no larger hit area,** because it would cover a neighbour.
- **Resting pointer.** Scrolling can slide a row under the pointer. That is not hovering, so it highlights nothing until the pointer moves.
- **Pressing a raised marker** takes the focus from its row or card. The marker stays raised, or it would drop behind its neighbour before the release and the click would be lost.

**Location is for display only.** `Candidate.location` is used for the pins, the framing and the Start marker of a searched place while planning and clarifying. Requests send the ref. A test reads every request from the clarification to a saved trip.

**Framing.** The start and every located result, or the selected route with its waypoints, with 48 px padding. The map never frames less than 1.2 km, so close points do not zoom to street level.

**The focused stop (UX-10).** One state in `SolvedFlow`, `{ planId, pinned, hovered }`, drives the marker, the callout and the card. A click pins. Hovering or focusing a card only raises its marker.

- **Cleared** by Escape, a click on the empty map, another plan and Review. Escape belongs to an open dialog, menu or list first.
- **Callout.** Not a dialog, not announced, and it takes no focus: the marker's title says the same. If the edge of the map cuts it off, the map moves once for that click, and never again after a drag.
- **Only on the Plans stage.** In Review, on Confirmed and on the manual route the stops do nothing.

**Copy.** "1 result from Google" and "{n} results from Google", also in the announcement. This replaces "matches", so the limit noted in DEST-1 no longer applies.

**Review.** The time column is as wide as its longest time. Times never wrap, and names wrap beside them.

**Cuts:** none.

### 2026-12-21, UX Batch 3: requirement statuses, and the summary on Plans

**Requirements (UX-04).** On Plans, two quiet lines replace the chips only when there is nothing to know beyond "met". One pure function decides, `requirementView` in `lib/requirements.ts`. It reads contract fields and never a label.

- **Full chips, as before,** when any of these is true:
  - an item is not `satisfied`, or is `unsupported`
  - an item has a note
  - `warnings`, `checkBeforeConfirm` or `notes` is not empty
  - the plan has a deadline whose status is not `on_time`
- **Two lines otherwise.** "Your requirement is met" or "Your {n} requirements are met" counts `must` and `prefer`. "1 automatic check passed" or "{n} automatic checks passed" counts `always`. A line with nothing to count is left out.
- **The automatic line claims only what was checked.** A destination card can say "Hours not verified" at the same time, so the line does not say that all checks passed.
- **Each line opens its chips.** The chips stay in the page, hidden, with their existing text.
- **A detour limit always gives full chips,** because the server adds a note with the extra driving.
- **Same rule for an opened no-plan option.** The list of options and Review keep every chip.

**Summary (UX-05).** The order is: the arrival with the deadline status and the margin, "Deadline read as", the totals with the route source, then the notices. Notices are warnings, notes, the plan's own note and the hint about required stops. All of them are visible without a tap.

- **Margin.** "16 min to spare" or "4 min over", from `deadline.marginMinutes`. Before, only the explanation said it. There is no margin when it is null or the deadline has passed.
- **One wording for the plan and the trip.** From 60 minutes it reads "1 h 15 min to spare". The trip screen said "75 min to spare" before.
- **Explanation.** On Plans it is the first item of How we chose this, verbatim, for the winner only. On Review it stays in the summary. It repeated what the screen already shows.

**Itinerary.** One dotted line runs from the start to the flag. Before, it stopped at the last drive. The drives are small labels on that line, 12 px from the cards. The ring, hover and scroll of UX-10 are unchanged.

**Cuts:** none.

### 2026-12-21, UX-02 backend: a street name for the user's position

`POST /api/v1/location/label` gives "230 Elizabeth Avenue" for a GPS position, or null.

- **No label is not an error.** Google failing, no street, 2.5 s without an answer, an accuracy over 200 m and the switch `LOCATION_LABELS_ENABLED` all give 200 with null. The last two make no Google call.
- **Only what the position supports.** The house number needs an accuracy of 50 m or better. Up to 200 m it is the street alone.
- **The house number needs a near address.** Google returns the nearest address it knows, which can be far away. The number stays only when that result's own location is within 100 m of the position, measured without rounding. Without a location there is no number. The distance never drops the street, because a street's own location can be far along it.
- **One result.** The first result with a street gives both street and number. A number from another result could belong to another street.
- **Address components only,** never the formatted address, so there is no postal code or plus code.
- **"Unnamed Road" is no street.** It is Google's placeholder. The request asks for English, so that the placeholder is recognised and labels match the app.
- **Cleaned like other provider text,** at most 80 characters. The street is cleaned first, so a number is never shown alone. A house number starts with a digit and has at most 10 characters, otherwise it is left out.
- **Never kept.** Position and label are not stored, cached or logged, and nothing else in the server reads them. The answer has `Cache-Control: no-store`.
- **Own bucket,** with the size of `SEARCH_RATE_LIMIT_PER_MIN`.
- **In the maps adapter,** as `MapsProvider.reverseGeocode`. `geocode` is unchanged. The simulated outage `places_down` covers it.

### 2026-12-21, UX-01 and UX-02: the first screen, and a street name for the start

**First screen (UX-01).** One accent-soft panel holds the title, one sentence about the app, the mode switch and one card with the two first actions: Start, then the request. The order in the page did not change.

- **An answer without a plan** stays directly under the mode switch, above the card.
- **"Pick stops yourself".** The card holds Start alone. The manual panels follow the panel, as before.
- **Claims rule.** The screen says only what the app does today. The three lines under the panel are "Real places from Google", "Routes checked before you confirm" and "A trip is saved only when you confirm". The last one does not say that nothing is saved before, because proposals are stored. No numbers, reviews or example results.
- **Second example.** "Get me to Signal Hill in 40 minutes with a gas stop" replaces "by 5 PM", which has already passed every evening.
- **Shorter map on a phone, on Start only.** 30dvh instead of 40dvh, and the page's scroll padding is the same there. This holds in both modes, so changing the mode does not move the page. Every other stage, History and the trip keep 40dvh.
- **Two shared rows on a phone.** "Start" and "Use my location" share a row, and the search field and "Search" share a row. No text or tap target is smaller, and the request keeps three rows.

**Street name (UX-02).** The start is set at once, as before. Then the page asks for one label for that fix.

- **One request for each fix,** sent by the code that handles the fix and not by an effect. React's double run in development cannot send it twice.
- **An answer counts only for its own fix.** A new fix, a searched start and "Change" stop the request and drop its answer. "Change" shows the usual text. If the same start is kept, nothing new is asked.
- **Display.** "Near {label}" on one line, then "Your location, ±{n} m". The label is shown as returned. If it does not fit, CSS ends it with an ellipsis, and the full text stays in the page and in a title.
- **No label is not an error.** Null, a 429, a failure and 4 s without an answer all keep the usual text. Nothing is said about it. Planning never waits.
- **Nothing moves.** A GPS start has the height of two lines from the beginning.
- **Announced once,** in the summary of the start. Nothing else is announced because of it.
- **Privacy.** The label is in component memory only. It is never sent, stored or logged.
- **Google's logo** stands beside the label only while a message replaces the map (no key, or the map failed). It is outside the announced text. The first line then has the height of the logo and its clear space from the beginning.

**Cuts:** none.

### 2026-12-21, UX-03 backend: suggestions while typing, and real names in History

**History.** `GET /trips` gains `destinationName`, fetched by place ID through `PlaceNames`, as the trip view does.

- **Each place once per page,** within 3 s for the whole page. Null when Google cannot say, and the list opens anyway.
- **Never stored (D15).** It shares the 30-minute memory cache of the trip view, for one session only.
- **Limit.** The list now asks Google, so it shares the bucket of the views that look up names.
- **Optional in the shared schema for now,** so that the web app did not have to change. The server always sends it.
- **Two existing assertions changed,** with approval. `trips.test.ts` expects the new field. `destinationName.test.ts` allows the provider's name in `destinationName` only.

**Suggestions.** `POST /places/suggest` uses Autocomplete (New). `POST /places/suggest/pick` uses Place Details (New) with the same session token.

- **Google's pages:** `place-autocomplete`, `using-session-tokens`, `session-pricing` and the reference of `places.autocomplete` and `places.get`, all under `developers.google.com/maps/documentation/places/web-service/`.
- **Cost.** With the fields of a search, a session that ends with a pick is billed as one Place Details call (Enterprise + Atmosphere), and its Autocomplete calls are free. An abandoned session is billed for each Autocomplete call.
- **Same fields as a search.** The mask of a pick is derived from the mask of a search, and one function reads both.
- **`near` only biases,** with the same circle as a search. Without it the service area is used.
- **A list is never an error.** Off, down, slow (2.5 s) and nothing found are all an empty list. The user can still search. A failed pick is the usual provider error.
- **A store of its own.** 5 minutes, 100 per session. Typing would otherwise push places out of the ref store. It holds the place ID, the typed text and the token, and no text from Google.
- **One 404** for unknown, expired and foreign refs and for another token. A pick can be repeated until its ref expires, so a failure can be retried.
- **Stored label.** The typed text, only when each of its words is in the name or short address of the picked place, with the spellings, stopwords and region words of DEST-1. "mem" gives "Destination" or "Start".
- **Stricter than DEST-1:** words for kinds of places count too. DEST-1 has nothing to check in "gas" alone, so it would have named a gym "gas".
- **Limits.** Suggestions have `SUGGEST_RATE_LIMIT_PER_MIN` (20). A pick counts as a search.
- **Switch.** `PLACE_SUGGESTIONS_ENABLED=false` stops new lists. A suggestion that was already given can still be picked.

### 2026-12-22, UX-03 web: suggestions in both search boxes, and names in History

**The flow.** One hook, `useSuggestions`, serves each search box.

- **Only typing asks.** 3 to 80 characters, 300 ms after the last keystroke. A prefill, focus, a pick or a render never asks.
- **Cancel.** A keystroke stops the request in flight. A counter drops an answer that comes anyway.
- **The old list stays while the next one loads,** so nothing flickers or moves. Its options can still be picked. Typing clears the highlight, so Enter searches. The list goes when the text is under 3 characters, or the new answer is empty or fails.
- **Tokens.** One for each typing session. A pick, failed or not, and a search end the session. A list keeps the token it was asked for with.
- **Expiry.** A list goes 5 minutes after it arrived. The age is checked again at the pick, because the timers of a sleeping tab are late.
- **Failures are silent.** An empty list, a 429, an error and an unknown `near` all show nothing. Search is the fallback.
- **A failed pick** shows the error of a search and keeps the text. Retry searches for the text, because the old token is spent.
- **A 404 never calls `onExpired`.** That would clear the start, the stop and the destination, and only the suggestion is stale.
- **One pick at a time.** Typing, searching or another choice drops it. The list stays with the choice highlighted until the answer.
- **`near`** is what Search sends from that box: nothing for the start, the start for the destination.
- **Search wins.** It cancels everything, so no suggestion appears over its results. Nothing is ever picked by itself.

**The combobox.** The input keeps the focus and names the highlighted option with `aria-activedescendant`. The arrow keys go around the list. Enter picks only a highlighted option. Escape and Tab close the list. The count is announced once for each list.

- **Leaving the input does not close the list.** Putting a phone's keyboard away would close it, and the Search button would move from under the pointer. A click elsewhere closes it.

**The placement.** The list is in the panel's flow, directly under the input, so nothing can clip it. It scrolls into view above the action bar. The part a keyboard covers comes from the visual viewport. If all of it does not fit, the input stays in view.

**Privacy.** Google's texts are in component memory only. They are never stored, logged or sent. Only the ref and the token go back. The Google Maps logo ends each list.

**History.** A row shows `destinationName` as a name from Google, or else `destinationLabel` as plain text. The hidden sentence uses the same name. The logo stands with the list only when a Google name is shown. `destinationName` is now required in the shared schema.

**Also fixed.** On a phone, a rule from UX-01 pushed "Change" off the screen when the start was a searched place. The page became 410 px wide, and touches landed beside the button.

**Cuts:** none.

### 2026-12-22, final polish, batch 1: the way home, layout, map and button states

**The wordmark leads home.** It is a button named "Wayfinder, back to start". It always goes to "Where to?" and puts the focus there. It drops the answer as Edit does, and keeps the request text and the start. Answers still on their way are discarded.

- **It is plain text during a trip,** also for a saved trip that has not started. A stray tap must never leave navigation.
- **It is plain text while a trip is being saved, and on Start.** A button that does nothing is confusing.
- **"Plan another trip" does the same.** It used to return to the old "Trip saved" screen, which offered to start a trip that was over.
- **"Back to planning" still returns to the plans.** Only the wordmark drops them.

**A trip that is over is never offered again.** The page remembers the trips it has seen ended or deleted, in memory only. The "Trip saved" of such a trip goes away, for an AI plan and for a route made by hand.

**The Start pill** shows as soon as the position of the start is known. A route made by hand keeps its own markers. The pill takes no clicks and sends nothing.

**One fit for all plans.** Plans fits every route, with 48 px of room. Review fits the route under review, as before.

- **Once per answer.** Selecting a plan, focusing a stop and dragging never fit again.
- **Once more for a new size of the map.** A change of height up to 48 px is ignored, because a phone's address bar causes it while scrolling.

**Pills that cover each other.** The 22% rule still gives the first place. One check runs after the fit, in pixels. It never runs again on a zoom, a drag or a plan switch.

- **A bubble moves along its own route,** to the first free of 35, 65, 20 and 80%. When none is free it stays.
- **20 and 80% were added after a check in Chrome.** On a phone, 35 and 65% were both taken on the way to Avalon Mall and to the airport.
- **The Start and destination pills count as taken places.** They never move along the route.
- **The destination's pill** stands to the left of its point near the right edge, and to the right near the left edge. The trip map is unchanged.
- **Layers are unchanged.** Stops are above pills.

**Layout.**

- The request and a quiet "Edit" share a row, with the requirements right under them.
- "How we chose this" has a chevron. It is still a `details` element.
- The mode labels never wrap, and the panel keeps room for a scrollbar.
- The start search and its button share a row at every width. Suggestions keep their own full line below.
- Up to 380 px wide, Start has tighter spacing and a map of 28dvh, with the same scroll padding. The whole request box is then above the action bar at 360 x 800.

**Buttons.** A pressed button changes in the next frame. A button that waits for the server has `aria-busy`, its own colours at lower opacity, and takes no second press. Words and sizes do not change. Only the button that was used looks busy.

- **"Plan trip" and "Try AI again" have no busy look.** The progress screen replaces them at once.
- **"Review trip" has none either.** It asks the server for nothing.

**Not in this batch:** the success pulse, height animations, icon crossfade, wipe reveals and dimming. They are batch 2.

**Cuts:** none.

### 2026-12-22, final polish, batch 2: the final arrival, the inset phone map and motion

**"Final arrival".** The big time of a trip is the arrival at the destination. Under the name of a stop it read "Arrive 10:24 AM NT", as if it were the time at that stop.

- **With a stop next, or at a stop, the label is "Final arrival".** With the destination next, or at the destination, it stays "Arrive".
- **Only the label changed.** The time, its source, the deadline chip and the ETA line are the same. No arrival time is made up for the stop.
- The label has the body size of the Plans summary, in ink-2. Without room it goes above the time.

**The phone map is an inset card,** below 768 px. It has 8 px on the left, right and top, a hairline border, and corners of 16 px on top and 12 px at the bottom.

- **12 px at the bottom was kept.** Google's logo and every attribution item are whole at 360 and 390 px, so no smaller radius was needed.
- **The slot around the map keeps its full width, height and sticky rule,** with the canvas colour. Content that scrolls under it never shows beside the map or at its corners.
- The panels for a failed map and a missing key have the same corners.
- **A cost:** the map is 18 px narrower. Where time pills already overlapped at 360 px, they overlap by 5 to 9 px more.

**Motion that was added.** It is all CSS and is off with reduced motion.

- **One pulse,** 500 ms, on the check of "Trip saved" and of a completed trip. "Trip saved" had no check before. The class goes away when the pulse ends, so it does not play again after History.
- **Stop cards, the requirement lines and "How we chose this" grow when they open,** in 220 ms. They close at once. These are transitions, so nothing plays when a screen is hidden and shown again.
- **"How we chose this" opens at once in a browser that cannot animate to an automatic height.** Its details element is unchanged.
- **A closed wrapper is out of the layout flow.** A negative margin was tried first, and left each closed stop card 8 px taller.
- **The clipping ends with the growing.** A photo or a credit that arrives late is shown whole.
- **Other stops and results dim to 50%** while one is focused. They come back under the pointer and the keyboard focus, and still take the click. The start, the destination, the time pills and the routes never dim.

**Left out.**

- **The origin card does not animate.** It would need a new wrapper in the Start layout, which has 16 px to spare at 360 x 800.
- **The icon crossfade and the wipe reveals.** An entrance in CSS would play again after History or Review, because those screens are hidden and shown again.
- **Custom rubber banding.** The browser's own overscroll does it.
- **Menu cuts.** None is left that would not remove a capability.
- Pressed and busy buttons are from batch 1 and were not built again.

**Cuts for time:** none.

### 2026-12-22, final touches: accuracy text, the order on Start, and the Start pill

I approved it as the last UI change before the final freeze. Web only.

- **The accuracy is no longer shown as a number.** Up to 100 m the start is "your location", above it "your approximate location". This replaces the "±{n} m" of UX-02. The server still gets `accuracyM` exactly as before.
- **"Describe your trip" is the main field:** a 2 px accent border and a larger, medium label. The second pixel is an inset shadow, so nothing changes size.
- **Every text input has a border in the placeholder grey,** 4.9:1 on the surface. The token is `--wf-field-border`. Selects and buttons keep the light line.
- **"Use my location" has the accent outline, accent text and the locate icon** only while there is no start. "Plan trip" stays the only filled accent button.
- **The Start pill has a 2 px border and a 14 px dot in the origin blue.** The gap and the left padding gave the room, so the pill measures the same and the overlap check is as before.
- **A new start rings three times,** 1.5 s each, with a CSS outline that takes no room and no clicks. The pill is now one marker from the choice of the start to its plans, keyed by its position. Before, each plan made its own, which would have played the ring again.
- **A ring that is interrupted does not start over.** Google hides a marker that is dragged off the map, and showing it again restarts its animation. The second start ends the ring.

### 2026-12-22, status bar and panel width

- **The development status bar** shows "Development", the API's health and the Fault menu. It is 28 px high, with small quiet text. It is still left out of production.
- **The bar no longer asks for `/me`.** Nothing depended on it: `ensureSession` in `api.ts` makes that request before the first call that needs a session, in production too.
- **The Fault menu is 24 px high,** below the 44 px of touch targets, because the bar is for developers only.
- **From 1024 px the panel is `clamp(400px, 30vw, 460px)`.** This replaces the fixed 400 px of UI increment 1. Tablets and phones are unchanged.

### 2026-12-22, confirm and start in one step

- **Review of an AI plan has two ways to confirm.** "Confirm and start" saves the plan and opens the trip. "Save for later" saves it and shows "Trip saved", as "Confirm trip" did. Both send the same request with the same Idempotency-Key. The route made by hand keeps "Confirm trip".
- **The first press counts.** A second press that is ignored does not change the choice, and Retry repeats the choice.
- **Going to History while the trip is being saved only saves it,** also when the user comes back before the answer. A trip never opens over something the user went to.
- **A trip takes the focus once, when it opens,** from Review, "Trip saved" or History. Before, the focus was lost with the button. It does not take the focus from an open dialog or menu, and nothing during the trip moves it again.
- **On a phone the page leaves room for the measured action bar,** its whole border box with the safe area. Notes and the second row make its height vary, so a fixed value could not follow it.
- **No scroll reset was needed.** The short loading screen of the trip already brings the page and the panel to the top.

### 2026-12-22, places that cannot be open come last

At most three places of each kind are compared. Before, these were the first three of the provider, also when all of them were closed, and open ones were never looked at.

- **Order.** Places whose reported hours rule out the whole visit at every plausible arrival go behind the others, each group in provider order. They are not rejected: the check with the real arrival time decides, as before. Letters and ranks stay those of the provider.
- **Window.** From the departure until twice the direct drive, every visit and 60 minutes later. A required deadline ends it sooner, but never before the direct drive with every visit. The 60 minutes are a choice, not a proven limit.
- **In doubt a place keeps its rank.** Unknown hours, hours that are cut off, and one possible arrival at which it is open are enough. With two stops of one kind the shortest visit counts.
- **The one try for a nearer place** takes one that cannot be open only when no other is nearer. Otherwise the closed places that were moved back would use it up.
- **No more provider calls.** The search already returned the hours of all 20 places, so none were cut before their hours were known.
- **Wording.** For a place that was moved back, "because three others came first" continues with ", with places not open for the visit put last". The reason code is the same.

### 2026-12-22, trip map: road driven, camera and glide

Web only. No server, API or library change.

- **The road driven is grey, the way ahead green.** Where both use one road, green is on top, so nothing still ahead is hidden. The road into a gas station turns grey once the user has driven back out.
- **Progress looks only ahead of the split:** 150 m, or twice the straight distance since the last position on the route when that is more. The second part catches up after a tunnel or a reload. Of two stretches about equally near, the first counts.
- **The split never passes the next stop before the server says "arrived".** Beyond it the dot shows the real position and the split waits.
- **More than 50 m from the route, or less accurate than 50 m, the split stays.** These are the server's own limits.
- **The grey stays with a new route only when that route starts within 25 m of where the road driven ended,** as after "Continue" at a stop. After a wrong turn all of it goes at the moment the new route appears, because grey cut off from the route only confuses. The new route turns grey as it is driven.
- **The road driven is kept in browser memory for each trip.** It survives a visit to History, and goes when the trip is over. After a reload only the current route can be grey.
- **The camera follows at zoom 17 and keeps the user's zoom.** Dragging, the arrow keys and Google's pan buttons stop it. Google names its buttons in the browser's language, so a pan button is recognised by what it does: the centre moves and the zoom does not.
- **The glide writes to Google's objects,** never through React. It lasts as long as the time between two positions, 3 s at most, so the dot is up to 3 s late. News on the card (an arrival, a reroute, off route) ends it within 300 ms.
- **The arrow is hidden while the direction is unknown.** On the road the road gives it, beside it a movement of at least 15 m.
- **Spacing.** Blocks with a margin of their own won over the 24 px between blocks. They are named next to that rule now. Gaps of 2 px became 4 px.
- **The trip section is called "Trip",** so a screen reader says where the focus landed.
- **GPS simulator:** a wrong turn is now a straight side road, one 42 m step for each sample, and a new route ends it and is joined within its first 100 m. This replaces the "150 m from the route" of M3a.

### 2026-12-23, CP4 fixes: typed positions, cut names, repeated stops and clock changes

Closes F01, F02, F12 and F14 of the final review. Server only. The prompt, the tool schemas, the API shapes and the call limits are unchanged.

**Typed coordinates (F01).**

- **A number with 4 or more decimals is removed, also alone.** A trip request never needs one. So it does not matter what stands between two of them.
- **A pair with 3 decimals or a sign is removed** also with `/`, `|`, `:`, `&`, "and", a line break, brackets, a dash with spaces, or labels such as "lat" and "x".
- **"4.30, 5.30", "$12.50", "3.5 km" and house numbers stay.**
- **Labels are checked twice:** where they are made, and where the proposal is built. A label with forbidden content becomes the generic one.
- **Limits.** Not recognised: a decimal comma ("47,12345"), a number in words, one number alone with 3 decimals or fewer, and a pair with 3 decimals and another word in between.

**Named destination (F02).** Corrects "Named destination" in DEST-1.

- **A kind of stop beside a name counts.** The place must have those words in its name or address, or belong to that category by `matchesCategory`. So "Puffin Plaza Pharmacy" is not Puffin Plaza Mall, and "Shell gas station" is a gas station named Shell.
- **A destination that is only a kind works as before.**
- **A name that the model cut short is completed.** A word directly before or after the recorded phrase belongs to the name when it has a capital letter and only spaces are in between. This goes on until a word that does not fit. Stopwords, times and days never belong to it.
- **Ordinary words with a capital letter**, such as "Visit" and "Thanks", are in a short list and do not count. A word that is not in the list gives a question, not a wrong place.
- **When the phrase was typed more than once,** the shortest name counts.
- **The question quotes the completed name.** The search still uses what the model recorded, so the number of calls is the same.
- **A pick is final.** When no place has the name, the place the user picked by hand is taken if maps returned it.
- **Limits.** A name in lower case is not completed: "ghost plaza mall" recorded as "plaza mall" can still become Puffin Plaza Mall. A hyphen or a dot ends a name. A house number before the phrase is not added.

**Repeated stops (F12).** Extends "Not in your request".

- **Each recorded stop needs its own mention, name or quantity.** Quantities are numbers, "both", "a couple", "a few", "another", "a second", "twice" and plurals. A plural without a number is two.
- **Two mentions are two stops only when something separates them,** such as "and", "then" or a comma. "Fill up with gas" is one.
- **Stops with a name come first.** The rest is extra and gets the mark, on every variant and in the digest.
- **The note says "another".** "You did not mention another gas station." The old sentence would be false here, because the user did mention one.
- **Limits.** Words are counted, not understood. "Get gas. The gas station must be open" counts as two.

**Clock changes (F14).** The offset of the time zone is compared at the first arrival and at the end of the last visit.

- **`openDuring`** answers `unknown` when it changes during the visit. The stop stays allowed and the plan says that its hours are not verified.
- **`neverOpenDuring`** answers false, so a place keeps its rank.
- **A place that is always open is unknown too** for such a visit. This is at most a few minutes twice a year.

### 2026-12-23, CP4 fixes 2: late positions, deletion, overdue trips, reroutes and logs

Closes F03, F04, F05, F06, F08, F13 and F16 of the final review, and two gaps in the F02 fix. The API shapes, the prompt and the tools are unchanged.

**Named destination, follow-up (F02).**

- **A text without any lower-case letter is never used to complete a name.** Its capital letters say nothing. "TAKE ME TO THE AVALON MALL FAST" plans to Avalon Mall.
- **A word for a kind of stop that is also recorded as a stop is not added.** In "Avalon Mall Coffee on the way" the coffee is the stop. When no coffee stop is recorded, the word still belongs to the name.
- **Limit.** A name that the model cut short in such a text stays cut short, as in lower case.

**Late positions (F03).**

- **`recordedAt` is the time at which the device measured the position.** Before, the web app sent the time of sending.
- **A sample measured before the last accepted one is ignored,** like a repeated number. The answer is 200 with the present state. An equal time counts.
- **The times of the device are compared with each other only.** Many device clocks are wrong, so the server's clock is never used for this.
- **Three older samples in a row whose own times rise are taken for a changed clock.** The third is accepted. That is about 9 seconds without an update.
- **The time is in memory next to the position,** never in PostgreSQL. After a restart the first sample is accepted.
- **A number more than 10,000 above the last one gives 400 `validation_error`.** It would use up the numbers of the trip.
- **Limits.** Three late positions in a row, with nothing newer in between, are taken for a changed clock. The first sample of a trip has no number before it, so its number is not limited.

**Deletion (F04).**

- **"Delete all my data" closes the session in every store in memory,** right after the database has deleted the user. A request that was still waiting for Google or the model stores nothing afterwards. When the database fails, nothing is closed.
- **A closed session ID is kept for 10 minutes,** at most 10,000 of them. No request takes that long.

**Positions in memory (F05).**

- **The start of a route is cleared once the user has joined it.** It was only needed for the way there.
- **When a trip ends or is deleted, and with "Delete all history", the session loses its cached plans and every route preview that begins at a GPS position.** Places stay, and routes that begin at a place.
- **A cost:** plans still on screen can then not be ranked again, and a route made by hand from GPS has to be computed again. The app says so, as after an expiry.
- **When a trip ends by itself,** this happens only if its position was still in memory. Otherwise it was silent for 30 minutes, and everything planned before it has expired.

**Overdue trips (F06).**

- **The check for one user waits for the row.** The purge job still passes over locked rows.
- **A sample checks the 2 hours again once it has the row.** If they are over, the trip is ended and the answer is 409 `trip_not_active`.

**Reroute after an arrival (F08).** It changes nothing, whether Google answered or failed: no route, revision, ETA or notice. A lost route still comes back at a stop, because "Continue" and the map need it.

**Unexpected errors in the log (F13).** Type, code and stack frames only. The message, the cause and what a library attached can quote the user. A type or code that looks like free text is left out too. The purge job and the planning turn log the same three things now. Wrong configuration still names the variable.

**Follow-up request (F16).** Its timer is cleared when the trip panel closes.

### 2026-12-23, CP4 closure: numbers, names, quantities, and what an ended trip clears

Closes R01 to R05 of the closure check, and the rest of F05 and F16. The API shapes, the prompt and the tools are unchanged.

**Typed coordinates (R01, R04).**

- **Each number is judged with the one after it.** Before, one match used up its numbers, so "21: 49.57" hid "49.57, -55.732". This holds for pairs with N, S, E and W and with degrees too.
- **A price, a measure or a count is never half of a pair.** A price has a currency sign. A measure has a unit after it. A count is a whole number below 20 with a plural, as in "2 coffee stops".
- **A whole number beside a pair of two decimals stays.** "Stop 1: 49.574 / -55.732, 5 pm" keeps "Stop 1" and "5 pm".
- **A cost.** A pair with fewer than 4 decimals stays when a unit follows it directly, as in "47.123 / 52.123 m". SECURITY_PRIVACY lists the known gaps.

**Named destination (R02).**

- **A kind of place directly beside a kind of stop is a name,** such as "Airport Pharmacy". The place needs all the words, or the kind of place in its name and the category. "The airport", "the pharmacy" and "the pharmacy near the airport" work as before.
- **A word for a recorded stop is left out of the name only when it is the only mention of that stop.**
- **When the recorded phrase is the whole name of a place, capitalised words before it do not count for that place.** So "Locate Avalon Mall" finds Avalon Mall, without a list of verbs. Words after it still count.
- **After a name, "ETA", "Fastest", "Shortest", "Quickest" and "Right" are not part of it.** "Route", "Directions" and "Now" were known already.
- **Limit.** "Ghost Avalon Mall" recorded as "Avalon Mall" finds a place called exactly "Avalon Mall".

**Repeated stops (R03).**

- **Each quantity belongs to the nearest word for a stop in its clause, of any kind, and is used once.** "Two stops to get gas", "gas two times" and "gas at 2 stations" are read now.
- **"Twice" in a clause of its own** is about the last stop before it, unless that stop has a quantity already.
- **Limit.** "Two stops for gas and coffee" gives both stops to gas. A second coffee stop is marked then.

**Start of a route (F05).** An arrival clears it, by GPS or by hand. "Continue" computes a new route. A lost route that comes back at a stop does not keep it either.

**Repeated end of a trip (R05).** The cached plans are cleared only by the request that ended the trip. A stored answer, or a second "cancel" for a cancelled trip, clears nothing.

**Follow-up request (F16).** A new timer replaces the old one, so at most one waits.

### 2026-12-23, GPS simulator: a wrong turn on real roads (D10)

Development only. The server source, the off-route rules and the trip map are unchanged. This replaces the straight side road of 2026-12-22, which stays as the fallback.

- **The development server finds the road.** `POST /dev/wrong-turn` aims 250 to 400 m to the left and to the right of the route ahead and asks Google for a driving route to each. That is 2 route calls for each press, sent at the same time. It uses the real provider, so it also works while `routes_down` is on.
- **A road fits** when it follows the route forward for 42 to 320 m, is more than 50 m away within 200 m of leaving, and stays so for 126 m, which is three samples at 1x. When both fit, the first junction wins. The road is cut 700 m after the junction.
- **At least 42 m on the route first,** because the car may drive one step while the answer is on its way.
- **A wrong turn is driven at 1x at every speed setting,** from the press on. This is as before. At 10x one step is 420 m, which would pass the junction or the whole road.
- **The browser checks the road again** against the whole route, also the part behind the car, and against the next stop. When it does not fit there, the straight wrong turn is used.
- **A late answer is dropped** after a new route, "Continue", an arrival, a pause or the end of the trip. There is then no wrong turn at all.
- **Limit.** The server knows only the route ahead. When the wrong road runs along a part of the route that is already behind the car, that part counts as on the route, and the reroute comes later. The car is on real roads all the time, so this is better than the straight line.
- **Limit.** On a road without side streets, such as a highway, no road fits and the car leaves in a straight line.

### 2026-12-23, a reroute goes on in the direction of travel

After a wrong turn the new route turned the car around on the spot, because Google got only the position. A reroute now sends the direction too. The API, the schema, the prompt and planning are unchanged.

- **The server works it out** from the last two accepted samples. Both must be accurate to 50 m or better, and at least 10 m apart. Otherwise the last direction stays. The web app sends nothing new.
- **It is one number in memory,** next to the position, and goes with it. An arrival, "Continue" or a changed device clock clears it.
- **Only a reroute sends it,** as `origin.location.heading`, a whole number from 0 to 359. The start, "Continue", a lost route, planning, previews and the matrix send what they sent before.
- **No route with a direction: one more try without it.** Both tries are one reroute for the limits of 10 and 30 s. A provider error is not tried again. There is no second try when the trip has ended meanwhile.
- **A route that turns around is shown as it is.** In a dead end it is right.
- **Cost.** Google bills a direction at a higher rate than a basic route. By its documentation the live traffic that every route here asks for is already billed as Pro. The second try is one more billed call.
- **The simulated car keeps its direction after a reroute.** It joins the new route at the nearest point that is not behind it. It looks about as far along the route as it drove since the question, so it does not skip a place where the route turns around. When all of that is behind the car, the route itself leads back, and the car follows it.
- **Limit.** Below about 12 km/h two samples are less than 10 m apart. The direction from before stays then, also through a slow turn.

### 2026-12-23, GPS simulator: no straight wrong turn (D10)

Development only. The server source is unchanged. This replaces the straight side road, the single try and the way back of "a wrong turn on real roads" above.

- **The simulated car is always on the route or on a road that Google returned.** The straight side road is gone, also as a fallback. Where no road fits, there is no wrong turn.
- **The question has a direction.** `POST /dev/wrong-turn` now takes the direction of the route at the car and the distance to the next stop. Without the direction Google often started behind the car. That was the most common refusal.
- **Four aims for each try:** left and right, 150 m and 400 m ahead, and only before the next stop. A road may leave the route up to 600 m ahead (before: 320 m).
- **Every road that fits goes to the browser,** the best one first. A drive of at least 546 m off the route comes before a shorter one, because it outlasts the 30 s between two reroutes. Then the first junction wins. The browser takes the first road that passes its own checks.
- **The development server judges by the route ahead only.** The browser counts the whole route for "more than 50 m away", because the server does so for off route.
- **Up to 5 tries, at least 6 s apart,** while the car drives on along the route at 1x. The search ends near the next stop. A second press cancels it.
- **The car stays off the route for at least 15 samples (45 s) unless a new route comes.** That is 30 s, three samples and two to spare. If the road ends or comes back to the route before that, the car waits there. Then it turns around and drives back along the same road.
- **Limit.** On a highway without an exit nearby there is no wrong turn, and the button says so.

### 2026-12-23, faster planning: early Google work and a prompt cache

The prompt planner.v3.2, the tools, the model settings, the limits and the solver's rules are unchanged.

**Early work.** After a reply without a decision, the server knows what the solver would plan once `record_intent` is accepted and one destination is settled. It then starts the solver's own `prepare` step (direct route, stop searches, matrix) while the next model call runs.

- **The solver takes the calls over through `TurnState.run`,** finished or still running. The same key never has two calls at a time. A call that failed is the solver's own first attempt, with its error code. A retry is a new call.
- **Until then nothing counts.** Early work changes no attempt, no failure and no evidence for `cannot_plan`. The model is told nothing. It creates no proposal and computes no route with stops.
- **Once for each request.** A request is the place ID of the destination and the recorded intent. After a failed solve the server does not start early again: a retry waits for the model, as before.
- **None at all** when the solver would refuse a named stop before any call, or when no further reply can call the solver.
- **Another destination cancels it,** and its results are dropped. The end of the turn cancels it too.
- **The stops are judged at the instant of the early work, once.** Otherwise a place that closes in those seconds could change the matrix, which would then be a second call. The arrival times are still judged at the moment of the answer.
- **Cost.** A turn that ends in a question or in "cannot plan" after its destination was settled may now have made these calls for nothing. They are in `trace.mapsCalls`.

**Prompt cache.** The system prompt carries `cache_control: ephemeral`, which covers the tools before it as well. The text is the same. 4,647 of about 5,100 input tokens of each call are cached, for 5 minutes after the last use. The warm-up at boot sends the same tools and text, so it fills the cache.

- **Prices of claude-sonnet-5-5** for a million tokens: input $2, 5-minute cache write $2.50, cache read $0.10, output $10. Source: https://platform.claude.com/docs/en/about-claude/pricing, read on 2026-12-23.
- **Two optional settings,** `MODEL_PRICE_CACHE_WRITE_USD_PER_MTOK` and `MODEL_PRICE_CACHE_READ_USD_PER_MTOK`. Unset, they are 1.25 and 0.05 times the input price. The second factor is not the same for every model, so set it when the model changes.
- `inputTokens` stays the full number. The log line of a turn and of the warm-up has `cacheWriteTokens` and `cacheReadTokens`. The API response does not.

**Measured** with `scripts/measure-planning.ts`: real model, real Google, 5 runs for each request, without HTTP and the database. "After" was measured twice. Times in ms, as median / slowest.

| Request | | Total | Model call 1 | Model call 2 | Google waiting | Of that, not beside a model call | Median cost |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Avalon Mall, stop for gas and coffee | Before | 6933 / 7505 | 3715 | 1657 | 1484 / 2202 | 1484 | $0.0260 |
| | After | 5623 / 5753 | 3495 | 1428 | 1406 / 1508 | 589 | $0.0082 |
| | After, again | 5388 / 5471 | 3306 | 1420 | 1270 / 1766 | 482 | $0.0082 |
| Avalon Mall and gas | Before | 6316 / 6335 | 3637 | 1419 | 1094 / 1286 | 1094 | $0.0255 |
| | After | 5328 / 5567 | 3452 | 1356 | 1010 / 1019 | 455 | $0.0082 |
| | After, again | 4988 / 5295 | 3231 | 1235 | 1029 / 1187 | 482 | $0.0077 |
| Avalon Mall by noon tomorrow | Before | 5439 / 5530 | 3387 | 1503 | 434 / 471 | 434 | $0.0252 |
| | After | 5327 / 5472 | 3370 | 1443 | 506 / 635 | 425 | $0.0077 |
| | After, again | 4978 / 5035 | 3163 | 1356 | 499 / 524 | 413 | $0.0077 |

- Every one of the 45 turns gave a plan with 2 model calls and no failed tool. The number of Google requests, matrix elements and routes for each request is the same before and after.
- **Early work helps trips with stops,** by 0.6 to 1.0 s. It does not help a trip without stops: only the short direct route can move.
- **The cache cuts the cost by about two thirds.** Its effect on the time is small: model calls were faster by 0 to 0.4 s at the median, which is within what they vary by from one round to the next.
- **All "after" turns had a warm cache.** After more than 5 minutes without a turn, the first call writes it. By the prices above such a turn costs about $0.019 (worked out, not measured).
- **The first model call is now most of the wait,** 3.2 to 3.5 s. Neither change touches it much.

**Other waits, measured only.** Headless Chrome, the development server, real Google, 3 runs, in ms: "Confirm and start" until the trip is on the map 374 to 697; opening the address form 9 to 20, its search 234 to 484, and from the pick until the route is on the map 112 to 263; "Continue" until the next leg 215 to 276. None is near 2 s.

**Expectations changed, after approval.** Some turns settle a destination and then end without the solver. They now also make the early Google calls, so the exact lists of calls had to include them. The answers, the errors and the number of model calls that these evals expect are the same as before.

- **`eval/cases.ts`,** the `maps` line of GR-1 (step 1), TO-1, CMP-5 (step 2) and CMP-8: the direct route, the stop search and the matrix were added. No route with stops is in these lists, because early work computes none.
- **`test/defences.test.ts`,** the pattern of three tests that switch a defence off. "Eight tool calls at most" and "text has a maximum length" now also expect the direct route before the search. "Three attempts at most" expects four searches among the early calls.
- **Each pattern still proves its own defence.** Checked in a copy: with the defence switched off the three tests pass, and with it left on they fail. With the defences on, the first and the third attack reach no Google call at all, and the second makes three searches, not four.

### 2026-12-23, nothing of a request vanishes: far places, single matches and left-out parts

The prompt (planner.v3.2), the tools with their descriptions and schemas, the model settings and the rules of the solver are unchanged. The model has no part in any of this.

**Far places.** Google can answer "the mall" with The Mall in Sofia. `preferLongestName` then made it the only choice, and there is no road to it.

- **Rule.** Right after the destination search: when a place that fits the name is within 300 km of the start in a straight line, places more than 1,000 km away are dropped. They are not eligible, not offered and not sent to the model.
- **Never dropped:** the place the user picked, by hand or from an offer, and a place whose location is out of range, because its distance means nothing.
- **One place left.** The app asks about it and does not plan when a dropped place has exactly the typed name, or more of the user's words than the one that is left. Words are counted in the whole request and in the destination alone, so "from Water Street to the mall" does not speak for Water Street Parking. When the place that is left fits equally well, such as Memorial University for "the university", or has exactly the typed name, it is planned.
- **No place within 300 km:** nothing is dropped, so a trip to another province works as before.

**A single place without the typed name.** `I could not find "Avlaon Mall". Did you mean this place?` with the place and its address as the one option, within 300 km. Farther away the message stays `cannot_plan`. The response may have 1 option now. `ask_user` still needs 2 to 5, so the model cannot ask such a question.

**Left out of the plan** (`ai/leftOut.ts`). The user's words are compared with the record.

- **A kind of stop without a recorded stop:** "You mentioned a pharmacy, but this plan has no pharmacy stop." It is handled like the "not in your request" notes: a warning on every plan and option, again at the confirm button, and in the notes of "no feasible plan". With 3 recorded stops, "Trips can have up to 3 stops." follows once.
- **A wish that nothing can check:** one plain note, "Not checked: quiet." The list is short and fixed: quiet, avoiding tolls, avoiding highways, patio, wifi, drive-through.
- **No note** for a word in the name of the destination, of a named stop or of the start, for accessible or wheelchair parking, or after "no", "not", "don't", "without" and a few words like them ("never", "skip", "already"). A comma ends what such a word covers, but not in a list: "no gas, coffee or food".
- **"No tolls" and "without the highway" are the wish itself,** so they do give "Not checked: avoiding tolls".
- **Also no note** where the word is not a request for a stop: a question about a place ("Is parking verified?"), parking that belongs to a place ("a cafe with parking"), a time of day ("before dinner"), what the destination is for ("to the mall for lunch"), the kind of the destination itself, one stop said twice ("breakfast at a cafe"), and fixed phrases such as "food court" and "save fuel".
- **"Will you", "would you", "can you" and "could you" begin a request,** at the start of a sentence, after a comma or after "and". "Which pharmacy would you take?" stays a question.

**Limits.** Words are compared, not meaning.

- "Don't forget the pharmacy" gives no note, because it comes after "don't".
- A kind that was recorded once and asked for twice gives no note.
- A word outside the lists still vanishes: "a sunny terrace", "with a playground".
- Places between 300 and 1,000 km away are neither near nor far. They stay as they were.

**Assertions changed, as approved.** 29 tests in `destinationName.test.ts` about a single place without the typed name expected `cannot_plan`. They expect the question with that one place now. No other assertion changed. `defences.test.ts` got the new field in a stand-in, without a change to what it expects.

### 2026-12-23, second review: saved destination, fixed deadline, old start, deleted plans, budget

The prompt (planner.v3.2), the tools, the model settings and navigation are unchanged.

**The saved route goes to the destination on the screen.** A turn remembers each real route, so that a retry repeats only what failed. The key had the stops and not the destination. When a second search in the same turn found another place, the route to the first one was used and saved.

- **Keys.** Each key now has the place ID of the destination: for the plans, for the three kinds of options, and for the failures that are kept.
- **Route checks count for each destination.** The limit of 5 was for the whole turn. With separate keys the second destination could have had none left, and the answer would have been "no feasible plan" although nothing was checked. A turn ends at the second outage of the maps, so the number of routes stays limited.
- **Second line of defence.** Before anything is stored, the place IDs of each route are compared with those of the plan shown, in order. If they differ, nothing is stored, the user gets the normal fallback, and the log has one line without names or IDs. For a new ranking the request fails, and the plans on the screen stay.

**"In 20 minutes" counts from the first request.** The offer keeps the time of the request that led to the question. The turn that answers it reads every time in the text from then, and `current_local_time` is that time too.

- **Departure, arrival and the status of the deadline use the time now,** so a deadline can have passed by then, and the plan says so.
- **"Tomorrow" stays the same day** when midnight comes between the question and the choice.
- **A second question would keep the first time.** Today there is none: after a choice the server refuses another question.
- **A new request counts from its own time.** This includes "Plan again" and "Try AI again" when no question was asked before.

**A start from the device is given up when a trip is over.** The device has moved since. The answer and the route planned from it go too, and the page asks for the location as on a first visit. A start that the user typed stays, and so do the words of the request and a destination picked by hand.

| What happens | A start from the device |
| --- | --- |
| A trip under way ends, is cancelled or is deleted | Goes, with everything planned from it |
| The trip saved from the plan on the screen is deleted before it was started | Goes, with that plan |
| One other trip is deleted, and nothing planned is on the screen | Goes |
| One other trip is deleted while a plan, a question or a route is on the screen | Stays, and so does the plan |
| "Delete all history" | Goes |

The fourth row is a choice between two rules: "a deleted trip clears the start" and "deleting one other trip changes nothing in an open plan". The plan can still be confirmed, so it stays. It cannot be ranked again, because the server has forgotten its figures. That was so before.

**"Delete all history" clears the page too.** The server deletes every plan, so none on the screen could be confirmed. The answer and the route made by hand go, with the places picked for that route, because without them no route could be calculated again. The words of the request stay. When the deletion fails, nothing changes.

**Budget.** The note is "Budget is not supported yet, so it was not applied." The old one said that gas stations report no prices, which the app does not know.

**Assertions changed, as approved.** Two about the text of the budget note, in `solve.test.ts` and web `solve.test.tsx`. No existing test expected a start from the device to stay after a trip, so none changed for that. `offers.create` has a new argument, which the tests that call it now pass.

### 2026-12-23, live arrival, errors of actions, late reroutes, and a fault that recovers

The prompt (planner.v3.2), the tools, the model settings, the solver, the off-route rules, the 30 seconds between reroutes and the number of Google calls are unchanged.

**The arrival and the deadline are worked out for every view.** Before, both stood still from one route to the next, so a parked car stayed "on time" after its deadline.

- **What it is: Google's driving time, scaled by the distance left.** The legs after the next stop count in full. The way to the next stop counts by the part of its distance that is still ahead. It is not a new estimate by Google, and traffic is only as new as the last route: the one from the start, the last "Continue" or the last reroute.
- **Limit of scaling.** Google's time for a leg is spread evenly over its distance. When the slow part of a leg comes first, the arrival is too early in the middle of it and corrects itself later. When it comes last, it is the other way round.
- **Distance along the route, never backwards.** The search starts where the car was last and looks at the stretch ahead only, so a route that crosses itself does not count an earlier part again. This is the code that draws the road already driven on the map. It moved to `packages/shared`, so the map and the arrival cannot disagree.
- **Only metres are kept,** in memory, with the route, and they go with it.
- **Off the route or with poor accuracy** nothing more counts as driven, so the arrival moves with the clock. A parked car gets a minute later every minute.
- **At a stop** the arrival is the one from the moment of arriving. The minutes of the visit run down, so that the parts still add up. When the planned visit is over, the arrival moves with the clock.
- **At the destination** the arrival and the status of the deadline are those of the moment of arriving. Somebody who was on time does not become late while the page is open.
- **`worseAfterReroute` compares two routes at the same moment.** Otherwise time lost before the reroute would be blamed on the new route. The warning is hidden once the trip is on time again.
- **After a restart at a stop** the moment of arriving is not known. The visit then counts from the new route.
- **Limit.** After a long gap without positions on a road that turns back on itself, the metres can lag until the next stop. The map has the same limit.

**The page asks once a minute when the device reports nothing.** 60 seconds after the last new position it calls GET, and then every minute until there is a position again or the trip is over. A failed call of this kind says nothing.

**A trip that is over is final for the page.** When it is completed, cancelled or no longer exists, the page stops every timer, drops the position that waits to be sent, sends nothing more and stops watching the location. The simulator stops too. An answer that comes late does not bring the trip back.

**A screen reader hears a change of the deadline status, not every minute.** The text has the status and the deadline without the minutes to spare. An arrival at the same moment is said first, in one sentence with it.

**Errors of the user's own actions are kept apart from errors of positions.** A failed "Mark as arrived", "Continue", "Finish trip", "End trip" or "Cancel trip" stays on the screen while positions go on.

- **It goes** when the action works, when another action starts, when its goal is reached another way (GPS sees the arrival after all), and when the trip is over or another one is shown.
- **Retry repeats that action.** Before, it only loaded the view again, which removed the error and did nothing else.
- An error of a position still goes with the next position that works.

**A reroute that comes too late is dropped.** When the last accurate position is on the current route, the new route is not installed, the off-route count starts again, and nothing is said. This also holds when Google failed: the message would be about a problem that is over. The attempt still counts for the limits of 10 and 30 seconds, because Google was asked.

**`maps_fail_once`, development only.** The first Google call of the next planning turn fails, and then the fault turns itself off. It stays on when a turn asks Google nothing. Of two turns at once only one fails. After the turn the bar says what happened, from the trace. "Recovered" means that the same tool worked after the failure and the turn had an answer.

**Searches for short texts in random IDs.** A test in CI failed because the random part of a reference contained `sg_`. These searches now ask for the start of a word: `(?<![\w-])sg_`. Each has a control with a leaked reference that it finds, and one with a random part that contains the text and is not found.

### 2026-12-23, one more stop for a trip under way

- **The model gives the kind of stop and its place in the order, and nothing else.** One tool, `record_change`, and its own prompt, `trip-change.v1`. The server compares both with the user's words and allows one correction. A sentence with more than one added stop is refused as a whole, so nothing of it is left out in silence.
- **Buttons do the same without the model,** for the next and the last stop. They are also the fallback.
- **At most 3 places get a real route,** the ones with the shortest way round as the crow flies. The visit takes the same time everywhere, so the shortest drive arrives first. When that one misses the deadline, the others do too, and it is offered as the least late one. When a route failed, the app gives the error of Google instead.
- **The proposal is tied to the revision of the trip and to the next stop.** An arrival, "Continue", another added stop or the end of the trip make it invalid: 409 `trip_changed`. A reroute does not, because it changes only the way.
- **Confirming computes the route again** from the position at that moment. The arrival can differ from the card, and the user is not asked a second time. The arrival and the deadline on the trip screen come from the new route.
- **Only during the trip, not while at a stop, and with at most 3 stops ahead.** Stops that are done do not count.
- **Not checked, and the card says so:** requirements of the first plan, because they are not stored with the trip, and the opening hours of the other stops and the destination. A time in the sentence is not used.
- **Limits:** 10 seconds up to the proposal, the numbers of planning in buckets of their own, and the hourly one for sentences only.

### 2026-12-26, a way round a closed road

Google cannot avoid an area, and it does not know about a closure that this app was told of. So the app asks for the same trip through a point beside the closed part, and code checks what comes back (`services/closureDetour.ts`, `services/closureGeometry.ts`).

- **A closure counts in both directions:** when a stretch is closed, no route of this app may use it either way, although a real closure sometimes leaves one side open.
- **The search:** one route through a point about 300 m to the left of the middle of the closed part, and one to the right. A route that drives into a dead end to reach its point is asked for once more, with the point where the dead end begins. At most 4 requests. The quickest route that passes the checks is taken.
- **A needless loop** is treated in the same way since the demo with real Google: see "A way round that goes round a block" below.
- **Every leg is checked,** not only the one with the closure: a way round to a stop is no use when the way on from there goes back through the closed part. Each leg that is closed gets a point.
- **Turning back:** a route is refused when its line goes back over itself, or when Google names a U-turn in one of its steps. Neither finds all of them alone. In the measurement Google named one that the check of the line missed.
- **An outage is not "no way round".** When one of the requests failed and no other route is good, the answer is the outage.
- **"Too late to turn off"** is said only when every route that was checked goes through the closed part before it leaves the current route.

**The three limits were chosen from measurements** on 25 answers of the real Routes API, for three trips in and around St. John's (town, suburb, highway):

| Limit | Meaning | What the measurement showed |
| --- | --- | --- |
| 25 m | A route that comes closer to the closed part goes through it | At all 468 positions of a closure of 200 m, the simplified line that the app uses and the detailed one gave the same verdict. The two lines are 1.7 m apart at most |
| 30 m | At each end of the closed part, the 25 m do not count | Closures that begin or end exactly where a route turns off: 28 cases. With 25 m everywhere, all 28 good ways round were refused. With this rule 23 are accepted |
| 10 m | In those 30 m a route may not go along the closed road for longer | 1763 positions where a route really drives along the closed part: none was accepted |

**What they get wrong**

- 5 of the 28 are still refused: roads that part slowly, on or near the highway.
- A way round that crosses the closed part on a bridge, or runs beside it closer than 25 m, is refused although it is good.
- A route may go along the first or last 10 m of the closed part and still count as clear.
- They were measured on three trips of up to 15 km in one city. Longer lines may be simplified more.

**How often the search works.** Of 8 points beside 4 closures, 2 gave a clear route, one each at 2 of the 4 closures. Where it failed, the route drove through the closed part first and came to the point from behind. On the highway no way round was found.

**Left out, because measuring showed that they do not help**

- Google's own alternative routes. From the start of a trip one of them was clear for 341 of 468 closures. For a car 600 m before the closure that is 13, because the turn-off is behind it.
- Two points on one side, beside the start and the end of the closed part. They were clear in 1 of 4 tries, and there one point that was moved out of its dead end gave a better way (1.1 minutes more, not 2.4).

Moving a point out of a dead end was measured once. It took the way round from 3.1 extra minutes to 1.1.

### 2026-12-26, showing a closed road and taking a way round

- **The server compares, for every view, and no model takes part.** The closed part and the route left are both in memory, so this costs no request.
- **Nothing is certain while a closure is ahead.** The arrival, the line below it and the deadline say "if the road were open".
- **It is a proposal like any other.** The digest covers every figure of the card. Confirming takes the same locks, the same key and the same second look at the trip as adding a stop. That code is in `services/tripDecision.ts` now, once for both. The route of the confirmation is new, so it is checked for the closed part again.
- **Only `routeRevision` goes up.** The stops and the deadline are the same, so a way round is a new route and not a changed trip.
- **After "Keep my route" or a way round, the app does not search by itself any more.** It says when the route goes through the closure, and the user can ask. A later reroute, a skipped stop or an added stop is compared in the same way. The app does not steer those routes away from the closure by itself: that is stage 3.
- **What is stored (D15):** the kind of the change, the id and the source of the closure, when it was reported and the next stop. No position, no line, no notice and no figures. After a restart the closure is gone.
- **Simulated only, and not in production.** `createApp` mounts the endpoints only when the development or the test server asks for it, and throws when `NODE_ENV` is `production`. The control in the simulator panel is left out of a production build, and a test searches the build for it.

**Simpler options that were taken**

- One closure at a time. A new one replaces the old one. It is always 200 m long.
- A stop on the closed part: the app says so and does not search.
- The map shows the whole way round while the card is open, and then follows the user again.
- 3 searches for each closure.

### 2026-12-26, a way round that goes round a block

In the first demo with real Google the way round left an avenue, drove round a block on two parallel streets to reach our point, and came back to the same corner. The check for dead ends misses this, because the two streets are more than 12 m apart.

- **What a loop is:** on a leg with a point of ours, the route comes back to within 25 m of a place after it has passed the point, and the way between is at least 200 m. The widest one counts.
- **What happens:** as with a dead end, that side is asked for once more, with the point 20 m before the loop begins. Still at most 4 requests.
- **A loop is wasteful but not wrong.** The first route stays in the choice. The quickest good one is taken, and of two that are equally quick the one without a loop. When the second request fails, the first route is kept.
- **A U-turn that Google names** and the line does not show as a dead end is still refused. If the line shows a loop there, that side now gets the second request too.
- **No loop:** the route goes straight through the place both times, on two roads that cross at 35 to 145 degrees. That is a bridge, a ramp that turns under its own road, or a second pass over a crossing road, where turning may not be possible. Once round a roundabout is shorter than 200 m.

**The numbers.** 25 m is the limit that is also used for "clear of the closed part". 200 m and 35 degrees were chosen by reasoning and tested on invented roads. They were not tuned on real ones.

**Measured with the real Routes API** (8 requests, two places, with coordinates near the places and not their exact entrances):

| Trip | First good route | With the point moved |
| --- | --- | --- |
| The Rooms to the Avalon Mall, closed at 1,400 m | 4,185 m, 558 s, a loop of 305 m | 3,902 m, 484 s, no loop |
| The university to the airport, closed 600 m ahead of the car | none (one through the closed part, one turned back) | 3,247 m, 307 s, by the rule for dead ends |

**What it gets wrong**

- A loop that crosses its own way straight on, such as three right turns in place of one left turn, is taken for a crossing and left as it is.
- Two arms of a hairpin road that are closer than 25 m look like a loop. That costs one request, and the first route is kept unless the second is as quick.
- A loop on a leg without a point of ours is Google's own choice and is not looked at.

**The label on the map** lies beside the closed part: it hangs by the corner whose side of the map has the least of the closed line. It can still cover other roads or the way round.

### 2026-12-26, after the independent review (group A)

- **"No" is an answer that stays.** When a confirmation is refused because the place would be closed, or because the way round no longer works, the proposal becomes `rejected` in the same transaction that stores the answer under the key. Before, it stayed open, and for a stop the same request a moment later could save what the user was told was not saved. A new card is still not stored, because it holds Google's words, and its proposal replaces the old one. A failure of Google ends nothing.
- **An arrival names its stop** by the id of the row, and not by the revision of the trip. A stop added behind the next one changes the revision, and "I am here" is still right then. "Continue" keeps the number: a stop is only added while the user is driving, and never before one that is done, so the number of a stop they are at cannot come to mean another one.
- **Names are no wishes.** The words in the names of the destination, the stops and the stop beside which a new one goes count neither as a fuel, nor as an accessibility word, nor as a "no".
- **Times and names.** A clock time inside a name is no deadline. Times at the end of a recorded name are cut off when a word such as "by", "at" or "on" stands before them, or when the day is "tomorrow". So "Avalon Mall tomorrow by 5 pm" is a name, a day and a deadline, and "Ruby Tuesday" and "High Noon" stay names. A place that is really called "Cafe Tomorrow" is read as a day, which the plan shows.
- **A destination that does not report a required need is used, with a warning** on the plan and in Review. The user chose it by name, and Google often has no data. One that reports "no" is still no plan, and a stop still has to report it.

### 2026-12-26, after the independent review (group B)

- **A saved word has to stand alone.** Capital letters cannot tell "home depot" from "home", because many people write none. So the saved place is used only when the word is there at least once without an unknown word beside it. When in doubt it is an ordinary search, which shows what it found.
- **The order comes from the user's words.** The position that the model records is compared with "last", "next", "before" and "after" in the text. These words do not count inside a name, in a time ("before 5"), or in speech such as "before I forget". A contradiction is refused with a message that does not repeat the user's words. After a second one the buttons remain.
- **A proposal expires by the clock after the lock.** A request can wait for the lock, and the time of the request is too early then. The time of the figures on a card is still the time they were computed.
- **A card names the weekday, not "tomorrow",** because it can stay open past midnight. Arrivals on it did so already. The view of a trip under way is made again all the time and keeps "tomorrow".
- **The word for a usual destination is checked when it is saved,** and not in the shared schema, which also reads saved words. A stricter schema would make old ones unreadable.
- **A missing name is not a "no".** A stop whose name could not be loaded may be the one the user means. So nothing is chosen, also when another stop fits.

### 2026-12-26, after the second review

- **A "no" counts only for what it stands with.** A required need or a saved fuel is dropped only when the user's words say no to that very thing. In "wheelchair access and no detour" the "no" is about the detour. When the app is not sure, the check stays: one place too few is better than one that the user cannot enter.
- **An unknown word never refuses a position.** For "before" and "after" the app looks only for what it knows: the recorded names and kinds, the end of the trip, and names with a capital letter. The price is that a name in small letters after "after" is not noticed.
- **A street belongs to the name.** "Tim Hortons on Water Street" recorded as "Tim Hortons" goes back to the model through the correction that was there already. The app does not add the street itself.
- **A confirmation is for the route of that moment.** When a new route came in while Google computed, the way is computed again from the latest position, once. Under the lock the route must still be the same. If not, nothing is saved, the proposal stays open, and the same request works again.
- **Warnings about a route by hand do not block it.** The user chose these places. The hours are checked when the route is computed, and nothing of it is stored, because the hours are Google's.
- **The gap to the road is told and not repaired.** The place ID is sent already, and Google chooses the road. The app does not add an estimate of its own to Google's figures.
- **An option with a later deadline keeps the user's own one beside it.** The later time comes from the app, so it is never shown as something the user said.
- **Places have no letters any more.** "Coffee E" meant nothing to a reader. The sentences use the name that the user typed, or the kind of stop. The letters are only in the log.

### 2026-12-27, the parts built since 24 December, newest state

Short entries for what has no entry above. How each part works is in [DESIGN.md](../DESIGN.md).

**Browser tests.** Playwright drives the built app with the real API and PostgreSQL. Google and the model are stand-ins, so the tests cost nothing and give the same result each time. The map is not covered.

**Named stops of every kind.** A named stop must have every word the user typed in its name or address. A required one that is not found gives no plan, and never another place of its kind. An optional one is left out with a note. Two stops of one kind are refused when one is named, because the solver could not tell which place belongs to which.

**Saved preferences.**

- The app never learns by itself. Something is saved only by a tap.
- Code adds a preference after the request was read, and the model is not told. So a preference cannot change how a sentence is understood, and it does not leave the server for the model.
- The request always wins, also when it only mentions the subject.
- "Prefer" may cost up to 3 minutes. Without a limit a preference either did nothing or sent the user far away. 3 was chosen, not measured.
- Avoiding tolls cannot be required, because Google only says "where reasonable".
- A usual destination is stored as the user's word and a place ID, without an address.

**Voice.** The browser's own speech recognition, because it needs no key, no audio on the server and no new provider. What it costs: the browser decides where the audio goes, the result differs between browsers, and Firefox has none. A trip is sent only by "Plan trip". A stop on the way may be asked by itself, because the driver should not have to type, and nothing is saved by it. Confirming needs a tap. Answers are read only by a voice on the device.

**Live planning steps.** Lines of JSON in the answer of the same request, and not a second connection, so that limits, session and deadline stay the same. Only facts that code has checked are sent. The earlier replay of the steps after the answer was removed.

**The start in the sentence.** Read by code and not by the model, because it is needed before the model is asked and must appear in the field where the user can change it. It is set without a question only when the typed name is complete and only one place has it, or for one institution of which a town has one. A chain is always a question. A wrong start makes every figure wrong, so one question too many is better.

**Plans, review and preview.** The minutes come first, then the choice of ways, then the reasons. Opening hours are labels such as "Closes soon", and unknown hours are called unknown. A warning says first what is wrong and then what to do. Photos can be switched off and have a limit of their own.

**Driving view.** One card, one bar, and the minutes to the next stop as the largest text, because a driver has a second to look. Their colour says how the trip is doing against its deadline: green on time or without a deadline, amber when it is tight, red when it is late. With a closed road ahead or a deadline that was not checked they are not green, because the app cannot promise that time. The words beside them say the same, so the colour is never alone. Cards show one sentence with the cost and the arrival, and the rest is under "Details". Never hidden there are "Simulated for testing, not real" and, for an added stop, what was not checked and a saved need that the place does not meet. These minutes come from the server with the arrival, so the two cannot disagree.

**The simulated drive.** The car on the map moves smoothly between the positions that are sent every 3 seconds. The server sees only the positions. A wrong turn uses real side roads from Google.

**A reload during a trip.** The tab keeps the ID of the trip and the words of the next request, and no position or place. After a reload the trip opens again, and the start has to be set again.

**Evaluation of a change during a trip.** The same rules as for planning: the answer is compared with what the fake maps returned, and each check has a planted fault. It needs the test database, because a trip has to exist.

**What stays open.** One live case, UNREAD-1, is close to the limit of 10 seconds and failed once in five runs. I left it as it is and did not change the prompt.

### 2026-12-27, after the code review of the day

Seven of 15 findings are fixed (`ddaae72`), and the reasons for the others are in [REVIEW_LOG.md](REVIEW_LOG.md).

- **An added stop that leads through the closed road is not refused.** The card says it, and the user decides. A way round is looked for once the stop is added. When only the route at the confirmation goes through, the card is shown again.
- **Off the route the app promises nothing.** "On time" becomes "Not known if on time" and the green goes. A warning that is there stays.
- **"You can't make it" is a claim about everything,** so it needs every place and every plan compared. Otherwise "We found no way".
- **Two places are the same** only with the same reference, or with the same name, address and position within 5 m. A missing address proves nothing.

### 2026-12-27, after the test by a fresh tester

The three serious findings and four others are fixed (`2405317`).

- **A time of leaving is told, not planned.** The plan is made for now, and a note says that the time was not used.
- **A start that is set counts as settled.** When the model gives up because it misses a start, the server tells it once that there is one.
- **A second search with the region,** only when the first finds nothing and only for places with the typed name. So a place that does not exist is still not found.
- **Few beginnings end the name of a start without a comma,** such as "I need" or "we have to". Any "I" would be too much: "the hotel I am staying at" goes on with the place.
- **The browser's "back" closes History and Preferences.** Each has one entry in the browser's history.

### 2026-12-29: a stop can be any place by its name (prompt `planner.v3.3`)

On a trip that somebody else tried, "Take me to Village Mall, stop at a coffee shop and take me to Best Buy" gave a plan with coffee and Best Buy. Village Mall was missing, and nothing on the screen said so.

**Two causes.** A recorded stop needed one of eight kinds, and a mall has none, so the model left it out. The note about left-out stops looked only for words of those eight kinds.

- **`other` with a name.** The model can record a stop that is none of the kinds. It copies the name, and the server compares it with the text. In a saved trip its kind is empty, as for a stop picked by its name by hand. Nothing in the database changed.
- **Nothing vanishes.** Code reads "take me to X", "stop at X", "visit X" and similar words. A place that is not recorded goes back to the model once, and only with 6 seconds and 2 replies left. If it is still missing, the plan and the review page say `You mentioned "Village Mall", but it was not planned as a stop.` The note is stored with the proposal and is part of the digest.
- **A list counts too:** "Village Mall, coffee shop, Best Buy" and "First Village Mall, then coffee, then Best Buy". It has to begin with a place, go on to others and end at the destination. In small letters the name needs a word such as "mall", or "first" before it, because "sarah, coffee, best buy" looks the same as "costco, coffee, best buy".
- **No way around the check of a kind.** `other` is refused when the name has a word for one of the eight kinds, or when the text links one to it, as in "gas at Costco". When Google's main type for the place is one of the kinds, the stop gets that kind and its checks.
- **The type `shopping_mall` can stand for the word "mall",** because Google calls the place "Village Shopping Centre". Only when no place has every word, and only when another word such as "Village" is in the name. "The mall" works as before.
- **The last "take me to" is the destination,** unless words such as "but first" or "before that" say otherwise. A wrong record is refused. When the words contradict each other, the plan says how they were read.
- **One more search, around the start,** for a stop without a kind that is not found along the route. It has the bias, the region and the rule for far places of a destination.
- **"Stop at a mall" gets a message and no guess:** "Which mall? Write its name, and I can plan the stop." A question would need places to choose from, and there is no search for them.
- **A visit without a kind counts as 20 minutes,** shown as an estimate of the app. The number is my choice and was not measured.

**What stays open.** The model may still record Costco as a grocery store. Then the check of that kind refuses "Costco Wholesale", and the app says so. "Cash Converters" and "Food Basics" are refused, because "cash" and "food" are words for kinds. A name in small letters after "via", "at" or "then" is not noticed when it is left out, except in such a list. Nor is the first of two places with only a comma between them ("Village Mall, Best Buy"), because that is also how an address is written, nor "Costco, get coffee, then take me to Best Buy", because "Sarah, get coffee" looks the same. The other way round, "Sarah, coffee, Best Buy" gives a note about Sarah. Adding such a stop during a trip is not built.

No real model and no Google call was used for this work. The live evaluation ran afterwards, on the same day: 239 of 240. See [TESTS.md](../TESTS.md#every-live-run).
