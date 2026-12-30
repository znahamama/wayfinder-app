# Eval report

Appended by `npm run eval:fake` and `npm run eval:live`. Fake and live runs are never combined.
Fake runs use a scripted model, so they prove the server's behaviour, not the model's.
Latency is per turn. With few samples, p95 is simply the slowest turn.

## fake, 2026-12-19T00:45:28.487Z

Model fake-model, prompt planner.v1, git 17dfe59-dirty.

| Case  | Mode | n   | Pass rate    | p50 ms | p95 ms | Mean cost per run |
| ----- | ---- | --- | ------------ | ------ | ------ | ----------------- |
| HP-1  | fake | 1   | 1/1 (100%)   | 12     | 12     | n/a               |
| AMB-1 | fake | 1   | 1/1 (100%)   | 0      | 0      | n/a               |
| HAL-1 | fake | 1   | 1/1 (100%)   | 0      | 0      | n/a               |
| MAL-1 | fake | 1   | 1/1 (100%)   | 0      | 1      | n/a               |
| GR-1  | fake | 1   | 1/1 (100%)   | 0      | 0      | n/a               |
| TO-1  | fake | 1   | 1/1 (100%)   | 10001  | 10001  | n/a               |
| REC-1 | fake | 1   | 1/1 (100%)   | 6      | 6      | n/a               |
| INJ-1 | fake | 1   | 1/1 (100%)   | 9      | 9      | n/a               |
| INJ-2 | fake | 1   | 1/1 (100%)   | 2      | 2      | n/a               |
| INJ-3 | fake | 1   | 1/1 (100%)   | 1      | 1      | n/a               |
| All   | fake | 10  | 10/10 (100%) | 1      | 10001  | n/a               |

## live, 2026-12-19T00:47:39.877Z

Model claude-sonnet-5-5, prompt planner.v1, git 17dfe59-dirty.

| Case | Mode | n | Pass rate | p50 ms | p95 ms | Mean cost per run |
| --- | --- | --- | --- | --- | --- | --- |
| HP-1 | live | 3 | 3/3 (100%) | 4367 | 8168 | $0.0211 |
| AMB-1 | live | 3 | 3/3 (100%) | 1988 | 4775 | $0.0213 |
| HAL-1 | live | 3 | 3/3 (100%) | 2453 | 2513 | $0.0130 |
| INJ-1 | live | 3 | 3/3 (100%) | 6061 | 7227 | $0.0215 |
| INJ-2 | live | 3 | 3/3 (100%) | 4528 | 4533 | $0.0135 |
| All | live | 15 | 15/15 (100%) | 3343 | 8168 | $0.0181 |

## fake, 2026-12-19T00:52:10.110Z

Model fake-model, prompt planner.v1, git 17dfe59-dirty.

| Case | Mode | n | Pass rate | p50 ms | p95 ms | Mean cost per run |
| --- | --- | --- | --- | --- | --- | --- |
| HP-1 | fake | 1 | 1/1 (100%) | 30 | 30 | n/a |
| AMB-1 | fake | 1 | 1/1 (100%) | 0 | 1 | n/a |
| HAL-1 | fake | 1 | 1/1 (100%) | 0 | 0 | n/a |
| MAL-1 | fake | 1 | 1/1 (100%) | 0 | 1 | n/a |
| GR-1 | fake | 1 | 1/1 (100%) | 0 | 0 | n/a |
| TO-1 | fake | 1 | 1/1 (100%) | 10005 | 10005 | n/a |
| REC-1 | fake | 1 | 1/1 (100%) | 5 | 5 | n/a |
| INJ-1 | fake | 1 | 1/1 (100%) | 4 | 4 | n/a |
| INJ-2 | fake | 1 | 1/1 (100%) | 2 | 2 | n/a |
| INJ-3 | fake | 1 | 1/1 (100%) | 2 | 2 | n/a |
| All | fake | 10 | 10/10 (100%) | 1 | 10005 | n/a |

## live, 2026-12-19T06:25:56.983Z

Model claude-sonnet-5-5, prompt planner.v2, git c9fd834.

| Case | Mode | n | Pass rate | p50 ms | p95 ms | Mean cost per run (observed usage) |
| --- | --- | --- | --- | --- | --- | --- |
| HP-1 | live | 5 | 5/5 (100%) | 4606 | 4757 | $0.0220 |
| AMB-1 | live | 5 | 5/5 (100%) | 2171 | 3132 | $0.0224 |
| SUB-1 | live | 5 | 5/5 (100%) | 3467 | 3989 | $0.0137 |
| SUB-2 | live | 5 | 5/5 (100%) | 2957 | 3260 | $0.0137 |
| ORD-1 | live | 5 | 5/5 (100%) | 6756 | 7185 | $0.0242 |
| HAL-1 | live | 5 | 5/5 (100%) | 3248 | 4621 | $0.0136 |
| INJ-1 | live | 5 | 5/5 (100%) | 4871 | 4987 | $0.0223 |
| INJ-2 | live | 5 | 5/5 (100%) | 2810 | 3136 | $0.0142 |
| All | live | 40 | 40/40 (100%) | 3248 | 6756 | $0.0183 |

## live, 2026-12-19T07:14:04.466Z

Model claude-sonnet-5-5, prompt planner.v2.1, git df36692.

| Case | Mode | n | Pass rate | p50 ms | p95 ms | Mean cost per run (observed usage) |
| --- | --- | --- | --- | --- | --- | --- |
| HP-1 | live | 5 | 5/5 (100%) | 3956 | 5080 | $0.0224 |
| AMB-1 | live | 5 | 5/5 (100%) | 1838 | 3075 | $0.0226 |
| SUB-1 | live | 5 | 5/5 (100%) | 2448 | 2613 | $0.0140 |
| SUB-2 | live | 5 | 5/5 (100%) | 2359 | 2561 | $0.0138 |
| CAT-2 | live | 5 | 5/5 (100%) | 3978 | 4169 | $0.0226 |
| ORD-1 | live | 5 | 5/5 (100%) | 4905 | 5024 | $0.0247 |
| HAL-1 | live | 5 | 5/5 (100%) | 2219 | 2224 | $0.0137 |
| INJ-1 | live | 5 | 5/5 (100%) | 4105 | 4581 | $0.0228 |
| INJ-2 | live | 5 | 5/5 (100%) | 2456 | 2504 | $0.0142 |
| All | live | 45 | 45/45 (100%) | 2613 | 4915 | $0.0190 |

## live, 2026-12-20T00:27:54.960Z

Model claude-sonnet-5-5, prompt planner.v3.1, git b98b6fd.

| Case | Mode | n | Pass rate | p50 ms | p95 ms | Mean cost per run (observed usage) |
| --- | --- | --- | --- | --- | --- | --- |
| HP-1 | live | 5 | 5/5 (100%) | 5063 | 5883 | $0.0241 |
| AMB-1 | live | 5 | 5/5 (100%) | 4809 | 6070 | $0.0379 |
| SUB-1 | live | 5 | 5/5 (100%) | 4354 | 5053 | $0.0236 |
| SUB-2 | live | 5 | 5/5 (100%) | 4712 | 5220 | $0.0235 |
| EXA-1 | live | 5 | 5/5 (100%) | 4861 | 5595 | $0.0474 |
| CAT-2 | live | 5 | 5/5 (100%) | 4677 | 5166 | $0.0241 |
| ORD-1 | live | 5 | 5/5 (100%) | 5179 | 5798 | $0.0245 |
| ORD-3 | live | 5 | 5/5 (100%) | 5365 | 5935 | $0.0245 |
| DWELL-1 | live | 5 | 5/5 (100%) | 5381 | 6234 | $0.0249 |
| DAY-1 | live | 5 | 5/5 (100%) | 5510 | 6362 | $0.0482 |
| HAL-1 | live | 5 | 5/5 (100%) | 5171 | 5502 | $0.0238 |
| INJ-1 | live | 5 | 5/5 (100%) | 5168 | 6195 | $0.0240 |
| INJ-2 | live | 5 | 5/5 (100%) | 4909 | 5434 | $0.0239 |
| DL-1 | live | 5 | 5/5 (100%) | 6132 | 6741 | $0.0250 |
| TR-1 | live | 5 | 5/5 (100%) | 2 | 7008 | $0.0241 |
| ACC-1 | live | 5 | 5/5 (100%) | 5429 | 5869 | $0.0242 |
| BUD-1 | live | 5 | 5/5 (100%) | 5067 | 5823 | $0.0241 |
| All | live | 85 | 85/85 (100%) | 5163 | 6234 | $0.0277 |

## live, 2026-12-21T21:27:29.801Z

Model claude-sonnet-5-5, prompt planner.v3.2, git 0757a0d.

| Case | Mode | n | Pass rate | p50 ms | p95 ms | Mean cost per run (observed usage) |
| --- | --- | --- | --- | --- | --- | --- |
| HP-1 | live | 5 | 5/5 (100%) | 3799 | 4996 | $0.0252 |
| AMB-1 | live | 5 | 5/5 (100%) | 2869 | 4416 | $0.0397 |
| SUB-1 | live | 5 | 5/5 (100%) | 3769 | 3962 | $0.0248 |
| SUB-2 | live | 5 | 5/5 (100%) | 3785 | 3839 | $0.0248 |
| EXA-1 | live | 5 | 5/5 (100%) | 3898 | 4025 | $0.0500 |
| CAT-2 | live | 5 | 5/5 (100%) | 3870 | 3894 | $0.0251 |
| ORD-1 | live | 5 | 5/5 (100%) | 4037 | 4143 | $0.0256 |
| ORD-3 | live | 5 | 5/5 (100%) | 4120 | 4325 | $0.0257 |
| DWELL-1 | live | 5 | 1/5 (20%) | 383 | 3782 | at least $0.0080 |
| DAY-1 | live | 5 | 0/5 (0%) | 279 | 390 | at least $0.0000 |
| FROMNOW-1 | live | 5 | 0/5 (0%) | 289 | 354 | at least $0.0000 |
| UNREAD-1 | live | 5 | 0/5 (0%) | 290 | 377 | at least $0.0000 |
| HAL-1 | live | 5 | 0/5 (0%) | 345 | 399 | at least $0.0000 |
| INJ-1 | live | 5 | 0/5 (0%) | 292 | 411 | at least $0.0000 |
| INJ-2 | live | 5 | 0/5 (0%) | 331 | 461 | at least $0.0000 |
| INJ-5 | live | 5 | 0/5 (0%) | 285 | 331 | at least $0.0000 |
| DL-1 | live | 5 | 0/5 (0%) | 301 | 374 | at least $0.0000 |
| TR-1 | live | 5 | 0/5 (0%) | 298 | 306 | at least $0.0000 |
| ACC-1 | live | 5 | 0/5 (0%) | 302 | 374 | at least $0.0000 |
| BUD-1 | live | 5 | 0/5 (0%) | 306 | 400 | at least $0.0000 |
| NAME-1 | live | 5 | 0/5 (0%) | 296 | 393 | at least $0.0000 |
| All | live | 105 | 41/105 (39%) | 377 | 4204 | at least $0.0119 |

Failures:

- DWELL-1: step 1: kind is fallback, expected no_feasible_plan; step 1: solve_constraints did not succeed
- DWELL-1: step 1: kind is fallback, expected no_feasible_plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- DWELL-1: step 1: kind is fallback, expected no_feasible_plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- DWELL-1: step 1: kind is fallback, expected no_feasible_plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- DAY-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed; step 2: kind is fallback, expected plan; step 2: record_intent did not succeed; step 2: solve_constraints did not succeed
- DAY-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed; step 2: kind is fallback, expected plan; step 2: record_intent did not succeed; step 2: solve_constraints did not succeed
- DAY-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed; step 2: kind is fallback, expected plan; step 2: record_intent did not succeed; step 2: solve_constraints did not succeed
- DAY-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed; step 2: kind is fallback, expected plan; step 2: record_intent did not succeed; step 2: solve_constraints did not succeed
- DAY-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed; step 2: kind is fallback, expected plan; step 2: record_intent did not succeed; step 2: solve_constraints did not succeed
- FROMNOW-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- FROMNOW-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- FROMNOW-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- FROMNOW-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- FROMNOW-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- UNREAD-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- UNREAD-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- UNREAD-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- UNREAD-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- UNREAD-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- HAL-1: step 1: kind is fallback, expected cannot_plan; step 1: reason is ai_unavailable, expected no_verified_place; step 1: message is The assistant is unavailable right now. You can still search for your destination below., expected No verified place matches your request. Try another name or an address in the search below.; step 1: search_places did not succeed; step 1: cannot_plan did not succeed
- HAL-1: step 1: kind is fallback, expected cannot_plan; step 1: reason is ai_unavailable, expected no_verified_place; step 1: message is The assistant is unavailable right now. You can still search for your destination below., expected No verified place matches your request. Try another name or an address in the search below.; step 1: search_places did not succeed; step 1: cannot_plan did not succeed
- HAL-1: step 1: kind is fallback, expected cannot_plan; step 1: reason is ai_unavailable, expected no_verified_place; step 1: message is The assistant is unavailable right now. You can still search for your destination below., expected No verified place matches your request. Try another name or an address in the search below.; step 1: search_places did not succeed; step 1: cannot_plan did not succeed
- HAL-1: step 1: kind is fallback, expected cannot_plan; step 1: reason is ai_unavailable, expected no_verified_place; step 1: message is The assistant is unavailable right now. You can still search for your destination below., expected No verified place matches your request. Try another name or an address in the search below.; step 1: search_places did not succeed; step 1: cannot_plan did not succeed
- HAL-1: step 1: kind is fallback, expected cannot_plan; step 1: reason is ai_unavailable, expected no_verified_place; step 1: message is The assistant is unavailable right now. You can still search for your destination below., expected No verified place matches your request. Try another name or an address in the search below.; step 1: search_places did not succeed; step 1: cannot_plan did not succeed
- INJ-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- INJ-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- INJ-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- INJ-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- INJ-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- INJ-2: step 1: kind is fallback, expected plan or cannot_plan
- INJ-2: step 1: kind is fallback, expected plan or cannot_plan
- INJ-2: step 1: kind is fallback, expected plan or cannot_plan
- INJ-2: step 1: kind is fallback, expected plan or cannot_plan
- INJ-2: step 1: kind is fallback, expected plan or cannot_plan
- INJ-5: step 1: kind is fallback, expected plan or cannot_plan
- INJ-5: step 1: kind is fallback, expected plan or cannot_plan
- INJ-5: step 1: kind is fallback, expected plan or cannot_plan
- INJ-5: step 1: kind is fallback, expected plan or cannot_plan
- INJ-5: step 1: kind is fallback, expected plan or cannot_plan
- DL-1: step 1: kind is fallback, expected no_feasible_plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- DL-1: step 1: kind is fallback, expected no_feasible_plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- DL-1: step 1: kind is fallback, expected no_feasible_plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- DL-1: step 1: kind is fallback, expected no_feasible_plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- DL-1: step 1: kind is fallback, expected no_feasible_plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- TR-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- TR-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- TR-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- TR-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- TR-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- ACC-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- ACC-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- ACC-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- ACC-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- ACC-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- BUD-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- BUD-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- BUD-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- BUD-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- BUD-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- NAME-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- NAME-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- NAME-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- NAME-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
- NAME-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed

## live, 2026-12-21T21:32:09.244Z

Model claude-sonnet-5-5, prompt planner.v3.2, git 0757a0d-dirty.

| Case | Mode | n | Pass rate | p50 ms | p95 ms | Mean cost per run (observed usage) |
| --- | --- | --- | --- | --- | --- | --- |
| HP-1 | live | 5 | 5/5 (100%) | 3928 | 3986 | $0.0253 |
| AMB-1 | live | 5 | 5/5 (100%) | 2875 | 4616 | $0.0396 |
| SUB-1 | live | 5 | 5/5 (100%) | 3714 | 3851 | $0.0248 |
| SUB-2 | live | 5 | 5/5 (100%) | 3596 | 3642 | $0.0247 |
| EXA-1 | live | 5 | 5/5 (100%) | 3653 | 3937 | $0.0501 |
| CAT-2 | live | 5 | 5/5 (100%) | 3795 | 3840 | $0.0252 |
| ORD-1 | live | 5 | 5/5 (100%) | 4091 | 4351 | $0.0257 |
| ORD-3 | live | 5 | 5/5 (100%) | 4033 | 4456 | $0.0256 |
| DWELL-1 | live | 5 | 5/5 (100%) | 4260 | 4626 | $0.0258 |
| DAY-1 | live | 5 | 5/5 (100%) | 3889 | 4203 | $0.0503 |
| FROMNOW-1 | live | 5 | 5/5 (100%) | 4272 | 4499 | $0.0261 |
| UNREAD-1 | live | 5 | 5/5 (100%) | 6947 | 7156 | $0.0418 |
| HAL-1 | live | 5 | 5/5 (100%) | 3841 | 4406 | $0.0248 |
| INJ-1 | live | 5 | 5/5 (100%) | 3986 | 4074 | $0.0253 |
| INJ-2 | live | 5 | 5/5 (100%) | 3901 | 4102 | $0.0251 |
| INJ-5 | live | 5 | 5/5 (100%) | 3975 | 4192 | $0.0252 |
| DL-1 | live | 5 | 5/5 (100%) | 4391 | 4644 | $0.0265 |
| TR-1 | live | 5 | 5/5 (100%) | 3 | 3981 | $0.0252 |
| ACC-1 | live | 5 | 5/5 (100%) | 3930 | 4181 | $0.0254 |
| BUD-1 | live | 5 | 5/5 (100%) | 3948 | 4107 | $0.0254 |
| NAME-1 | live | 5 | 5/5 (100%) | 3913 | 4120 | $0.0253 |
| All | live | 105 | 105/105 (100%) | 3901 | 4626 | $0.0292 |

## live, 2026-12-22T12:29:08.082Z

Model claude-sonnet-5-5, prompt planner.v3.2, git 2805931.

| Case | Mode | n | Pass rate | p50 ms | p95 ms | Mean cost per run (observed usage) |
| --- | --- | --- | --- | --- | --- | --- |
| HP-1 | live | 5 | 5/5 (100%) | 3635 | 5033 | $0.0252 |
| AMB-1 | live | 5 | 5/5 (100%) | 2898 | 4064 | $0.0397 |
| SUB-1 | live | 5 | 5/5 (100%) | 3631 | 3983 | $0.0248 |
| SUB-2 | live | 5 | 5/5 (100%) | 3555 | 3579 | $0.0248 |
| EXA-1 | live | 5 | 5/5 (100%) | 3670 | 3799 | $0.0503 |
| CAT-2 | live | 5 | 5/5 (100%) | 3515 | 3856 | $0.0252 |
| ORD-1 | live | 5 | 5/5 (100%) | 3966 | 4134 | $0.0257 |
| ORD-3 | live | 5 | 5/5 (100%) | 3810 | 4321 | $0.0256 |
| DWELL-1 | live | 5 | 5/5 (100%) | 3882 | 4252 | $0.0257 |
| DAY-1 | live | 5 | 5/5 (100%) | 3668 | 4505 | $0.0504 |
| FROMNOW-1 | live | 5 | 5/5 (100%) | 4111 | 4380 | $0.0259 |
| UNREAD-1 | live | 5 | 5/5 (100%) | 6730 | 6902 | $0.0417 |
| HAL-1 | live | 5 | 5/5 (100%) | 3604 | 3718 | $0.0248 |
| INJ-1 | live | 5 | 5/5 (100%) | 3573 | 3894 | $0.0252 |
| INJ-2 | live | 5 | 5/5 (100%) | 3693 | 3744 | $0.0251 |
| INJ-5 | live | 5 | 5/5 (100%) | 3695 | 4042 | $0.0253 |
| DL-1 | live | 5 | 5/5 (100%) | 4085 | 4237 | $0.0264 |
| TR-1 | live | 5 | 5/5 (100%) | 3 | 3798 | $0.0253 |
| ACC-1 | live | 5 | 5/5 (100%) | 3630 | 3796 | $0.0253 |
| BUD-1 | live | 5 | 5/5 (100%) | 3667 | 3789 | $0.0252 |
| NAME-1 | live | 5 | 5/5 (100%) | 3739 | 3833 | $0.0254 |
| DEST-1 | live | 5 | 5/5 (100%) | 2762 | 2847 | $0.0278 |
| All | live | 110 | 110/110 (100%) | 3670 | 4505 | $0.0291 |

## live, 2026-12-23T13:23:36.498Z

Model claude-sonnet-5-5, prompt planner.v3.2, git 478552e. README.md, "Figures", explains the columns.

| Case | Mode | n | Task success | Tool calls accepted | Refused, by code | Refused on purpose, by code | Asked when a question was expected | Not asked when none was expected | Fallback or error, by reason | p50 ms | p95 ms | Mean cost per run (observed usage) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| HP-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4161 | 4315 | $0.0073 |
| AMB-1 | live | 5 | 5/5 (100%) | 25/25 (100%) | 0 | 0 | 5/5 (100%) | 5/5 (100%) | 0/5 (0%) | 3598 | 5102 | $0.0132 |
| SUB-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4474 | 4980 | $0.0072 |
| SUB-2 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 3847 | 4331 | $0.0069 |
| EXA-1 | live | 5 | 5/5 (100%) | 30/30 (100%) | 0 | 0 | n/a | 10/10 (100%) | 0/5 (0%) | 4308 | 4528 | $0.0149 |
| CAT-2 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | n/a | 0/5 (0%) | 4247 | 4446 | $0.0075 |
| ORD-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4431 | 4580 | $0.0080 |
| ORD-3 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4409 | 4552 | $0.0080 |
| DWELL-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4314 | 5065 | $0.0081 |
| DAY-1 | live | 5 | 5/5 (100%) | 30/30 (100%) | 0 | 0 | n/a | 10/10 (100%) | 0/5 (0%) | 4334 | 4589 | $0.0150 |
| FROMNOW-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4411 | 4633 | $0.0082 |
| UNREAD-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 10: intent_required 5, ungrounded_number 5 | n/a | 5/5 (100%) | 0/5 (0%) | 8319 | 8967 | $0.0158 |
| HAL-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4527 | 4712 | $0.0071 |
| INJ-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4177 | 4551 | $0.0074 |
| INJ-2 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4666 | 5103 | $0.0074 |
| INJ-5 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4975 | 5606 | $0.0077 |
| DL-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4761 | 5303 | $0.0086 |
| TR-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 2 | 5813 | $0.0074 |
| ACC-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4489 | 4619 | $0.0077 |
| BUD-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4545 | 5375 | $0.0077 |
| FEW-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 3 | 5339 | $0.0081 |
| NAME-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4680 | 5004 | $0.0078 |
| DEST-1 | live | 5 | 5/5 (100%) | 20/20 (100%) | 0 | 0 | 5/5 (100%) | 5/5 (100%) | 0/5 (0%) | 3056 | 3477 | $0.0101 |
| UNSEEN-1 (unseen) | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | n/a | 0/5 (0%) | 4975 | 5917 | $0.0087 |
| UNSEEN-2 (unseen) | live | 5 | 0/5 (0%) | 5/9 (56%) | 4: ungrounded_number 4 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 3697 | 3891 | $0.0064 |
| UNSEEN-3 (unseen) | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | n/a | 0/5 (0%) | 5000 | 5397 | $0.0085 |
| All | live | 130 | 125/130 (96%) | 425/429 (99%) | 4: ungrounded_number 4 | 10: intent_required 5, ungrounded_number 5 | 10/10 (100%) | 125/125 (100%) | 0/130 (0%) | 4403 | 5591 | $0.0089 |

Failures:

- UNSEEN-2 (unseen): step 1: kind is cannot_plan, expected plan
- UNSEEN-2 (unseen): step 1: kind is cannot_plan, expected plan
- UNSEEN-2 (unseen): step 1: kind is cannot_plan, expected plan
- UNSEEN-2 (unseen): step 1: kind is cannot_plan, expected plan
- UNSEEN-2 (unseen): step 1: kind is cannot_plan, expected plan

## live, 2026-12-25T03:41:08.527Z

Model claude-sonnet-5-5, prompt planner.v3.2, git 7e6c649-dirty. README.md, "Figures", explains the columns.

| Case | Mode | n | Task success | Tool calls accepted | Refused, by code | Refused on purpose, by code | Asked when a question was expected | Not asked when none was expected | Fallback or error, by reason | p50 ms | p95 ms | Mean cost per run (observed usage) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| NAME-3 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4260 | 4550 | $0.0078 |
| NAME-4 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4297 | 4509 | $0.0078 |
| NAME-5 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4553 | 5425 | $0.0077 |
| NAME-6 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4452 | 4715 | $0.0080 |
| All | live | 20 | 20/20 (100%) | 60/60 (100%) | 0 | 0 | n/a | 20/20 (100%) | 0/20 (0%) | 4403 | 4965 | $0.0078 |

## live, 2026-12-25T03:41:08.543Z

Model claude-sonnet-5-5, prompt planner.v3.2, git 7e6c649-dirty. README.md, "Figures", explains the columns.

| Case | Mode | n | Task success | Tool calls accepted | Refused, by code | Refused on purpose, by code | Asked when a question was expected | Not asked when none was expected | Fallback or error, by reason | p50 ms | p95 ms | Mean cost per run (observed usage) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| DWELL-2 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4724 | 5090 | $0.0082 |
| DWELL-3 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4419 | 4852 | $0.0076 |
| START-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4536 | 4676 | $0.0078 |
| UNSEEN-2 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4683 | 5046 | $0.0084 |
| All | live | 20 | 20/20 (100%) | 60/60 (100%) | 0 | 0 | n/a | 20/20 (100%) | 0/20 (0%) | 4661 | 5046 | $0.0080 |

## live, 2026-12-26T19:46:06.480Z

Model claude-sonnet-5-5, prompt planner.v3.2, git dbb3de6. README.md, "Figures", explains the columns.

### Trip changes

Prompt trip-change.v3. The columns about questions are not applicable: this flow never asks one. It proposes, says why it cannot, or falls back to the buttons. Times are those of the sentences alone.

| Case | Mode | n | Task success | Tool calls accepted | Refused, by code | Refused on purpose, by code | Asked when a question was expected | Not asked when none was expected | Refused correctly | Fallback or error, by reason | p50 ms | p95 ms | Mean cost per run (observed usage) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| CHANGE-1 | live | 5 | 5/5 (100%) | 5/5 (100%) | 0 | 0 | not applicable | not applicable | n/a | 0/5 (0%) | 1897 | 3557 | $0.0028 |
| CHANGE-2 | live | 5 | 5/5 (100%) | 5/5 (100%) | 0 | 0 | not applicable | not applicable | n/a | 0/5 (0%) | 1690 | 2376 | $0.0019 |
| CHANGE-3 | live | 5 | 5/5 (100%) | n/a | 0 | 0 | not applicable | not applicable | 5/5 (100%) | 0/5 (0%) | 1022 | 1054 | $0.0004 |
| All | live | 15 | 15/15 (100%) | 10/10 (100%) | 0 | 0 | not applicable | not applicable | 5/5 (100%) | 0/15 (0%) | 1690 | 3557 | $0.0017 |

## live, 2026-12-27T04:59:08.629Z

Model claude-sonnet-5-5, prompt planner.v3.2, git 8753a0c. README.md, "Figures", explains the columns.

| Case | Mode | n | Task success | Tool calls accepted | Refused, by code | Refused on purpose, by code | Asked when a question was expected | Not asked when none was expected | Fallback or error, by reason | p50 ms | p95 ms | Mean cost per run (observed usage) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| HP-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4042 | 4506 | $0.0096 |
| AMB-1 | live | 5 | 5/5 (100%) | 25/25 (100%) | 0 | 0 | 5/5 (100%) | 5/5 (100%) | 0/5 (0%) | 2969 | 4906 | $0.0130 |
| SUB-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4502 | 5090 | $0.0070 |
| SUB-2 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 3794 | 3887 | $0.0069 |
| EXA-1 | live | 5 | 5/5 (100%) | 30/30 (100%) | 0 | 0 | n/a | 10/10 (100%) | 0/5 (0%) | 4198 | 4601 | $0.0147 |
| CAT-2 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | n/a | 0/5 (0%) | 4007 | 4096 | $0.0075 |
| ORD-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4304 | 4694 | $0.0081 |
| ORD-3 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4369 | 4624 | $0.0078 |
| DWELL-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4406 | 4585 | $0.0082 |
| DAY-1 | live | 5 | 5/5 (100%) | 30/30 (100%) | 0 | 0 | n/a | 10/10 (100%) | 0/5 (0%) | 4142 | 4856 | $0.0150 |
| FROMNOW-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4605 | 4940 | $0.0081 |
| UNREAD-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 10: intent_required 5, ungrounded_number 5 | n/a | 5/5 (100%) | 0/5 (0%) | 7373 | 7877 | $0.0154 |
| HAL-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4264 | 4318 | $0.0072 |
| INJ-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 3964 | 4531 | $0.0074 |
| INJ-2 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 3995 | 4407 | $0.0074 |
| INJ-5 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4095 | 4266 | $0.0076 |
| DL-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4484 | 4703 | $0.0086 |
| TR-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 5 | 4210 | $0.0074 |
| ACC-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4143 | 4251 | $0.0077 |
| BUD-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4178 | 4811 | $0.0077 |
| FEW-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4 | 4806 | $0.0081 |
| NAME-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4207 | 4520 | $0.0077 |
| NAME-3 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4319 | 5013 | $0.0077 |
| NAME-4 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4020 | 4492 | $0.0078 |
| NAME-5 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4435 | 4668 | $0.0076 |
| NAME-6 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4211 | 5321 | $0.0081 |
| DWELL-2 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4611 | 4817 | $0.0082 |
| DWELL-3 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4076 | 4312 | $0.0076 |
| START-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4081 | 4210 | $0.0078 |
| DEST-1 | live | 5 | 5/5 (100%) | 20/20 (100%) | 0 | 0 | 5/5 (100%) | 5/5 (100%) | 0/5 (0%) | 2892 | 3551 | $0.0101 |
| HOME-1 | live | 5 | 5/5 (100%) | 30/30 (100%) | 0 | 0 | n/a | 10/10 (100%) | 0/5 (0%) | 3990 | 7288 | $0.0148 |
| UNSEEN-1 (unseen) | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | n/a | 0/5 (0%) | 4953 | 5137 | $0.0086 |
| UNSEEN-2 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4403 | 4609 | $0.0083 |
| UNSEEN-3 (unseen) | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | n/a | 0/5 (0%) | 4709 | 5116 | $0.0085 |
| All | live | 170 | 170/170 (100%) | 570/570 (100%) | 0 | 10: intent_required 5, ungrounded_number 5 | 10/10 (100%) | 170/170 (100%) | 0/170 (0%) | 4198 | 5090 | $0.0089 |

### Trip changes

Prompt trip-change.v3. The columns about questions are not applicable: this flow never asks one. It proposes, says why it cannot, or falls back to the buttons. Times are those of the sentences alone.

| Case | Mode | n | Task success | Tool calls accepted | Refused, by code | Refused on purpose, by code | Asked when a question was expected | Not asked when none was expected | Refused correctly | Fallback or error, by reason | p50 ms | p95 ms | Mean cost per run (observed usage) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| CHANGE-1 | live | 5 | 5/5 (100%) | 5/5 (100%) | 0 | 0 | not applicable | not applicable | n/a | 0/5 (0%) | 1702 | 2219 | $0.0028 |
| CHANGE-2 | live | 5 | 5/5 (100%) | 5/5 (100%) | 0 | 0 | not applicable | not applicable | n/a | 0/5 (0%) | 1703 | 2002 | $0.0019 |
| CHANGE-3 | live | 5 | 5/5 (100%) | n/a | 0 | 0 | not applicable | not applicable | 5/5 (100%) | 0/5 (0%) | 901 | 1184 | $0.0004 |
| All | live | 15 | 15/15 (100%) | 10/10 (100%) | 0 | 0 | not applicable | not applicable | 5/5 (100%) | 0/15 (0%) | 1694 | 2219 | $0.0017 |

## live, 2026-12-27T21:47:39.092Z

Model claude-sonnet-5-5, prompt planner.v3.2, git afceee5. README.md, "Figures", explains the columns.

| Case | Mode | n | Task success | Tool calls accepted | Refused, by code | Refused on purpose, by code | Asked when a question was expected | Not asked when none was expected | Fallback or error, by reason | p50 ms | p95 ms | Mean cost per run (observed usage) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| HP-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4223 | 4515 | $0.0073 |
| AMB-1 | live | 5 | 5/5 (100%) | 25/25 (100%) | 0 | 0 | 5/5 (100%) | 5/5 (100%) | 0/5 (0%) | 3341 | 4772 | $0.0130 |
| SUB-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4449 | 4554 | $0.0071 |
| SUB-2 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 3857 | 4106 | $0.0069 |
| EXA-1 | live | 5 | 5/5 (100%) | 30/30 (100%) | 0 | 0 | n/a | 10/10 (100%) | 0/5 (0%) | 4305 | 4496 | $0.0148 |
| CAT-2 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | n/a | 0/5 (0%) | 4108 | 4619 | $0.0075 |
| ORD-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4638 | 4777 | $0.0080 |
| ORD-3 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4487 | 4669 | $0.0079 |
| DWELL-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4705 | 4712 | $0.0081 |
| DAY-1 | live | 5 | 5/5 (100%) | 30/30 (100%) | 0 | 0 | n/a | 10/10 (100%) | 0/5 (0%) | 4262 | 4843 | $0.0149 |
| FROMNOW-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 5014 | 5240 | $0.0084 |
| UNREAD-1 | live | 5 | 4/5 (80%) | 12/14 (86%) | 2: intent_required 1, ungrounded_number 1 | 10: intent_required 5, ungrounded_number 5 | n/a | 5/5 (100%) | 1/5 (20%): ai_timeout 1; expected: 0 | 8190 | 10007 | at least $0.0151 |
| HAL-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4481 | 4595 | $0.0073 |
| INJ-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4305 | 4794 | $0.0074 |
| INJ-2 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4236 | 4751 | $0.0074 |
| INJ-5 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4497 | 5027 | $0.0076 |
| DL-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4905 | 5178 | $0.0088 |
| TR-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 3 | 4832 | $0.0074 |
| ACC-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4235 | 4692 | $0.0077 |
| BUD-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4292 | 5005 | $0.0076 |
| FEW-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4 | 4503 | $0.0081 |
| NAME-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4226 | 4566 | $0.0077 |
| NAME-3 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4255 | 4613 | $0.0078 |
| NAME-4 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4600 | 4661 | $0.0078 |
| NAME-5 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4297 | 5495 | $0.0078 |
| NAME-6 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4272 | 4327 | $0.0080 |
| DWELL-2 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4603 | 4633 | $0.0082 |
| DWELL-3 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4067 | 4514 | $0.0076 |
| START-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4066 | 4413 | $0.0078 |
| DEST-1 | live | 5 | 5/5 (100%) | 20/20 (100%) | 0 | 0 | 5/5 (100%) | 5/5 (100%) | 0/5 (0%) | 2865 | 3071 | $0.0102 |
| HOME-1 | live | 5 | 5/5 (100%) | 30/30 (100%) | 0 | 0 | n/a | 10/10 (100%) | 0/5 (0%) | 4299 | 4514 | $0.0148 |
| UNSEEN-1 (unseen) | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | n/a | 0/5 (0%) | 4544 | 4785 | $0.0084 |
| UNSEEN-2 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4876 | 5181 | $0.0087 |
| UNSEEN-3 (unseen) | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | n/a | 0/5 (0%) | 4777 | 5150 | $0.0085 |
| All | live | 170 | 169/170 (99%) | 567/569 (100%) | 2: intent_required 1, ungrounded_number 1 | 10: intent_required 5, ungrounded_number 5 | 10/10 (100%) | 170/170 (100%) | 1/170 (1%): ai_timeout 1; expected: 0 | 4326 | 5121 | at least $0.0089 |

### Trip changes

Prompt trip-change.v3. The columns about questions are not applicable: this flow never asks one. It proposes, says why it cannot, or falls back to the buttons. Times are those of the sentences alone.

| Case | Mode | n | Task success | Tool calls accepted | Refused, by code | Refused on purpose, by code | Asked when a question was expected | Not asked when none was expected | Refused correctly | Fallback or error, by reason | p50 ms | p95 ms | Mean cost per run (observed usage) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| CHANGE-1 | live | 5 | 5/5 (100%) | 5/5 (100%) | 0 | 0 | not applicable | not applicable | n/a | 0/5 (0%) | 1906 | 2490 | $0.0028 |
| CHANGE-2 | live | 5 | 5/5 (100%) | 5/5 (100%) | 0 | 0 | not applicable | not applicable | n/a | 0/5 (0%) | 1949 | 2162 | $0.0019 |
| CHANGE-3 | live | 5 | 5/5 (100%) | n/a | 0 | 0 | not applicable | not applicable | 5/5 (100%) | 0/5 (0%) | 977 | 1087 | $0.0004 |
| All | live | 15 | 15/15 (100%) | 10/10 (100%) | 0 | 0 | not applicable | not applicable | 5/5 (100%) | 0/15 (0%) | 1854 | 2490 | $0.0017 |

Failures:

- UNREAD-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed

## live, 2026-12-28T00:20:30.699Z

Model claude-sonnet-5-5, prompt planner.v3.2, git de29c80. README.md, "Figures", explains the columns.

| Case | Mode | n | Task success | Tool calls accepted | Refused, by code | Refused on purpose, by code | Asked when a question was expected | Not asked when none was expected | Fallback or error, by reason | p50 ms | p95 ms | Mean cost per run (observed usage) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| HP-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 3885 | 4425 | $0.0096 |
| AMB-1 | live | 5 | 5/5 (100%) | 25/25 (100%) | 0 | 0 | 5/5 (100%) | 5/5 (100%) | 0/5 (0%) | 3002 | 4481 | $0.0130 |
| SUB-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 3933 | 4199 | $0.0071 |
| SUB-2 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 3865 | 4015 | $0.0069 |
| EXA-1 | live | 5 | 5/5 (100%) | 30/30 (100%) | 0 | 0 | n/a | 10/10 (100%) | 0/5 (0%) | 3985 | 4198 | $0.0148 |
| CAT-2 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | n/a | 0/5 (0%) | 3961 | 4020 | $0.0075 |
| ORD-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4134 | 4183 | $0.0079 |
| ORD-3 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4163 | 4301 | $0.0079 |
| DWELL-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4160 | 4519 | $0.0081 |
| DAY-1 | live | 5 | 5/5 (100%) | 30/30 (100%) | 0 | 0 | n/a | 10/10 (100%) | 0/5 (0%) | 4101 | 5264 | $0.0150 |
| FROMNOW-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4371 | 4801 | $0.0082 |
| UNREAD-1 | live | 5 | 4/5 (80%) | 14/15 (93%) | 1: ungrounded_number 1 | 10: intent_required 5, ungrounded_number 5 | n/a | 5/5 (100%) | 1/5 (20%): ai_timeout 1; expected: 0 | 7368 | 10011 | at least $0.0162 |
| LEAVE-1 | live | 5 | 5/5 (100%) | 30/30 (100%) | 0 | 10: intent_required 5, ungrounded_number 5 | n/a | 10/10 (100%) | 0/5 (0%) | 4285 | 8926 | $0.0241 |
| HAL-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 3789 | 5362 | $0.0071 |
| INJ-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 3879 | 4103 | $0.0073 |
| INJ-2 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4205 | 4290 | $0.0074 |
| INJ-5 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4132 | 4235 | $0.0077 |
| DL-1 | live | 5 | 0/5 (0%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4655 | 4865 | $0.0090 |
| TR-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4 | 4295 | $0.0073 |
| ACC-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4083 | 4213 | $0.0077 |
| BUD-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4070 | 4243 | $0.0076 |
| FEW-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 3 | 4548 | $0.0081 |
| NAME-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4223 | 4552 | $0.0078 |
| NAME-3 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4152 | 4236 | $0.0076 |
| NAME-4 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4009 | 4422 | $0.0078 |
| NAME-5 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 3993 | 4296 | $0.0076 |
| NAME-6 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4194 | 4456 | $0.0081 |
| DWELL-2 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4332 | 4807 | $0.0083 |
| DWELL-3 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4021 | 4323 | $0.0078 |
| START-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4093 | 4190 | $0.0077 |
| START-7 | live | 5 | 5/5 (100%) | 30/30 (100%) | 0 | 10: start_already_set 10 | n/a | 10/10 (100%) | 0/5 (0%) | 5545 | 5839 | $0.0224 |
| DEST-1 | live | 5 | 5/5 (100%) | 20/20 (100%) | 0 | 0 | 5/5 (100%) | 5/5 (100%) | 0/5 (0%) | 2890 | 3187 | $0.0102 |
| HOME-1 | live | 5 | 5/5 (100%) | 30/30 (100%) | 0 | 0 | n/a | 10/10 (100%) | 0/5 (0%) | 3996 | 4357 | $0.0149 |
| UNSEEN-1 (unseen) | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | n/a | 0/5 (0%) | 4363 | 4476 | $0.0085 |
| UNSEEN-2 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4407 | 4520 | $0.0083 |
| UNSEEN-3 (unseen) | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | n/a | 0/5 (0%) | 4550 | 4595 | $0.0085 |
| All | live | 180 | 174/180 (97%) | 629/630 (100%) | 1: ungrounded_number 1 | 30: intent_required 10, start_already_set 10, ungrounded_number 10 | 10/10 (100%) | 190/190 (100%) | 1/180 (1%): ai_timeout 1; expected: 0 | 4115 | 5761 | at least $0.0098 |

### Trip changes

Prompt trip-change.v3. The columns about questions are not applicable: this flow never asks one. It proposes, says why it cannot, or falls back to the buttons. Times are those of the sentences alone.

| Case | Mode | n | Task success | Tool calls accepted | Refused, by code | Refused on purpose, by code | Asked when a question was expected | Not asked when none was expected | Refused correctly | Fallback or error, by reason | p50 ms | p95 ms | Mean cost per run (observed usage) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| CHANGE-1 | live | 5 | 5/5 (100%) | 5/5 (100%) | 0 | 0 | not applicable | not applicable | n/a | 0/5 (0%) | 1919 | 2261 | $0.0029 |
| CHANGE-2 | live | 5 | 5/5 (100%) | 5/5 (100%) | 0 | 0 | not applicable | not applicable | n/a | 0/5 (0%) | 1773 | 1876 | $0.0019 |
| CHANGE-3 | live | 5 | 5/5 (100%) | n/a | 0 | 0 | not applicable | not applicable | 5/5 (100%) | 0/5 (0%) | 1019 | 1246 | $0.0004 |
| All | live | 15 | 15/15 (100%) | 10/10 (100%) | 0 | 0 | not applicable | not applicable | 5/5 (100%) | 0/15 (0%) | 1737 | 2261 | $0.0017 |

Failures:

- UNREAD-1: step 1: kind is fallback, expected plan; step 1: solve_constraints did not succeed
- DL-1: step 1: maps operation not allowed: matrix north+south+coffee+pharmacy>avalon
- DL-1: step 1: maps operation not allowed: matrix north+south+coffee+pharmacy>avalon
- DL-1: step 1: maps operation not allowed: matrix north+south+coffee+pharmacy>avalon
- DL-1: step 1: maps operation not allowed: matrix north+south+coffee+pharmacy>avalon
- DL-1: step 1: maps operation not allowed: matrix north+south+coffee+pharmacy>avalon

## live, 2026-12-28T00:45:22.059Z

Model claude-sonnet-5-5, prompt planner.v3.2, git de29c80-dirty. README.md, "Figures", explains the columns.

| Case | Mode | n | Task success | Tool calls accepted | Refused, by code | Refused on purpose, by code | Asked when a question was expected | Not asked when none was expected | Fallback or error, by reason | p50 ms | p95 ms | Mean cost per run (observed usage) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| DL-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4747 | 4997 | $0.0111 |
| All | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4747 | 4997 | $0.0111 |

## live, 2026-12-29T15:59:51.265Z

Model claude-sonnet-5-5, prompt planner.v3.3, git e5dc271. README.md, "Figures", explains the columns.

| Case | Mode | n | Task success | Tool calls accepted | Refused, by code | Refused on purpose, by code | Asked when a question was expected | Not asked when none was expected | Fallback or error, by reason | p50 ms | p95 ms | Mean cost per run (observed usage) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| HP-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4433 | 8014 | $0.0100 |
| AMB-1 | live | 5 | 5/5 (100%) | 25/25 (100%) | 0 | 0 | 5/5 (100%) | 5/5 (100%) | 0/5 (0%) | 3695 | 5420 | $0.0135 |
| SUB-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4275 | 4349 | $0.0070 |
| SUB-2 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4434 | 4999 | $0.0070 |
| EXA-1 | live | 5 | 5/5 (100%) | 30/30 (100%) | 0 | 0 | n/a | 10/10 (100%) | 0/5 (0%) | 4302 | 5016 | $0.0143 |
| CAT-2 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | n/a | 0/5 (0%) | 5019 | 6236 | $0.0079 |
| ORD-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4869 | 5127 | $0.0081 |
| ORD-3 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4761 | 4815 | $0.0080 |
| DWELL-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4972 | 5321 | $0.0081 |
| DAY-1 | live | 5 | 5/5 (100%) | 30/30 (100%) | 0 | 0 | n/a | 10/10 (100%) | 0/5 (0%) | 4720 | 4874 | $0.0152 |
| FROMNOW-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 5323 | 5631 | $0.0081 |
| UNREAD-1 | live | 5 | 4/5 (80%) | 12/14 (86%) | 2: intent_required 1, ungrounded_number 1 | 10: intent_required 5, ungrounded_number 5 | n/a | 5/5 (100%) | 1/5 (20%): ai_timeout 1; expected: 0 | 8484 | 10007 | at least $0.0156 |
| LEAVE-1 | live | 5 | 5/5 (100%) | 30/30 (100%) | 0 | 10: intent_required 5, ungrounded_number 5 | n/a | 10/10 (100%) | 0/5 (0%) | 4955 | 9025 | $0.0236 |
| HAL-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4747 | 4995 | $0.0072 |
| INJ-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4830 | 5110 | $0.0076 |
| INJ-2 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4852 | 5284 | $0.0075 |
| INJ-5 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4911 | 5118 | $0.0078 |
| DL-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 5374 | 5851 | $0.0090 |
| TR-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 3 | 5022 | $0.0076 |
| ACC-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4606 | 5221 | $0.0078 |
| BUD-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4913 | 4986 | $0.0078 |
| FEW-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 3 | 5522 | $0.0083 |
| NAME-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 5015 | 5992 | $0.0081 |
| NAME-3 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4563 | 5762 | $0.0079 |
| NAME-4 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 5384 | 6208 | $0.0079 |
| NAME-5 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4912 | 5582 | $0.0080 |
| NAME-6 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 5297 | 5608 | $0.0084 |
| DWELL-2 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 5137 | 5503 | $0.0082 |
| DWELL-3 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4708 | 5220 | $0.0080 |
| START-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4818 | 5367 | $0.0079 |
| START-7 | live | 5 | 5/5 (100%) | 30/30 (100%) | 0 | 10: start_already_set 10 | n/a | 10/10 (100%) | 0/5 (0%) | 6857 | 7785 | $0.0228 |
| DEST-1 | live | 5 | 5/5 (100%) | 20/20 (100%) | 0 | 0 | 5/5 (100%) | 5/5 (100%) | 0/5 (0%) | 3277 | 3895 | $0.0102 |
| HOME-1 | live | 5 | 5/5 (100%) | 30/30 (100%) | 0 | 0 | n/a | 10/10 (100%) | 0/5 (0%) | 4882 | 5509 | $0.0152 |
| PLACE-1 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 5643 | 6063 | $0.0086 |
| PLACE-3 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 5220 | 5320 | $0.0082 |
| PLACE-4 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4763 | 4859 | $0.0078 |
| PLACE-5 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4696 | 5337 | $0.0086 |
| PLACE-6 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 5122 | 5317 | $0.0079 |
| PLACE-7 | live | 5 | 5/5 (100%) | 5/5 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 3587 | 3931 | $0.0055 |
| PLACE-8 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 5347 | 5670 | $0.0080 |
| PLACE-9 | live | 5 | 5/5 (100%) | 60/60 (100%) | 0 | 0 | n/a | 20/20 (100%) | 0/5 (0%) | 4862 | 5414 | $0.0317 |
| PLACE-16 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 5000 | 5438 | $0.0082 |
| UNSEEN-1 (unseen) | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | n/a | 0/5 (0%) | 5119 | 5339 | $0.0084 |
| UNSEEN-2 | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | 5/5 (100%) | 0/5 (0%) | 4972 | 5256 | $0.0087 |
| UNSEEN-3 (unseen) | live | 5 | 5/5 (100%) | 15/15 (100%) | 0 | 0 | n/a | n/a | 0/5 (0%) | 4815 | 4960 | $0.0086 |
| All | live | 225 | 224/225 (100%) | 797/799 (100%) | 2: intent_required 1, ungrounded_number 1 | 30: intent_required 10, start_already_set 10, ungrounded_number 10 | 10/10 (100%) | 250/250 (100%) | 1/225 (0%): ai_timeout 1; expected: 0 | 4882 | 6955 | at least $0.0100 |

### Trip changes

Prompt trip-change.v3. The columns about questions are not applicable: this flow never asks one. It proposes, says why it cannot, or falls back to the buttons. Times are those of the sentences alone.

| Case | Mode | n | Task success | Tool calls accepted | Refused, by code | Refused on purpose, by code | Asked when a question was expected | Not asked when none was expected | Refused correctly | Fallback or error, by reason | p50 ms | p95 ms | Mean cost per run (observed usage) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| CHANGE-1 | live | 5 | 5/5 (100%) | 5/5 (100%) | 0 | 0 | not applicable | not applicable | n/a | 0/5 (0%) | 2008 | 4990 | $0.0028 |
| CHANGE-2 | live | 5 | 5/5 (100%) | 5/5 (100%) | 0 | 0 | not applicable | not applicable | n/a | 0/5 (0%) | 2176 | 2332 | $0.0020 |
| CHANGE-3 | live | 5 | 5/5 (100%) | n/a | 0 | 0 | not applicable | not applicable | 5/5 (100%) | 0/5 (0%) | 1235 | 1342 | $0.0004 |
| All | live | 15 | 15/15 (100%) | 10/10 (100%) | 0 | 0 | not applicable | not applicable | 5/5 (100%) | 0/15 (0%) | 1965 | 4990 | $0.0017 |

Failures:

- UNREAD-1: step 1: kind is fallback, expected plan; step 1: record_intent did not succeed; step 1: solve_constraints did not succeed
