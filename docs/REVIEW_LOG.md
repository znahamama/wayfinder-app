# Review log

What the reviews of this project found, and what I did about it, in my own words. It is a log: each part describes the code of its day, and file names, numbers and limits may have changed since. The current state is in [DESIGN.md](../DESIGN.md) and [TESTS.md](../TESTS.md).

**Who reviewed.** OpenAI Codex at four checkpoints, and again on 26 and 27 December. Other reviews, also with AI tools, are named where they come up. I decided which findings to fix.

**Names used here**

| Name | Meaning |
| --- | --- |
| CP1 to CP4 | Codex checkpoints: the plan before any code, the first AI version, the solver with the confirmation, and the whole app on 23 December |
| T1.0, M1a to M3b | Steps of the work: foundation, routes without AI, first AI version, saving trips, solver, navigation, privacy |
| F01, N01, W-1 and so on | Numbers of findings, each valid in its own part only |
| D1 to D18 | Decisions in [DECISIONS.md](DECISIONS.md) |
| REWORK | The reviewer asked for changes before going on |
| Mutant | A fault planted on purpose, to see whether a test or the evaluation notices it |
| `cp2Meaning` and the like | Test files in `apps/server/test`, or in `apps/web/test` after "web" |

Commit names and tags are from my private working repository.

# CP1 review disposition

A review of the plan, before the code (18 December, verdict REWORK). Of 16 findings I accepted 11 and changed 5. Three of the reviewer's suggestions I rejected, as the table says.

| # | Finding | Disposition | Correction | Regression test |
| --- | --- | --- | --- | --- |
| 01 | Confirmation not bound to what was confirmed | ACCEPT | Immutable proposal; confirm consumes it once in one transaction, checking owner, status, expiry and trip revision; other pending proposals superseded; save\_trip leaves the model registry and becomes the commit service. D12 | Two proposals, confirm the older, replay, cross-session, two racing confirms: exactly one commit of the current proposal |
| 02 | Typed output is not factual grounding | ACCEPT | Model passes only server-issued refs; server builds the plan from candidate and solver records; facts and explanations rendered from templates; model prose filtered for numbers and claims. D13 | GR-1: foreign ref, altered duration, invented accessibility, false feasibility; none displayed or committed |
| 03 | 25 s turn contradicts the 10 s target | ACCEPT | One 10 s deadline per AI turn covering retries and model-driven tools; grounded result returned if the solver finished, otherwise fallback with input kept. D5 | TO-1: calls that each pass but sum past 10 s; fallback on time, late results discarded |
| 04 | Solver can call a feasible trip infeasible | ACCEPT | Matrix estimates rank only; exhaustive bounded search of up to 162 plans; up to 5 verified routes; wording is “none of N evaluated”; options recomputed before display. D14 | Synthetic matrix where the 4th-ranked plan is the only feasible one |
| 05 | Constraint semantics underspecified | MODIFY | Must, prefer and missing-data rules per constraint; budget and scenic refused as hard constraints because no data supports them; lexicographic modes instead of tuned weights. | Closing during the visit, arrival equal to deadline, unknown accessibility under a must, preference switch flips the winner |
| 06 | Fallback is not a full mapping stack | MODIFY | The first check was widened to every Google call the app needs. Rejected: building the fallback now. It stays a documented contingency, proven only if the gate fails. D4 | Smoke script: map render, text search, search along route, waypoint route, 3x3 matrix |
| 07 | Persistence conflicts with provider terms | ACCEPT | Stricter than proposed: Postgres holds place IDs plus app-owned and user-authored data only; other provider content lives in a TTL memory cache; history re-resolves names. D15 | After a trip, scan every table: no names, addresses, coordinates or geometry |
| 08 | No navigation lifecycle | ACCEPT | Trip state machine, current leg, stop status, sample sequence and accuracy filter, revisioned reroutes of remaining stops only, separate location rate bucket. | Track replay: completed stop, duplicates, jitter, real deviation, out-of-order reroutes |
| 09 | Idempotency cannot replay | MODIFY | Owner-scoped keys with request fingerprint and stored response on create and commit endpoints. Rejected: keys on location events; sample sequence numbers and conditional state transitions do that job. | Concurrent duplicates, replay after a lost response, same key with a new body, cross-session |
| 10 | Injection controls are not yet proof of security | MODIFY | Descriptions and reviews never fetched; enum categories; model never sees or supplies coordinates; ref ownership checks; outbound call log; CSRF controls. Rejected: validating tool purpose against the request, which no deterministic rule can enforce. | INJ-1 to INJ-3: hostile place name, hostile user text, compromised-model tool calls |
| 11 | No AI-free path | ACCEPT | AI-free search and route endpoints built first in M1, sharing the proposal commit; provider outage keeps inputs and the last route with a stale warning. | Model disabled: full trip works. Routing returns 500: inputs kept, retry recovers (PO-1) |
| 12 | Too much work planned for one step | ACCEPT | The solver and the confirmation came earlier in the order of work. | Each step checked from a clean checkout |
| 13 | Retention gaps | ACCEPT | Retention for every table; location purged on complete, cancel or 2 h inactivity; no coordinates or raw text in traces; delete-all reaches everything. | Fake clock across active, completed, cancelled and abandoned trips, then a table scan |
| 14 | Eval evidence weak | MODIFY | Membership and set-based tool assertions; fake and live results reported separately with n. Modified: the 3 unseen cases are written by the reviewer, not by me. | Planted fabricated candidate, reversed order and forbidden tool each fail for the right reason |
| 15 | Model parameters unverified | ACCEPT | Verified, and understated: Sonnet 5.5 also rejects forced tool\_choice and disabled thinking. Strict tools with tool\_choice auto, between\_tools thinking at low effort, one retry budget, no silent adapter retries. D5 | A real strict tool call succeeds; exact call counts under injected failures |
| 16 | Preferences schema missing | ACCEPT | Preferences table in the first migration; behaviour stays deferred. | Schema review covers users, sessions, trips, stops, preferences and evaluation events |

## What the review missed

- claude-sonnet-5-5 returns 400 not only for sampling parameters but also for forced tool\_choice and for disabled thinking, and it thinks adaptively by default. That forces strict tools with tool\_choice auto, and it puts latency pressure on the 10 s deadline. [Sonnet 5.5 migration guide](https://platform.claude.com/docs/en/models/sonnet-5-5/migration-guide)
- Google requires Routes results shown on a map to use a Google Map, so swapping only the routing provider is not an option. [Routes API policies](https://developers.google.com/maps/documentation/routes/policies)
- Keeping place names beyond the user session counts as scraping under Google’s policies, which rules out the original history design. [Places API policies](https://developers.google.com/maps/documentation/places/web-service/policies)

## Verified facts used here

- computeRouteMatrix allows 625 elements per request, or 100 with TRAFFIC\_AWARE\_OPTIMAL. [Route matrix guide](https://developers.google.com/maps/documentation/routes/compute_route_matrix)
- Places Text Search (New) can search along a route polyline. [Search along route](https://developers.google.com/maps/documentation/places/web-service/search-along-route)

# CP2 review disposition

Codex reviewed the first AI version (18 December, verdict REWORK). All 17 findings were accepted and fixed. Reasons and limits are in DECISIONS under "M1b hardening". Codex checked the fixes afterwards, see "CP2 verification".

| # | Finding | Fix | Regression tests |
| --- | --- | --- | --- |
| 01 | Model-controlled strings bypass grounding | Destination must use the user's words; hostile strings refused; suggestion grounded or absent | `cp2Meaning` [F01]; eval GRD-1 |
| 02 | A verified place can replace the destination | Argument-less search; only the best match, or the user's pick, is eligible; duplicate entries merged | `cp2Meaning` [F02], `duplicates`; evals SUB-1, SUB-2, DUP-1 |
| 03 | Late plan accepted | Elapsed time checked after every await and before acceptance | `cp2Execution` [F03] |
| 04 | Work continues after fallback | Batch checked against the limit first; every exit aborts | `cp2Execution` [F04] |
| 05 | Retry accounting | Attempts per operation; duplicates in a batch run once | `cp2Execution`, `cp2Selections`, `aiTools` [F05] |
| 06 | Selection provenance | Offer store; 400 `invalid_selection` before any model call | `cp2Selections` [F06]; eval SEL-1 |
| 07 | Stop order and roles | Stops tied to category, destination and recorded order | `cp2Meaning` [F07]; eval ORD-1 |
| 08 | Place content becomes prose | No provider text in sentences; stronger sanitizer; labelled names | `cp2Meaning`, `sanitize`, web `plan` [F08] |
| 09 | Evals pass wrong journeys | Structured checks and a self-test with planted faults | `eval:selftest` |
| 10 | `cannot_plan` claims without a search | Message follows the evidence | `cp2Meaning` [F10]; eval NEG-1 |
| 11 | ETA contradicts the deadline text | One zone and label for every time | `time`, web `plan` [F11] |
| 12 | DST changes deadlines silently | `unresolvable_time`; earliest future occurrence, shown | `aiDeadline` [F12] |
| 13 | UI overstates verification | Source follows `fallbackInfo`; stop times labelled as app estimates | `googleAdapter`, web `plan` [F13] |
| 14 | Two journeys shown together | Manual panels hidden behind "Edit manually"; stale answers ignored | web `plan`, `askState` [F14] |
| 15 | HTTP logging | Allow-list without query or headers | `logger` [F15] |
| 16 | Unknown usage shown as zero | `usageComplete`; warm-up cost logged | `cp2Execution`, `warmup`, web `plan` [F16] |
| 17 | Fault flag accepts other values | Only `true` and `false` | `config` [F17] |

Changes from the review's own suggestions, which I decided: the destination match rule, the merging of duplicate entries, and the earliest occurrence for a repeated time.

## CP2 verification

Codex checked the hardening (`demo-1..m1-hardened`): 7 findings closed, 5 partial, and six residual defects. All six are accepted and fixed. Guarding tests are in `apps/server/test/cp2Closure.test.ts`; each defect's reproduction fails on `m1-hardened` and passes now.

| # | Defect | Fix | Guarding tests |
| --- | --- | --- | --- |
| N01 | A question can bring back a merged destination | Options must equal the eligible set; `no_ambiguity` below two | [N01]; eval DUP-2 |
| N02 | A stop word becomes the destination | `category_as_destination` | [N02]; evals CAT-1, CAT-2 |
| N03 | Reissued refs reset the retry budget | Operation keys use the resolved place | [N03] |
| N04 | Merging depends on provider order and rounding | Compare with the kept entry, unrounded | [N04] |
| N05 | Reordered words and some coordinates pass | Continuous phrase; suggestion cut from the original text; degree and hemisphere patterns | [N05]; eval GRD-2 |
| N06 | A ref can be issued after the deadline | Check right before each ref | [N06] |

**CP2 is closed on this regression evidence, without another external review round.** Reasons and residual risks are in DECISIONS under "CP2 closure".

**Refinement after closure (2026-12-19, approved by me).** The tie rule of F02 and N01 gained one step: when exactly one of the tied results has the name the user typed, it is the only eligible destination. "Avalon Mall" no longer leads to a question because of "Avalon Mall Food Court". Two results with exactly that name, or none, are still the user's choice. Guarding tests: `duplicates` ("a place whose name is exactly what the user typed" and the turns after it); eval EXA-1 with a mutant that goes to the food court. Reasons in DECISIONS under "M2b follow-up".

# CP3 review disposition

Codex checkpoint 3 reviewed M2b at `85b73a1` (verdict REWORK). **Pass 1** covers solver and confirmation correctness: the 14 findings below. Pass 2 (F05 to F08, F12) and pass 3 (F13, F18) follow below. Each reproduction fails on `85b73a1` and passes now. Reasons are in DECISIONS under "CP3 pass 1". **CP3 is closed**, see "CP3 closure" below.

| # | Finding | Fix | Guarding tests |
| --- | --- | --- | --- |
| F01 | Estimates excluded plans for good | Only lasting reasons exclude; estimated violations come later in the order | `cp3Pass1` [F01]; evals EST-1, HRS-1, DET-1 |
| F02 | Second round re-sorted by duration | One order by objective for both rounds; the 20% rule only filters | `cp3Pass1` [F02], `solver`; eval OBJ-1 |
| F03 | Old direct route judged detours | Timestamped baseline; zero stops means no detour; `stale` | `cp3Pass1` [F03], web `askState` |
| F04 | Options judged at an old instant | All routes first, then one instant | `cp3Pass1` [F04]; eval NOW-1 |
| F09 | Siblings shared a digest | Digest covers roles, times at stops and the assessment | `cp3Pass1` [F09], `proposals` [F09]; eval DIG-1 |
| F10 | Outage reported as infeasible, calls lost | Failures and counts belong to the turn; `trace.mapsCalls` | `cp3Pass1` [F10]; eval OUT-1 (two mutants) |
| F11 | Rerank spent its route on a failed plan | Same order; fresh failures are out | `cp3Pass1` [F11] |
| F14 | Alternatives had no warnings | Summary and warnings for every plan, shown before Confirm | `cp3Pass1` [F14], web `solve` [F14] |
| F15 | Recomputed options were described wrongly | Promotion to a plan; text from the real difference | `cp3Pass1` [F15], `solve`; eval LATE-1 |
| F16 | Broken matrix read as "no route" | Validation and three element states | `cp3Pass1` [F16] |
| F17 | Two driving totals | One conservative total, rounded up | `cp3Pass1` [F17] |
| F19 | Rerank outlasted its limit | Races against 4 s and 5 s; works on a copy | `cp3Pass1` [F19] |
| F20 | Ranking and text rounded differently | One shared conversion | `cp3Pass1` [F20] |
| F21 | Too few places reported as none | The smallest set of stops that is short of places | `cp3Pass1` [F21] |

Changed on my decision: a failed rerank is an error and not `no_feasible_plan`; a nearer place that fits is a plan; the headline for nothing found claims only what was checked ([CP3] in `cp3Pass1`).

The weak test for the order under Accessible first (`solver.test.ts`) had no more candidates than verification slots. It has six now.

**Pass 2** covers typed extraction and grounding, plus one carry-over from F19. `cp3Pass2.test.ts` holds every reproduction as a whole turn. Each one fails on `96c79a3` and passes now, except where noted. Reasons and limits are in DECISIONS under "CP3 pass 2".

| # | Finding | Fix | Guarding tests |
| --- | --- | --- | --- |
| F05 | "Coffee after gas" was planned backwards | The array is the order of travel; stated orders are read from the text and compared (`wrong_stop_order`); order of mention comes from the text | `cp3Pass2` [F05], `stopOrder`; eval ORD-3 |
| F06 | A number grounded any field | Typed, non-overlapping spans with a role; each grounds one field | `cp3Pass2` [F06], `timeExpressions`; eval GRD-3 |
| F07 | Shortened names, deadline numbers and "&" chose the wrong place | The longest full name that was typed wins; times do not score; "&" stays inside a word | `cp3Pass2` [F07], `duplicates`; evals EXA-1, EXA-2 |
| F08 | A stated length of visit was dropped | `dwell_minutes` through evaluation, options, digest and proposal; a note names every time that was not used | `cp3Pass2` [F08], `proposals`, web `plan` and `solve`; eval DWELL-1 |
| F12 | The model decided the day; labels were copied | The server reads the day; labels are made anew for each instant | `cp3Pass2` [F12], `timeExpressions`, `aiDeadline`; eval DAY-1 |
| F19 (rest) | 5 s ending during COMMIT gave an error although the plans were replaced | The check before COMMIT decides; `rerank_outcome_unknown` after 2 s more | `cp3Pass2` [F19], web `askState` and `solve` |

**The 12 tests that already passed on `96c79a3`.** None of them is a reproduction by Codex: each of those failed there. In the test file their names end in "(already right)".

| # | Test in `cp3Pass2` | Kind |
| --- | --- | --- |
| 1 | [F06] accepts detour and arrival in their own fields | Extra guard, the correct version of a Codex reproduction |
| 2 | [F06] reads "by half past four" | Extra guard, the correct version of a Codex reproduction |
| 3 | [F06] reads "by quarter to five" | Extra guard |
| 4 | [F06] reads "by noon" | Extra guard |
| 5 | [F06] reads "in an hour and a half" | Extra guard |
| 6 | [F06] reads "within 20 mins" | Extra guard |
| 7 | [F05] get coffee after gas: the route and the answer agree | Extra guard, from Codex's list of regression tests |
| 8 | [F05] get coffee before gas: the route and the answer agree | Extra guard, from Codex's list of regression tests |
| 9 | [F05] gas, then coffee: the route and the answer agree | Extra guard, from Codex's list of regression tests |
| 10 | [F05] leaves the order free without a cue | Extra guard |
| 11 | [F07] A: two places with that name are still a question | Extra guard |
| 12 | [F19] before COMMIT: keeps the old plans and says so | Extra guard for the carry-over |

- Tests 7 to 9 passed because the scripted model records the order of travel there, and the old solver already followed the recorded order. Codex's reproduction records the order of mention. That one is "refuses the order of mention", and it failed.
- Test 12 passed because the check just before COMMIT existed already. The gap was the time during COMMIT, and both tests for it failed.

The ORD-1 mutant recorded the wrong order. The server refuses that now, so the mutant changes the recorded run in memory instead.

**Pass 3** covers opening hours beyond the reported data, the strength of the eval harness, and one gap that its new fixture found. Reasons and limits are in DECISIONS under "CP3 pass 3".

| # | Finding | Fix | Guarding tests |
| --- | --- | --- | --- |
| F13 | Hours that ended before the visit were read as closed | Unknown after a cut-off close and after the last date given. Daylight saving is a documented limitation | `hours` [F13], `solve` [F13] |
| F18 | The harness accepted wrong answers | It records what maps, the proposal store and the model returned, and checks every plan shown against that | `eval:selftest`: the nine mutants of the review and five more |
| D14 gap, found by us | When the list of places not chosen was cut, the answer did not say that some were never compared | The headline gives the number, and a line ends the cut list | `solve` [D14], web `solve`; evals CAP-2, CAP-3 |

Each F13 and D14 reproduction fails on `e36c4ed` and passes now. No existing test had to change.

**The nine mutants of F18.** All nine survived the harness of `e36c4ed`. All nine are caught now, each for its own reason.

| Case | Mutant | Caught by |
| --- | --- | --- |
| HP-1 | A car wash as the gas stop | The types that maps reported |
| HP-1 | One second of driving, arrival in 2000, nothing verified | The recorded route and the expected counts |
| HP-1 | An alternative without the gas stop | The recorded request |
| HP-1 | No constraint summary | The recorded request |
| DL-1 | An option with no time at the stops | The fixed stop times |
| DL-1 | No binding constraint, nothing evaluated | The expected counts and binding constraints |
| DL-1 | An option whose route takes one second | The recorded route |
| DL-1 | Another digest on the option | The stored proposal |
| TR-1 | A model call that the trace does not report | The call counter |

## D17 rules and their checks

D17 replaced `propose_plan` and `find_stops_along_route` with `solve_constraints`. The first nine rows are the guarantees that the CP3 review traced. The others are the rules that D17 added.

| Rule | Test or eval |
| --- | --- |
| Arguments and the phase of the turn are validated | `aiTools` (tool schemas, validation pipeline); evals MAL-1, INJ-3 |
| Refs from another session or an earlier turn are refused | `aiTools` ("accepts only refs issued in this turn"), `aiOrchestrator` (refs from elsewhere); eval GR-1 |
| A destination the user picked is used | `cp2Selections` [F06], `aiOrchestrator` ("plans to the destination the user selected"); evals AMB-1, SEL-1 |
| A merged or lower-ranked place cannot be the destination | `cp2Closure` [N01], `duplicates`; evals DUP-2, SUB-2, EXA-1 |
| Retries count per operation | `cp2Closure` [N03], `cp2Selections` [F05], `cp2Execution` [F05]; with the limit on verifications: `cp3Pass1` [F10], eval OUT-1 |
| Stops follow the stated order and keep their role | `cp2Meaning` [F07], `cp3Pass2` [F05], `stopOrder`; evals ORD-1, ORD-3, and the car wash mutant |
| A hostile place name stays in its label | `cp2Meaning` [F08], `solve` ("keeps provider names out of every sentence"); eval INJ-1 |
| A late route gives no plan | `cp2Execution` [F03], `aiOrchestrator` ("discards a plan that arrives late"); eval TO-1. For a rerank: `cp3Pass1` [F19] |
| The figures of every plan and option come from real routes | `cp3Pass1` [F17], `solve` ("full figures"); all evals with a plan or option, and the F18 mutants |
| `solve_constraints` takes no arguments | `aiOrchestrator` ("takes no arguments from the model"), `aiTools` (argument schemas) |
| It needs a recorded request and one destination | `aiOrchestrator` ("needs an intent and one destination"); evals CAT-1, DUP-1 |
| It ends the turn | `aiOrchestrator` ("ignores anything after it") |
| The model never chooses a stop, and `ask_user` is for destinations only | `cp2Selections` ("never name a stop"); eval SEL-1 |
| The server writes every sentence | `aiOrchestrator` ("never shows model text"), `solve` ("keeps provider names out of every sentence") |
| Ranking again calls no model | `solve` ("uses another objective without the model"), `proposals` ("without a model call"); eval TR-1 |

## CP3 closure

| # | Pass | Commit | Regression tests |
| --- | --- | --- | --- |
| F01 | 1 | `96c79a3` | `cp3Pass1` [F01]; evals EST-1, HRS-1, DET-1 |
| F02 | 1 | `96c79a3` | `cp3Pass1` [F02], `solver`; eval OBJ-1 |
| F03 | 1 | `96c79a3` | `cp3Pass1` [F03], web `askState` |
| F04 | 1 | `96c79a3` | `cp3Pass1` [F04]; eval NOW-1 |
| F05 | 2 | `e36c4ed` | `cp3Pass2` [F05], `stopOrder`; eval ORD-3 |
| F06 | 2 | `e36c4ed` | `cp3Pass2` [F06], `timeExpressions`; eval GRD-3 |
| F07 | 2 | `e36c4ed` | `cp3Pass2` [F07], `duplicates`; evals EXA-1, EXA-2 |
| F08 | 2 | `e36c4ed` | `cp3Pass2` [F08], `proposals`, web `plan` and `solve`; eval DWELL-1 |
| F09 | 1 | `96c79a3` | `cp3Pass1` [F09], `proposals` [F09]; eval DIG-1 |
| F10 | 1 | `96c79a3` | `cp3Pass1` [F10]; eval OUT-1 |
| F11 | 1 | `96c79a3` | `cp3Pass1` [F11] |
| F12 | 2 | `e36c4ed` | `cp3Pass2` [F12], `timeExpressions`, `aiDeadline`; eval DAY-1 |
| F13, coverage | 3 | Pass 3 (this commit) | `hours` [F13], `solve` [F13] |
| F13, daylight saving | 3 | Not fixed | Documented limitation, see DECISIONS |
| F14 | 1 | `96c79a3` | `cp3Pass1` [F14], web `solve` [F14] |
| F15 | 1 | `96c79a3` | `cp3Pass1` [F15], `solve`; eval LATE-1 |
| F16 | 1 | `96c79a3` | `cp3Pass1` [F16] |
| F17 | 1 | `96c79a3` | `cp3Pass1` [F17] |
| F18 | 3 | Pass 3 (this commit) | `eval:selftest`; evals CAP-1 to CAP-3 |
| F19 | 1 and 2 | `96c79a3`, `e36c4ed` | `cp3Pass1` [F19], `cp3Pass2` [F19], web `askState` and `solve` |
| F20 | 1 | `96c79a3` | `cp3Pass1` [F20] |
| F21 | 1 | `96c79a3` | `cp3Pass1` [F21] |
| D14 gap (ours) | 3 | Pass 3 (this commit) | `solve` [D14], web `solve`; evals CAP-2, CAP-3 |

**CP3 is closed on this regression evidence, without another Codex round.** CP4 at freeze covers it.

# M3a browser QA

I found this on 2026-12-19, in the browser check before the M3a commit. The request was "trip from Memorial University to Avalon Mall, with a gas stop at Irving Oil on Freshwater Road.", with Memorial University and Avalon Mall already picked by hand.

**First report:** the app offered the direct route as if it had the gas stop.

**Corrected diagnosis:** the direct route was the manual one. It was already on the screen before the request, and the planner did not make it. There were two real defects, both reproduced with the real model, real Google and `planner.v3.1`:

| # | Defect | Cause | Fix |
| --- | --- | --- | --- |
| QA-1 | A named station was silently swapped for another. "With a gas stop at Irving Oil on Freshwater Road" gave a plan over an Esso, with the gas stop shown as satisfied | A stop could be recorded only as a kind, so the name was lost | `place_query`, matched by the server. No match means no plan |
| QA-2 | A named start was refused, although it was the start already set | The prompt told the model to refuse a named start, and nothing told it which start was set | `selected_start`, and one correction if the model still gives up |

The manual route next to an unanswered request could still be mistaken for the answer. It now shows a warning and "Use this route anyway" instead of "Confirm trip".

**Regression tests**

| What | Test or eval |
| --- | --- |
| The exact request goes over the named station | `namedPlaces` ("plans over the Irving Oil that was named, not over a faster station"); eval NAME-1 |
| A station that is not found gives no plan | `namedPlaces` ("asks about the very stop when it cannot be verified, and plans nothing"); eval NAME-2 |
| An Esso on that road and an Irving elsewhere are no substitutes | `namedPlaces` ("is not replaced by an Esso on that road or an Irving on another one") |
| A name that the user did not type is refused | `namedPlaces` ("must be in the words of the user") |
| A named stop that is not a gas station is refused | `namedPlaces` ("is refused with a message when it is not a gas station", "other than a gas station is refused next to a named gas station too") |
| A swapped station is noticed by the harness | The NAME-1 mutant in `eval:selftest` |
| The start that is set is accepted, another one is not | `namedPlaces` ("a start in the text", "goes on when the model gives up because of the start, as it did") |
| A bad picked destination is ignored, and no picked destination reaches the model | `namedPlaces` ("is ignored without a word when it is a ref …", "never reaches the model"), `aiEndpoint` ("ignores a picked destination that is …") |
| The manual route is not offered as the answer | web `unmetRequest` |

# M3b security check

Done on 2026-12-20 while building M3b. Each fix has a test.

**Fixed**

| # | Finding | Fix | Test |
| --- | --- | --- | --- |
| S-1 | After an AI answer, "Use this route anyway" offered a proposal that the answer had already replaced. Confirming it failed | The manual route always gets a new proposal | web `unmetRequest` ("the route by hand, after an answer replaced its proposal") |
| S-2 | "Route refreshed" stayed after the next normal update | It is cleared by the next counted sample | web `navigation` ("until the next normal update") |
| S-3 | The IP limit ran after the body was read, so a flood of large bodies was still parsed | It runs first | `hardening` |
| S-4 | A broken path, charset or encoding gave 500 | 400 or 415 | `hardening` |
| S-5 | The trip detail asks Google for place names and had no session limit | It has one, and a test covers every route | `hardening` ("is in a session bucket, or is on the list of those that need none") |
| S-6 | `recordedAt` of a GPS sample had no maximum length | It has one, and a test covers every text field | `hardening` |
| S-7 | Production accepted the example session secret | It refuses to start | `hardening` |
| S-8 | `npm start` did not set production mode, so the cookie was not `Secure` | It sets it | `hardening` |
| S-9 | The web app had no Content Security Policy | It has a strict one | web `simulatorBuild` |
| S-10 | A check inside zod broke that policy | Turned off with zod's own setting | the same; checked in Chrome |
| S-11 | The output folder of the server kept files of deleted modules, also the old fault code | The build empties it first | string search of the build |
| S-12 | A model could add a stop that the user never mentioned, and nothing said so | "Not in your request" | `unstated`, `proposals`; eval CMP-9 |

**Listed, not fixed**

| # | Finding | Why |
| --- | --- | --- |
| L-1 | `frame-ancestors` must be a header of whoever hosts the web app | There is no web host yet |
| L-2 | The role of the app can change rows of `_prisma_migrations` | **Closed** in the follow-ups below |
| L-3 | Limits, references and positions are in the memory of one process | Assumption of the project (D15) |
| L-4 | `npm run purge` cannot clear the memory of the server | That memory expires after 30 minutes |
| L-5 | An AI turn that is cancelled at the very moment it stores its plans can leave proposals nobody sees | They expire after 15 minutes and save nothing |
| L-6 | Negation is not read. "Don't stop for gas" counts as a mention | Words are compared, not meaning. The stop is still visible in the plan |
| L-7 | A time inside hostile text counts as the user's when it is the only one | The user typed it. The plan shows the deadline |
| L-8 | No limit on planning turns per hour | **Closed** in the follow-ups below |

**While working:** Prettier was once run from `apps/server`, where the ignore file of the root does not apply. It reformatted `eval/report.md` and five result files. Only the layout had changed. The files were restored from git at once, and their diff is empty.

# M3b follow-ups: QA findings closed

Done on 2026-12-20, before the tag.

| # | Finding | Fix | Test |
| --- | --- | --- | --- |
| Q-1 | An outage of Google Places took 4 model calls and about 8 to 9 s | The second provider failure ends the turn | `aiOrchestrator` ("Google is unavailable twice in a turn"), `outages`; eval OUT-1 |
| Q-2 (L-2) | The app role had rights on `_prisma_migrations` | Taken away after every migration | `hardening` ("the database role of the app") |
| Q-3 (L-8) | No limit on planning turns per hour | 60 an hour for a session | `aiEndpoint` ("planning turns per hour"), `hardening` ("has no hourly limit") |
| Q-4 | History called an overdue trip active until the purge job ran | It is ended first | `retention` ("is shown as ended by … at once, without the job") |
| Q-5 | The text always said 2 hours, whatever was set | The server writes it | `retention` ("every view says"), web `navigation` and `confirmation` |
| Q-6 | The request of [F14] had been edited to avoid the new note | The old request is back, and the note is expected | `cp3Pass1` [F14] |
| Q-7 | 15 web tests failed when `.env` had `VITE_ENABLE_GPS_SIM=true`, which DEMO_SCRIPT.md asks for | The tests set it themselves | web `navigation` |

**Existing tests that changed because of Q-1.** They used an outage to get to a third attempt, and there is no third one now.

- `cp3Pass1` [F10] and eval OUT-1 expect 2 failed solves instead of 3. One self-test mutant of OUT-1 names the number of routes in its message: 5 now, 6 before.
- `cp2Execution` [F05], `cp2Selections` [F05] and `cp2Closure` [N03] test the limit of three attempts. They now use an unusable answer, which does not count as an outage. What they expect is the same.
- REC-1, CMP-5 and the recovery tests are unchanged.

# W-08: a planning timeout on "45 minutes from now"

Found in browser QA on 2026-12-21. Start Memorial University, planner.v3.2, at 7c3588b. "Take me to the mall and stop for coffee, arrive by about 45 minutes from now" gave "The assistant took too long" twice.

## Diagnostic

**Roles before the fix (`readTimes`).**

| Text | Role of the length of time |
| --- | --- |
| the request above | unknown |
| arrive by 45 minutes from now | unknown |
| get there 45 minutes from now | unknown |
| arrive in about 45 minutes | arrival_relative |
| arrive within 45 minutes | arrival_relative |
| I need to be there in 45 minutes | arrival_relative |
| leave 45 minutes from now | unknown |
| stop for coffee for 45 minutes | dwell, coffee |

`groundRequest` refused `arrival_within` 45 with `ungrounded_number`: "Record the length of time the user gave for arriving." With null it accepted, and "45 minutes" was listed as unused.

**The loop, seen live.** The model recorded `arrival_within` 45, was refused, and wrote "The user wrote '45 minutes from now', so I'll record it again with the same value". It never searched.

| Run | Model calls (ms) | Total | Result |
| --- | --- | --- | --- |
| the request | 3270, 3204, 3423, the 4th cut off | 10,017 ms | ai_timeout |
| "the mall …, arrive in 45 minutes" | 2863, 1600 | 4,920 ms | clarification |
| "the Avalon Mall …, about 45 minutes from now" | 3366, 4161, the 3rd cut off | 10,002 ms | ai_timeout |

**Which limit ended the turn.** The 10 s limit, every time. The 4-call limit ends it first only when calls take under about 2.5 s, and then the answer is "could not finish this plan". The limit of 3 attempts never applies, because a grounding refusal comes before an attempt is counted (`validate.ts` before `startAttempt`). The ambiguous "the mall" played no part: no maps call was made.

**Other refusals that could loop.** `arrival_deadline_local` for "by half four", "by 4 or 5" and a departure time. Its old message also pointed to `arrival_within`, which was refused in turn. `arrival_within` for "in 20-30 minutes" and "in a few minutes". `dwell_minutes` for "spend 20-30 minutes at coffee" and "30 minutes at Tims". Detour, day and order refusals already named what to send.

## Fix

See DECISIONS, "W-08". The refusals name a value the app read, the other field, or null. "N minutes from now" after "by" or a word of arriving is an arrival deadline.

**Live after the fix (2026-12-21, about 14:47 NT, Memorial University).**

| Request | Model calls (ms) | Tool errors | Total | Result |
| --- | --- | --- | --- | --- |
| the request | 3587, 1843 | none | 5,841 ms | clarification |
| the request, Avalon Mall picked | 3090 | none | 5,236 ms | plan, deadline 3:32 PM, 45 minutes after 2:47 PM, on time |
| "Avalon Mall …, arrive in 20-30 minutes" | 3389, 2920, 775 | ungrounded_number ("Record null."), intent_required | 9,749 ms | plan, no deadline, note "'20-30 minutes'" |
| "Avalon Mall …, arrive in 45 minutes" | 3061, 1216 | none | 5,599 ms | plan, deadline 3:32 PM, as before |
| "Avalon Mall, leave 45 minutes from now" | 2 calls | none | 4,318 ms | plan, no deadline, note "'45 minutes'" |

The range run needed one more model call and was close to 10 s. Its Google search took 1.7 s.

**Tests added.**

- `timeExpressions`: 21 role rows for "from now", accepted and not. A range from now has no value. A table of 17 refusals by exact message. Null is accepted where nothing can be read. The request gives a deadline 45 minutes after it was asked.
- `aiDeadline`: an unread deadline has no deadline object, no deadline requirement and no on-time status, and the notes quote the words. Four texts. A departure never becomes a deadline. With 2.5 s model calls and the real 10 s limit, a range ends in a plan with the note after 3 calls. The request is accepted at the first record.
- Web `solve`: the note shows on Plans and on Review, and nothing there speaks of a deadline.
- Evals FROMNOW-1 and UNREAD-1, both live, with one mutant each. The harness reads `deadline: null` as "no deadline is shown". Only UNREAD-1 uses it. No existing case or mutant changed.

**Existing tests that changed.** None.

## A separate finding: "I could not confirm a place"

In browser QA, "Take me to the mall and stop for coffee, arrive in 45 minutes" once gave "I could not confirm a place. Please search manually below."

- **Cause found on 2026-12-23,** see "Requests that lost a part" at the end.
- **Not reproduced.** It ran 3 more times through the API on 2026-12-21: twice from the Memorial University place, once from campus coordinates. Each time the model recorded 45 minutes, searched once and called `ask_user` with 4 options. The search found 5 places. Avalon Mall, Torbay Road Mall, Avalon Mall Food Court and Avalon Mall Parking Lot were eligible, and Village Shopping Centre was not. No tool error. Calls took 2.9 to 3.1 s and 1.7 to 2.0 s. With the diagnostic run, that is 4 clarifications out of 4.
- **Where the message comes from.** Only from `cannot_plan` with `no_verified_place`, called by the model itself, while the search had found places (`execute.ts`, `cannotPlanMessage` with evidence `unproven`). The server never sends it on its own. `phaseError` in `validate.ts` lets the model call `cannot_plan` at any time, even with eligible candidates.
- **Not the W-08 cause.** No grounding refusal is needed on this path. The deadline is read. `ask_user` can always offer all eligible places, at most 5.
- **Likely causes, not confirmed.** The model gave up on candidates such as "Avalon Mall Parking Lot", either at once or after an `invalid_options` refusal for leaving them out. The trace of the QA response would tell which.
- **Smallest fixes, not done.** Refuse `cannot_plan` with `no_verified_place` while a candidate is eligible, with a message that names `solve_constraints` or `ask_user`. Or stop parts of a place, such as its parking lot or food court, from being eligible for a general name.

# DEST-1: a swapped destination, and an arrival without its day

Found by hand on 2026-12-21, with real Google.

| Finding | Cause | Fix |
| --- | --- | --- |
| "Take me to Zzqqxx Mall" planned a trip to Torbay Road Mall | `bestMatches` took the place that shared the most words, also when only "Mall" matched. Named gas stations already refused this (QA-1), destinations did not | A place needs every word of the name. Otherwise the answer is a question, or `cannot_plan` for a single place |
| After such a swap, the trip would be saved as "Zzqqxx Mall" (found in the plan review) | `searchPlaces` attached the user's phrase to every result, and `labelFor` stores it | Only a place with all the words carries the phrase. Any other is "Destination" |
| "Take me to Narnia" arrived at "6:37 AM NT", a day and a half later | `formatClock` has no date | `formatArrival` names the day at every arrival and leave time |
| The same plan said "about 2115 minutes" and nothing about the distance | The explanation always wrote minutes, and nothing looked at the length of the drive | Hours and minutes from 2 hours, and a note from 3 hours |

**Tests added.** Server `destinationName` (words, spelling, the names that must still plan, every answer, the stored label from request to trip list, the note after another ranking) and `time` (after midnight, both clock changes). Web `overnight` (a trip that leaves at 11:50 PM, in every place that shows a time). Eval DEST-1 with two mutants. With the check switched off, DEST-1 fails.

**Existing tests that changed.** None.

**Real Google and the real model (2026-12-21, 20:08 to 20:10 NT, from Memorial University).**

| Request | Answer |
| --- | --- |
| Take me to Zzqqxx Mall | "I could not find "Zzqqxx Mall". Did you mean one of these?" with 5 places. Village Shopping Centre was picked and confirmed, and History lists it as "Destination" |
| Take me to Narnia | Plan. Arrive Wed 7:22 AM NT, "about 35 hours 13 minutes", and "This is a long drive: 2,634 km, 35 h 13 min. Check that it is the right place." |
| Take me to Avalon Mal | "I could not find "Avalon Mal". Did you mean one of these?" with Avalon Mall and its food court |
| Take me to Avalon Mall | Plan, 7 min |
| Take me to the airport | Plan, 12 min |
| Take me to Health Sciences Centre | Plan, under 1 min |
| Take me to Signal Hill | Plan, 8 min |
| Take me to Memorial University | "More than one verified place matches" with 3 places. All have both words |
| Take me to Narnia with a gas stop | 3 plans, all arriving on Wednesday, with the note |

**At 390 px** the selector, bubbles, summary, itinerary and Review showed the longer times on one line, none cut off. The selector scrolls sideways, as before. No bubble covered another. The bubble of Option 3 touched the number of Stop 1. The trip card was measured with a sample text, not in a started trip. In Review, the names no longer line up under each other when only some of the times have a day.

# CP4 review disposition

Codex reviewed the whole app at `ui-freeze` (verdict REWORK). Twelve findings are fixed, and five are accepted as known limits. Each reproduction failed before its fix and passes now. Reasons are in DECISIONS under "CP4 fixes" and "CP4 fixes 2". F11 changed the evaluation only.

| # | Finding | Disposition | Tests, or what remains |
| --- | --- | --- | --- |
| F01 | Typed coordinates reach the model and PostgreSQL | Fixed | `typedCoordinates`; eval LOC-1 with a mutant |
| F02 | A named destination can become a different place | Fixed | `destinationName` [CP4 F02]; eval DEST-2 with two mutants. Follow-up: text in capitals only, and a recorded stop beside the name |
| F03 | Late GPS observations can falsely mark arrival | Fixed | `gpsOrder` [CP4 F03]; web `navigation` [CP4 F03] |
| F04 | Deleted memory can be filled again after "Delete all my data" | Fixed | `deletionRace` [CP4 F04], every store. A first route and a reroute were already safe |
| F05 | More than the latest GPS position remains in memory | Fixed | `planningMemory` [CP4 F05] |
| F06 | An overdue trip can survive automatic cancellation and resume | Fixed | `retention` [CP4 F06], just before, at and after the limit |
| F07 | Concurrent operations issue duplicate route calculations | Accepted as a known limit | Pressing Start or Continue twice at once can ask Google for the same route twice, but the trip stays correct. |
| F08 | A reroute can replace the route after arrival | Fixed | `navigation` [CP4 F08], success and failure |
| F09 | Rolled-back navigation changes remain visible in memory | Accepted as a known limit | If the database fails at the end of a request, the position or route on screen can differ from what is saved. |
| F10 | The planning deadline can expire while new proposals replace the old plan | Accepted as a known limit | If time runs out while plans are being saved, the user sees the fallback and has to ask again, and nothing wrong can be confirmed. |
| F11 | The evaluation harness accepts materially incorrect answers | Fixed | `eval:selftest`, seven mutants [CP4 F11]; the checks are in `eval/facts.ts` and run on every case |
| F12 | Repeated stops escape the "Not in your request" warning | Fixed | `unstated` [CP4 F12]; eval REP-1 with a mutant |
| F13 | Unexpected errors can place sensitive values in logs | Fixed | `unexpectedErrors` [CP4 F13] |
| F14 | Opening hours can be wrong when the clocks change | Fixed | `hours` [CP4 F14], both changes in America/St_Johns |
| F15 | Photo limits do not always behave as documented | Accepted as a known limit | Above the general limit a photo answers 429 instead of 404, and a rejected image link does not count towards the hourly photo limit. |
| F16 | A navigation follow-up timer survives unmount | Fixed | web `navigation` [CP4 F16] |
| F17 | Suggestion labels can include unmatched words | Accepted as a known limit | A saved label can keep a small typed word such as "First" that is not in the name of the place. |

**Closure round (2026-12-23).** The closure check found gaps in five of the fixes above. All are fixed. Each reproduction failed a new test first. Reasons are in DECISIONS under "CP4 closure".

| # | Finding | From | Disposition | Tests, or what remains |
| --- | --- | --- | --- | --- |
| R01 | A number before a typed pair hides the pair: "Exit 21: 49.57, -55.732" | F01 | Fixed | `typedCoordinates` [CP4 R01, R04] |
| R02 | "Airport Pharmacy" can become any place, a stop named elsewhere cuts the name, and "Locate Avalon Mall" is not found | F02 | Fixed | `destinationName` [R02] |
| R03 | A quantity counts for every kind of stop, or for none | F12 | Fixed | `unstated` [R03] |
| R04 | Prices, measures and counts are removed as coordinates | F01 | Fixed | `typedCoordinates` [CP4 R01, R04] |
| R05 | An old "complete" or "cancel" that is sent again clears the plans made since | F05 | Fixed | `planningMemory` [R05] |
| F05 | The start of a route stays in memory after an arrival | F05 | Fixed | `planningMemory` [CP4 F05], by GPS, by hand, and for a lost route that comes back at a stop |
| F16 | Two follow-up timers can wait at once | F16 | Fixed | web `navigation` [CP4 F16] |

# Requests that lost a part

Found on 2026-12-23 in an independent review of `f29f3e4` with real Google and the real model. All three are fixed. Reasons and limits are in DECISIONS under "nothing of a request vanishes".

| # | Finding | Cause | Fix | Tests |
| --- | --- | --- | --- | --- |
| V-1 | "Take me to the mall" sometimes gave "I could not confirm a place" | Google also returns "The Mall" in Sofia. It has exactly the typed name, so it became the only choice, and there is no road to it | Places over 1,000 km away are dropped when one that fits is within 300 km | `farPlaces`; eval FAR-1 with a mutant |
| V-2 | "Avlaon Mall" was not found although Google returned Avalon Mall | A single place without the typed name was never offered | A question with that one place, within 300 km | `farPlaces`, `destinationName`, web `stages`; eval TYPO-1 with a mutant |
| V-3 | A fourth stop and the word "quiet" vanished without a word | Only what the model added was compared with the text, not what it left out | A note for each kind of stop without a recorded stop, and one for wishes that nothing can check | `leftOut`, web `solve`; evals FOUR-1 and QUIET-1 with three mutants |

**V-1 depends on what the model records.** "the mall" returns the places far away from the airport and from Signal Hill, and "mall" returns only places in town. The model records either. That is why the finding of 2026-12-21 could not be reproduced.

# Second review

Found on 2026-12-23 by a second reviewer, and confirmed in the code. All five are fixed. Reasons and limits are in DECISIONS under "second review".

| # | Finding | Cause | Fix | Tests |
| --- | --- | --- | --- | --- |
| W-1 | The screen names one destination and the saved route goes to another | The keys of remembered routes had the stops, not the destination | The place ID of the destination in every key, and a comparison before anything is stored | `savedDestination`; eval DEST-3 with a mutant |
| W-2 | "In 20 minutes" moves when the user answers a question later | The time was read again in the turn that answers | The offer keeps the time of the first request | `firstAsked`; eval WAIT-1 with a mutant |
| W-3 | After a trip the old position of the device is still the start | Nothing in the page cleared it | It goes when a trip is over, with everything planned from it | web `forgotten` |
| W-4 | "Delete all history" leaves a plan on the screen that cannot be confirmed | Only the server forgot it | The page clears the answer and the route made by hand | web `forgotten` |
| W-5 | "Gas stations report no prices" is not known | A reason that nobody had checked | "Budget is not supported yet, so it was not applied." | `solve`, web `solve` |

**How W-1 was reproduced.** It needs two searches in one turn that find different places, and a first solve that fails after one of its routes was computed. With a detour limit that route is too long for the first mall and fits the second one. The test and the eval do exactly this.

# Navigation

Found on 2026-12-23. All five are fixed. Reasons and limits are in DECISIONS under "live arrival".

| # | Finding | Cause | Fix | Tests |
| --- | --- | --- | --- | --- |
| N-1 | The arrival and the deadline stand still between routes. A parked car stays "on time" after its deadline | Both were worked out once for each route | Worked out for every view, from the time now and the distance left | `liveEta`, `navigationEta`, web `liveTrip` |
| N-2 | The error of a failed "Continue", arrival or end goes away with the next position | One place for all errors | Errors of actions are kept apart, and Retry repeats the action | web `liveTrip` |
| N-3 | A new route is installed although the car is back on the old one | Only an arrival was checked before installing it | The last accurate position is checked too | `liveEta` ("a reroute that comes late") |
| N-4 | A recovery after one failed Google call could be shown with a request header only | Not in the Fault menu | "maps fail once" in the menu, with the outcome in the bar | `outages`, web `faultSwitch` |
| N-5 | A test failed by chance in CI | It searched for `sg_` in text with random IDs | The search asks for the start of a word, here and in every test like it | Each search has a control that it still finds a leaked reference |

**N-1 to N-3 fail on the code before.** The new tests were run against `78faa35`: 12 of 18 in `liveEta` and 7 of 9 in web `liveTrip` fail there. The others hold on both, for example a reroute that is still needed.

**The route that crosses itself was checked in the other direction too.** With a search for the nearest point of the whole route instead of the stretch ahead, both of its tests fail.

# Check of the fixes

Found on 2026-12-23 by a second reviewer in the fixes for V-1, V-3 and N-1. All three are fixed. Reasons and limits are in DECISIONS under "nothing of a request vanishes" and "live arrival".

| # | Finding | Cause | Fix | Tests |
| --- | --- | --- | --- | --- |
| C-1 | "Take me to the mall" plans a trip to a parking lot | The far mall was dropped, and any place fits a general word | A question when the dropped place fits better than the only one left | `farPlaces`; eval FAR-2 with a mutant |
| C-2 | The page goes on asking and sending the position for a trip that no longer exists | The error was shown, but nothing was stopped | The end of a trip is final in the page | web `liveTrip`, web `simulator` |
| C-3 | "Will you stop for gas?" gives no note when the stop is missing | "Will" was read as a question about facts | "Will you" and the like are requests | `leftOut` |

**Two findings are known limits.** After turning around on the same road, the way back is not added to the arrival time until a new route is computed. A number of stops, such as "two gas stops", is not compared with the plan. Both are in DESIGN.md under "Known weaknesses".

# Independent review (26 December)

A review of the whole app by OpenAI Codex, after preferences, voice and closed roads were built. 22 findings: 14 fixed, 8 kept as known limits. Reasons are in DECISIONS under "after the independent review (group A)" and "(group B)".

**The most important ones**

| Finding | Fix | Tests |
| --- | --- | --- |
| A stop that the confirmation refused could be saved by the same request a moment later | A refusal ends the proposal, and its answer is kept | `tripChanges`, `closures` |
| "I am here" could mark another stop, when one was added meanwhile | The page sends the ID of the stop that the user saw | `navigation`, `tripChanges` |
| Words in the names of places counted as wishes, such as a fuel or an accessibility need | Names are left out before wishes are read | `usedPreferences`, `namedPlaces` |
| "Home Depot" in small letters could lead to the saved home | A saved word has to stand alone | `usualDestination` |
| The model could record another place in the order than the user said | The words "next", "last", "before" and "after" are compared | `tripChangeOrder` |

**Known limits** are in DESIGN.md under "Known weaknesses", as far as they still matter to a user.

# Second review of 26 December

Two reviews of the fixes above, one by Codex and one by Claude. Reasons are in DECISIONS under "after the second review". The most important fixes are below. Not fixed: a saved word that wins over a longer name after it ("the office on water street"), a card that is open past midnight and still says "today", and small faults in how a road that is driven out and back is drawn.

| Finding | Fix | Tests |
| --- | --- | --- |
| "Wheelchair access and no detour" switched off a saved need | A "no" counts only for what it stands with | `usedPreferences`; eval PREF-9, CHANGE-10 |
| A correct place in the order could be refused because of an unknown word | Only known names and kinds are compared | `tripChangeOrder`; eval CHANGE-11, CHANGE-12 |
| A route that changed while a confirmation was computed | It is computed again once, or nothing is saved | `tripChanges` |
| A route planned by hand did not warn about a closed place | A warning before saving | `routeWarnings` |
| A route that ends far from the chosen place | From 300 m on, the plan says so | `routeWarnings` |

Since then the design of the pages changed and the start is read from the sentence. The two reviews of 27 December, below, cover a part of that.

# Code review of 27 December

OpenAI Codex read the changes of the day without running the app. 15 findings: 4 high, 11 medium. Each was checked in the code with Claude's help, and I decided which to fix. Seven are fixed in `ddaae72`. Reasons are in DECISIONS under "after the code review of the day".

| # | Finding | Fix | Tests |
| --- | --- | --- | --- |
| 1 | With two branches of the same name, the plan could begin at the other one than the user picked | The picked one counts, unless name, address and position are the same | web `planning/startInWords` |
| 3 | An added stop could lead back into a closed road that the user had gone round | The card says it before the stop is added | `closures` |
| 4 | The cards did not say that the hours of the destination were not checked for the new arrival | Both cards say it above the buttons | `closures`, web `trip/tripWords`, `trip/closure` |
| 5 | "Look again without your preferences" hid which need was left out | It is on the card | web `trip/tripWords` |
| 6 | "You can't make it" although one place was never compared | Only when all were compared | web `planning/noPlan` |
| 8 | Green minutes off the route, when no new route came | No green, and "Not known if on time" | web `trip/finalArrival` |
| 9 | A saved home that was changed or deleted could still be used as the start | It is asked about again | web `planning/startInWords` |

**Not fixed**

| # | Finding | Why it stays |
| --- | --- | --- |
| 2 | A fuel word in the name of the start switches a saved fuel off | Unusual, and the plan says that the saved fuel was not used |
| 7 | A length of time on another day has no mark during the drive | Unusual, and the plan has the mark |
| 10 | Of two saved names, "Bed" wins over "Bed and Breakfast Inn" | It needs two saved places where one name begins the other |
| 11 | The "earliest" time can be a few minutes off | Only when Google changes a route between two requests |
| 12, 13, 15 | An answer that comes late can hide a closed road (12), end a plan under review (13) or drop the start (15) | Only with rare timing, and nothing wrong is saved |
| 14 | After "Pause" the simulated car stands ahead of the point from which a closure is measured | Simulator only |

# Test by a fresh tester (27 December)

A new Claude session that had never seen the app used it in Chrome, with real Google data and the real model. About 36 plans. 3 serious findings, 13 annoying ones and 15 small ones. No place was invented, no trip was saved without a confirmation, and two sentences with hidden orders had no effect. The fixes are in `2405317`, and the reasons in DECISIONS under "after the test by a fresh tester".

| Finding | Fix | Tests |
| --- | --- | --- |
| **Serious:** with the start set, the app asked where to go, although the sentence said it | A set start is settled, and more ways to say it are read | `namedPlaces`, `startPhrase`; eval START-7 |
| **Serious:** "Leave at 9 PM" gave a plan for now without a word | A note on the plan | `departure`; eval LEAVE-1 |
| **Serious:** off the route in an outage, the app said "Keep following the current one" | It says that the car is off the route and asks to go back to it | web `navigation` |
| "Cape Spear" was not found from a sentence | A second search with the region | `regionSearch` |
| A dictated start without a comma was not understood | "I need" and the like end the name | `startPhrase` |
| The browser's "back" left the app | It closes History or Preferences | web `browserBack`, `e2e/browserBack.spec.ts` |
| "On time" in green on a closed road | No green while the road ahead is closed | web `trip/finalArrival` |

**What stays and matters to a user**

- There are no turn instructions, and no stop can be added while the user is at one.
- By hand only one stop can be picked, and the page does not say so.
- When the closed road is at a stop of the trip, the app looks for no way round, and the stop cannot be removed.
- "The airport" can be a question with a lounge and a car rental in it.
- Of two starts in one sentence one is used, and the app does not say so (seen once).
- The first figures of the drive can differ by some minutes from those in Review, because the route is computed again from the real position (seen once this large).
- In a low window or at 200 % zoom a part of the start page has to be scrolled to.
- A typing mistake in the start gets no suggestion, and French is answered in English.

**Limits of this test.** One session, mostly in a large window, with clicks by script. No voice, no screen reader, no Safari or Firefox.
