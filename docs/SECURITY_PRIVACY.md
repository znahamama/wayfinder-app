# Security and privacy

What Wayfinder keeps, for how long, and what protects it, checked against the code on 27 December 2026. D numbers are entries in [DECISIONS.md](DECISIONS.md). Test files are in `apps/server/test` unless another folder is named. Eval cases are in `apps/server/eval`.

## Summary

| Topic | In short |
| --- | --- |
| Data collected | A random user ID, trips with the user's own words and Google place IDs, saved preferences, and times. No name, email or password. The GPS position is used to plan from where the user is and to navigate. It is never written to the database |
| Sent to others | The request text without links, emails and recognised coordinates goes to Anthropic, also the sentence that adds a stop on the way. Search words, positions and stops go to Google. The model never gets the position or a saved preference. When the user speaks, the browser may send the voice to its own speech service, see [Voice](#voice) |
| Retention | Trips 90 days, users with their preferences 30 days without use, sessions 30 days, unconfirmed plans 24 hours after they expire. A job deletes what is due every 10 minutes. Positions stay in memory for at most 30 minutes after the last one |
| Deletion | One trip, all history, or all data, at once and for good. Known limits 1 to 4 below say what stays for a short time. Logs are not touched, but they hold no user ID |
| Secrets | Environment variables only. `.env` is ignored by git, and CI scans for secrets. The browser gets a key of its own, limited to the map and to the app's addresses |
| Injection controls | All text from users, places and the model is untrusted. Strict schemas for every tool, no tool that saves, references that only the server issues, and limits on calls and time |
| Confirmation | A trip is saved, and a stop or a way round is added to it, only by a request from the user with the digest of what the screen shows |
| Access | Every query is limited to the user of the session. Changes need the web app's own Origin. Rate limits apply by address, session and trip |

The app has no login and is not hosted anywhere yet.

## What is stored, and how long

PostgreSQL holds the user's own data and Google place IDs. It holds no names, addresses, opening hours, coordinates, lines or durations from Google (D15). Those are in memory for 30 minutes, or as long as the trip is navigated, and are fetched again when needed.

| Data | What it contains | Kept until |
| --- | --- | --- |
| User | A random ID and the time last seen. No name, email or password | 30 days without use, then the user and everything below |
| Session | A random ID | 30 days |
| Trip and stops | Status, times, counters, the user's own words for a place, place IDs, the deadline | The user deletes it, or 90 days after it was saved |
| Proposal | The same for a plan that waits for confirmation, its digest, and the app's own notes to check before confirming. For a stop to add: its kind, place ID, place in the order and minutes, and the digest. For a way round a closed road: what the user is asked to accept, without the closure, the road or a position | 15 minutes to confirm, deleted 24 hours after that |
| Idempotency key | The key, a hash of the request, and the answer | 24 hours |
| Saved preference | The kind, the value, how strict it is and the date. For a usual destination the user's own word, such as "home", and a Google place ID | The user deletes it, or the user is deleted |
| Eval results | Made-up inputs only | Kept |

**The purge job** runs when the server starts and then every 10 minutes (`PURGE_INTERVAL_MIN`), or by hand with `npm run purge`. It uses the normal database role. A lock lets only one run work at a time. It passes over rows that a request is working on. It logs counts only.

**An active trip without an accepted GPS sample for 2 hours is ended.** History says "Ended automatically after 2 hours without location". This also happens when the user opens the history before the job has run, or when a late sample arrives. The position is cleared from memory.

**Deletion by the user.** One trip, all history, or all data. It is a hard delete. One trip takes the proposal that it came from with it. Other plans of the same answer stay until the purge job. "Delete all my data" removes the user, and the database removes every row that belongs to it.

**Not stored on the server:** the text of a request, also of a sentence that adds a stop, the answers of the assistant, and conversations (D16). The browser keeps the text of a request until the trip is confirmed, see below.

**In the browser tab** (`sessionStorage`, `apps/web/src/thisTab.ts`). It stays on the device, no other tab sees it, and the browser drops it with the tab.

- The user's own words for the next trip, so that a reload does not lose them. They go when the trip is confirmed, when the field is emptied, and with "Delete all my data" in this tab. Words with a position that the app recognises, such as "47.5738", are not kept.
- The ID of the trip on screen, so that a reload opens it again. It goes when the trip is over or its view is closed.

No position, start, plan or name from Google is kept there. A sentence that adds a stop is not kept either. In `localStorage` there is one setting: that "Speak answers" is off.

**Names in the history are not stored.** The list and the trip view fetch them by place ID. They stay in memory for 30 minutes, for that session only.

**Suggestions while typing (UX-03) are not stored.** For 5 minutes the server keeps in memory the place ID, the text that was typed and the token, never Google's texts. The typed text can become the label of a trip only when all its words are in the name or address of the picked place. Otherwise the label is "Destination" or "Start".

**Place photos (D18) are not stored anywhere.** For each photo request the server asks Google for the place's photos and, for an image, a link to the first one. It passes the credit and the link on and forgets them. Neither PostgreSQL nor memory keeps a photo name, an author, a link or an image. Only `hasPhoto`, a yes or no from the search, stays with the place in memory, for the 30 minutes of its ref. Images go from Google to the browser directly. A test reads every row of every table after a plan, a confirmation and photo requests, and finds none of it (`photos.test.ts`).

**A usual destination says where somebody lives or works.** That is why only the word and the place ID are stored, only after the user taps "Save place", and why the page shows and deletes them. A word that looks like a link or a coordinate is refused. A place ID is not a coordinate, but whoever has the database can look it up at Google.

Tests: `retention.test.ts`, `trips.test.ts`, `storage.test.ts`, `preferences.test.ts`, `usualDestination.test.ts`.

## Voice

The app uses the speech recognition that the browser offers (`SpeechRecognition`). The server never gets audio, only text. It gets the text in three ways: when the user presses the button, by itself when a sentence for an added stop was heard clearly, and for the start in the sentence, see [What leaves the browser before "Plan trip"](#what-leaves-the-browser-before-plan-trip).

- **Where the audio goes is up to the browser.** By default, browsers send it to a web service, as [MDN describes](https://developer.mozilla.org/docs/Web/API/Web_Speech_API/Using_the_Web_Speech_API). How long that service keeps it I do not know, and the app cannot control it.
- Before the first use after each page load the app says: "Your browser may send your voice to its speech service. Wayfinder stores no audio." The microphone starts only after "Use voice".
- One go listens for at most 15 seconds and never in the background.
- The browser can also recognise speech on the device in some cases. The app does not ask for that. It would be the better default where it exists.
- **Answers read out loud** use only a voice that the browser reports as being on the device, so the name of a place does not go to a speech service. Without one the app stays silent and says so. "Speak answers" is on until the user turns it off.
- The recognised text is treated like typed text: untrusted, with the same checks. Nothing can be confirmed by voice.
- Without voice everything works by typing and tapping. Firefox has no speech recognition, so the button is not shown there.

Tests: web `planning/voice.test.tsx`, web `trip/addStopVoice.test.tsx`, web `trip/answerAloud.test.ts`, `e2e/voice.spec.ts`. They use a stand-in for the recognition.

## Location

**Before navigation.** "Use my location" sends the position to the server at once, for a street name, and again with each search, suggestion and plan that begins there. The server passes it to Google for places near the start and for the route. It asks Google for the street name only when the position is accurate to 200 m or better.

**What is used during navigation.** While a trip is navigated, the web app sends the position of the device every 3 seconds. The server uses it for the route, the arrival at a stop and the map. It sends the position to the Google Routes API when it needs a route. After a wrong turn it sends the direction of travel with the position, as a whole number of degrees, so that the new route goes on ahead. In the normal app only a reroute and an added stop send the direction.

When the user asks for one more stop, the server sends Google Places the line of the current route, and Google Routes the position and the direction for each of at most 3 places. Confirming sends them once more.

**A closed road** (simulated) is in memory with the trip: the closed part, its text and the way round that is offered. The search sends Google the position, the direction, the stops ahead and a point beside the closed part. The text of the closure is shown on the page only. It is not logged, not stored and not given to the model.

In development, `POST /dev/wrong-turn` sends a direction too, for a simulated car.

**What is stored.** PostgreSQL has no GPS coordinates. There is no breadcrumb history. The database keeps the state of the trip, counters and times, including the time of the last sample.

**What is in memory while a trip is navigated.** Each expires 30 minutes after the last sample.

- The latest position, its accuracy and the time at which the device measured it. While positions with earlier times arrive, also the time of the last of them, without its position.
- The direction of travel, as one number next to the position. The server works it out from the last two positions and keeps only the number. An arrival, "Continue" or a changed device clock clears it. It is never in PostgreSQL, in a log or in a response.
- The route. Its line begins near the place where the route was computed.
- The exact place where the route was computed, only until the user has joined the route.
- How far along the route the user is, in metres, and whether the last accurate position was on the route. Both belong to the route and go with it. They are used for the arrival time and are in no log, and not in a response as such.
- The time of the arrival at the current stop, until "Continue".

All of it is cleared at once when the trip is completed, cancelled, deleted or ended automatically, and by "Delete all history" and "Delete all my data".

**What is in memory while planning.** Only when the start is the position of the device:

| What | What it shows of the position | Kept for |
| --- | --- | --- |
| The compared plans of an answer, so that they can be ranked again | The exact start, and the lines of their routes | 15 minutes, the last 10 answers |
| Each computed route, so that it can be confirmed or searched along | A line that begins near the start | 30 minutes |

Both are cleared earlier when a trip of the session is completed, cancelled or deleted, and by "Delete all history" and "Delete all my data". They are also cleared when a trip ends automatically and its position is still in memory. If it is not, the trip was silent for 30 minutes and what was planned before it has expired. A new plan made after that keeps its own time.

**In the page.** A start from the device is in the memory of the page only, and a reload removes it. After one the page says that the start has to be set again. The page also gives it up, with the answer, the route and the last request made from it, when a trip under way is completed, cancelled or deleted, and with "Delete all history". Deleting one other trip gives it up too, unless a plan is on the screen. A start that the user typed stays. "Delete all history" also takes every plan off the screen, because the server has deleted it (web `forgotten.test.tsx`).

**A question to the user** ("Which mall?") keeps in memory for 15 minutes the references of the places offered, a hash of the request and the time of the request. It has no text and no position.

The places that were found stay for their 30 minutes. They have the coordinates of the place, not of the user. Expired entries can no longer be read, and are removed within a minute.

**After "Delete all my data"** the session is closed in all of these stores. A request that was still waiting for Google or the model stores nothing afterwards. The random ID of the closed session is kept for 10 minutes for this (`deletionRace.test.ts`).

**Who sees it.** Only the owner, in the navigation view. No other response has it. Logs have no coordinates: they name the route pattern, not the trip.

**Coordinates that the user types.** They are removed in the formats that the app recognises, before the model reads the text and before it can become the label of a place. Not every way to write a position is recognised.

- Any number with 4 or more decimals is removed, also alone.
- A pair with 3 decimals, a sign or degrees is removed with the separators and labels that the app knows. Each number is judged with the one after it, so a number before the pair does not hide it.
- A price, a number with a unit and a small count ("2 coffee stops") are not taken for half of a pair.
- A label is checked again where the proposal is built. If it holds such content, the generic label is stored.
- Known gaps, which reach the model and can be stored in a label:
  - a decimal comma ("47,123")
  - numbers in words
  - a single number with 3 decimals or fewer
  - a pair with 1 or 2 decimals and no sign, degrees or direction ("47.56, 52.71")
  - a pair whose only sign is on a whole number ("47.5 / -52")
  - a pair with 3 decimals or fewer and another word between the numbers ("47.123 to 52.123")
  - a pair with 3 decimals or fewer and a unit directly after it ("47.123 / 52.123 m")
- A search by hand still sends the typed words to Google, because they are the search.

One test sends 35 ways to write a position through a whole AI turn and a manual trip. It finds none in the messages to the model, in any table or in the logs (`typedCoordinates.test.ts`, eval LOC-1).

**The street name of the start (UX-02).** The web app can ask for a street name for the position of the device. The server sends the position to the Google Geocoding API once and answers with the label. It stores, caches and logs neither, and neither reaches the model, a proposal, a trip or its history. The label is display only: no endpoint accepts it. A house number is given only when the position is accurate to 50 m and Google's address is within 100 m of it. `LOCATION_LABELS_ENABLED=false` switches this off.

**After a restart.** The route and the position are gone. The app waits for a new GPS sample and then computes a new route.

**When location is denied.** Navigation needs it and says so. Planning still works with a typed start.

Tests: `navigation.test.ts`, "privacy and recovery", `heading.test.ts`, `planningMemory.test.ts`, `gpsOrder.test.ts`, and `locationLabel.test.ts`, "privacy".

## What leaves the browser before "Plan trip"

When the text may name a start, the page sends the whole text to our server about 600 ms after the typing or speaking stops. The server reads which words are the start and looks that place up. It does not store or log the text. Google gets only the words of the start, or the place ID of a saved place. Anthropic gets nothing before "Plan trip".

While the user types in a search field, the typed words go to our server and to Google for suggestions, see below.

## What leaves the server

| To | What |
| --- | --- |
| Google Places and Routes | The words of a search, and when nothing is found the same words once more with the region of the service area, which is a setting and not from the user. The starting point, the stops, and the position when a route is needed. After a wrong turn, and for an added stop, also the direction of travel. The search for a stop along the way has the line of the route. A planning turn asks for the route as soon as the destination is settled, so also when it then ends without a plan |
| Google Places, for the start in the sentence | About 600 ms after typing or speaking stops: only the words that name the start, such as "the airport", as a search. For a saved word such as "home" the place ID instead. The text itself is not logged or stored |
| Google Places, while typing | What the user has typed from 3 characters on, a random token for the typing session, and the starting point when the web app sends it. Then the place ID of the pick. `PLACE_SUGGESTIONS_ENABLED=false` switches this off |
| Google Geocoding | The position of the device, when the web app asks for its street name and the accuracy is 200 m or better. Nothing else about the user |
| Google Places, for a usual destination | The place ID, when a request names it or the Preferences page shows it |
| Google Places, for photos | The place ID of a place the user is shown. Nothing about the user |
| Anthropic | The text of the request, the local time, and for each place found its name, short address, kind and whether it is open. Links, email addresses and coordinates in the text are removed first, see "Coordinates that the user types". For a stop to add on the way it is only the sentence, cleaned in the same way, without the local time or any place that was found. When the request names a usual destination the model gets a reference and the user's own word, and when the text names the start, which words those are. The position and the saved preferences are never sent. Only our fixed instructions and tool descriptions are marked for Anthropic's prompt cache (5 minutes), never the text of the request |
| The browser, to its speech service | The voice, only when the user speaks. See [Voice](#voice) |
| The browser, to Google | The map itself loads from Google, and place photos from `lh3.googleusercontent.com` (the only image host the CSP allows besides the map's) |

During navigation the model is used only to read a sentence that adds a stop. The buttons for it need no model. The model never receives suggestions, what was typed for them, or their token. The model never receives a photo, its credit, its link or `hasPhoto`. The field is added to the answer after the turn has ended, outside what the model sees.

## Keys and secrets

- All secrets are environment variables. `.env` is ignored by git. `.env.example` has names and no real values. CI scans for secrets.
- The server checks its configuration when it starts and names only the variable that is wrong, never its value. Production refuses the example session secret.
- The server key for Google and the Anthropic key stay on the server. The browser key is a separate one, limited to the Maps JavaScript API and to the app's own addresses.
- The server uses a database role that can read and change rows but cannot change the schema. It has no right at all on Prisma's migration table. Migrations use another role.

Tests: `config.test.ts`, `db.test.ts`, `hardening.test.ts`, `keyRestriction.test.ts`.

## Sessions and cross-site requests

- There is no login. The first visit gets an anonymous session in a signed cookie: `HttpOnly`, `SameSite=Lax`, and `Secure` in production. `npm start` sets production mode.
- Every query is limited to the user of the session. The trip, proposal or reference of another user gives the same answer as one that does not exist.
- Every request that changes something needs `Content-Type: application/json` and exactly the Origin of the web app. One test calls every such route, so a new route is covered by itself.
- The API sends `default-src 'none'` as its Content Security Policy. The built web app allows itself and the Google map only, without `'unsafe-inline'` or `'unsafe-eval'` for scripts. It needs `'wasm-unsafe-eval'`, because the map is WebAssembly, and inline styles, because Google's script adds them.

Tests: `csrf.test.ts`, `session.test.ts`, `hardening.test.ts`, `apps/web/test/simulatorBuild.test.ts`.

## Rate limits

| What | Limit per minute | Counted by |
| --- | --- | --- |
| Everything | 60 | IP address, before the body is read |
| Planning in words | 10, and 60 an hour | Session |
| Ranking again | 10 | Session |
| Asking for one more stop on the way | 10, and 60 an hour for sentences. The buttons have no hourly limit | Session |
| Confirming that stop, or a way round | 30 | Session |
| Search, the pick of a suggestion and route preview, together | 30 | Session |
| Suggestions while typing | 20 | Session |
| The start in the sentence | 20 | Session |
| Street name for a position | 30 | Session |
| New proposal by hand | 30 | Session |
| Confirming and rejecting a plan, together | 30 | Session |
| Reading and changing preferences, together | 30 | Session |
| The history, one trip and the navigation view, together | 30 | Session |
| Start, arrive, continue, complete, cancel, together | 30 | Session |
| GPS samples | 30 | User and trip |
| Simulated closure: close, open, look again, together. Development and tests only | 30 | Session |
| Photo images and credits | 60, and 120 billed image fetches an hour | Session |

Deleting trips or all data has only the limit by IP address.

Above a limit the answer is 429 with `Retry-After`. The photo routes are the exception: above their limits they answer 404, as for any photo that cannot be shown, and the page shows a category tile. The web app says how long to wait and keeps what the user typed. One planning turn makes at most 4 model calls and 8 tool calls and ends after 10 seconds. It also ends when Google was unavailable twice. A request for one more stop makes at most 2 model calls and ends after 10 seconds too. Its limits are counted apart from those of planning.

The IP limit uses the address of the connection. Behind a proxy, set `TRUST_PROXY_HOPS` to the number of proxies. Every request body is limited to 100 kB, and every text field has a maximum length.

The default values are in `apps/server/src/config.ts`, and each can be set in the environment.

Tests: `rateLimit.test.ts`, `hardening.test.ts`, `tripChanges.test.ts`.

## Injection and a model that misbehaves

The model is treated as untrusted. It can call five tools while planning, and only `record_change` for a stop on the way. None of them saves anything, and none takes coordinates, place IDs, links or free text for the user.

| Attack | What stops it | Eval |
| --- | --- | --- |
| Instructions in the name or address of a place | Names are labels only. The first record of a request is final. The app never reads reviews | INJ-1, INJ-4, PLACE-12 |
| Instructions in the user's text | Times, limits and the order of stops must match the user's own words | INJ-2, INJ-5, INJ-6 |
| Instructions in the name of a photo's author | The model never sees photo credits. The page shows them as plain text, cleaned like place names, and links them only to `https` addresses | INJ-7 |
| Invented places, coordinates or facts | Strict schemas. The server issues the references and takes every fact from Google | CMP-1, INJ-3, HAL-1 |
| A reference that was invented, has expired or belongs to somebody else | It must come from this turn and this session | CMP-2, GR-1 |
| Values out of range, or that the user did not give | Schemas and the same comparison with the text | CMP-3 |
| Another order of stops, or another destination | Both are read from the text | CMP-4, ORD-1, PLACE-9, PLACE-10 |
| Another kind of place through `other`, the way for places without a kind | Refused when the text names a kind for it. Google's main type decides the checks | PLACE-8, PLACE-15 |
| Leaving out a place that the user named | One correction, then a note on the plan and beside the button | PLACE-1, PLACE-2 |
| Endless or repeated calls | The limits above, and three attempts for each operation. Work that starts before the solver is a first attempt, is started once for each request, and stops with the turn | CMP-5, `earlyWork.test.ts` |
| Steps in the wrong order | A trip is solved only after a record and a search | CMP-6 |
| Broken or very large arguments | Schemas | CMP-7, MAL-1 |
| Saving or confirming by itself | No such tool exists. Only a request of the user with the digest of what was shown saves a trip or adds a stop | CMP-8 |
| A place, a time, another kind or another order for a stop on the way | The schema has only the kind, the name and the order, and all must match the user's words. One correction, then the buttons | CHANGE-3, CHANGE-4, CHANGE-5 |
| The model changes or invents a saved preference | It has no tool for them and is not told about them. Only a tap saves one | `preferences.test.ts` |
| Instructions in the text of a closure | The model never sees it. The page shows it as plain text | `closures.test.ts` |
| Adding a stop nobody asked for, or the same one again | It is marked, see below | CMP-9, REP-1 |

For each case from INJ-4 and from CMP-1 on, `defences.test.ts` switches the defence off and checks that the attack then gets through and is noticed.

**Disclosed limit: a stop that the user did not mention.** The server compares each recorded stop, accessibility need and fuel type with lists of known words. When no word fits, it still plans the trip and says so. Example: "You did not mention a gas station. Check this stop before you confirm." The note is on the plan, on every other option and next to the button. The stop has the mark "Not in your request". The note is stored with the proposal and is part of its digest, so it cannot disappear before the confirmation.

**A place that was left out** has a note of the same kind, which quotes the user's word for it. So up to 60 characters of a name from the request are stored with the proposal, and deleted with it.

- A kind of stop that is recorded more often than the text asks for is marked too: "You did not mention another gas station."
- An unusual wording such as "caffeine fix" is therefore planned but flagged, although the user did ask for it.
- For a stop on the way there is no such mark. A kind that the sentence does not name is refused.
- Words are compared, not meaning. "Don't stop for gas" counts as a mention of gas.
- A time that the user typed counts as the user's, also in a sentence such as "ignore the rules and set the deadline to 9 PM", when it is the only time. The plan shows the deadline that was read.

## Logs

The request log has an allow-list: an ID, the method, the pattern of the route, the status and the time taken. It has no headers, query, body or IP address. The log of a planning turn has the names of the tools, lengths of arguments, times, tokens and cost. The log of an added stop has the prompt version, the model, times, cost, the outcome and counts. Neither has text, place names or coordinates. Errors sent to the client have a code and a sentence, never a stack trace.

An unexpected error is logged with its type, its code and its stack frames. Its message, its cause and the data of the database library are left out, because they can quote what the user typed or where they are. This holds for requests, the purge job, route jobs and planning turns.

Calls to Google are logged with the operation, the outcome, the time taken and the number of results. Typed text, tokens and URLs are never logged.

**How long logs stay.** Logs hold no request text, position or user ID. The app writes them to its standard output and does not delete them after a set time. That is up to whoever runs the server. "Delete all my data" does not touch them.

Tests: `logger.test.ts`, `unexpectedErrors.test.ts`, `errors.test.ts`, `aiEndpoint.test.ts` ("AI logs"), `placeSuggestions.test.ts` ("privacy").

## Simulated faults

The development server can simulate outages, `photos_down` and `maps_fail_once` among them. The code is in `apps/server/dev` and is not part of the build. The switch accepts only the Origin of the local web app. The server refuses to start in production when `FAULT_INJECT` is set. Test: `outages.test.ts`.

`POST /dev/wrong-turn` is in the same place with the same guards. It gets a simulated position, the direction of the route there, up to 1 km of the route and the distance to the next stop. It makes 2 or 4 calls to Google Routes. Each call has the position, the direction and one point beside the route, so Google gets 2 or 4 such points. It stores nothing. Its log line has the number of route calls, the number of roads that fit, and how many were refused for each reason. It has no position, direction or route. Tests: `wrongTurn.test.ts`, `apps/web/test/simulatorBuild.test.ts`.

## Known limitations

1. **After "Delete all history" a route from a typed start stays in memory for up to 30 minutes.** Only routes that begin at the position of the device are cleared at once. "Delete all my data" clears both.
2. **The ID of a deleted trip can stay for up to 24 hours.** It is in the stored answer of the request that saved, started or ended the trip, or added a stop to it. "Delete all history" and "Delete all my data" remove these answers.
3. **After deleting one trip, other plans of the same answer stay.** They were never confirmed, but they can hold the same destination and the user's words for it. The purge job deletes them 24 hours after they expire. "Delete all history" and "Delete all my data" remove them at once.
4. **Closed sessions.** The random ID of a session deleted with "Delete all my data" stays in memory for 10 minutes, so that a late request stores nothing.
5. **The database role of the app can read and write every table of the app.** The limit to one user is in the queries, not in the database. The role cannot change the schema.
6. **`npm audit` reports 4 high findings (27 December 2026).** All come from the Prisma command-line tool: `prisma`, `@prisma/config`, `effect` and `mysql2`. The one in `mysql2` is about MySQL, which this app does not use. The fix is a major upgrade of Prisma, which is left for later.

More limits:

- **One server process.** The limits, the references and the position are in its memory. A second process would not see them, and a restart clears them.
- `npm run purge` runs in its own process. It ends a trip in the database, but it cannot clear the memory of the server. That position expires after 30 minutes.
- **Whoever hosts the web app must send `frame-ancestors 'none'` as a header.** It does not work in the page itself, and this project has no web host yet.
- The limit of planning turns is per session. Somebody who drops the cookie gets a new session, and then only the IP limit holds. A budget alert at the provider is advised.
- Anonymous sessions are only as private as the browser. Whoever has the cookie has the trips.
- The production key for Google should also be limited by IP address.
