# Requirements traceability

The requirements in my own words, checked against the code of `2405317` on 27 December 2026. Test files are in `apps/server/test` unless a folder is named, and "web" is `apps/web/test`. Case IDs such as AMB-1 are in `apps/server/eval`. [TESTS.md](../TESTS.md) has the results.

| # | Requirement | How it is met | How it is verified | Status |
| --- | --- | --- | --- | --- |
| R1 | Ask for location, use it, and work without it | Browser geolocation, a typed start, or a start in the sentence | `e2e/location.spec.ts`, `startInText.test.ts`, web `planning/originCollapse.test.tsx` | Done |
| R2 | Understand plain requests and ask when unclear | One typed record. Questions with verified places only. Stops and the start can be named | AMB-1, DEST-1, TYPO-1, SUB-1, NAME-1 to NAME-7, START-1 to START-7, LEAVE-1 | Done, with the [known weaknesses](../DESIGN.md#known-weaknesses) |
| R3 | Only verified places | The model selects references that the server issued | HAL-1, GR-1, DUP-1, GRD-1, NEG-1 | Done |
| R4 | Route on a map with distance, arrival and several stops | Google Routes on a Google map, up to 3 stops | `itinerary.test.ts`, `journeys.test.ts`, `e2e/plans.spec.ts` | Done. The Google map itself is in no automatic test |
| R5 | Live location | One position every 3 seconds. Arrival and minutes to the next stop for every view | `navigation.test.ts`, `liveEta.test.ts`, `navigationEta.test.ts` | Done with simulated positions. Not tried with a real phone on the road |
| R6 | Notice a wrong turn and reroute | 3 positions more than 50 m away. Same stops, a cooldown and a limit | `navigation.test.ts`, `heading.test.ts`, `wrongTurn.test.ts`, `e2e/trip.spec.ts` | Done with simulated positions |
| R7 | Trip history: view and delete | Trip endpoints. Names are fetched again by place ID | `trips.test.ts`, `e2e/privacy.spec.ts` | Done |
| R8 | Node.js, Express, PostgreSQL, REST | Express 5, Prisma, `/api/v1`, [API.md](API.md) | HTTP tests, CI | Done |
| R9 | Documented schema | `apps/server/prisma/schema.prisma` and migrations. Preferences are used | `db.test.ts`, `storage.test.ts`, `preferences.test.ts` | Done. No conversations are stored, on purpose |
| R10 | Model calls end after 10 seconds, with a fallback | One deadline for each turn and each added stop. Planning by hand, buttons on the way | TO-1, CHANGE-6, `aiDeadline.test.ts`, `outages.test.ts`, `e2e/planning.spec.ts` | Done |
| R11 | Model output follows a schema | Strict tools, then zod and reference checks | MAL-1, GR-1, `aiTools.test.ts` | Done |
| R12 | Tool allow-list and checked arguments | Five tools for planning, one for an added stop. Values are compared with the user's words | INJ-3, CMP-1 to CMP-8, CHANGE-3 to CHANGE-5 | Done |
| R13 | Bounded retries | Limits for calls and attempts. The second outage ends a turn | CMP-5, OUT-1, REC-1, `aiOrchestrator.test.ts` | Done |
| R14 | Confirmation before material changes | Immutable proposals, consumed once. An added stop and a way round are tied to the state of the trip | `proposals.test.ts`, `tripChanges.test.ts`, `closures.test.ts` | Done. Stops cannot be removed or replaced during a trip. A reroute after a wrong turn does not ask |
| R15 | Idempotent trip changes | Keys for each user, one transaction | `proposals.test.ts`, `navigation.test.ts`, `tripChanges.test.ts` | Done |
| R16 | Rate limits | By address, session and trip. [All of them](SECURITY_PRIVACY.md#rate-limits) | `rateLimit.test.ts`, `hardening.test.ts`, `tripChanges.test.ts` | Done, in the memory of one process |
| R17 | Works in part when something fails, with useful errors | One error format, retry, the old route is kept, Fault menu | `outages.test.ts`, OUT-1, [DEMO_SCRIPT.md](DEMO_SCRIPT.md) | Done |
| R18 | Secrets | Environment only, checked at start. Secret scan in CI. Two restricted Google keys | `config.test.ts`, `keyRestriction.test.ts` | Done for development. Limiting the server key by IP address is advice for production only |
| R19 | Little data, retention, deletion | No GPS position in the database, a purge job, three kinds of deletion | `storage.test.ts`, `retention.test.ts`, `deletionRace.test.ts` | Done, with the limits in [SECURITY_PRIVACY.md](SECURITY_PRIVACY.md#known-limitations) |
| R20 | Unit, integration and end-to-end tests | Server and web tests, and 105 tests in a real browser with the built app, the API and PostgreSQL | CI, `e2e` | Done. The model and Google are stand-ins there |
| B1 | Must and prefer as typed fields, no numbers from the model | `record_intent`. Numbers are compared with the text | `aiTools.test.ts`, BUD-1, FUEL-1, CMP-3 | Done. Budget and scenic are recorded but not applied |
| B2 | Bounded, deterministic search | `src/solver`. At most 226 plans and 5 verified | `solver.test.ts`, `solve.test.ts`, ORD-2, HRS-1, ACC-1, DET-1 | Done |
| B3 | Trade-offs without a model call | New ranking of the same plans, menu "Order" | `solve.test.ts`, TR-1, FEW-1 | Done |
| B4 | Honest answer when nothing fits | Counts, reasons, options with a new route | `solve.test.ts`, `proposals.test.ts`, DL-1 | Done |

## Situations the app has to handle

| Situation | Status | Evidence |
| --- | --- | --- |
| Ambiguous request | Done | AMB-1 |
| Constraints that cannot all be met | Done | DL-1, `e2e/planning.spec.ts` |
| Instructions in the content of a place | Done, with invented places | INJ-1, INJ-4, `defences.test.ts`, `e2e/planning.spec.ts` |
| Model or provider outage | Done | TO-1, OUT-1, REC-1, `outages.test.ts` |
| Change during the trip | Done for adding one stop. The deadline is checked, needs of the first plan are not | CHANGE-1 to CHANGE-12, `tripChanges.test.ts`, `e2e/trip.spec.ts` |
| Saved preferences | Done | PREF-1 to PREF-9, TOLL-1, TOLL-2, HOME-1, `usedPreferences.test.ts`, `e2e/preferences.spec.ts` |
| A disruption on the way | Built, with a simulated closure. The way round comes from Google's routes, is checked by code, is shown with its cost, and is taken only by the user. There is no live source of closures | CLOSURE-1 to CLOSURE-6, `closures.test.ts`, `closureDetour.test.ts`, `e2e/trip.spec.ts` |
| Uncertainty of the arrival time | Not built, [design only](../DESIGN.md#e-arrival-range). The app shows one time and calls it an estimate | |
| Voice | Partly done. A spoken request and a spoken stop, [no conversation](../DESIGN.md#c-voice-what-is-missing) | web `planning/voice.test.tsx`, web `trip/addStopVoice.test.tsx`, `e2e/voice.spec.ts` |
