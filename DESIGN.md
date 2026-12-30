# Design

Wayfinder turns one sentence into a trip of up to 3 stops, and then navigates it. Another sentence can add a stop on the way. **The model records and proposes. Server code checks, computes and saves.** The model never gives a place ID, a coordinate or a travel time, and it has no tool that saves.

## The system

```mermaid
flowchart LR
  subgraph browser["Browser: untrusted"]
    web["React app"]
    speech["Speech recognition of the browser"]
  end
  subgraph server["Express server: trusted code and secrets"]
    api["REST API: session, origin check, rate limits, schemas"]
    start["Start in the sentence: code only"]
    orch["Orchestrator: limits and 10 s deadline"]
    tools["Tool registry and validation"]
    solver["Solver"]
    change["Added stop: one sentence, then code"]
    trips["Proposals, trips, navigation, closed roads"]
    prefs["Saved preferences"]
    model["Model adapter"]
    maps["Maps adapter: cleans names"]
  end
  subgraph data["Database"]
    pg[("PostgreSQL")]
  end
  subgraph outside["Providers: answers are untrusted"]
    claude["Anthropic: Claude"]
    google["Google Maps Platform"]
  end
  speech -->|"words into the text field"| web
  web -->|"text, position, choices"| api
  api --> start
  api --> orch
  api --> trips
  api --> change
  api --> prefs
  start --> maps
  orch --> model
  model <-->|"tool calls are untrusted"| claude
  orch --> tools
  prefs -->|"added in code, not told to the model"| tools
  prefs --> change
  tools --> solver
  tools --> maps
  solver --> maps
  change --> model
  change --> maps
  change -->|"stop to propose"| trips
  trips --> maps
  maps <-->|"names are untrusted"| google
  tools -->|"plan to propose"| trips
  trips -->|"app role, rows only"| pg
  prefs --> pg
  web -.->|"map tiles, browser key"| google
  classDef untrusted fill:#fde2e2,stroke:#b42318,color:#111111
  class web,speech,claude,google untrusted
```

Red parts are untrusted: the user's text, all model output, and every text from Google. Each crosses a check first.

## One planning turn

```mermaid
sequenceDiagram
  actor U as User
  participant W as Web app
  participant S as Server
  participant M as Claude
  participant G as Google
  participant D as PostgreSQL
  U->>W: Drive me to the mall, and I need gas on the way
  W->>S: POST /ai/plan-turn
  S->>D: Load saved preferences
  S->>M: Request without links, emails or coordinates
  M-->>S: record_intent, search_places
  S->>S: Check schema and the user's words
  S-->>W: Step: what was understood
  S->>G: Search for the destination
  G-->>S: Two malls fit
  S-->>W: Step: the places found
  S-->>M: References, names and addresses
  M-->>S: ask_user
  S-->>W: Question with both malls
  U->>W: Picks one
  W->>S: Same text with the choice
  S->>M: Request with the choice
  M-->>S: record_intent, solve_constraints
  S->>G: Stops, matrix, real routes
  G-->>S: Figures
  S->>D: Store proposals and digests
  S-->>W: Plan and alternatives
  U->>W: Confirm
  W->>S: POST /proposals/:id/confirm with digest and key
  S->>D: Save trip, consume proposal
  S-->>W: Trip saved
```

## Orchestration

| Tool                | Arguments                                                                                                                                                                                                                                                                | What it may do                                                            |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| `record_intent`     | `destination_query`; `stops` with `category`, `strength`, `place_query`, `dwell_minutes`; `order_fixed`; `arrival_deadline_local`, `deadline_day`, `arrival_within`, `deadline_strength`; `accessibility`; `fuel_type`; `max_detour_minutes`; `objective`; `unsupported` | Record the request once. Values must match the user's own words           |
| `search_places`     | None                                                                                                                                                                                                                                                                     | Search for the recorded destination. Returns up to 5 references           |
| `solve_constraints` | None                                                                                                                                                                                                                                                                     | Run the solver and end the turn                                           |
| `ask_user`          | `option_refs`, 2 to 5                                                                                                                                                                                                                                                    | Ask which destination, with all that fit, and end the turn                |
| `cannot_plan`       | `reason`, one of three                                                                                                                                                                                                                                                   | End the turn without a plan                                               |
| `record_change`     | `category`, `place_query`, `placement`, `anchor_category`, `anchor_query`                                                                                                                                                                                                | Record one stop to add to a trip under way. Not part of the planning loop |

**The loop.** The model calls tools, the server validates and runs them, and the results go back until a tool ends the turn. When no place has the name the user typed, the server asks by itself.

| Limit                       | Value                                                  |
| --------------------------- | ------------------------------------------------------ |
| Time for the whole turn     | 10 seconds                                             |
| Model calls, tool calls     | 4 and 8                                                |
| Attempts for each operation | 3                                                      |
| Provider outages            | The second one ends the turn                           |
| Repeated model call         | Once, if the error is temporary and 3 seconds are left |

**The deadline** is raced against the work, so a provider that ignores the cancellation cannot delay the answer. A late result is dropped.

**The fallback** keeps the user's text and offers planning by hand, which uses no model.

**Early route work.** When the destination is settled, the server starts the direct route, the stop searches and the matrix while the model makes its next call. The solver takes the results over. Early work creates no proposal, and a changed request cancels it.

**Live steps.** With `Accept: application/x-ndjson` the server sends one line for each thing that is settled: what was understood, the destination, the direct road, the places for stops, the comparison. The answer is the last line. A step is a fact that code has checked, never the model's text. Nothing waits for a step, and a failed one cannot change the plan.

## Model and provider

I use `claude-sonnet-5-5` because it accepts strict tool schemas and I know the Claude models best. I did not compare it with other models. Claude Sonnet 5.6 came out on 21 December 2026, and I stayed with the version that all evaluations ran on. It sits behind a `ModelAdapter`.

| Parameter     | Value           | Why                                |
| ------------- | --------------- | ---------------------------------- |
| `max_tokens`  | 1024            | Answers are tool calls, not prose  |
| `tool_choice` | `auto`          | The model rejects forced choice    |
| `thinking`    | `between_tools` | It cannot be switched off          |
| `effort`      | `low`           | To stay inside 10 seconds          |
| Temperature   | Not sent        | The model rejects it               |
| SDK retries   | 0               | The orchestrator counts every call |

**Prompt strategy.** The prompt says that names and tool results are data, that the model never calculates, and how to tell must from prefer. What must hold is not left to the prompt: each rule that matters is checked again in code. A refusal tells the model which value to send, so that it can correct itself once and not loop.

**Versions** are Markdown files in [apps/server/src/ai/prompts](apps/server/src/ai/prompts), and the log names the version of each turn.

| Prompt     | Now                                 | Before                       |
| ---------- | ----------------------------------- | ---------------------------- |
| Planning   | `planner.v3.3`, since 29 December   | v1, v2, v2.1, v3, v3.1, v3.2 |
| Added stop | `trip-change.v3`, since 25 December | v1, v2                       |

**Schemas and checks.** Every tool is strict at the provider. The server checks again with zod, then compares times, limits, order and names with the user's text, and accepts only references from this turn and session.

**Prompt cache.** The tools and the system prompt are cached for 5 minutes. The user's text is not. The server makes one very small model call when it starts, so that the first user does not wait for the connection.

**Maps.** Google gives places, routes and traffic-aware times through one `MapsProvider`. A fake version serves the tests and the evaluation.

**A name that Google does not find** is searched once more with the region behind it (`SERVICE_AREA_REGION`, "Newfoundland and Labrador"). Without it Google found nothing for "Cape Spear". Only a place with the typed name counts, so what does not exist stays not found. There is no second search when the start is outside the service area.

## The start in the sentence

"From The Rooms to Signal Hill" fills the start field. When the text may name a start, the page sends it to the server 600 ms after the typing or speaking stops. Code reads the phrase and searches for it, before the model is asked. The page shows the result, and the user can change it.

- **Set without a question** only when the user typed the whole name and one place has it, or when all entries belong to one institution of which a town has one, such as a university.
- **Asked about:** a branch of a chain, several places, and a longer name than the one typed.
- "From here" is the position of the device, "from home" the saved place. A trip _to_ the live position is refused.
- **Dictated text needs no comma.** "From Memorial University I need gas" works, because a beginning such as "I need" ends the name.
- **A start that the user has set counts as settled.** Words about it that code cannot read do not stop the plan.

The model gets only the words that name the start, so that it does not take them for a stop.

## Constraint solving

A language model can be wrong about a sum without a sign of it. So every time, distance and comparison is code that a test can check.

- **Must and prefer.** A must removes a plan. A prefer only ranks it. A fact that Google does not report fails a must for a stop. For the destination, which the user chose by name, it gives a warning.
- **Candidates.** Up to 3 places for each stop. Those that miss a must for accessibility or fuel type are out first, and places that cannot be open come last. That gives at most 226 combinations of places and orders.
- **A stop by its name** must have every word the user typed in its name or address. A required one that is not found gives no plan. An optional one is left out with a note.
- **A stop that is none of the eight kinds,** such as a mall, is recorded as `other` with its name (added after the submission). It is searched for along the route, and once more around the start when nothing is found. If its main type at Google is one of the kinds, it gets that kind and its checks. Its visit counts as 20 minutes.
- **A named place that the model leaves out** goes back to it once. If it is still missing, the plan and the review page name it. Code finds it by words such as "take me to" and "stop at", and at the beginning of a list such as "Village Mall, coffee shop, Best Buy".
- **Matrix.** One matrix of estimates ranks all of them. Estimates only choose which real routes to compute, and are never shown.
- **Verification.** Real routes are computed for the best 3, and up to 5 if none fits. Opening hours must cover the whole visit. Unknown hours are allowed and flagged.
- **Objectives.** Fastest, shortest distance, accessible first, fewest stops. They compare in a fixed order, without weights. Changing the objective needs no model call.
- **Leaving now.** Every plan is for leaving now. A time of leaving is not used, and the plan says so: "9 PM wasn't used: the app can only plan for leaving now."
- **Result.** One plan, up to 2 alternatives, and why the others lost.
- **When nothing fits,** the answer says how many plans were evaluated and verified, which limits were in the way, and offers a dropped stop or a later deadline. Each option has a newly computed route. The page says "You can't make it" only when every place and every plan was compared. Otherwise it says "We found no way". An outage is never shown as "nothing fits".

## Preferences

- **Four kinds:** avoid tolls, fuel type, accessibility need, and up to 10 usual destinations such as "home". A preference is saved only when the user taps to save it, never guessed.
- **Code adds them** after the request was read and checked. The model has no tool for them and is not told about them. For "take me home" it gets a reference and the user's own word.
- **The request always wins.** A fuel type is used only for a trip with a gas stop.
- **Every plan shows** what came "From your preferences", with one tap to plan without it. When a required one leaves no plan, the answer names it.
- **"Prefer" may cost up to 3 minutes** under "Fastest" and "Fewest stops", and never the deadline. 3 is my choice and was not measured. "Always required" is a must.
- **Avoiding tolls** can only be preferred, because Google promises nothing. The plan says that it was not checked.

## Navigation

- The web app sends a position every 3 seconds. One less accurate than 50 m only moves the marker.
- **Off route** is 3 counted positions in a row more than 50 m away. **Arrival** is within 40 m of the end of the leg.
- **A reroute** keeps the stops and their order and goes on in the direction of travel. There are 30 seconds between attempts, and at most 10 for a trip.
- If Google fails, the old route stays and the app says so. Off the route it asks the user to go back to the shown route.
- **The colour of the minutes** says how the trip is doing against its deadline. They are never green off the route or with a closed road ahead, because the app cannot promise that time.
- **The arrival time is an estimate:** Google's driving time, scaled by the distance left, plus the planned minutes for each stop. The minutes to the next stop come from the same figures. Traffic is only as new as the last route.
- **The simulator** drives along the real route in development. A wrong turn uses real side roads that Google returns.

## Changing a trip on the way

"After the gas station, also stop at a pharmacy, but I still have to make my deadline" adds one stop during the trip. At most 3 stops can be ahead.

- **The model** gets one call, and one more to correct itself. It records the kind or the name of the stop and its place in the order: next, last, or before or after another stop. The server compares all of it with the user's words. Buttons do the same without AI, for next and last.
- **Code** searches along the current route, takes at most 3 places that are not known to be closed, and computes a real route for each from the current position. The earliest arrival wins. If even that misses the deadline, it is shown as a conflict, with the minutes late. Saved preferences count here too.
- **The card** says which opening hours were not checked again. When the route with the stop goes through a closed road, it says that too, before the stop is added.
- **The proposal** has the kind `change` and the trip's revision. The old trip goes on until the user confirms.
- **Confirming** computes the route again. When the deadline is now missed, the arrival is 5 minutes later or more, or only the new route goes through a closed road, nothing is saved and the user sees a new card. Otherwise one transaction saves the stop, the revision and the answer. If the user has arrived, driven on or ended the trip, the answer is 409 and nothing changes.
- **The limit** is 10 seconds up to the proposal. If the model fails, the buttons remain.

## Closed roads

Built, with a simulated closure. The closure is made by hand, and only on the development and the test server. Everything after it is real: the way round comes from Google, code checks it, and the user decides. There is no live source of closures. The server treats it like news from outside: it has a source, a time and a text that is shown but never trusted.

- **Finding a way round.** Google cannot avoid an area. So the server asks for the same trip through a point on the left and one on the right of the closed part, and code checks what comes back. A route must stay 25 m away from the closed part. A dead end or a needless loop is asked for once more.
- **Limits:** 200 m are closed, 4 requests and 10 seconds for a search, 3 searches for a closure.
- **The card** shows the extra minutes, the new arrival, the deadline, and which opening hours were not checked again. Until the user decides, the current route stays and its arrival says "if the road were open".
- **Taking it** works like an added stop: a proposal, a route that is computed and checked again, one transaction.
- "No way round was found" is not the same as an outage, and the app says which it is. It does not always find a way round that exists.

How the limits were measured is in [DECISIONS.md](docs/DECISIONS.md), "a way round a closed road".

## Voice

The browser turns speech into text, and the text goes into the same field as typed words. So spoken and typed requests get the same checks.

- **A request** is never planned by itself. The user reads the words and presses "Plan trip". Only the start is looked up before that, as for typed words.
- **A stop on the way** is sent and looked for by itself when a whole sentence was heard clearly. The answer is read out loud while "Speak answers" is on, which it is until the user turns it off.
- **Nothing is confirmed by voice.** A wrong word must not save anything. Everything also works by touch.
- The app stores no audio. The browser may send it to its own speech service: see [Security and privacy](docs/SECURITY_PRIVACY.md#voice).

What is missing is [below](#c-voice-what-is-missing).

## Data

| Tables                          | Content                                                                             |
| ------------------------------- | ----------------------------------------------------------------------------------- |
| `users`, `sessions`             | Random IDs. There is no login                                                       |
| `trips`, `stops`                | Status, times, counters, Google place IDs, the user's own words                     |
| `proposals`, `idempotency_keys` | Plans, added stops and ways round that wait for confirmation, and answers to repeat |
| `preferences`                   | What the user saved. For a usual destination the place ID and the user's word       |
| `eval_runs`, `eval_results`     | Evaluation with made-up inputs                                                      |

**Never in the database:** GPS positions, the text of a request, conversations, and Google's names, addresses, coordinates and routes. Positions and routes are in the server's memory for a limited time. Names are fetched again by place ID.

**Confirmation.** Every plan is an immutable proposal that lasts 15 minutes. It has a SHA-256 digest of what the screen shows. Confirming sends the digest back, so the saved trip is the one the user saw. An idempotency key makes a repeated request return the first answer. Trip, key and answer are written in one transaction.

### What is checked again, and when

| Moment                                                | Route                                                | Deadline                                       | Opening hours                                                 | Needs                                          |
| ----------------------------------------------------- | ---------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------- |
| Planning from a sentence                              | Computed                                             | Checked                                        | Each stop for the whole visit, the destination on arrival     | Checked                                        |
| Confirming a plan                                     | Not again. The plan is at most 15 minutes old        | Not again                                      | Not again                                                     | Not again                                      |
| Starting, at once or after "Save for later"           | New, from the position now                           | Checked again, shown in the driving view       | **Not again**                                                 | Not again                                      |
| Adding a stop: on the card, and again when confirming | New both times                                       | Checked both times                             | The new stop both times. The others not, and the card says so | Only saved ones, for the new stop, on the card |
| A way round: on the card, and again when taking it    | New both times, and it must stay off the closed part | Checked both times                             | Not again, and the card says so                               | Not again                                      |
| An ordinary reroute                                   | New                                                  | Checked again, with a warning when it is worse | Not again                                                     | Not again                                      |

"Needs" are accessibility and fuel type. A route picked by hand has no deadline and no needs, and it warns when a place is closed.

How long each thing is kept is in [Security and privacy](docs/SECURITY_PRIVACY.md#what-is-stored-and-how-long).

## Latency and cost

| Measurement                                                                                                                                                                   | Commit    | Maps | Sample              | Median       | Slow end              | Cost                        |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ---- | ------------------- | ------------ | --------------------- | --------------------------- |
| [Last full live evaluation](apps/server/eval/results/live-2026-12-29T15-59-51.265Z.json), planning                                                                            | `e5dc271` | Fake | 225 runs, 285 turns | 4.9 s        | p95 7.0 s, max 10.0 s | Mean at least $0.0100 a run |
| The same run, added stop                                                                                                                                                      | `e5dc271` | Fake | 15                  | 2.0 s        | p95 5.0 s             | Mean $0.0017                |
| [The full live evaluation before it](apps/server/eval/results/live-2026-12-28T00-20-30.699Z.json), planning                                                                   | `de29c80` | Fake | 180 runs, 225 turns | 4.1 s        | p95 5.8 s, max 10.0 s | Mean at least $0.0098 a run |
| The same run, added stop                                                                                                                                                      | `de29c80` | Fake | 15                  | 1.7 s        | p95 2.3 s             | Mean $0.0017                |
| [Gas and coffee, before](evidence/smoke/measure-planning-2026-12-23T08-53-05-597Z.json) early work and cache                                                                  | See note  | Real | 5                   | 6.9 s        | max 7.5 s             | Median $0.026               |
| Gas and coffee, with both: [round 1](evidence/smoke/measure-planning-2026-12-23T08-58-44-100Z.json), [round 2](evidence/smoke/measure-planning-2026-12-23T09-07-37-764Z.json) | See note  | Real | 5 and 5             | 5.6 s, 5.4 s | max 5.8 s, 5.5 s      | Median $0.008               |

"At least", because in each of the two evaluations one run ended before the model reported its usage. Google's cost is not in the table.

**Planning got slower between the last two evaluations:** from 4.1 to 4.9 s at the median and from 5.8 to 7.0 s at p95. The 36 cases that are in both runs got slower too, so the new cases are not the reason. The prompt and the code changed between the runs, and the files do not show the cause. 239 of 240 runs passed, and the one failure was a timeout. More: [TESTS.md](TESTS.md#figures-of-the-run-with-239-of-240).

Note: the files with real maps name no commit. They were added with the change they measure, in `f29f3e4` on 23 December, and were not repeated since. They leave out HTTP and the database. In the rounds with the cache it was warm. A turn that fills the cache costs about $0.019, which I worked out and did not measure.

**What Google cost.** Development with real Google data from 22 to 27 December cost CA$92.11 before tax: CA$57.70 for Routes and CA$34.41 for Places (Google Cloud billing, 27 December, 7:57 PM). I did not measure it for a single plan. The matrix is billed for each pair of places, and opening hours and fuel types put a place search into a higher price level. Next time I would compare fewer candidates in the matrix and set a budget alert on the first day.

## Key decisions

| Decision                                                                                             | What I gave up                                                                                      |
| ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| The model does not choose stops, because choosing is arithmetic over checked data                    | Taste and free wording. "Quiet" cannot change the choice, and "caffeine fix" is planned but flagged |
| Conversations are not stored, because the request text is the most sensitive data the app would hold | Follow-ups, and a way to look up what was typed when an answer was wrong                            |
| Google for map, places and routes                                                                    | Independence. There is no second provider when Google fails                                         |
| No Google content in the database                                                                    | Speed and offline history. Names need a new call                                                    |
| Live state in memory                                                                                 | A second server process, and the route after a restart                                              |
| Every plan needs a confirmation of exactly that plan                                                 | One more tap, and plans that expire                                                                 |
| One hard limit of 10 seconds                                                                         | Some answers that would have come later                                                             |
| The speech recognition of the browser                                                                | Control over where the audio goes, and Firefox, which has none                                      |

More of them, with dates, are in [DECISIONS.md](docs/DECISIONS.md).

## Known weaknesses

**Reading the request**

- Nothing proves that the model understood every request. The server compares words, not meaning.
- An accessibility need applies to every stop of a plan, not to one of them.
- When a stop is named, a plan can have only one stop of that kind. Nicknames such as "Timmies" are not found.
- Budget and scenic routes are not applied. The app says so.
- The note about left-out stops can miss an unusual wording, or a number of stops such as "two coffees". A name that was left out is noticed after words such as "take me to", "stop at" and "visit", but not in small letters after "via", "at" or "then".
- A stop whose name has a word for one of the eight kinds is checked as that kind. So "Cash Converters" and "Food Basics" are refused.
- The model may take a warehouse store such as Costco for a grocery store. Google lists it as something else, so it is then refused.
- A deadline it cannot read, such as "in 20-30 minutes", costs an extra model call. In each of the last three full live evaluations one of five such runs went over 10 seconds. A time of leaving such as "tonight around 9" can cost one too, and took 7.4 to 9.0 s.
- A word such as "Premium" or "Diesel" in the name of the start counts as a wish for that fuel. A saved fuel type is then not used, and the plan says so.
- A clarification is the only memory between requests. Before the trip starts, "add a coffee stop" is read as a new request.

**Planning**

- Everything is planned for leaving now.
- By hand only one stop can be picked.
- A trip that is saved and started later gets a new route, but the opening hours are not checked again.
- The best plan is only the best of those compared.
- Lowest fuel use is judged by distance.
- With "avoid tolls", plans are first compared by a matrix that does not avoid tolls, so a good one can be missed.

**On the way**

- There are no turn instructions, only the line and the next stop.
- A stop can only be added, not removed or replaced, and it must be one of the eight kinds. None can be added while the user is at a stop.
- An added stop is not checked against needs of the first plan, because they are not stored. A time in its sentence is not used. The card says both.
- Turning around on the same road does not count as off route, and the way back is not added to the arrival time until a new route is computed.
- A length of time on another day, such as "tomorrow in 20 minutes", is marked as not checked in the plan. During the drive there is no such mark.
- A reroute can make the trip miss its deadline. The app warns but does not ask first.
- After a way round, a later route can lead back into the closed part. The app says so but does not steer away.

**Running it**

- One server process holds the live state. A restart loses it.
- The app's database role can read and write every app table. The limit to one user is in the queries.
- The evaluation uses fake maps, so it says nothing about Google's data.

## Not built

### C. Voice: what is missing

- **A conversation.** Each sentence is a new question. "No, the other one" is not understood, and the user cannot interrupt an answer by talking.
- **A speech service of its own.** The server would send the audio to one service behind an adapter, so that it is the same in every browser and the user knows where it goes.
- **Voice for the rest:** choosing between plans, a closed road, directions.

First I would build the adapter for one spoken request, with the recognised text shown for correction as today.

### E. Arrival range

The app would show a range such as "4:10 to 4:20" instead of one time. The middle is today's estimate. The width would come from two sources: Google's own optimistic and pessimistic times for the route, and how the trip has gone so far, meaning planned against real minutes for the distance already driven. The label would say "prototype" and name the main reason for the width. First I would build it on simulated drives with a fixed seed and measure how often the range holds.

### F. Disruptions: a live source

F is built, with a simulated closure: [Closed roads](#closed-roads). What does not exist is a live source of closures. The code already keeps `simulated`, `user` and `provider` apart, but only the first can be made. A provider would sit behind an adapter and return closures with a source, a time and an area. Its text stays untrusted. The comparison with the route and the way round are built. First I would let the user report a closure ahead, because that needs no contract with anybody.

### G. Photos of signs

The user takes a photo of a parking sign or an entrance. A vision model returns typed fields only, such as sign type, hours and time limit, each marked unverified and with the words it read. The rules for tools apply: a strict schema and a server check. The user corrects and confirms the fields before they become a note on the stop. A note never outranks map data or road rules. The photo is deleted after reading, and its position data is removed first. First I would build parking signs, with a test set that includes unreadable and hostile images.

### H. Local knowledge

A small table would hold notes such as "the accessible entrance is on the north side", each with its place ID, source, date and author. After a plan is made, the server looks up notes by place ID. The page cites the source and date next to the note. If there is no note, or it is older than a set limit, the app says that it has no information. Notes are untrusted text, cleaned like place names and never given to the model. First I would build notes for ten places that I check by hand, and a test with a hostile note.
