# Wayfinder REST API

Every route of the server, checked against the code on 27 December 2026. The shapes are zod schemas in `packages/shared/src/schemas.ts`. D numbers are entries in [DECISIONS.md](DECISIONS.md).

Base path: `/api/v1`. All responses are JSON, except the lines of a planning turn, see [Steps while planning](#steps-while-planning). Every error uses one envelope:

```json
{ "error": { "code": "validation_error", "message": "Request body is invalid", "details": [{ "path": "message", "message": "Too small" }] } }
```

`code` is machine-readable (see `ErrorCode` in `packages/shared`); `details` appears only for validation errors. `retryable: true` means the same request may succeed if repeated; absent means false. No stack traces or internal messages are ever returned.

**Session.** The first request without a valid cookie creates an anonymous user and sets `wf_sid` (HttpOnly, SameSite=Lax, Path=/, Secure in production, 30 days). Send it back on later requests (browsers do this automatically).

**Mutations** (POST/PUT/PATCH/DELETE) require `Content-Type: application/json` (otherwise 415 `unsupported_media_type`) and `Origin` equal to `WEB_ORIGIN` (otherwise 403 `forbidden_origin`).

**Rate limit.** 60 requests per minute per client IP by default (`RATE_LIMIT_PER_MIN`); excess requests get 429 `rate_limited`. `RateLimit` and `RateLimit-Policy` headers are sent. Sessions have limits of their own, named at each endpoint. Every 429 has `retryable: true` and a `Retry-After` header in seconds:

```http
HTTP/1.1 429 Too Many Requests
Retry-After: 42
{"error":{"code":"rate_limited","message":"Too many requests, slow down","retryable":true}}
```

**Unreadable requests.** A path, encoding or charset that cannot be read gives 400 `bad_request` or 415 `unsupported_media_type`. A body above 100 kB gives 413 `payload_too_large`.

## GET /api/v1/health

Liveness plus a database round-trip. Creates no session.

```http
GET /api/v1/health

HTTP/1.1 200 OK
{"status":"ok","db":"ok"}
```

Database unreachable:

```http
HTTP/1.1 503 Service Unavailable
{"error":{"code":"db_unavailable","message":"Database is unavailable"}}
```

## GET /api/v1/me

Returns the session's anonymous user.

```http
GET /api/v1/me

HTTP/1.1 200 OK
Set-Cookie: wf_sid=<id>.<signature>; Path=/; Expires=Sun, 17 Jan 2027 22:59:59 GMT; HttpOnly; SameSite=Lax
{"userId":"797ab454-ebfa-43b0-8941-7fddd4eda6aa","sessionExpiresAt":"2027-01-17T22:59:59.059Z"}
```

With a valid cookie, the same `userId` is returned and no `Set-Cookie` is sent. A missing, tampered, unknown or expired cookie yields a new user and session.

## POST /api/v1/places/search

AI-free place search. Exactly one of `query` (1–80 characters) or `category` is required.

| Field | Meaning |
| --- | --- |
| `query` | Free text |
| `category` | `fuel`, `coffee`, `pharmacy`, `grocery`, `restaurant`, `ev_charging`, `parking`, `atm` |
| `near` | `{ "kind": "coords", "lat", "lng", "accuracyM" }` or `{ "kind": "place", "ref" }`. Optional for `query`; a `category` needs `near` or `alongRouteRef` |
| `alongRouteRef` | A `routeRef` from a preview: search along that route |
| `maxResults` | 1–10, default 5 |

All places below are fictional.

```http
POST /api/v1/places/search
{"category":"fuel","near":{"kind":"place","ref":"pl_3q2-7wAAAAAAAAAAAAAAAA"},"alongRouteRef":"rt_x9kPAAAAAAAAAAAAAAAAAA","maxResults":1}

HTTP/1.1 200 OK
{"candidates":[{"ref":"pl_Zm9vAAAAAAAAAAAAAAAAAA","name":"Iceberg Fuels","shortAddress":"1 Example Road, Testville","category":"fuel","openNow":true,"accessibility":{"wheelchairParking":null,"wheelchairEntrance":true},"fuelTypes":["REGULAR_UNLEADED","DIESEL"],"distanceFromOriginM":1012,"location":{"lat":47.567,"lng":-52.742}}]}
```

- `null` means the provider did not say. Show it as unknown.
- `distanceFromOriginM` is a straight line from `near`, and is omitted when there is no `near`.
- No results is `200 {"candidates":[]}`. Category results are verified against the types the provider reports; unverified places are dropped, never returned as a fallback.
- Links, emails, coordinate pairs, provider IDs and control characters are removed from `name` and `shortAddress`, and each is cut to 80 characters, here and on the AI path.
- `ref` is opaque, works only for this session and expires after 30 minutes. Provider place IDs are never returned.
- `hasPhoto` is present only when photos are on and the place may show one: a search by `query`, or a `coffee` or `restaurant` search. `true` means Google listed a photo when it was searched. `false` means it did not. A gas station, EV charger, parking, ATM, pharmacy or grocery never has the field. See "Place photos" below.
- `location` is `{ "lat", "lng" }` of the place, for a pin on the map. It does not depend on photos. It is absent when the server no longer has valid coordinates for the `ref`, so show the place without a pin. It is only in responses: send back the `ref`. A request with a `location` gets 400 `validation_error`.

## POST /api/v1/places/suggest

Suggestions while the user types. All places below are fictional.

```http
POST /api/v1/places/suggest
{"input":"puf","sessionToken":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","near":{"kind":"coords","lat":47.5,"lng":-52.7,"accuracyM":15}}

HTTP/1.1 200 OK
Cache-Control: no-store
{"suggestions":[{"suggestionRef":"sg_Zm9vAAAAAAAAAAAAAAAAAA","mainText":"Puffin Plaza Mall","secondaryText":"Example Road, Testville"}]}
```

| Field | Meaning |
| --- | --- |
| `input` | 3 to 80 characters after trimming |
| `sessionToken` | A UUID v4 made by the client. The same for one typing session. Make a new one for the next session and after every pick, because Google bills by it |
| `near` | Optional, as in a search. Places near it come first. It excludes nothing |

- At most 5. `secondaryText` is null when Google gives none. Both texts are cleaned like the names of a search.
- The list is empty, and not an error, when Google finds nothing, fails or takes longer than 2.5 s, and when `PLACE_SUGGESTIONS_ENABLED=false`.
- An unknown `near` ref gives 404 `ref_not_found`.
- The limit is 20 requests per minute per session (`SUGGEST_RATE_LIMIT_PER_MIN`), in a bucket of its own. The limit of 60 per IP address counts them too, so wait a moment between keystrokes.

### POST /api/v1/places/suggest/pick

```http
POST /api/v1/places/suggest/pick
{"suggestionRef":"sg_Zm9vAAAAAAAAAAAAAAAAAA","sessionToken":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}

HTTP/1.1 200 OK
Cache-Control: no-store
{"ref":"pl_Zm9vAAAAAAAAAAAAAAAAAA","name":"Puffin Plaza Mall","shortAddress":"2 Example Road, Testville","openNow":true,"accessibility":{"wheelchairParking":true,"wheelchairEntrance":true},"fuelTypes":null,"hasPhoto":true,"location":{"lat":47.5605,"lng":-52.7535}}
```

The answer is one candidate, as from a search. Its `ref` works wherever a place ref does.

- A `suggestionRef` works for 5 minutes, in this session and with its own token. Anything else gives 404 `ref_not_found`: ask for suggestions again.
- Only the newest 100 suggestions of a session are kept. They never push out places.
- When Google fails, the error is the usual provider error, and the same pick can be sent again.
- A pick counts as a search (`SEARCH_RATE_LIMIT_PER_MIN`).

## POST /api/v1/routes/preview

`stops` holds 1 to 4 place refs in travel order; the last is the destination.

```http
POST /api/v1/routes/preview
{"origin":{"kind":"coords","lat":47.5,"lng":-52.7,"accuracyM":15},"stops":["pl_Zm9vAAAAAAAAAAAAAAAAAA","pl_YmFyAAAAAAAAAAAAAAAAAA"]}

HTTP/1.1 200 OK
{"routeRef":"rt_cXV4AAAAAAAAAAAAAAAAAA","distanceMeters":3000,"durationSeconds":420,"etaIso":"2026-12-19T12:07:00.000Z","legs":[{"distanceMeters":2000,"durationSeconds":270},{"distanceMeters":1000,"durationSeconds":150}],"waypoints":[{"kind":"origin","lat":47.5,"lng":-52.7},{"kind":"stop","lat":47.51,"lng":-52.71},{"kind":"destination","lat":47.52,"lng":-52.72}],"encodedPolyline":"…","computedAtIso":"2026-12-19T12:00:00.000Z","source":"google_routes_traffic_aware","timeZone":"America/St_Johns"}
```

`etaIso` is `computedAtIso` plus `durationSeconds`. It excludes time spent at stops. Show every time in `timeZone`, not in the browser's zone.

`warnings` is there only when there is something to know before saving the route. The sentences are the app's own, block nothing and are not stored:

- A stop or the destination that appears to be closed on arrival, or a stop that closes during the visit. For this the usual visit of its kind is counted. Hours that are not known give no warning.
- A route that begins or ends more than 300 m from the chosen place: `The route starts about 950 m from your start, on the road Google chose. That part is not in the time or the distance.` The warnings of a plan have this one too.

`source` says what the driving time rests on. The server always asks for live traffic:

| `source` | Meaning |
| --- | --- |
| `google_routes_traffic_aware` | Google used live traffic |
| `google_routes_without_live_traffic` | Google fell back to an estimate without live traffic |
| `google_routes_estimate` | Google reported a fallback we do not know, so nothing is claimed about traffic |

## POST /api/v1/location/label

A street name for the user's position, for display only. No other endpoint accepts the label.

```http
POST /api/v1/location/label
{"lat":47.571234,"lng":-52.731234,"accuracyM":12}

HTTP/1.1 200 OK
Cache-Control: no-store
{"label":"12 Puffin Avenue"}
```

| `accuracyM` | `label` |
| --- | --- |
| up to 50 | House number and street. The street alone when Google gives no number, or when its address is more than 100 m from the position |
| over 50, up to 200 | The street alone |
| over 200 | `null`, and Google is not asked |

`label` is also `null` when Google knows no named street there, fails, or does not answer within 2.5 s, and when `LOCATION_LABELS_ENABLED=false`. None of these is an error. The label has at most 80 characters, and never a postal code or a plus code.

A body with missing, invalid or additional fields gives 400 `validation_error`. The limit is 30 requests per minute per session (as many as `SEARCH_RATE_LIMIT_PER_MIN`), in a bucket of its own: labels do not use up searches.

## POST /api/v1/places/start

Reads the starting point that a sentence names. No model is used. Neither the text nor a place is logged or stored, and the answer has `Cache-Control: no-store`.

```http
POST /api/v1/places/start
{"text":"From Puffin Plaza to Dory Mall, with gas on the way"}

HTTP/1.1 200 OK
{"kind":"place","typed":"Puffin Plaza","place":{"ref":"pl_YmFy…","name":"Puffin Plaza","shortAddress":"1 Puffin Road","openNow":true,"accessibility":{"wheelchairParking":null,"wheelchairEntrance":true},"fuelTypes":null,"location":{"lat":47.5,"lng":-52.7}}}
```

| `kind` | Meaning |
| --- | --- |
| `none` | The text names no start, or it is not certain that it does |
| `device` | "From here": use the position of the device |
| `to_device` | "To my location", which cannot be the end of a trip |
| `saved` | `place` is what the user saved under the word `typed` |
| `place` | One place has the name in full. `others` has up to 4 more entries of the same institution |
| `several` | Ask which of the 1 to 5 `places` is meant. A single one does not have the typed name in full |
| `not_saved` | "From home", and nothing is saved under that word |
| `not_found` | No place was found for `typed` |

Each place can be sent as `origin` like any result of a search. 429 above 20 calls per minute per session, a limit of its own.

## Preferences

Saved for the user of the session, and only by these calls. All four share one limit of 30 per minute per session. How they are used is in [DESIGN.md](../DESIGN.md#preferences).

### GET /api/v1/preferences

```http
HTTP/1.1 200 OK
Cache-Control: no-store
{"preferences":[
 {"id":"3a0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f","updatedAt":"2026-12-19T19:30:00.000Z","key":"fuel_type","value":"diesel","strength":"prefer"},
 {"id":"4b0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f","updatedAt":"2026-12-19T19:31:00.000Z","key":"usual_destination","name":"home","place":{"name":"1 Puffin Road","shortAddress":"1 Puffin Road"}}]}
```

`place` is looked up at Google by its ID for this answer, and is `null` when Google cannot say.

### POST /api/v1/preferences

Saves one and answers 201 with it, in the shape above.

```http
POST /api/v1/preferences
{"key":"accessibility_need","value":"wheelchair_entrance","strength":"must"}
```

| `key` | Rest of the body |
| --- | --- |
| `avoid_tolls` | `value`: `true`. `strength` can only be `prefer` |
| `fuel_type` | `value`: `regular_unleaded`, `midgrade`, `premium` or `diesel`. `strength`: `prefer` (default) or `must` |
| `accessibility_need` | `value`: `wheelchair_parking` or `wheelchair_entrance`. `strength` as above |
| `usual_destination` | `name`: the user's word, up to 30 letters, numbers, spaces, apostrophes and hyphens. `placeRef`: a place from a search of this session. At most 10 |

### PUT /api/v1/preferences/:id

Replaces the value of one, with a body of the same kind. For a usual destination `placeRef` can be left out, which only renames it. Answers 200 with the saved one.

```http
PUT /api/v1/preferences/4b0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f
{"key":"usual_destination","name":"cabin"}
```

### DELETE /api/v1/preferences/:id

Answers 204 without a body.

| Status | Code | When |
| --- | --- | --- |
| 400 | `validation_error` | Invalid body, or a word that has coordinates or a link in it |
| 404 | `preference_not_found` | Unknown, another user's, or of another kind |
| 404 | `ref_not_found` | `placeRef` is unknown, expired or of another session |
| 409 | `preference_exists` | This kind, or this word, is saved already |
| 409 | `preference_limit` | 10 usual destinations are saved |

## Errors from search and preview

Both share a limit of 30 requests per minute per session (`SEARCH_RATE_LIMIT_PER_MIN`); excess requests get 429 `rate_limited`. The server never retries a provider call itself.

| Status | Code | `retryable` | When |
| --- | --- | --- | --- |
| 400 | `validation_error` | | Invalid body, for example 5 stops |
| 404 | `ref_not_found` | | A ref is unknown, expired or belongs to another session (indistinguishable) |
| 422 | `no_route` | | The places exist but no driving route connects them |
| 502 | `provider_unavailable` | true | Provider 5xx or network failure |
| 502 | `provider_rejected` | false | Provider 4xx |
| 502 | `provider_invalid_response` | false, true for routes and matrices | The provider's body had the wrong shape, a matrix was empty or incomplete, or a route's total was more than 60 s away from its legs |
| 503 | `provider_rate_limited` | true | The provider is limiting us (our own limiter uses 429) |
| 504 | `provider_timeout` | true | No provider answer within 8 s |

```http
HTTP/1.1 404 Not Found
{"error":{"code":"ref_not_found","message":"This reference is unknown or has expired"}}

HTTP/1.1 504 Gateway Timeout
{"error":{"code":"provider_timeout","message":"The maps provider took too long to answer","retryable":true}}
```

## POST /api/v1/ai/plan-turn

One plain-language planning turn. The model records what the user asked for; a deterministic solver finds the stops, compares the plans and verifies the best ones with real routes. The server writes every sentence from templates. The whole turn, retries included, has one 10 s deadline.

This endpoint is **stateless**: it keeps no conversation, and none is stored (D16). To answer a clarification, send the same `text` again with the choice in `selections`.

| Field | Meaning |
| --- | --- |
| `text` | The request, 1–500 characters |
| `origin` | As `near` above. Always the starting point; the model never sees it. When the text names this very place as its start ("from", "I'm at", "leaving" and similar), the model is told which of the user's words are the start |
| `destinationRef` | Optional: the `ref` of a destination picked by hand. It only settles a tie between places that match the text equally well. An unknown, foreign, expired or malformed ref is ignored without an error |
| `selections` | Optional, at most 4: `[{ "offerId": …, "slot": "destination" \| "stop", "ref": … }]`, each copied from an earlier clarification |
| `withoutPreferences` | Optional: kinds of saved preferences to leave out of this one answer, for example `["fuel_type"]`. They stay saved |

The response is always 200 with one of five kinds, told apart by `kind`. Each carries a `trace` (shown once below). All places are fictional.

**plan**

```http
POST /api/v1/ai/plan-turn
{"text":"Take me to Puffin Plaza and stop for gas, I need to be there by 4:30","origin":{"kind":"coords","lat":47.5,"lng":-52.7,"accuracyM":15}}

HTTP/1.1 200 OK
{"kind":"plan",
 "proposalId":"5d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f","planDigest":"9f2c…64 hex characters","expiresAt":"2026-12-19T19:45:00.000Z",
 "stops":[{"ref":"pl_Zm9v…","name":"Iceberg Fuels","category":"fuel","stopMinutes":7,"stopTimeSource":"estimate","arrivalIso":"2026-12-19T19:33:20.000Z","leaveIso":"2026-12-19T19:40:20.000Z","hours":"not_verified"},{"ref":"pl_YmFy…","name":"Puffin Plaza Mall","arrivalIso":"2026-12-19T19:44:00.000Z","hours":"open_at_arrival","hasPhoto":true}],
 "route":{"routeRef":"rt_cXV4…","legs":[{"distanceMeters":2200,"durationSeconds":200},{"distanceMeters":2400,"durationSeconds":220}],"…":"the same shape as /routes/preview"},
 "timeZone":"America/St_Johns",
 "timing":{"departIso":"2026-12-19T19:30:00.000Z","drivingSeconds":420,"stopMinutes":7,"arrivalIso":"2026-12-19T19:44:00.000Z"},
 "deadline":{"localTime":"16:30","display":"4:30 PM NT today","status":"on_time","marginMinutes":16},
 "solveId":"sv_aGVs…","objective":"fastest",
 "constraintSummary":[{"kind":"stop","strength":"must","status":"satisfied","label":"Gas station stop"},{"kind":"opening_hours","strength":"always","status":"unknown","label":"Stops open for the whole visit","note":"Opening hours not verified for Stop 1."}],
 "why":["It ranks first for \"Fastest\" among the verified plans that meet your requirements."],"warnings":["Opening hours not verified for Stop 1."],
 "alternatives":[{"…":"a proposal, stops, route, timing, deadline, constraintSummary and warnings of its own","totalMinutesDifference":3,"distanceMetersDifference":900,"summary":"3 minutes longer and 0.9 km farther"}],
 "rejected":[{"label":"Gas station","name":"Foghorn Gas","category":"fuel","reasons":["closed_at_arrival"],"explanation":"closed when you would arrive"}],"notes":[],
 "counts":{"evaluated":3,"verified":3},"calls":{"searches":1,"matrixElements":16,"routes":4},"allStopsRequired":true,
 "explanation":"Route to your destination with 1 stop: Stop 1 (fuel). Driving time is about 7 minutes. Estimated arrival is 4:14 PM NT, allowing 7 minutes at stops. Driving estimate from Google; stop time is an app estimate. That is 16 minutes before your deadline of 4:30 PM NT today.",
 "trace":{"traceId":"0b8f6a52-5d0c-4c53-9f0e-2f4f3f1f7a11","promptVersion":"planner.v3.3","model":"claude-sonnet-5-5","modelCalls":2,"toolCalls":[{"name":"record_intent","ok":true,"latencyMs":0},{"name":"search_places","ok":true,"latencyMs":310},{"name":"solve_constraints","ok":true,"latencyMs":1300}],"merged_duplicates":0,"mapsCalls":{"destinationSearches":1,"stopSearches":1,"matrixElements":16,"routes":4,"placeLookups":0,"requests":7},"latencyMs":6200,"inputTokens":8400,"outputTokens":420,"estimatedCostUsd":0.021,"usageComplete":true}}
```

- `proposalId`, `planDigest` and `expiresAt` identify the stored proposal of exactly this plan. See "Proposals" below for confirming it.
- No sentence contains a place name. Names appear only in the `name` fields, and are the provider's words.
- `objective` is `fastest`, `shortest_distance` (a proxy for fuel use), `accessible_first` or `fewest_stops`.
- `constraintSummary` lists everything the user asked for. `strength` is `must`, `prefer`, `always` (the app checks it unasked) or `unsupported`; `status` is `satisfied`, `not_satisfied`, `unknown` or `not_applied`. A fact the provider does not report is `unknown`, never `satisfied`. `kind` is `stop`, `stop_order`, `deadline`, `opening_hours`, `accessibility`, `fuel_type`, `max_detour`, `avoid_tolls`, `usual_destination`, `destination_hours`, `budget` or `scenic`. An entry that comes from a saved preference and not from the request has `preference` with its key. Show it, and offer to plan again with `withoutPreferences`.
- `canRemember` lists what the request asked for and could be saved, as bodies for `POST /preferences`. Nothing is saved without that call.
- `warnings` is what to show before this plan is confirmed: the destination closed at arrival, stops whose hours are not known, preferences that are not met, and recorded items that the request does not mention. `constraintSummary` and `warnings` belong to the plan they come with: the plan, each alternative and each option has its own, from its own verified route.
- `checkBeforeConfirm` has the notes about items that the request does not mention, for example `You did not mention a gas station. Check this stop before you confirm.` It comes from the stored proposal and is absent when there is none. Such a stop also has `stops[].notInRequest: true`. Both are part of `planDigest`. Show them next to the button. A kind of stop that the request asks for and the plan does not have is here too: `You mentioned a pharmacy, but this plan has no pharmacy stop.`, with `Trips can have up to 3 stops.` after it when three stops were recorded.
- `deadline.askedFor` is only in an option with a later deadline. It is the user's own one, such as `8:59 PM NT today`, and `deadline.display` is then a time that the user did not say.
- `note` is set when the plan was found only by computing a route again: `Found when rechecking the route.` or `Found when rechecking a nearer place.`
- `alternatives` holds the next two verified plans at most. Each has its own proposal; confirming one supersedes the others.
- `counts.evaluated` is the number of plans compared by estimate under this objective, `counts.verified` how many of them have a fresh real route: at most 5, or 6 with a nearer place that became a plan. `calls` counts stop searches, matrix elements and routes of the whole turn, with failed and repeated ones. It is a part of `trace.mapsCalls`.
- `timing.drivingSeconds` and `route.durationSeconds` are the same number: the longer of Google's total and the sum of its legs, each rounded up to a second. Arrival, deadline status and ranking use it too.
- `allStopsRequired` is true when `fewest_stops` has nothing to leave out.

**Itinerary fields.** The plan, each alternative and each option has them. The server computes them once, and the same values are in `planDigest`.

| Field | Meaning |
| --- | --- |
| `timing.departIso` | The moment the plans were judged by: "now" for this solve. Every time below counts from it |
| `stops[].arrivalIso` | When the car gets to this place. For a stop: `departIso`, plus the legs up to it, plus the visits before it. For the destination: always equal to `timing.arrivalIso` |
| `stops[].leaveIso` | Stops only: `arrivalIso` plus `stopMinutes` |
| `stops[].category` | One of the eight kinds. Absent for the destination, which is the last one, and for a stop that is none of them, such as a mall |
| `stops[].hours` | A stop: `open_for_visit` (open for the whole visit) or `not_verified`. The destination: `open_at_arrival`, `not_verified` or `closed_at_arrival` (the plan then also has a warning) |
| `stops[].accessibility` | Only when the request asked for an accessibility need: `[{ "need": "wheelchair_entrance" \| "wheelchair_parking", "status": "yes" \| "no" \| "unknown" }]` on every stop and on the destination. `unknown` means the provider did not say |
| `stops[].shortAddress` | The address, when Google gave one. Not part of the digest |
| `stops[].openTimes` | When the place is open on the day of the arrival, as a list of `opens` and `closes`. Empty: closed all day. Absent when the hours are not verified. Not part of the digest |
| `stops[].hasPhoto` | Not part of the digest. As in search, and set only for the destination, `coffee` and `restaurant` |

- `route.legs` follow the order of `stops`: leg 0 ends at stop 0, and the last leg ends at the destination.
- The destination's `arrivalIso` uses the same driving time as `timing.arrivalIso`: the longer of Google's total and the sum of the legs. It can therefore be up to a minute later than the last stop's `leaveIso` plus the last leg. Show the destination's own value.
- A stop's `ref` is the same in the plan, its alternatives, its options and a rerank of the same solve. Compare refs to tell which stops two plans share.
- The AI-free path (`/routes/preview`) has none of these fields. It has no visit times: its `etaIso` is driving only.

- `route.etaIso` is driving only. `timing.arrivalIso` adds the time at stops, which is what the user gave for a stop (1 to 240 minutes), or else comes from a fixed table (fuel 7, coffee 10, pharmacy 10, grocery 15, restaurant 30, EV charging 25, parking 0, ATM 3, and 20 minutes for a stop without a kind). `stops[].stopTimeSource` says which: `user` or `estimate`. Both are absent for the destination.
- `notes` names the times in the request that nothing was done with, for example `A time in your request wasn't used: '30 minutes'`. For a deadline tomorrow it also says `Departure-time planning isn't supported. Times assume you leave now.` Wishes that no data can check are named in one note, in the app's own words: `Not checked: quiet, patio.` The list is fixed: quiet, avoiding highways, patio, wifi and drive-through. These stay the same when the plans are ranked again. From 3 hours of driving it also has `This is a long drive: 2,635 km, 35 h 15 min. Check that it is the right place.`, for the plan at the top or for the first of the `options`. That one is made again for each ranking. `notes` is empty when there is nothing to say.
- `rejected` lists at most five places of each kind. `notCompared` is present when that cut off places that were never compared, with one line for each kind: `Gas station: and 3 more not compared, because three others came first.`
- `deadline` appears when the user gave one. `display` shows how it was read, in the server's `TIMEZONE`: `4:30 PM NT today`, `4:30 PM tomorrow NT`, or `3:00 PM NT on another day`. `status` compares it with `timing.arrivalIso`: `on_time` when the margin is at least the buffer of max(5 min, 10% of the driving time), `at_risk` below that, `late` when negative, and `deadline_passed` when the deadline is before now. `marginMinutes` is rounded down.
- Only today and tomorrow are worked out. For any other day ("by Monday at 3") `status` is `unresolvable_time` and `marginMinutes` `null`: the trip is planned, and the answer says that the deadline was not checked. For a length of time on another day ("on Monday in 20 minutes") `localTime` is `null` too.
- `display` is written for the moment of the answer, so after midnight a rerank says `today` where the plan said `tomorrow`.
- On the day the clocks go forward, a deadline in the skipped hour has `status` `unresolvable_time` and `marginMinutes` `null`. On the day they go back, a repeated time means its earliest occurrence still ahead, and `display` says which of the two it is.
- `trace.mapsCalls` is in every response and counts every Google Maps call of the turn. Calls that failed or were repeated count each time. So do calls that the solver never used: the server starts them while the model decides, and the model may then ask or give up.

  | Field | Counts |
  | --- | --- |
  | `destinationSearches` | Searches for the destination |
  | `stopSearches` | Searches for stops along the direct route, one per kind of stop |
  | `matrixElements` | Origins times destinations of every route matrix. This is what Google bills |
  | `routes` | Computed routes: the direct drive, verifications, options and the one of a rerank |
  | `placeLookups` | Lookups of one place by its ID. Planning makes none at present |
  | `requests` | HTTP requests of every kind together. A matrix is one request, whatever its size |

- `trace.inputTokens` counts every input token, also those read from or written to the prompt cache. `estimatedCostUsd` prices each kind by itself. The `latencyMs` of `solve_constraints` is only the time it still had to wait, because part of its work may have run before.
- In the trace, `merged_duplicates` counts destination results dropped as second entries for the same place. `usageComplete` is false when a model call ended without reporting its usage; the tokens and cost are then a lower bound.

### Steps while planning

With the header `Accept: application/x-ndjson`, by that name, the same turn answers with one JSON object on each line: any number of steps, then exactly one `answer` or `error`, which is the last line. A wildcard gives the plain JSON answer. An error before the first line has its usual status and envelope.

```http
HTTP/1.1 200 OK
Content-Type: application/x-ndjson
Cache-Control: no-store, no-transform
{"type":"step","step":{"kind":"understood","destination":"Puffin Plaza","stops":[{"category":"fuel"}],"arriveByIso":"2026-12-19T20:00:00.000Z","timeZone":"America/St_Johns"}}
{"type":"step","step":{"kind":"destination","places":[{"name":"Puffin Plaza Mall","location":{"lat":47.5,"lng":-52.7}}]}}
{"type":"step","step":{"kind":"direct_route","encodedPolyline":"_p~iF~ps|U"}}
{"type":"step","step":{"kind":"stop_places","places":[{"category":"fuel","location":{"lat":47.51,"lng":-52.71}}]}}
{"type":"step","step":{"kind":"comparing"}}
{"type":"answer","answer":{"kind":"plan","…":"as above"}}
```

A later step of a kind replaces the earlier one. More than one place in `destination` means that it is not decided yet. Steps are for display only: nothing in them can be confirmed.

### The other answers

**no_feasible_plan**: no plan that was checked meets every requirement. `binding` names what stood in the way. Each of the 0 to 3 `options` has a route computed for it, meets every other requirement, and can be confirmed like a plan. `change` is `drop_stop` or `relax_deadline`. `summary` names every stop that is left out, and for a later arrival both times and the difference. A nearer place, or a late route that turns out to be in time when computed again, changes nothing that was asked for, so the answer is then a `plan` with a `note`. `hint` is set when there are no options. `blockedBy` names the saved preferences that stood in the way, for an offer to plan without them. `solveId`, `objective`, `constraintSummary`, `rejected`, `notCompared`, `notes`, `counts` and `calls` are as in a plan. `notes` also has the notes about a stop that the request asks for and no plan has, and so does the `checkBeforeConfirm` of each option. The `constraintSummary` at the top says what stood in the way; the one of an option says how that option does.

`message` claims only what was checked with real routes. It speaks of all evaluated plans only when every one was verified or ruled out by something that cannot change. Otherwise it is, for example, "None of the 5 plans checked with real routes meets every requirement. 3 other plans may fit by estimate but weren't checked (limit: 5 route checks)." `binding` comes only from checked plans and from what cannot change. When places were found that no plan was made with, it ends with "Not every place was checked in full: 3 more were not compared, because three others came first." That number counts all of them, also those in `rejected`. When one of them was put behind the others because its hours rule the visit out, the reason here, in `rejected` and in `notCompared` continues with ", with places not open for the visit put last". A maps failure is never reported as `no_feasible_plan`.

```http
{"kind":"no_feasible_plan","solveId":"sv_aGVs…","objective":"fastest","message":"None of the 3 plans checked with real routes meets every requirement. 159 other plans weren't checked; by estimate they don't fit either.","binding":["Arrive by 3:50 PM NT today"],
 "options":[{"change":"relax_deadline","summary":"Keep every stop and arrive by 4:18 PM NT today instead of 3:50 PM NT today (28 minutes later). That leaves no spare time.","proposalId":"…","planDigest":"…","expiresAt":"…","stops":[…],"route":{…},"timing":{…},"deadline":{…}}],
 "constraintSummary":[…],"rejected":[…],"counts":{"evaluated":162,"verified":3},"calls":{…},"timeZone":"America/St_Johns","trace":{…}}
```

**clarification**: 1 to 5 options in the candidate shape of `/places/search`, `hasPhoto` and `location` included. `slot` is always `destination`; stops are chosen by the solver, and a selection with `stop` is refused. `offerId` identifies this offer: it works for 15 minutes, in this session, for this `text` (case, spacing and punctuation do not matter). Show `shortAddress`, because two options can have the same name. Show `question` as it is. It says `More than one verified place matches. Which one are you going to?` when the options have every word of the name the user gave, and `I could not find "Zzqqxx Mall". Did you mean one of these?` when none has. With a single option it says `I could not find "Avlaon Mall". Did you mean this place?`: only one place was found, within 300 km of the start in a straight line. Nothing is planned before the user picks it.

```http
{"kind":"clarification","offerId":"of_cXV4…","slot":"destination","question":"More than one verified place matches. Which one are you going to?","options":[{"ref":"pl_YmFy…","name":"Puffin Plaza Mall","…":"…"},{"ref":"pl_YmF6…","name":"Dory Mall","…":"…"}],"trace":{…}}
```

**cannot_plan**: `reason` is `no_verified_place`, `unsupported_request` or `needs_more_info`. When the only place found lacks a word of the destination's name and is more than 300 km from the start, it is `no_verified_place` with `I could not find "Avalon Mal". Check the name, or use Pick stops yourself.` A required stop that the user named and that cannot be verified gives `no_verified_place`. A second stop of the same kind next to a named one gives `unsupported_request`. The message quotes the name as the user typed it, and nothing is planned. The message says that nothing matches only after a successful search that found nothing. A maps failure and an unproven claim have their own messages. When maps kept failing until the turn had no model calls left, the answer is `cannot_plan` with the message for a maps failure.

```http
{"kind":"cannot_plan","reason":"no_verified_place","message":"No verified place matches your request. Try another name or an address, or use Pick stops yourself.","suggestedQuery":"Zorblax Museum","trace":{…}}
```

**fallback**: the AI path did not produce an answer. `reason` is `ai_timeout`, `ai_unavailable`, `ai_invalid_output` or `ai_disabled`. `preservedText` is the user's text; `suggestedQuery` is the recorded destination. It holds only words from the user's text, and is absent when none was accepted.

```http
{"kind":"fallback","reason":"ai_timeout","message":"The assistant took too long. You can still search for your destination below.","preservedText":"Take me to Puffin Plaza…","suggestedQuery":"Puffin Plaza","trace":{…}}
```

Errors use the usual envelope: 400 `validation_error`; 400 `invalid_selection` when a selection does not match a live offer (unknown, expired, another session's, other text, other slot, or a ref that was not offered), before any model call; 404 `ref_not_found` when `origin` holds an unknown, foreign or expired ref; 429 `rate_limited` above 10 turns per minute per session (`AI_RATE_LIMIT_PER_MIN`). Maps failures inside a turn are given to the model as tool results, so they show in the trace rather than as an HTTP error. The hourly limit is `PLAN_TURNS_PER_HOUR` (60 per session).

**Faults (development only).** The development server (`npm run dev`) has two ways to simulate an outage. The normal server has neither.

- With `FAULT_INJECTION_ENABLED=true`, the header `X-Fault-Inject: maps-fail-once` makes the first maps call of that turn fail. When the setting is off, the header is ignored and a warning is logged.
- `POST /dev/fault` with `{"fault":"model_timeout"}` turns a fault on until it is turned off with `{"fault":null}`. The others are `model_error`, `places_down`, `routes_down`, `routes_down_nav`, `maps_fail_once` and `photos_down`. `maps_fail_once` fails one call and then turns itself off. `photos_down` makes every photo request answer 404; `places_down` does too. It needs JSON and the Origin of the web app, like every mutation, and answers with the fault that is on. `GET /dev/fault` gives the same. See DEMO_SCRIPT.md.

**Wrong turn (development only).** `POST /dev/wrong-turn` finds real roads for the GPS simulator, behind the same guards as `/dev/fault`. The body is `{"position":{"lat":…,"lng":…},"heading":…,"ahead":[…],"stopM":…}`, and every field is required. `heading` is the direction of the route at the car, a whole number of degrees from 0 (north) to 359. `ahead` is the route from the car on: 2 to 300 points, at most 1 km, plus 1 m for rounding. `stopM` is how far along `ahead` the next stop is in metres, from 0 to 1001, or the length of `ahead` when the stop is further away. It makes 4 route calls, or 2 when the next stop or the end of `ahead` is less than 450 m away. It answers `{"roads":[[…],…]}`: every road that fits, the best one first, each a list of `{"lat","lng"}` points. When no road fits, it answers `{"roads":[]}`. The normal server does not have it.

**Refused records.** The server compares `record_intent` with the user's own words before any maps call. A refusal goes to the model, which may correct it, and shows as `errorCode` in `trace.toolCalls`:

| Code | When |
| --- | --- |
| `ungrounded_query` | The destination is not a phrase of the text |
| `category_as_destination` | The destination is only the word for a stop |
| `ungrounded_number` | A time, detour or length of visit has no matching span of the right kind in the text, or belongs to another stop |
| `ungrounded_day` | The recorded day is not the one the user gave |
| `wrong_stop_order` | The text states an order of stops, and the record does not follow it |
| `wrong_destination` | With more than one "take me to", the words name another place as the last one |
| `kind_on_the_list` | A stop is recorded as `other`, and the text names one of the eight kinds for it |
| `place_left_out` | The text asks for a named place that is not in the record. Once in a turn, and only with enough time |

A stop recorded as `other` without a name answers `cannot_plan` with `needs_more_info`, for example `Which mall? Write its name, and I can plan the stop.`

## POST /api/v1/ai/solves/:solveId/rerank

Ranks the plans of an earlier `plan` or `no_feasible_plan` by another objective. No model is called, so it also works with `AI_ENABLED=false`. At most one route is computed, within 5 s.

```http
POST /api/v1/ai/solves/sv_aGVs…/rerank
{"objective":"accessible_first"}
```

The answer has the shape of `plan` or `no_feasible_plan` above, with `trace.modelCalls` 0. Plans are judged at the present time, and a route older than 5 minutes no longer counts as verified. A returned plan has new proposals, which supersede the earlier ones. Its `timing.departIso` and every `arrivalIso` and `leaveIso` count from the moment of the rerank. Its refs are those of the first answer. Every other outcome replaces nothing, so the earlier plans can still be confirmed.

- The one route goes to the best plan that has not failed on a fresh route. If it fails or does not fit, the best plan that is still verified comes back.
- Without such a plan: `no_feasible_plan` with a `hint` and no options when the route was computed and did not fit, and the error of the maps provider (502, 503 or 504) when it could not be computed. The request can then be repeated.
- `stale` when a detour limit would have to be judged against a direct route older than 5 minutes. No route is computed.

```http
{"kind":"stale","solveId":"sv_aGVs…","objective":"accessible_first","message":"Times are out of date. Plan again to recheck.","trace":{…}}
```

Errors: 400 `validation_error`; 404 `solve_not_found` when the solve is unknown, another session's, or older than 15 minutes; 429 `rate_limited` above `AI_RATE_LIMIT_PER_MIN`, counted apart from planning turns; 502, 503 and 504 as under "Errors from search and preview". The limit of 5 s holds also when the provider ignores the cancellation; it gives 504 `provider_timeout`, and the earlier plans stay valid. When the new plans were being saved in time but the database has not answered after 2 s more, the answer is 504 `rerank_outcome_unknown` with `retryable` true: the new plans may or may not have replaced the earlier ones.

## Proposals

A proposal is an immutable, server-side copy of a plan the user was shown. Nothing is saved as a trip until the user confirms one. An AI plan already carries its proposal; the AI-free path creates one from a route. A proposal is valid for 15 minutes, and a new answer supersedes the user's other pending ones. The plans of one answer are pending together, until one of them is confirmed. Creating one has the limit `SEARCH_RATE_LIMIT_PER_MIN` (30 a minute per session). Confirm and reject share `ACTION_RATE_LIMIT_PER_MIN` (30).

### POST /api/v1/proposals

`routeRef` comes from `/routes/preview` in the same session.

```http
POST /api/v1/proposals
{"routeRef":"rt_cXV4AAAAAAAAAAAAAAAAAA"}

HTTP/1.1 201 Created
{"proposalId":"5d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f","planDigest":"9f2c…64 hex characters","expiresAt":"2026-12-19T12:15:00.000Z"}
```

An unknown, foreign or expired `routeRef` gives 404 `ref_not_found`.

### POST /api/v1/proposals/:id/confirm

Saves the trip. `Idempotency-Key` must be a UUID: use one per proposal and repeat it on every retry. `planDigest` must be the one that came with the plan on screen.

```http
POST /api/v1/proposals/5d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f/confirm
Idempotency-Key: <uuid>
{"planDigest":"9f2c…64 hex characters"}

HTTP/1.1 201 Created
{"tripId":"c1a7e0d2-6f0b-4b57-8a43-2f0f5a3d9b11","revision":1,"status":"confirmed"}
```

| Status | Code | When |
| --- | --- | --- |
| 400 | `validation_error` | `Idempotency-Key` missing or not a UUID, or a body that is not exactly a digest |
| 404 | `proposal_not_found` | Unknown, or another user's (indistinguishable) |
| 409 | `proposal_consumed` | Already confirmed, under another key |
| 409 | `proposal_superseded` | A newer plan replaced it |
| 409 | `proposal_rejected` | It was rejected |
| 409 | `proposal_expired` | Older than 15 minutes |
| 409 | `plan_mismatch` | The digest is not that of this proposal. The proposal stays pending |
| 409 | `idempotency_in_progress` | The same request is still running. `retryable: true`: repeat it with the same key |
| 422 | `idempotency_key_reused` | The key was used for another proposal or digest |

The same key with the same request returns the stored status and body for 24 hours, errors from 404 to `plan_mismatch` included, without running again.

```http
HTTP/1.1 409 Conflict
{"error":{"code":"proposal_superseded","message":"A newer plan replaced this one"}}
```

### POST /api/v1/proposals/:id/reject

Marks a pending proposal as rejected. Repeating it gives the same answer. The other states give the 404 and 409 codes above.

```http
POST /api/v1/proposals/5d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f/reject
{}

HTTP/1.1 200 OK
{"proposalId":"5d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f","status":"rejected"}
```

## Navigation

A confirmed trip is started, followed with GPS samples and then completed or cancelled. No call here uses the model, except a sentence for [one more stop](#one-more-stop). Every call sees only the session user's trips: a foreign, unknown or malformed id gives 404 `trip_not_found`.

States: `confirmed`, then `active`, then `completed` or `cancelled`. A user has at most one active trip.

A sample is `{"seq":1,"lat":47.5,"lng":-52.7,"accuracyM":8,"recordedAt":"2026-12-19T19:30:00.000Z"}`. `seq` must rise with every sample of a trip. Send one every 3 seconds.

| Request | Does |
| --- | --- |
| POST /api/v1/trips/:id/start | Computes a route from the sample through all stops, then makes the trip active. Needs `Idempotency-Key`. Body: one sample |
| POST /api/v1/trips/:id/location | Takes one sample, plus `routeRevision`: the route the client shows, 0 for none |
| GET /api/v1/trips/:id/navigation | The navigation view. Waits at most 8 seconds for a route that is being computed |
| POST /api/v1/trips/:id/stops/:seq/arrive | The user says they are at the next stop. Body: `{"stopId":"…"}`, the `nextStop.id` that they saw. When another stop was put before it meanwhile: 409 `stop_not_next`, and nothing is marked. Repeating it changes nothing |
| POST /api/v1/trips/:id/stops/:seq/complete | Continue: completes the stop and computes the rest of the route. Repeating it changes nothing |
| POST /api/v1/trips/:id/complete | Finishes the trip. Needs `Idempotency-Key` |
| POST /api/v1/trips/:id/cancel | Cancels the trip. Needs `Idempotency-Key` |

Start, complete and cancel answer with the new state. The same key gives the same answer for 24 hours. Complete and cancel also answer 200 when the trip is already in that state.

```http
POST /api/v1/trips/c1a7e0d2-6f0b-4b57-8a43-2f0f5a3d9b11/start
Idempotency-Key: <uuid>
{"seq":1,"lat":47.5,"lng":-52.7,"accuracyM":8,"recordedAt":"2026-12-19T19:30:00.000Z"}

HTTP/1.1 200 OK
{"tripId":"c1a7e0d2-6f0b-4b57-8a43-2f0f5a3d9b11","status":"active","revision":2}
```

The other calls answer with the navigation view:

```http
POST /api/v1/trips/c1a7e0d2-6f0b-4b57-8a43-2f0f5a3d9b11/location
{"seq":2,"lat":47.5,"lng":-52.7,"accuracyM":8,"recordedAt":"2026-12-19T19:30:03.000Z","routeRevision":1}

HTTP/1.1 200 OK
{"tripId":"c1a7e0d2-6f0b-4b57-8a43-2f0f5a3d9b11","status":"active","revision":2,"timeZone":"America/St_Johns",
 "lastSeq":2,"routeRevision":1,"waitingForLocation":false,"position":{"lat":47.5,"lng":-52.7,"accuracyM":8},
 "nextStop":{"id":"5e0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f","seq":0,"kind":"stop","category":"fuel","label":"Gas station","name":"Iceberg Fuels"},
 "arrived":false,"stopsLeft":2,"stopCount":2,"arrivedBy":null,"offRoute":false,"rerouting":false,"reroutingPaused":false,"notice":null,
 "eta":{"arrivalIso":"2026-12-19T19:57:00.000Z","asOfIso":"2026-12-19T19:30:03.000Z","drivingMinutes":17,"stopMinutes":10,"stopTimeUnknown":false,"next":{"arrivalIso":"2026-12-19T19:35:00.000Z","minutes":5,"meters":2200}},
 "deadline":{"display":"4:30 PM NT today","status":"at_risk","marginMinutes":3,"worseAfterReroute":false}}
```

- `route` (polyline, distance and where the car gets to at each stop) is there only when the client does not have the current revision. GET always has it when there is a route.
- `rerouting: true` means a new route is being computed. Call GET: it answers when the route is ready, or after 8 seconds with `rerouting: true` again.
- `notice` is the last thing that happened to the route: `rerouted`, `way_round` (the user took a way round a closed road), `reroute_failed`, `refreshed` or `refresh_failed`. A reroute that ends when the car is back on its route changes nothing and gives no notice.
- `eta` and `deadline` are worked out for every view, from the time now, which is `asOfIso`. No view calls Google for them.
  - **Driving left** is Google's driving time for the legs after the next stop, plus its time for the way to that stop, scaled by the distance left. Traffic is only as new as the last route.
  - **Off the route, or with an accuracy worse than 50 m,** the driving left stays as it was. The arrival then moves with the clock, and so it does for a parked car.
  - **`next`** is the way to the next stop: the driving minutes, rounded up to at least 1, and the metres. It is `null` at a stop.
  - **At a stop** `arrivalIso` stays the one from the moment of arriving, and `stopMinutes` runs down. When the planned visit is over, the arrival moves with the clock.
  - **At the destination** `arrivalIso`, `asOfIso` and `deadline` are those of the moment of arriving.
- Without a new position the server sends nothing by itself. The web app calls GET after 60 seconds without one, and then once a minute.
- `waitingForLocation: true` means the server has no route in memory, for example after a restart. The next sample starts a new one.
- `nextStop.id` stays with the stop. `seq` goes up when a stop is added before it.
- `name` is null when it was not looked up or the provider did not answer. Samples do not look names up.
- `stopTimeUnknown: true` means a stop has no known visit time and counts as 0 minutes.
- `deadline.status` is `unresolvable_time` for trips saved by an early version: their deadline has no day.
- `stopCount` is the number of places of the trip, the destination included. It changes only when a stop is added to the trip. With `stopsLeft` it gives "stop 2 of 3".
- `arrivedBy` says how the arrival shown was noticed: `location` (by GPS samples) or `manual` (the user said so). It is set while the trip is active and `arrived` is true, for the next stop, and when the trip is completed, for the destination. It is `null` otherwise.

| Status | Code | When |
| --- | --- | --- |
| 400 | `validation_error` | Invalid sample, or `Idempotency-Key` missing or not a UUID |
| 404 | `trip_not_found` | Unknown, foreign or malformed id |
| 409 | `invalid_transition` | The state does not allow this, for example starting a completed trip |
| 409 | `another_trip_active` | Another trip is active. `error.tripId` names it |
| 409 | `trip_not_active` | A sample or a stop call for a trip that is not active |
| 409 | `stop_not_next` | The stop is not the next one, or the number belongs to another stop by now |
| 409 | `stop_not_arrived` | Continue before arriving |
| 409 | `location_required` | Continue while the server has no position. `retryable: true` after the next sample |
| 409 | `idempotency_in_progress` | The same request is still running. `retryable: true` |
| 422 | `idempotency_key_reused` | The key was used for another trip or action |
| 429 | `rate_limited` | More than 30 samples a minute for one trip (`LOCATION_RATE_LIMIT_PER_MIN`), more than 30 views a minute for one session (`SEARCH_RATE_LIMIT_PER_MIN`), or more than 30 calls to start, arrive, continue, complete or cancel (`ACTION_RATE_LIMIT_PER_MIN`) |

Start and Continue can also give `no_route` and the provider errors above. Nothing changes then: the trip stays confirmed, or the stop stays arrived. Send the same request again, with the same key for start. A failed reroute is not an error: the view has `notice: "reroute_failed"` and keeps the route.

```http
HTTP/1.1 409 Conflict
{"error":{"code":"another_trip_active","message":"Another trip is active. End it before you start this one","tripId":"0b7f3a52-91d4-4c0e-b1a5-6d2e8c4f7a90"}}
```

## One more stop

Adds one stop during the user's own active trip, but not while at a stop. Two steps: a proposal, then the confirmation. The trip does not change before that.

| Request | Does |
| --- | --- |
| POST /api/v1/trips/:id/changes | Looks for a place and answers with a proposal of kind `change`. Body: `{"text":"…"}` (1 to 500 characters, one model call, two at most; a stop can be named), or `{"category":"pharmacy","position":"next"}` (`next` or `last`, no model). Both forms take `withoutPreferences` |
| POST /api/v1/trips/:id/changes/:proposalId/confirm | Adds the stop. Needs `Idempotency-Key`. Body: `{"planDigest":"…"}`. Answers `{tripId, status, revision}`, or why nothing was saved |

`POST /api/v1/proposals/:id/reject` drops the proposal. Everything together takes at most 10 seconds.

```http
POST /api/v1/trips/c1a7e0d2-6f0b-4b57-8a43-2f0f5a3d9b11/changes
{"text":"After the gas station, also stop at a pharmacy, but I still have to make my deadline."}

HTTP/1.1 200 OK
{"kind":"proposal",
 "proposal":{"proposalId":"9d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f","planDigest":"9f2c…64 hex characters","expiresAt":"2026-12-19T19:45:00.000Z"},
 "change":{"category":"pharmacy","name":"Barnacle Pharmacy","shortAddress":"1 Barnacle Road","seq":1,"after":"Gas station","before":"mall",
  "stopMinutes":10,"asOfIso":"2026-12-19T19:30:00.000Z","stopArrivalIso":"2026-12-19T19:50:00.000Z","hours":"open_for_visit",
  "arrivalBeforeIso":"2026-12-19T19:57:00.000Z","arrivalAfterIso":"2026-12-19T20:11:00.000Z","extraMinutes":14,
  "deadline":{"display":"5:00 PM NT today","status":"on_time","marginMinutes":19},
  "conflict":null,"notes":["Requirements of your first plan, such as accessibility, are not stored with the trip. They were not checked for this stop.","The opening hours of your other stops and the destination were not checked again."],
  "timeZone":"America/St_Johns"}}
```

- `kind` can also be `cannot_change` (`message` says why: more than one change, a stop to remove, no such stop ahead, a stop that cannot be told apart because Google did not give a name, 3 stops already ahead, no place found; with `blockedBy` when saved preferences ruled out every place) or `fallback` (the model gave no usable answer: offer the categories).
- `asOfIso` is the moment of the figures. A time on another date than this one is shown with its day, such as "Sun 12:15 AM NT".
- `deadline.display` names the weekday when the deadline is not today: "Sun 12:30 AM NT", never "tomorrow". The same holds for `detour` below.
- `conflict` is set when no compared place keeps the deadline of the trip. The proposal is then the least late one.
- Show every line of `notes`: it is what was not checked. "This route goes through the simulated closure." is there when the route with the stop meets the closed road of the trip. The stop can still be added.
- The confirmation computes the route again from the position now. When the deadline is then newly missed, the arrival is 5 minutes later or more, or only the new route goes through the closed road, nothing is saved. The answer is a new `proposal` with `changed`, a sentence that says what is different, and it needs a confirmation of its own.
- When the place would be closed by then, the confirmation answers 200 with `cannot_change`. That is final: the proposal is over, the same key gives the same answer, and another key gets 409 `proposal_rejected`. After a failure of Google the proposal stays open, and the same key works again.

| Status | Code | When |
| --- | --- | --- |
| 404 | `trip_not_found`, `proposal_not_found` | Unknown, or another user's |
| 409 | `trip_changed` | The trip has moved on since the proposal. Ask again |
| 409 | `invalid_transition` | At a stop |
| 409 | `trip_not_active` | The trip is not active |
| 409 | `location_required` | The server has no position. `retryable: true` after the next sample |
| 429 | `rate_limited` | The limits of planning, counted on their own. The hourly one counts sentences only |

The confirmation can also give the errors of [confirming a plan](#post-apiv1proposalsidconfirm). Both can give `no_route` and the provider errors above. Nothing has changed then.

## A closed road ahead

The navigation view has `closure` while a closed road is known for the trip. It is only in the server's memory, so it is gone after a restart, when the trip ends, and after 30 minutes without a position. So far only a simulated closure can be made, and only on the development and the test server (see [Development and test routes](#development-and-test-routes)). A production server never sends `closure`.

```http
"closure":{"id":"6d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f","source":"simulated","reportedIso":"2026-12-19T19:30:20.000Z","notice":null,
 "encodedPolyline":"…","place":"ahead","aheadM":1400,"state":"offered","message":null,"tooLate":false,"canSearch":false,
 "offer":{"proposal":{"proposalId":"9d0c7c1e-6a52-4b8f-9f0e-7a112f4f3f1f","planDigest":"9f2c…64 hex characters","expiresAt":"2026-12-19T19:45:20.000Z"},
  "turnOffInM":950,
  "detour":{"asOfIso":"2026-12-19T19:30:20.000Z","arrivalIfOpenIso":"2026-12-19T19:57:00.000Z","arrivalIso":"2026-12-19T19:59:00.000Z",
   "extraMinutes":2,"extraMeters":1040,"deadline":{"display":"5:00 PM NT today","status":"on_time","marginMinutes":31},
   "encodedPolyline":"…","notes":["Your stops and their order stay the same.","Google does not know about this closure. The app checked that the new route stays off the closed part.","The opening hours of your stops and the destination were not checked again."]}}}
```

- `source` is `simulated`, `user` or `provider`. Always show it. Never call a simulated closure a report without that word.
- `notice` is text from outside. Show it as plain text. It is not logged, not stored and never sent to the model.
- `place` compares the closed part with the current route: `ahead`, `behind`, `off_route`, or `unknown` without a route. While it is `ahead`, `eta` and `deadline` hold only if the road were open, and the page must say so.
- `state` is `open`, `searching`, `offered`, `none`, `failed`, `kept` or `taken`. The server looks for a way round by itself when a closure is ahead. After `kept` and `taken` it looks only when asked. A later route that leads back into the closure has `place: "ahead"` with `state: "taken"`.
- `none` never means that there is no way round, and `message` says so. `failed` is an outage.
- One search takes at most 4 requests to Google and 10 seconds. There are at most 3 for a closure. `canSearch` says whether another one is possible.
- **Taking it:** `POST /api/v1/trips/:id/changes/:proposalId/confirm`, as for a stop. The route is computed and checked again from the position now. The answer is `{tripId, status, revision}`, or `{"kind":"not_taken","message":"…"}` when that route goes through the closed part or is clearly worse than the card said. The next view then has a new offer with `changed`. In the first case the proposal is over, as for a stop. Nothing was saved then, and the next view has the new state. Only `routeRevision` goes up: the stops stay the same.
- **Keeping the route:** `POST /api/v1/proposals/:id/reject`.

## Place photos

Photos are for display only. The server keeps nothing of them: not the photo, its name, its link or its authors. Every request asks Google again. The model never sees any of it. Only the destination and `coffee` or `restaurant` stops and candidates can have a photo. Photos are on unless `PLACE_PHOTOS_ENABLED=false`.

Both routes take a `ref` from this session: a plan stop, an alternative or option stop, a clarification candidate or a search result. They answer only for a place with `hasPhoto: true`.

### GET /api/v1/places/:ref/photo?size=thumb|large

An image alone, with no credit. `size` is required: `thumb` is 128 px wide, `large` 800 px.

```http
GET /api/v1/places/pl_YmFy…/photo?size=thumb

HTTP/1.1 302 Found
Location: https://lh3.googleusercontent.com/…=w128
Cache-Control: private, max-age=900
```

Google is asked twice: once for the place's photos (Place Details, mask `photos`) and once for a link to the first one (Place Photos, `skipHttpRedirect=true`).

### GET /api/v1/places/:ref/photo/credit[?size=thumb|large]

The credit of the place's first photo. With `size`, also a link to the image of that same photo.

```http
GET /api/v1/places/pl_YmFy…/photo/credit?size=large

HTTP/1.1 200 OK
Cache-Control: no-store
{"authors":[{"name":"Ada Puffin","uri":"https://maps.google.com/maps/contrib/100000000000000000001"},{"name":"Bert Gannet","uri":null}],
 "photoMapsUri":"https://www.google.com/maps/place//data=…",
 "imageUri":"https://lh3.googleusercontent.com/…=w800"}
```

- Without `size`: `{ authors, photoMapsUri }`, from one Place Details call. That call is free.
- With `size`: `{ authors, photoMapsUri, imageUri }`, from one Place Details call and one Place Photos call for the same photo.
- `authors` has one entry or more. `name` is cleaned like place names. `uri` is the author's Google profile, or `null` when Google gave none or it was not `https`.
- `photoMapsUri` is the photo on Google Maps, or `null`. Users report a photo there.
- `imageUri` always starts with `https://lh3.googleusercontent.com/`, the one image host the page's CSP allows. Any other host gives 404.

### Failures and limits

Every failure is the same answer, and it comes quickly:

```http
HTTP/1.1 404 Not Found
{"error":{"code":"not_found","message":"No photo"}}
```

It covers an unknown, foreign or expired ref, a place that may not show a photo, photos switched off, a place with no photo, a limit reached, a Google failure or a Google answer after 3 seconds. A wrong `size` is 400 `validation_error`.

- Both routes share 60 requests a minute per session (`PHOTO_RATE_LIMIT_PER_MIN`).
- Requests that fetch an image (`/photo`, and `/photo/credit` with `size`) also share 120 an hour per session (`PHOTO_MEDIA_CALLS_PER_HOUR`). Only those cost money. When they run out, they answer 404, and `/photo/credit` without `size` still works.
- A failed request does not count toward the hourly budget.
- The limits show in the `RateLimit` header.

### Photos: what the page has to do

Google gives a photo no stable id and keeps no stable order, and its names may not be kept. So an image and a credit fetched by two requests may be of two different photos. The rules:

1. **An image shown with a credit** comes from one `/photo/credit?size=…` response. Show its `imageUri` with its `authors`. Use `size=thumb` for a candidate's thumbnail with its one-line credit, and `size=large` for the open view.
2. **An image shown without a credit** may use `/photo?size=thumb` as the `src` of an `img`. Google allows a thumbnail without its credit when a larger view with the credit is available.
3. **Never pair** a credit from one request with an image from another. `/photo/credit` without `size` gives no image, so use it only where no image is shown.
4. **On any failure** (a 404, an image that does not load, an empty `authors`), show the category tile. Never show a credit that may be wrong.
5. **With every credit**, show each author's name, as a link when `uri` is set, and a link to `photoMapsUri` when it is set. Show the Google Maps logo (`/attribution/GoogleMaps_Logo_Gray.svg` and the other official variants) next to photos shown without a Google map.
6. **Do not cache** a response beyond what its `Cache-Control` allows. A `/photo/credit` response is `no-store`.
7. **Fetch each photo once per page.** Show each photo from one `credit?size=…` response, and fetch it once per `ref` and `size` for as long as the page is open. Do not fetch it again on a re-render.
8. **Label the photo's link** "View photo on Google Maps". It goes to `photoMapsUri`.
9. Ask for photos only when the user can see them. The hourly budget is 120 image fetches per session.

## Trip history

Every endpoint sees only the session user's trips. A foreign, unknown or malformed id gives the same 404 `trip_not_found`.

### GET /api/v1/trips

Newest first. `limit` is 1 to 50 (default 20). `cursor` is the `nextCursor` of the previous page. Anything else in the query gives 400 `validation_error`.

```http
GET /api/v1/trips?limit=1

HTTP/1.1 200 OK
{"trips":[{"id":"c1a7e0d2-6f0b-4b57-8a43-2f0f5a3d9b11","createdAt":"2026-12-19T12:03:00.000Z","status":"confirmed","destinationLabel":"Destination","destinationName":"Puffin Plaza Mall","stopCount":1}],"timeZone":"America/St_Johns","nextCursor":"MjAyNi0…"}
```

`destinationLabel` is the user's own text, or a generic label. `destinationName` is the name of the place, fetched for this answer within 3 seconds and never stored. It is null when Google cannot say: show `destinationLabel`. The server always sends it. `stopCount` leaves out the destination. `nextCursor` is null on the last page.

### GET /api/v1/trips/:id

```http
HTTP/1.1 200 OK
{"id":"c1a7e0d2-6f0b-4b57-8a43-2f0f5a3d9b11","status":"confirmed","revision":1,"originLabel":"Current location","deadlineLocal":"16:30","timeZone":"America/St_Johns","createdAt":"2026-12-19T12:03:00.000Z","confirmedAt":"2026-12-19T12:03:00.000Z",
 "stops":[{"kind":"stop","category":"fuel","label":"Gas station","name":"Iceberg Fuels","shortAddress":"1 Example Road, Testville","dwellMin":7},{"kind":"destination","category":null,"label":"Puffin Plaza","name":"Puffin Plaza Mall","shortAddress":"2 Example Road, Testville","dwellMin":null}],
 "namesAvailable":true}
```

The list, this view and the navigation view share a limit of 30 requests per minute per session.

`endReason: "abandoned"` is present, here, in the list and in the navigation view, when the trip was ended because no location came for `ABANDON_AFTER_MIN` (2 hours). `endMessage` is the sentence to show for it: `Ended automatically after 2 hours without location`. Its status is `cancelled`. An overdue trip is ended before any of these answers. A GPS sample or a stop call for such a trip gives 409 `trip_not_active`. Both fields are absent for every other trip.

Names and addresses are not stored. They are fetched from the provider for each answer, within 3 seconds. When one cannot be fetched, its `name` is null and `namesAvailable` is false: show `label`. Provider place IDs are never returned. `dwellMin` is null when the confirmed plan showed no stop time.

### Deletion

Send `Content-Type: application/json` and `Origin`, as for every mutation. No body is needed. Each answers 204 without a body.

| Request | Deletes |
| --- | --- |
| DELETE /api/v1/trips/:id | The trip (an active one too, which ends navigation), its stops and the proposal it came from |
| DELETE /api/v1/trips | All trips and stops, every proposal (pending ones too) and every stored confirmation answer |
| DELETE /api/v1/me | The user with everything above, preferences and sessions, plus what the server holds in memory. Clears the cookie; the next request gets a new anonymous user |

## Development and test routes

The development server and the server of the browser tests mount these. A production server refuses to start with them.

| Request | Does |
| --- | --- |
| POST /api/v1/trips/:id/simulated-closure | Closes 200 m of the current route. Body: `{"aheadM":1400}` (100 to 5000, from the user), and optionally `notice` (1 to 200 characters). It replaces an earlier closure. Answers with the navigation view when the search is over |
| DELETE /api/v1/trips/:id/simulated-closure | Opens the road again. Answers with the navigation view |
| POST /api/v1/trips/:id/closure/search | Looks for a way round once more. Answers with the navigation view when the search is over |

They give 404 `trip_not_found`, 409 `trip_not_active`, `location_required` or `invalid_transition` (at a stop, too little of the route left, no closure ahead, or 3 searches done), and 429 `rate_limited`.

Mounted only when `NODE_ENV=test`: `POST /api/v1/echo` (returns its validated JSON body) and `GET /api/v1/__boom` (throws, to test the 500 path).
