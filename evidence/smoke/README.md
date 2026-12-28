# Smoke evidence (metrics only, D15)

- `smoke-google-…T22-56-33-535Z.json`, `…T22-57-04-173Z.json`: first runs, with the server and browser keys swapped in `.env`. The server key was denied (`ACCESS_DENIED`, `REQUEST_DENIED`), checks 2–5 were skipped, and the browser key was accepted by Routes. The second run is identical but adds Google's reason codes.
- `smoke-google-…T23-08-26-060Z.json`: keys corrected. Checks 1–6 passed; check 7 was correctly rejected (403 `ACCESS_DENIED`) but marked failed by an over-strict reason allow-list (fixed; see docs/DECISIONS.md).
- `smoke-google-…T23-12-58-464Z.json`: final run, 8/8 passed. **Gate A1 passed.**
- `smoke-anthropic-…T22-57-20-467Z.json`: 3/3 runs passed. **Gate A3 passed.**
- `measure-warmup-…T00-47-00-051Z.json`: 13/13 calls passed. Effect of the boot warm-up (see docs/DECISIONS.md, M1b).
- `measure-planning-…T08-53-05-597Z.json`: 15 planning turns before the early Google work and the prompt cache. `…T08-58-44-100Z.json` and `…T09-07-37-764Z.json`: the same turns after it, two rounds (see docs/DECISIONS.md, "faster planning").
- `eval-trip-change-…T13-01-38-935Z.json`: the model part of "add one stop to a trip under way" with the real model, 4 sentences, 5 runs each, 20/20 as expected, none needed the correction. No maps and no database.
- The same check with more sentences, all as expected and without a correction: `…2026-12-25T03-41-20-838Z.json` (6 sentences, 30/30), and with 8 sentences `…2026-12-25T21-50-21-964Z.json`, `…2026-12-26T23-10-49-333Z.json` and `…2026-12-27T02-08-13-207Z.json` (40/40 each). The last one has a median of 1.9 s and a maximum of 2.7 s.
