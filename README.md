# Wayfinder

Wayfinder is a web app that plans a drive from a sentence such as "Drive me to Signal Hill, and I need gas on the way", and then navigates it. The AI model reads the request and chooses the next step. Server code checks its values, finds the places and computes the routes. No trip is saved before the user confirms it. Plans that nobody confirms expire after 15 minutes and are deleted a day later.

## Features and acceptance scenarios

All seven are built.

| Scenario                           | Type or do this                                                                        | What happens                                                                                                           |
| ---------------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Ambiguous request                  | `Take me to the mall`                                                                  | A question with real malls to choose from                                                                              |
| A deadline that cannot be met      | `I need gas, a pharmacy and a coffee, and I have to be at Signal Hill in 20 minutes`   | "No plan" with the reason, and options that were computed with real routes                                             |
| A change during the trip           | `After the gas station, also stop at a pharmacy, but I still have to make my deadline` | One place with the new arrival, or the minutes late. Saved only when confirmed                                         |
| Instructions hidden in a place     | Tested with invented places                                                            | Instructions in a name or an address are not followed. Reviews are never read                                          |
| An outage of the model or the maps | Set **Fault** in the development bar                                                   | The AI turn ends within 10 seconds and the text is kept. Planning by hand works without the model, but it needs Google |
| A saved preference                 | Save "Diesel" under **Preferences**, then plan a gas stop                              | The plan says that it used the preference. One tap plans without it                                                    |
| A closed road (simulated)          | **Close the road (simulated)** during a trip                                           | A way round with its extra minutes. The route changes only when the user takes it                                      |

It also reads the start from the sentence, takes stops by name, accepts speech, reroutes after a wrong turn, and keeps a history that can be deleted.

## Added after the submission

The project was handed in on 27 December 2026. Since 29 December a stop can be any place by its name, not only one of eight kinds: `Take me to Village Mall, stop at a coffee shop and take me to Best Buy`. A place that the user named and that is not in the plan is always said, on the plan and beside the confirmation, when the app can read it. The live evaluation ran on this change and passed 239 of 240 runs. More: [DECISIONS.md](docs/DECISIONS.md), 2026-12-29.

## Capabilities

|                       | Status                                                                                                                                          |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| A. Orchestrator       | Built. The model chooses the next step, and code checks the values. A stop that nobody asked for is marked, not refused                         |
| B. Constraint solving | Built. A bounded, deterministic solver for up to 3 stops, with must and prefer                                                                  |
| C. Voice              | Partly built. Spoken requests and stops, and answers read out loud. [What is missing](DESIGN.md#c-voice-what-is-missing)                        |
| D. Preferences        | Built. Fuel, accessibility, tolls and usual destinations. Saved only by a tap                                                                   |
| E. Arrival range      | [Design only](DESIGN.md#e-arrival-range)                                                                                                        |
| F. Disruptions        | Built, with a simulated closure. The way round comes from Google, is checked by code, and is taken only by the user. No live source of closures |
| G. Photos of signs    | [Design only](DESIGN.md#g-photos-of-signs)                                                                                                      |
| H. Local knowledge    | [Design only](DESIGN.md#h-local-knowledge)                                                                                                      |
| I. Evaluation         | Built. Scripted and live runs with fixed test maps, and planted faults                                                                          |
| J. AI security        | Built, with [known limits](docs/SECURITY_PRIVACY.md#known-limitations)                                                                          |

## What I did, and the AI tools I used

- **I** set the scope and the safety rules, approved each design decision, tested the app in the browser, chose which review findings to fix, handled keys and billing, and made every commit.
- **Claude (chat)** helped with architecture, prompts and reviews.
- **Claude Code** wrote most of the code and tests.
- **OpenAI Codex** did independent reviews.

My part in the code was to specify, decide, check and direct. Claude Code wrote most of it. Three examples:

- I changed the plan so that the rate limit comes before the session, or requests without a cookie could get around it ([decisions](docs/DECISIONS.md), "Middleware order").
- I drove the finished app and saw the simulated car move in jumps while all tests were green. After that it was rebuilt to move by itself.
- I decided that the driving view shows the minutes to the next stop as the largest text, and not the arrival time, and that a warning says first what is wrong.

## Setup

You need Node.js 24 or later, Docker with Compose, and free ports 3000, 5173 and 5432.

```sh
npm ci
cp .env.example .env
docker compose up -d --wait
npm run db:migrate
```

Then fill in `.env`:

| Variable                                                            | Value                                                                                                        |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `MODEL_PRICE_INPUT_USD_PER_MTOK`, `MODEL_PRICE_OUTPUT_USD_PER_MTOK` | `2` and `10` for `claude-sonnet-5-5` on 27 December 2026. **The server does not start while they are empty** |
| `GOOGLE_MAPS_SERVER_KEY`                                            | A key for Places API (New), Routes API and Geocoding API only                                                |
| `VITE_GOOGLE_MAPS_BROWSER_KEY`                                      | A second key: Maps JavaScript API only, website `http://localhost:5173/*`                                    |
| `ANTHROPIC_API_KEY`                                                 | Your key                                                                                                     |
| `SESSION_SECRET`                                                    | At least 32 random characters: `openssl rand -base64 48`                                                     |
| `VITE_ENABLE_GPS_SIM`                                               | `true`, for the simulated drive                                                                              |

**The map can look different from my video**, because I use my own Google map ID. For the 3D view, create a map ID in Google Cloud for a JavaScript vector map with tilt and rotation, and set it as `VITE_GOOGLE_MAP_ID`. Without it the app uses the demo map of Google, and everything else works the same.

The database passwords work as they are. To change them, do it before the first `docker compose up`, in the four URLs too.

```sh
npm run dev
```

Open `http://localhost:5173`. The API refuses changes from any other address.

**Without keys** everything under [Tests](#tests) works except `eval:live`.

## Try it in five minutes

1. In "Where are you starting from?" search for `Avalon Mall` and pick it.
2. Type `I need gas on the way to Signal Hill, and I have to be there in 45 minutes` and press **Plan trip**.
3. Compare the ways and change **Order**.
4. Press **Review trip**, then **Confirm and start**.
5. Press **Add a stop**, type `After the gas station, also stop at a pharmacy, but I still have to make my deadline`, press **Find a stop**. The card says whether the deadline holds. Press **Add this stop**.
6. In the "Simulated GPS" box press **Play**, then **Wrong turn (simulated)**. The app finds a new route.
7. Press **Close the road (simulated)**, then **Take the way round** or **Keep my route**.
8. Open **More trip actions** and cancel the trip. Try the first two sentences under [Features](#features-and-acceptance-scenarios).
9. Set **Fault** to `maps fail once` and plan the sentence of step 2 again. Open **How we chose**, then **Technical details**: one step failed and was tried again.
10. Set **Fault** to `model_timeout` and plan again: the fallback after 10 seconds.

The simulator and **Fault** exist only with `npm run dev`. More: [demo script](docs/DEMO_SCRIPT.md).

## Tests

`npm test`, `eval:fake`, `eval:selftest` and `test:e2e` need the Docker database. Run them one after the other.

```sh
npm test                 # 3043 server tests and 1894 web tests
npm run eval:fake        # 140 cases, scripted model, fake maps
npm run eval:selftest    # plants 160 faults and expects each to be caught
npx playwright install chromium firefox
npm run test:e2e         # 107 tests in a real browser
npm run lint && npm run typecheck && npm run build
npm run eval:live -- --n 5   # real model, fake maps
```

The last command is the one of the recorded live runs. It costs money and writes a result file.

Last live evaluation, 29 December 2026, on `e5dc271`: 239 of 240 runs passed, 224 of 225 for planning and 15 of 15 for trip changes. The one failure is UNREAD-1, which ran out of time and showed the fallback. **Planning was slower than in the run before:** 4.9 s at the median instead of 4.1 s, and 7.0 s instead of 5.8 s at p95.

The full run before it, 27 December 2026, on `de29c80`, before the change of 29 December: 189 of 195 runs passed. One ran out of time and showed the fallback. The other five are one case whose check was wrong, not the app. More, with every earlier run: [TESTS.md](TESTS.md#every-live-run).

## Map of the repository

- `apps/server/src`: `ai` (orchestrator, tools, prompts), `solver`, `maps` (real and fake), `services`
- `apps/server/eval`: evaluation cases and results
- `apps/web`, `packages/shared`, `e2e`: React app, shared schemas, browser tests

Read next: [design](DESIGN.md), [tests](TESTS.md), [security and privacy](docs/SECURITY_PRIVACY.md). For reference: [API](docs/API.md), [requirements](docs/REQUIREMENTS.md), [decisions](docs/DECISIONS.md), [review log](docs/REVIEW_LOG.md).

## Known limits

1. No turn instructions. The map shows the line, and the bar shows the next stop.
2. Everything is planned for leaving now. Opening hours are not checked again when a trip is started later.
3. At most 3 stops, and one when picking by hand. During a trip a stop can be added, not removed, and only one of the eight kinds.
4. Navigation was tested with simulated positions only. The accuracy of arrival times was not measured.
5. Live state is in the memory of one server. A restart loses the route.

More: [known weaknesses](DESIGN.md#known-weaknesses).
