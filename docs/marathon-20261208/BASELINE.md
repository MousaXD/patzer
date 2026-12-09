# Baseline certification ledger

Exact source baseline f94e34df86d0700e1376b85d8a35aff76a5e73b9; documentation-only integration cbdfd5f. Local repository and origin verified; original main remote SHA f94e34df...; integration branch did not exist remotely at initial inspection. No production DB, credentials, service, deployment or upstream synchronization used.

Environment: Linux x86_64, Node v22.23.2, npm 11.18.0, SQLite 3.49.2 (in-memory probe). 12 logical CPUs; memory availability varies (observed 2634 MiB at baseline benchmark). npm ci succeeded (340 packages added; lockfile unchanged). Existing setup script installed Stockfish 17, SHA-256 4c22bce76bb3b08b20d761e5c268b802df2d52bdbbd98494d558e880bd6beceb, uciok and readyok. Explicit synthetic DB path under /tmp/patzer-marathon-20261208.N8vBHo. Test suites use own scratch fixtures.

| Check | Result | Evidence |
|---|---|---|
| Git diff --check 97de93d HEAD | PASS | Eight documentation additions only |
| npm ci | PASS | 340 added, audit warned 13 vulnerabilities; lock unchanged |
| npm run typecheck | PASS | exit 0, wall 43.14s, max RSS 820512 KiB |
| npm test with PATZER_TEST_STOCKFISH | PASS | 153/153 files, 1497/1497 tests, wall 58.01s, max RSS 485432 KiB |
| npm run build | PASS | exit 0, wall 47.34s, max RSS 786792 KiB; largest chunk warning (655.21 kB, 206.08 kB gzip) |
| node --test integrations/mcp/test.mjs (empty env except PATH) | PASS | 7/7 fake-backend tests, not cloud proof |
| Existing read-budget script | PASS | 20,000 synthetic games/5,000 aggregate-only analyses; 5 warmups + 60 measured |
| Independent UCI baseline | PASS | 9 searches, 0 failures, depth 8, 3 trials/position, Threads 1, Hash 16MiB, MultiPV 3 |
| npm run test:e2e; test:resume; test:oidc | PASS | Each exit 0 against isolated scratch DB; all protocol, resume and SSO checks passed |
| node scripts/test-review-migration.mjs | PASS | Verified legacy source constraint rebuild, online backup/restore, idempotence and malformed/interrupted migration rollback (expected negative controls) |
| Existing Chrome PvP UI and resume UI | PASS | npm run test:ui; npm run test:resume-ui; isolated DBs, scratch Playwright 1.56.1, installed Chrome; screenshots retained outside repo |
| Docker, Node 20, full review/accessibility and real cloud | OPEN | Not yet run; no claimed pass |

Measured read budget (ms): library p50 8.348, p95 9.865, max 12.335; Insights p50 48.591, p95 56.836, max 61.431. Aggregate-only fixture, not realistic full-ply load. Independent UCI 3 positions/3 trials, no score spread per position, mean elapsed rounded 2/0/2ms; shallow tiny corpus, not a classification quality certificate. Real-engine tests enabled, not a sealed independent holdout. No observed baseline application test failures in core typecheck/test/build; install audit warnings and bundle warning retained as existing risks. Local raw logs under /tmp/patzer-marathon-20261208.N8vBHo; UCI report ignored under qa/review-excellence/results/uci-reference.json.

CI normal triggers main pushes/PRs, other dedicated named branches and release tags; integration branch pushes will not trigger ordinary CI. Local equivalent checks remain required. Do not infer Node 20, Docker or physical-device certification from current results.


## Phase 1f cold-process comparison (additional diagnostic, original baseline retained)

Same pinned Stockfish SHA-256 (see above) and Node v22.23.2/npm 11.18.0. This diagnostic uses legal synthetic trajectories with synthetic evaluations, not an engine quality benchmark or production performance SLA. Run `node --import tsx scripts/marathon-insights-evidence-budget.mjs 30 40`, `300 40` and `300 100` on disposable data. Fresh child processes for signed, unsigned, materialized and tampered/corrupted cases; three successive request timings in ms, separate bounded backfill timing. Full owner population and coverage checked; no data loss. Longer-game generator stops before a terminal position that would make synthetic zero scores false.

| Games / actual plies | Phase 1e cold / warm | Phase 1f signed cold / warm | Unsigned cold / warm | Backfill | Backfilled cold |
|---|---|---|---|---:|---:|
| 30 / 1,200 | 727 / 7,6 | 50 / 7,11 | 1,161 / 7,7 | 973 | 54 |
| 300 / 12,000 | 5,666 / 97,30 | 102 / 34,34 | 5,452 / 30,30 | 5,424 | 88 |
| 300 / 29,623 | not measured | 131 / 71,63 | 16,280 / 148,123 | 18,274 | 180 |

Signed-summary tamper cold 144/146/260ms; evidence corruption cold 69/110/241ms respectively; all exact corruption controls PASS. Initial historical validation remains costly. Raw evidence bytes are still digested; materialization is not yet an indexed lifetime aggregation certificate. Shared host load varies, no formal p95/RSS/event-loop measurement for these cases. Logs `/tmp/patzer-phase1f.rJDopd/bench{30,300,300long-rerun}.log`. Initial long-case failure retained in bench300long.log, corrected synthetic fixture, not a loosened terminal gate.

## Phase 1g/1h realistic 1,000-game diagnostic

Workload 1,000 complete synthetic legal games, 39,889 plies, synthetic scores (not independent engine evidence). Same diagnostic with three sequential Insights/library requests in each fresh child process, signed/unsigned/backfilled/tampered/corrupt cases; library page size 40, follows Insights in same process. Therefore library first request is not an independent cold-library-only measurement; unsigned library also benefits from warmed in-process summaries. Scheduled immediate delay measures that library turn, not sustained event-loop lag distribution. RSS is child maxRSS, not whole host/Stockfish process group. Compare separate runs under variable host load; first run overlapped earlier suite. No p95, production SLA or independent aggregate-oracle claim.

| Metric | Before bilateral summary reuse | After bilateral summary reuse |
|---|---:|---:|
| Signed Insights first / next two (ms) | 285 / 122,107 | 243 / 133,132 |
| Signed library first / next two (ms) | 830 / 864,717 | 15 / 8,8 |
| Signed library scheduled-turn delay (ms) | 830 / 864,717 | 15 / 9,9 |
| Unsigned Insights first / next two (ms) | 38141 / 244,129 | 19634 / 189,106 |
| Unsigned library first / next two (ms) | 807 / 1001,754 | 13 / 6,6 |
| Signed child maxRSS (KiB) | 158496 | 141220 |
| Unsigned child maxRSS (KiB) | 164184 | 158000 |
| Signed Insights / library response bytes | 3709 / 19545 | 3709 / 19545 |
| Explicit backfill (ms) | 29688 | 24113 |
| Backfilled Insights first / next two (ms) | 262 / 128,114 | 253 / 99,105 |
| Tampered / corrupted first Insights (ms) | 541 / 276 | 278 / 261 |

Both runs exact corruption-exclusion controls PASS. Before at a055338; after b56159d (same relevant application source as integrated 8edf1ae). Logs /tmp/patzer-phase1g.nLXABm/bench1000.log and bench1000-optimized.log. Observed first library request 55.3x faster; do not attribute entire difference to one change under uncontrolled load. No 10k full-ply run, independent library-first cold workload, full aggregate oracle, rated-history load or sustained latency certificate. Host near 96% disk utilization with heavy swap; avoid concurrent large jobs.

Refreshed 30/300-game diagnostics on application 253e292, serial after operational gates (same method as 1k, exact corruption controls PASS):

| Games / plies | Signed Insights first / next two (ms) | Unsigned Insights first / next two (ms) | Signed library first / next two (ms) | Library turn delay (ms) | Signed child maxRSS (KiB) | Insights / library bytes | Backfill (ms) |
|---|---|---|---|---|---:|---|---:|
| 30 / 1,200 | 36 / 4,6 | 565 / 5,4 | 10 / 8,5 | 10 / 9,6 | 113056 | 2532 / 14576 | 443 |
| 300 / 12,000 | 100 / 39,38 | 5462 / 32,29 | 11 / 8,6 | 11 / 9,7 | 126704 | 3700 / 19542 | 5106 |

Backfilled restart first Insights 36/102 ms respectively; tampered 79/159 ms, corrupted 67/152 ms. Raw logs /tmp/patzer-phase1h.TOxHOO/bench30.log and bench300.log. No 10k workload or independent rating-history/aggregate oracle certificate.

## Phase 1i — independent neutral full-ply oracle and genuinely library-first cold diagnostics

Application c38a0a67bcce81d015e811fa35a5a607419ff154, with 30-game repeat after browser-test-only 02fe3d05bb1da9adad63312422f0785b174e2294 (same application and diagnostic content). Node 22.23.2, local synthetic database, pinned legal trajectories, 40-ply maximum, deterministic seed, shortened before terminal, alternating owner color plus unknown owners, explicit book and forced-choice coverage, three rating updates per owner game and separate second owner. Scores are neutral synthetic fixture values, not actual engine accuracy measurements. Independently count legal choices by replay actor and expected eligible/book/forced/excellent counts, validate aggregate totals/coverage, bilateral displayed accuracy, bounded rating counts/endpoints/extrema, 40-row page membership/order and isolated second owner. Oracle uses chess.js legal replay, not the production summary reducer. Not an independently curated real-game or all-classifier/nonneutral-score oracle.

Reproduce with `env -i PATH="$PATH" HOME="$HOME" UPDATE_CHECK=0 CHESSCOM_SYNC_MINUTES=0 node --import tsx scripts/marathon-insights-evidence-budget.mjs 30 40` (then 300 and 1000 separately). Each case uses a fresh Node child and makes three requests to each route in the named order. Cold means a fresh application process, not a flushed filesystem cache. The signed/unsigned cases run on the same fixture population; explicit materialization cost is separate. Times include response read; scheduled-turn delay is an event-loop blocking indicator using a scheduled timer, not sustained-load p95. RSS is child maxRSS in KiB. Response bytes are actual serialized JSON lengths. No simultaneous expensive validation workloads. Raw logs /tmp/patzer-phase1i.x7fXNc.

| Games / plies | Case | Insights first / next two ms | Library first / next two ms | Insights / library scheduled-turn delay ms (all three) | Child maxRSS KiB | Insights / library bytes |
|---|---|---|---|---|---:|---|
| 30 / 1,200 | Signed, Insights-first | 40/9/7 | 9/7/5 | 40/10/10 / 12/7/5 | 118184 | 6149 / 14564 |
| 30 / 1,200 | Unsigned, Insights-first | 1091/7/7 | 9/5/5 | 1091/7/7 / 10/5/5 | 123892 | 6149 / 14564 |
| 30 / 1,200 | Signed, library-first | 15/12/5 | 482/6/5 | 16/12/5 / 482/6/5 | 114340 | 6149 / 14564 |
| 30 / 1,200 | Unsigned, library-first | 8/6/5 | 895/5/4 | 9/6/5 / 895/7/4 | 126776 | 6149 / 14564 |
| 30 / 1,200 | Backfilled, Insights-first | 31/7/6 | 9/4/5 | 32/7/6 / 10/7/5 | 116828 | 6149 / 14564 |
| 30 / 1,200 | Forged summary, library-first | 7/5/5 | 100/8/3 | 8/5/5 / 100/8/4 | 120032 | 6149 / 14564 |
| 30 / 1,200 | Exact-byte ABA, library-first | 9/6/6 | 116/9/4 | 10/6/6 / 116/9/4 | 115688 | 6149 / 14564 |
| 30 / 1,200 | Corrupt payload, library-first | 10/5/5 | 58/5/4 | 11/5/5 / 58/6/6 | 118676 | 6091 / 14577 |
| 300 / 12,000 | Signed, Insights-first | 79/34/29 | 7/6/4 | 79/34/29 / 8/6/4 | 121288 | 17211 / 19527 |
| 300 / 12,000 | Unsigned, Insights-first | 4811/28/27 | 9/6/5 | 4811/28/27 / 9/6/5 | 156952 | 17211 / 19527 |
| 300 / 12,000 | Signed, library-first | 59/31/32 | 44/11/5 | 60/31/33 / 44/11/5 | 131668 | 17211 / 19527 |
| 300 / 12,000 | Unsigned, library-first | 4003/24/24 | 836/4/4 | 4004/25/24 / 836/4/4 | 145212 | 17211 / 19527 |
| 300 / 12,000 | Backfilled, Insights-first | 71/30/24 | 8/5/5 | 71/30/25 / 8/6/5 | 122996 | 17211 / 19527 |
| 300 / 12,000 | Forged summary, library-first | 70/29/30 | 133/12/5 | 73/29/31 / 133/12/5 | 129228 | 17211 / 19527 |
| 300 / 12,000 | Exact-byte ABA, library-first | 53/32/32 | 110/5/5 | 54/32/32 / 110/6/6 | 132788 | 17211 / 19527 |
| 300 / 12,000 | Corrupt payload, library-first | 47/30/26 | 55/4/5 | 48/30/26 / 55/6/6 | 125000 | 17211 / 19540 |
| 1000 / 39,889 | Signed, Insights-first | 175/89/79 | 8/5/5 | 175/89/79 / 11/5/5 | 143296 | 17221 / 19530 |
| 1000 / 39,889 | Unsigned, Insights-first | 15359/89/86 | 8/5/6 | 15360/89/86 / 8/5/6 | 162592 | 17221 / 19530 |
| 1000 / 39,889 | Signed, library-first | 160/94/90 | 36/9/6 | 161/94/90 / 36/10/7 | 145868 | 17221 / 19530 |
| 1000 / 39,889 | Unsigned, library-first | 15319/88/83 | 718/13/6 | 15320/88/83 / 718/14/6 | 166380 | 17221 / 19530 |
| 1000 / 39,889 | Backfilled, Insights-first | 193/92/92 | 9/6/4 | 194/92/92 / 12/6/4 | 141140 | 17221 / 19530 |
| 1000 / 39,889 | Forged summary, library-first | 134/81/80 | 79/7/5 | 136/81/80 / 79/7/5 | 149988 | 17221 / 19530 |
| 1000 / 39,889 | Exact-byte ABA, library-first | 148/96/93 | 99/7/5 | 150/96/93 / 99/7/5 | 151156 | 17221 / 19530 |
| 1000 / 39,889 | Corrupt payload, library-first | 156/90/83 | 71/9/5 | 157/90/83 / 71/9/5 | 139172 | 17219 / 19543 |

Explicit bounded 100-row materialization batches: 30 games 572 ms, 300 games 4,775 ms, 1000 games 20,288 ms. All 24 child cases passed the independent oracle and owner isolation; all three workloads passed corruption controls. The forged signature/content must replay, exact-byte ABA cannot trust an older epoch, and malformed exact payload is excluded. The initial pre-freeze 30-game smoke also passed; library-first signed cold was 30 ms vs 650 ms unsigned, compared with 482/895 ms in the final repeat. Retain both observations: significant small-sample latency variation is present; do not discard an outlier or claim SLA.

Earlier phase 1h 30/300 signed cold Insights 36/100 ms and unsigned 565/5462 ms, library-after-Insights 10/11 ms; earlier 1k signed cold Insights 243 ms and unsigned 19634 ms, library-after-Insights 15 ms. These older requests were not independently library-first and did not include the new rating population/oracle. The new larger Insights response includes bounded rating points and exact counts. Comparisons within each new signed/unsigned case are informative, but cross-revision timing and byte comparisons are not controlled speedup claims. Rating data still requires owner-filtered history scanning; bounded chart/response does not imply constant-time lifetime aggregation.

10,000-game gate deliberately not executed: disk 96% used (19–20 GiB available), ~2 GiB available memory and ~7 GiB swap in use during validation. Avoid extrapolating these 30/300/1000 results to 10k. Remaining gates: independent diverse/nonneutral real-history aggregate oracle, sustained latency/resource percentiles, 10k-scale under safe resources, durable fair scheduling across processes, comprehensive accessibility and release certification.

## Phase 1j — independently calculated nonneutral synthetic full-ply diagnostic

Application 3f087f9fd67caf4953e55b44ffde26b19db42d79, Node 22.23.2, scratch SQLite, no engine/provider calls in benchmark. Reproduce serially from this checkout with `env -i PATH="$PATH" HOME="$HOME" UPDATE_CHECK=0 CHESSCOM_SYNC_MINUTES=0 node --import tsx scripts/marathon-insights-evidence-budget.mjs 30 40 --nonneutral` (then 300 and 1000 separately). Prior neutral mode retained. Deterministic legal trajectory generator seed 3789532, up to 40 plies ending before terminal; alternating known actors and every seventh unknown, 3 rating rows per game, isolated second owner. Nonneutral synthetic white-relative centipawn array [-540,-320,-140,-65,0,30,90,180,340,610,65,15] indexed by (game*7+ply*5+floor(ply/4)) mod 12, periodic book flag and independently legal alternative candidate; phase splits 1–12, 13–28, 29–n where n>=32. Independent oracle uses Chess replay plus independently expressed logistic win probability, loss/accuracy, weighted/harmonic per-game and per-phase calculation, quality and taxonomy counts, puzzle availability, exact rating extrema/count and bilateral library projection; no imports from app scoring/aggregate/phase/puzzle helpers in oracle. Synthetic scores are not engine truth, and this does not validate real-world label thresholds, mate/sacrifice classification or full nonneutral real-history coverage.

Each of nine cases makes three Insights and library requests per fresh process in indicated order, including independently cold library-first with rotated signing key. Cold is process restart, not dropped OS cache. Timings include reading response, scheduled setImmediate delay is a blocking indicator, not a sustained-load percentile. Child maxRSS KiB, actual JSON bytes. Old v4 summaries become misses under v5; no automatic history rewrite. Signed/unsigned cases use identical corpus at each size; previous neutral results and new nonneutral results are not controlled cross-version speedup measurements. All work serialized after functional/browser gates. Earlier pre-freeze 30 smoke log retained separately.

| Games / plies | Case | Insights first / next two ms | Library first / next two ms | Insights / library scheduled-turn delay ms (all three) | Child maxRSS KiB | Insights / library bytes |
|---|---|---|---|---|---:|---|
| 30 / 1,200 | Signed, Insights-first | 42/6/6 | 11/6/5 | 42/7/6 / 12/10/5 | 107572 | 6197 / 14565 |
| 30 / 1,200 | Unsigned, Insights-first | 910/10/6 | 8/5/6 | 910/10/6 / 9/5/6 | 124540 | 6197 / 14565 |
| 30 / 1,200 | Rotated key, library-first | 10/7/8 | 995/6/6 | 10/7/9 / 995/6/6 | 123004 | 6197 / 14565 |
| 30 / 1,200 | Signed, library-first | 13/8/6 | 59/16/5 | 14/8/6 / 59/16/6 | 112836 | 6197 / 14565 |
| 30 / 1,200 | Unsigned, library-first | 8/5/8 | 1139/5/4 | 8/6/8 / 1139/5/4 | 126020 | 6197 / 14565 |
| 30 / 1,200 | Backfilled, Insights-first | 39/8/9 | 10/6/7 | 39/9/12 / 11/6/7 | 112676 | 6197 / 14565 |
| 30 / 1,200 | Forged summary, library-first | 9/6/5 | 115/6/4 | 10/6/5 / 115/9/4 | 117988 | 6197 / 14565 |
| 30 / 1,200 | Exact-byte ABA, library-first | 9/7/6 | 117/6/5 | 10/7/6 / 117/9/5 | 117872 | 6197 / 14565 |
| 30 / 1,200 | Corrupt payload, library-first | 11/6/7 | 69/6/5 | 11/7/7 / 69/6/5 | 117320 | 6138 / 14577 |
| 300 / 12,000 | Signed, Insights-first | 127/42/34 | 12/7/5 | 127/42/35 / 13/8/5 | 120800 | 17295 / 19531 |
| 300 / 12,000 | Unsigned, Insights-first | 7845/32/36 | 10/5/5 | 7845/32/36 / 10/5/5 | 147608 | 17295 / 19531 |
| 300 / 12,000 | Rotated key, library-first | 6048/35/30 | 1656/6/6 | 6049/35/30 / 1656/6/7 | 149932 | 17295 / 19531 |
| 300 / 12,000 | Signed, library-first | 102/48/42 | 60/10/8 | 104/48/43 / 60/13/9 | 127000 | 17295 / 19531 |
| 300 / 12,000 | Unsigned, library-first | 5385/29/32 | 1057/4/5 | 5386/29/33 / 1058/5/5 | 146628 | 17295 / 19531 |
| 300 / 12,000 | Backfilled, Insights-first | 89/40/29 | 8/7/5 | 89/41/30 / 9/7/5 | 125436 | 17295 / 19531 |
| 300 / 12,000 | Forged summary, library-first | 56/33/35 | 108/7/6 | 58/34/36 / 108/7/7 | 122236 | 17295 / 19531 |
| 300 / 12,000 | Exact-byte ABA, library-first | 56/34/33 | 116/6/5 | 58/34/34 / 116/6/6 | 128904 | 17295 / 19531 |
| 300 / 12,000 | Corrupt payload, library-first | 62/36/36 | 72/7/5 | 63/36/37 / 73/7/7 | 135292 | 17295 / 19544 |
| 1000 / 39,889 | Signed, Insights-first | 532/137/107 | 8/8/5 | 532/138/107 / 8/8/5 | 141696 | 17303 / 19527 |
| 1000 / 39,889 | Unsigned, Insights-first | 20468/112/115 | 12/7/9 | 20469/113/116 / 12/7/9 | 148532 | 17303 / 19527 |
| 1000 / 39,889 | Rotated key, library-first | 20757/104/120 | 906/7/7 | 20758/104/120 / 906/8/8 | 153212 | 17303 / 19527 |
| 1000 / 39,889 | Signed, library-first | 168/124/100 | 36/11/9 | 169/125/100 / 36/11/10 | 136508 | 17303 / 19527 |
| 1000 / 39,889 | Unsigned, library-first | 17794/108/115 | 1225/7/8 | 17794/108/115 / 1225/8/8 | 153192 | 17303 / 19527 |
| 1000 / 39,889 | Backfilled, Insights-first | 201/102/100 | 8/7/6 | 201/102/100 / 9/8/7 | 143380 | 17303 / 19527 |
| 1000 / 39,889 | Forged summary, library-first | 167/112/105 | 110/8/7 | 167/112/105 / 111/8/7 | 141272 | 17303 / 19527 |
| 1000 / 39,889 | Exact-byte ABA, library-first | 166/92/91 | 109/6/6 | 166/92/92 / 109/6/6 | 137424 | 17303 / 19527 |
| 1000 / 39,889 | Corrupt payload, library-first | 228/110/101 | 89/20/6 | 230/111/101 / 90/21/6 | 143224 | 17303 / 19541 |

Explicit bounded 100-row materialization: 30 games 683 ms, 300 games 7,355 ms, 1000 games 20,435 ms. All 27 child cases pass independent numerical/replay oracle and owner isolation; all three workloads pass corruption controls. Rotation forces re-admission under new secret; forged summaries, exact-byte ABA and raw corruption remain untrusted. Raw logs /tmp/patzer-phase1j.z6vqHm. The initial 30-game smoke measured 33/660 ms signed/unsigned cold Insights, 29/752 ms signed/unsigned independently cold library, versus final 42/910 and 59/1139 ms; retain observed variation. No sustained-load SLA.

10,000-game case deliberately not run: disk 96% used (~19 GiB available), available memory briefly below 1 GiB and substantial swap during integrated gates. No extrapolation. Remaining independent real-history/engine-score aggregates, broad held-out label-quality, sustained percentiles and full lifetime acceptance gates remain unmet.


## Phase 1k exact-byte and bounded replay diagnostics
Exact application `1d895ab3a4808dbbbf37b7f715d9d8ab20038e5a`; same nonneutral legal synthetic generator, max 40 plies, independent fresh child for each first-request order, numerical/replay oracle and owner isolation, rotated key/forged summary/ABA/corruption controls, 100-row materialization. Serial commands: `env -i PATH="$PATH" HOME="$HOME" UPDATE_CHECK=0 CHESSCOM_SYNC_MINUTES=0 node --import tsx scripts/marathon-insights-evidence-budget.mjs N 40 --nonneutral` (N=30,300,1000; final runner additionally sets pinned-engine env, scratch DB and synthetic session). No external provider. Compare previous Phase 1j observations, not a controlled speedup or sustained SLA. Synthetic nonneutral scores are not actual engine-label truth.
| Games / plies | Cold signed/unsigned Insights ms | Cold signed/unsigned library ms | Materialization ms | Oracle + owner |
|---|---:|---:|---:|---:|
| 30 / 1,200 | 40/716 | 38/779 | 558 | 9/9 |
| 300 / 12,000 | 207/5190 | 66/1071 | 12969 | 9/9 |
| 1000 / 39,889 | 262/11301 | 40/1142 | 15779 | 9/9 |

| Games / plies | Case | Insights ms cold/warm/warm | Library ms cold/warm/warm | Scheduled-turn delay Insights / library ms | Peak RSS KiB | Response bytes Insights / library |
|---|---|---|---|---|---:|---|
| 30 / 1,200 | Signed, Insights-first | 40/8/7 | 10/6/6 | 40/11/7 / 13/6/6 | 126700 | 6197 / 14565 |
| 30 / 1,200 | Unsigned, Insights-first | 716/20/11 | 13/9/7 | 716/20/11 / 13/9/7 | 125684 | 6197 / 14565 |
| 30 / 1,200 | Rotated key, library-first | 9/9/8 | 567/7/8 | 9/9/8 / 567/7/8 | 131784 | 6197 / 14565 |
| 30 / 1,200 | Signed, library-first | 10/6/7 | 38/6/6 | 12/9/7 / 38/6/6 | 117832 | 6197 / 14565 |
| 30 / 1,200 | Unsigned, library-first | 12/9/6 | 779/7/6 | 12/9/6 / 779/7/6 | 128956 | 6197 / 14565 |
| 30 / 1,200 | Backfilled, Insights-first | 37/9/8 | 10/7/8 | 37/12/8 / 15/7/8 | 120332 | 6197 / 14565 |
| 30 / 1,200 | Forged summary, library-first | 12/8/8 | 102/13/6 | 19/8/9 / 102/13/6 | 121180 | 6197 / 14565 |
| 30 / 1,200 | Exact-byte ABA, library-first | 8/6/7 | 86/12/5 | 9/7/8 / 86/12/6 | 126292 | 6197 / 14565 |
| 30 / 1,200 | Corrupt payload, library-first | 10/9/9 | 81/11/8 | 11/9/9 / 81/12/8 | 121016 | 6138 / 14577 |

30-game corruption control: PASS.
| 300 / 12,000 | Signed, Insights-first | 207/67/67 | 25/10/10 | 207/67/68 / 26/10/10 | 130344 | 17295 / 19531 |
| 300 / 12,000 | Unsigned, Insights-first | 5190/50/55 | 12/9/8 | 5190/51/55 / 13/9/8 | 151324 | 17295 / 19531 |
| 300 / 12,000 | Rotated key, library-first | 5719/50/56 | 1292/9/8 | 5720/50/57 / 1292/9/8 | 151960 | 17295 / 19531 |
| 300 / 12,000 | Signed, library-first | 161/87/75 | 66/12/16 | 161/87/75 / 66/12/16 | 126800 | 17295 / 19531 |
| 300 / 12,000 | Unsigned, library-first | 5600/67/39 | 1071/756/7 | 5601/67/39 / 1071/757/7 | 146056 | 17295 / 19531 |
| 300 / 12,000 | Backfilled, Insights-first | 100/40/33 | 11/5/4 | 100/40/33 / 11/5/4 | 130168 | 17295 / 19531 |
| 300 / 12,000 | Forged summary, library-first | 97/67/46 | 112/10/13 | 97/67/46 / 112/11/13 | 128912 | 17295 / 19531 |
| 300 / 12,000 | Exact-byte ABA, library-first | 76/48/41 | 106/8/6 | 76/48/42 / 106/9/6 | 127280 | 17295 / 19531 |
| 300 / 12,000 | Corrupt payload, library-first | 90/43/42 | 88/10/6 | 90/43/42 / 89/11/6 | 127804 | 17295 / 19544 |

300-game corruption control: PASS.
| 1000 / 39,889 | Signed, Insights-first | 262/153/126 | 15/7/6 | 262/153/126 / 15/8/6 | 148596 | 17303 / 19527 |
| 1000 / 39,889 | Unsigned, Insights-first | 11301/145/145 | 11/8/8 | 11301/146/146 / 12/9/8 | 156388 | 17303 / 19527 |
| 1000 / 39,889 | Rotated key, library-first | 10984/110/114 | 644/6/6 | 10985/110/114 / 644/6/6 | 155796 | 17303 / 19527 |
| 1000 / 39,889 | Signed, library-first | 200/121/124 | 40/8/8 | 200/121/124 / 40/8/8 | 144804 | 17303 / 19527 |
| 1000 / 39,889 | Unsigned, library-first | 14855/150/129 | 1142/9/7 | 14856/150/129 / 1142/10/8 | 157992 | 17303 / 19527 |
| 1000 / 39,889 | Backfilled, Insights-first | 242/125/122 | 11/6/5 | 242/125/122 / 11/6/5 | 144060 | 17303 / 19527 |
| 1000 / 39,889 | Forged summary, library-first | 218/147/125 | 99/9/8 | 218/147/125 / 99/9/8 | 145440 | 17303 / 19527 |
| 1000 / 39,889 | Exact-byte ABA, library-first | 174/105/120 | 84/6/6 | 175/105/121 / 84/7/6 | 144368 | 17303 / 19527 |
| 1000 / 39,889 | Corrupt payload, library-first | 240/139/154 | 72/9/9 | 240/139/154 / 72/12/10 | 145560 | 17303 / 19541 |

1000-game corruption control: PASS.

Raw logs /tmp/patzer-phase1k.sIB10Y/bench30.log, bench300.log, bench1000.log. Previous 30/300/1000 cold signed/unsigned Insights 42/910, 127/7845, 532/20468 ms and library 59/1139, 60/1057, 36/1225 ms. 10k deferred under host pressure; no extrapolation.

## Phase 1l representative workload rerun

Application `8b1b22288d3b919b9068c4265b74d04de73096a9`. Separate first-request processes, nonneutral synthetic scores and legal histories; nine cases per size. All 18 independent oracle/owner cases and two corruption controls passed.

| Games / plies | Cold signed/unsigned Insights ms | Cold signed/unsigned library-first ms | Materialization ms | Oracle + owner |
|---|---:|---:|---:|---:|
| 30 / 1200 | 34/458 | 33/491 | 316 | 9/9 |
| 300 / 12000 | 108/4162 | 43/805 | 3995 | 9/9 |

| Games / plies | Case | Insights ms (cold/warm/warm) | Library ms (cold/warm/warm) | Scheduled-turn delays ms (I / L) | Peak RSS KiB | Bytes (I / L) |
|---|---|---|---|---|---:|---|
| 30 / 1200 | signed_restart | 34/5/7 | 8/5/4 | 34/5/7 / 9/7/4 | 119116 | 6197 / 14565 |
| 30 / 1200 | legacy_restart | 458/7/6 | 8/4/6 | 458/7/6 / 8/5/6 | 126112 | 6197 / 14565 |
| 30 / 1200 | rotated_restart | 8/7/6 | 590/5/5 | 9/7/7 / 591/5/5 | 124876 | 6197 / 14565 |
| 30 / 1200 | signed_library_first_restart | 8/7/6 | 33/5/5 | 10/9/6 / 33/6/5 | 114040 | 6197 / 14565 |
| 30 / 1200 | legacy_library_first_restart | 7/7/5 | 491/6/5 | 7/8/5 / 491/6/5 | 126840 | 6197 / 14565 |
| 30 / 1200 | backfilled_restart | 28/6/6 | 7/5/4 | 28/6/6 / 8/7/4 | 119336 | 6197 / 14565 |
| 30 / 1200 | tampered_summary_restart | 9/6/9 | 82/8/5 | 9/6/10 / 82/8/5 | 118352 | 6197 / 14565 |
| 30 / 1200 | aba_restart | 10/6/7 | 88/8/5 | 11/6/8 / 88/8/5 | 125396 | 6197 / 14565 |
| 30 / 1200 | corrupt_evidence_restart | 7/5/7 | 50/9/5 | 8/5/8 / 50/9/5 | 117800 | 6138 / 14577 |
| 300 / 12000 | signed_restart | 108/42/38 | 12/7/6 | 108/42/39 / 12/7/6 | 135532 | 17295 / 19531 |
| 300 / 12000 | legacy_restart | 4162/41/36 | 10/5/4 | 4162/42/36 / 10/6/4 | 151436 | 17295 / 19531 |
| 300 / 12000 | rotated_restart | 3044/48/42 | 502/8/8 | 3044/48/42 / 502/8/8 | 154808 | 17295 / 19531 |
| 300 / 12000 | signed_library_first_restart | 77/42/39 | 43/7/8 | 77/42/39 / 43/7/9 | 128556 | 17295 / 19531 |
| 300 / 12000 | legacy_library_first_restart | 3738/56/45 | 805/9/8 | 3738/56/45 / 805/10/8 | 151712 | 17295 / 19531 |
| 300 / 12000 | backfilled_restart | 111/42/44 | 11/6/6 | 111/42/44 / 11/6/6 | 131784 | 17295 / 19531 |
| 300 / 12000 | tampered_summary_restart | 75/45/45 | 92/7/7 | 76/45/45 / 92/8/7 | 139804 | 17295 / 19531 |
| 300 / 12000 | aba_restart | 87/53/48 | 114/7/9 | 87/53/48 / 114/8/9 | 132136 | 17295 / 19531 |
| 300 / 12000 | corrupt_evidence_restart | 76/43/36 | 63/8/7 | 76/43/37 / 63/9/7 | 127052 | 17295 / 19544 |

Raw logs /tmp/patzer-phase1l.k0CE4O/bench30.log and bench300.log. No controlled cross-revision speedup claim. Previous 1000-game run retained, not rerun; 10k deferred under disk/swap pressure.

Supplemental diagnostic a964b2a90bfaad01a2f2c399153fa4ed1e60720e (script-only; tested application unchanged): three published historical scores, 155 actually played plies, six owner-perspective stored rows, actual pinned local Stockfish depth 8 with history, exact trajectory/provenance and API aggregation/owner isolation. Seven published move anchors recorded with actual classifier labels, not independent adjudication. Reti score stops at contemporary reported resignation; no invented final moves. Source URLs in script and raw log. Not a representative independent curated label-quality corpus.

Raw history results /tmp/patzer-phase1l.k0CE4O/real-history.log.

## Phase 1m representative diagnostic rerun

Application `6b3793936f36be7a2a5ddbcf81b871d75c36d44b`. Fresh processes, legal histories, nonneutral synthetic scores; all 18 oracle/owner cases and corruption controls passed.

| Games / plies | Cold signed / unsigned Insights ms | Cold signed / unsigned library-first ms | Materialization ms | Oracle/owner |
|---|---:|---:|---:|---:|
| 30 / 1200 | 37 / 589 | 36 / 564 | 329 | 9/9 |
| 300 / 12000 | 106 / 3571 | 37 / 738 | 3779 | 9/9 |

| Games / plies | Case | Insights ms (cold/warm/warm) | Library ms (cold/warm/warm) | Scheduled-turn delays I / L ms | Peak RSS KiB | Response bytes I / L |
|---|---|---|---|---|---:|---|
| 30 / 1200 | signed_restart | 37/8/7 | 10/6/6 | 37/8/7 / 10/10/6 | 119344 | 6197 / 14565 |
| 30 / 1200 | legacy_restart | 589/7/7 | 11/7/6 | 589/7/8 / 12/7/7 | 128204 | 6197 / 14565 |
| 30 / 1200 | rotated_restart | 8/9/7 | 572/6/4 | 9/10/7 / 572/6/5 | 129336 | 6197 / 14565 |
| 30 / 1200 | signed_library_first_restart | 12/7/6 | 36/6/5 | 13/10/6 / 36/6/5 | 115344 | 6197 / 14565 |
| 30 / 1200 | legacy_library_first_restart | 9/7/8 | 564/6/6 | 10/7/9 / 564/6/6 | 130024 | 6197 / 14565 |
| 30 / 1200 | backfilled_restart | 33/6/5 | 9/4/5 | 33/8/5 / 9/4/5 | 123196 | 6197 / 14565 |
| 30 / 1200 | tampered_summary_restart | 8/5/8 | 86/9/6 | 9/5/9 / 86/9/6 | 119372 | 6197 / 14565 |
| 30 / 1200 | aba_restart | 8/8/7 | 86/10/5 | 9/8/7 / 86/10/5 | 122916 | 6197 / 14565 |
| 30 / 1200 | corrupt_evidence_restart | 8/5/7 | 54/8/5 | 8/5/7 / 54/8/5 | 126164 | 6138 / 14577 |
| 300 / 12000 | signed_restart | 106/45/41 | 12/6/6 | 106/45/41 / 12/6/6 | 132164 | 17295 / 19531 |
| 300 / 12000 | legacy_restart | 3571/36/36 | 9/7/5 | 3571/36/36 / 10/7/5 | 150152 | 17295 / 19531 |
| 300 / 12000 | rotated_restart | 3395/47/44 | 702/7/7 | 3396/47/44 / 702/8/7 | 149224 | 17295 / 19531 |
| 300 / 12000 | signed_library_first_restart | 65/41/39 | 37/7/7 | 66/41/39 / 38/7/7 | 132256 | 17295 / 19531 |
| 300 / 12000 | legacy_library_first_restart | 3894/50/47 | 738/8/8 | 3894/50/47 / 738/8/8 | 147168 | 17295 / 19531 |
| 300 / 12000 | backfilled_restart | 104/40/34 | 9/6/5 | 104/40/35 / 10/6/5 | 132928 | 17295 / 19531 |
| 300 / 12000 | tampered_summary_restart | 58/34/31 | 71/5/4 | 58/34/32 / 71/6/4 | 136852 | 17295 / 19531 |
| 300 / 12000 | aba_restart | 69/41/43 | 89/6/9 | 69/42/43 / 89/7/9 | 131720 | 17295 / 19531 |
| 300 / 12000 | corrupt_evidence_restart | 74/44/42 | 57/10/6 | 74/44/42 / 57/11/6 | 132472 | 17295 / 19544 |

Actual engine diagnostic: depths 8 and 12, 3 public historical scores / 155 played plies / six owner-perspective rows per depth, exact history trajectory, provenance, admission and aggregate parity passed. Directional agreement with predeclared mappings of published Löwenthal, Edward Lasker, Zeitnot and ChessBase annotations: 5/8 at depth 8, 6/8 at depth 12. Selection/mapping by implementer, external labels pre-existing but not blinded, representative or equivalent to Patzer's exact modern categories; no threshold changes. All discrepancies retained (history8.log/history12.log include before/after cp and mate scores). Reti recorded score ends at resignation, not illustrative continuation.
| Game / move | Published direction | Depth 8 actual / cp loss | Depth 12 actual / cp loss | Source |
|---|---|---|---|---|
| Morphy consultation game, Paris 1858; 15 Nc3 | positive | inaccuracy / 89 | good / 28 | https://www.chessage.com/books/morphys-games-of-chess/morphy-vs-duke-of-brunswick-and-count-isouard |
| Morphy consultation game, Paris 1858; 19 Nxb5 | positive | best / 0 | best / 0 | https://www.chessage.com/books/morphys-games-of-chess/morphy-vs-duke-of-brunswick-and-count-isouard |
| Morphy consultation game, Paris 1858; 31 Qb8+ | positive | excellent / 0 | great / 0 | https://www.chessage.com/books/morphys-games-of-chess/morphy-vs-duke-of-brunswick-and-count-isouard |
| Reti–Tartakower, Vienna 1910; 10 e5 | negative | best / 15 | good / 43 | https://classicchess.com/annotated/edward-lasker-chess-strategy-1921/reti-richard-vs-tartakower-saviely-1910-2/ |
| Reti–Tartakower, Vienna 1910; 15 O-O-O | positive | excellent / 0 | best / 53 | https://classicchess.com/annotated/edward-lasker-chess-strategy-1921/reti-richard-vs-tartakower-saviely-1910-2/ |
| Reti–Tartakower, Vienna 1910; 16 Nxe4 | negative | best / 1000 | best / 1000 | https://zeitnot-chess.com/en/musee/reti-tartakower-1910 |
| Capablanca–Tartakower, New York 1924; 67 Bxf5 | positive | best / 0 | best / 0 | https://en.chessbase.com/post/new-york-1924-round-6-lasker-and-lasker-play-remarkable-draw |
| Capablanca–Tartakower, New York 1924; 69 Kg3 | positive | best / 0 | best / 0 | https://en.chessbase.com/post/new-york-1924-round-6-lasker-and-lasker-play-remarkable-draw |

Material unresolved PZ-024 discrepancy: Reti–Tartakower 8...Nxe4 has White-relative cp before 16 (depth 8) / 55 (depth 12), after 9970 and mate-in-3 at both depths; Patzer reports cp_loss=1000 yet classification=best. Source inspection: routes/analyze.ts sets isBest from root UCI match and classifier.ts classifyByWpDrop immediately returns best if isBest, before win-drop/centipawn guards. This is a concrete cross-search contradiction, not an independently proven universal label rule; no threshold or scoring-version change made. Next adjudicate contradictory root/child evidence and appropriate abstention/re-search policy under matched budget with independent labels.

Supplemental actual Chromium keyboard/ARIA diagnostic, test-only revision f07ee3890e36299c2fc1007e442e497d7b19c49b: [{"name": "username-password-keyboard-order", "value": true}, {"name": "invalid-credentials-alert", "value": "assertive"}, {"name": "skip-link-focus-target", "value": "patzer-main"}, {"name": "/train-tab-contract", "value": {"tabs": [{"name": "From your games", "selected": "true", "controls": null, "tabindex": 0}, {"name": "PuzzlesBeta", "selected": "false", "controls": null, "tabindex": 0}], "arrowMoves": false, "panels": 0, "gap": true}}, {"name": "/openings-tab-contract", "value": {"tabs": [{"name": "Repertoire", "selected": "true", "controls": null, "tabindex": 0}, {"name": "TrainerBeta", "selected": "false", "controls": null, "tabindex": 0}], "arrowMoves": false, "panels": 0, "gap": true}}]. Observed gaps not silently passed or certified; no assistive technology, promotion focus, contrast, mobile-device or comprehensive WCAG acceptance.

Raw local evidence: /tmp/patzer-phase1m.NSvqtR; application.sha, gates.tsv, reproduction.txt, all logs, browser screenshots, historical assessments and prior failure artifacts. Pinned engine SHA256 4c22bce76bb3b08b20d761e5c268b802df2d52bdbbd98494d558e880bd6beceb. No controlled cross-revision speedup or production SLA inference. Prior 1k evidence retained; 10k deferred. Original eight independent audit files and all 63 original backlog rows byte-for-byte unchanged. 17 IMPLEMENTED / 13 IN PROGRESS / 33 OPEN / 0 independently VERIFIED. Phase 1 certification withheld.

## Phase 1n recovered baseline — exact application 7f5c90ba3574cb9f3cb956cee65e89b932131f32

Prior Phase 1m documentation `0eae8c6c0427c5cb471144551a2bc2c87442ab85`, application `6b3793936f36be7a2a5ddbcf81b871d75c36d44b`, supplemental accessibility revision `f07ee3890e36299c2fc1007e442e497d7b19c49b`; raw evidence /tmp/patzer-phase1m.NSvqtR. Incomplete Phase 1n `c2ff4458d3ff77b3cf8ca9d4fb18c3e0a93d57d5` had 1765/1767 full tests, stopped before build/remaining gates. Recovery exact candidate passes 1771/1771 tests in 179 files (211.96s), typecheck, build and all 20 serial gates. Evidence /tmp/patzer-phase1n-recovery.GhMbON, application.sha, gates.tsv, reproduction.txt, raw logs and screenshots. Pinned Stockfish SHA256 4c22bce76bb3b08b20d761e5c268b802df2d52bdbbd98494d558e880bd6beceb; Node 22.23.2. Build retains large bundle warning. Host observed 13 GiB RAM, ~6–7 GiB swap in use, disk 97% used / 15 GiB available. No installed Node20 or relevant local Docker image identified; no heavy download/build, isolated old-volume restore or cloud gate attempted. Prior 1k retained, 10k not run.

Synthetic nonneutral exact aggregate oracle: 30 games / 1200 plies and 300 games / 12000 plies, each 9/9 oracle and owner isolation plus corruption control. Materialization 676 ms and 3720 ms respectively. Measured requests in milliseconds, three observations per scenario; not p95, sustained SLA or controlled cross-revision comparison. RSS below is application diagnostic peak, not engine memory enforcement.

| Games / plies | Scenario | Insights ms | Library ms | Turn delay ms (Insights / Library) | Peak RSS KiB | Bytes (Insights / Library) |
|---|---|---|---|---|---|---|
| 30 / 1200 | signed_restart | 47/11/10 | 12/7/9 | 47/11/10 / 14/7/11 | 122140 | 6197 / 14565 |
| 30 / 1200 | legacy_restart | 906/9/9 | 12/6/6 | 906/9/9 / 13/6/6 | 123888 | 6197 / 14565 |
| 30 / 1200 | rotated_restart | 9/8/7 | 855/6/8 | 9/8/7 / 855/6/8 | 125208 | 6197 / 14565 |
| 30 / 1200 | signed_library_first_restart | 13/11/10 | 46/9/8 | 15/16/10 / 46/9/8 | 116516 | 6197 / 14565 |
| 30 / 1200 | legacy_library_first_restart | 9/8/9 | 746/7/6 | 12/8/10 / 746/7/6 | 130656 | 6197 / 14565 |
| 30 / 1200 | backfilled_restart | 50/14/13 | 11/7/12 | 50/14/13 / 22/7/13 | 119368 | 6197 / 14565 |
| 30 / 1200 | tampered_summary_restart | 9/8/6 | 96/9/8 | 9/8/6 / 96/9/8 | 123200 | 6197 / 14565 |
| 30 / 1200 | aba_restart | 12/9/11 | 126/14/10 | 13/9/11 / 126/15/10 | 122824 | 6197 / 14565 |
| 30 / 1200 | corrupt_evidence_restart | 10/6/7 | 96/11/7 | 11/6/8 / 97/12/7 | 125692 | 6138 / 14577 |
| 300 / 12000 | signed_restart | 111/42/41 | 10/7/6 | 111/42/42 / 10/7/7 | 128880 | 17295 / 19531 |
| 300 / 12000 | legacy_restart | 4087/43/47 | 11/7/5 | 4087/43/47 / 11/8/5 | 151328 | 17295 / 19531 |
| 300 / 12000 | rotated_restart | 2940/30/31 | 657/6/5 | 2940/30/31 / 657/6/5 | 153900 | 17295 / 19531 |
| 300 / 12000 | signed_library_first_restart | 68/39/33 | 37/6/6 | 68/39/33 / 37/7/6 | 132208 | 17295 / 19531 |
| 300 / 12000 | legacy_library_first_restart | 3398/48/47 | 729/7/6 | 3398/48/47 / 729/7/6 | 155820 | 17295 / 19531 |
| 300 / 12000 | backfilled_restart | 95/38/34 | 7/5/6 | 95/38/34 / 7/5/6 | 130280 | 17295 / 19531 |
| 300 / 12000 | tampered_summary_restart | 72/40/43 | 89/6/5 | 73/41/43 / 89/6/5 | 132004 | 17295 / 19531 |
| 300 / 12000 | aba_restart | 75/39/38 | 87/7/7 | 75/39/39 / 87/8/7 | 134768 | 17295 / 19531 |
| 300 / 12000 | corrupt_evidence_restart | 66/34/40 | 62/7/5 | 66/34/40 / 62/7/5 | 136072 | 17295 / 19544 |

Actual attached native child RSS samples: 313784 KiB for two threads / configured 64 MiB hash; 250980 KiB for one thread / 32 MiB hash. Configured hash is not total RSS; no enforced RSS or headroom cap. Actual native weighted-cap and play reserve pass, actual attached PID disappearance observed. Synthetic orphan/PID reuse/unknown-attachment cases are distinct; no arbitrary pre-attach crash recovery proof.

Public historical engine diagnostic: four games / 205 played plies / eight owner-perspective rows per depth, depth 8 and 12. Exact trajectory, raw history/provenance, classifier and aggregate actor checks passed. Published annotations predate this implementation, but selected and mapped by implementer, not independent blinded expert adjudication. Depth 8 agreement 10/15, depth 12 12/15; all disagreements retained. Full source URLs, actual before/after cp and mate and root/child evidence in history8.log and history12.log. Raw UCI holdout separately passed 60 comparisons across 10 cases, depths 8/12 and 30000 requested nodes, 3 history/FEN rank-one differences. No threshold calibration or comprehensive classifier quality certificate.

| Game | Ply / move | Published direction | Depth 8 label / cp loss | Depth 12 label / cp loss |
|---|---|---|---|---|
| Morphy consultation game, Paris 1858 | 15 Nc3 | positive | inaccuracy / 89 | good / 28 |
| Morphy consultation game, Paris 1858 | 19 Nxb5 | positive | best / 0 | best / 0 |
| Morphy consultation game, Paris 1858 | 31 Qb8+ | positive | excellent / 0 | great / 0 |
| Reti–Tartakower, Vienna 1910 | 10 e5 | negative | best / 15 | good / 43 |
| Reti–Tartakower, Vienna 1910 | 15 O-O-O | positive | excellent / 0 | best / 53 |
| Reti–Tartakower, Vienna 1910 | 16 Nxe4 | negative | blunder / 1000 | blunder / 1000 |
| Capablanca–Tartakower, New York 1924 | 67 Bxf5 | positive | best / 0 | best / 0 |
| Capablanca–Tartakower, New York 1924 | 69 Kg3 | positive | best / 0 | best / 0 |
| Rotlewi–Rubinstein, Lodz 1907 | 19 Qd2 | negative | good / 46 | good / 31 |
| Rotlewi–Rubinstein, Lodz 1907 | 21 Bd3 | negative | inaccuracy / 100 | inaccuracy / 85 |
| Rotlewi–Rubinstein, Lodz 1907 | 30 Ne5 | positive | inaccuracy / 60 | excellent / 0 |
| Rotlewi–Rubinstein, Lodz 1907 | 33 f4 | negative | inaccuracy / 85 | inaccuracy / 60 |
| Rotlewi–Rubinstein, Lodz 1907 | 40 Ng4 | positive | brilliant / 0 | best / 0 |
| Rotlewi–Rubinstein, Lodz 1907 | 44 Rxc3 | positive | miss / 221 | best / 28 |
| Rotlewi–Rubinstein, Lodz 1907 | 46 Rd2 | positive | great / 0 | inaccuracy / 139 |

Réti–Tartakower 8...Nxe4: Black-to-move root -16 cp at d8 / -55 cp at d12, both root best f6e4; child White mate in 3, White-relative 9970 cp; normalized loss 1000. v10 best contradicted child evidence; v11 blunder at both depths. Legal-move witness Qd8+ Kxd8 Bg5+; Ke8 Rd8# or Kc7 Bd8#, not appended to recorded resignation score. Remaining annotation disagreements retained; no independent global quality claim.

Actual Chromium accessibility: keyboard order/login invalid assertive alert/skip link, Training and Openings reciprocal tab/panel IDs, roving tab stops, Arrow/Home/End/Tab, route query, focus restoration on unmount; populated repertoire with controlled fixture separate expand/select keyboard and focus checks. Not comprehensive assistive technology, mobile or WCAG proof.

Original eight independent audits and 63 acceptance rows unchanged; 17 IMPLEMENTED / 13 IN PROGRESS / 33 OPEN / 0 independently VERIFIED. Phase 1 certification withheld.

## Phase 1o integration checkpoint — application 1751a832be1ec502d56074eda78997427666b5eb

Started from application `7f5c90ba3574cb9f3cb956cee65e89b932131f32` and documentation `77c65a41ac9c6626db72db22f6cc0dc915566cff`; the resumed working tree contained 23 modified files. Candidate recorded as `candidate.patch`, SHA256 `2b0998daceaf59574097df9f9a0152b6082b0d8033cce2665fcf49f4fb34d1e7`, and committed with 502 insertions / 88 deletions. Native Node 22.23.2, pinned Stockfish SHA256 `4c22bce76bb3b08b20d761e5c268b802df2d52bdbbd98494d558e880bd6beceb`. At resumption 7.7 GiB available RAM, 3.1 GiB used swap, 14 GiB free disk (97% used); subsequent observations vary. No production data, deployment, paid inference or real upstream imports. Evidence `/tmp/patzer-phase1o.P7SmPY/`; predecessor evidence `/tmp/patzer-phase1n-recovery.GhMbON/` remains intact.

Historical diagnostic adds the recorded 40-ply Anderssen–Dufresne score (Berlin 1852) using https://zeitnot-chess.com/en/musee/anderssen-dufresne-1852; the published score stops at 20...Nxe7, with uncertainty over whether the final mate was played. Six proposed directional mappings attributed to https://www.chessage.com/famous-games/evergreen-game were retained from the handoff; source text was not independently rechecked during this checkpoint (11...b5, 17.Nf6+, 19.Rad1, 19...Qxf3, 20.Rxe7+, 20...Nxe7). Historical praise, relative superiority, tactical rationale and exact classifier categories are not interchangeable. These are implementer-mapped external commentary, not blinded independently curated modern labels. The prior Reti witness and scoring v11 remain unchanged.

Checkpoint publication requested before completion of validation. Runtime application `1751a832be1ec502d56074eda78997427666b5eb`; test-only correction `83959deb6b636e984341669f8d04c68c66e17ebc`. Initial full suite 1769/1781 (12 failures after persistent cooldown leaked between independent test scenarios); fixture now asserts same- and other-owner cooldown and expires only scratch cooldown between scenarios. Typecheck retry passed; platform retry 48/48 passed. Full retry started but not complete at documentation capture. Eight other initial gates passed: typecheck, build, accessibility, migration, shared-budget, import-recovery, history8, history12. Historical diagnostic five games/245 plies, 13/21 and 16/21 proposed directional agreement, not independent label validation. Native diagnostic attached RSS 313752 and 254244 KiB; summed RSS 567996 KiB, not enforced; observed child disappearance and synthetic cases distinguished. Remaining Phase 1n operational gates not rerun at this checkpoint. Original failure logs retained. Publication is not acceptance.


## Phase 1p integrated checkpoint — application `8a9a72a907159e2c915000afb8d066f1a2b60be2`

Resumed published `57d55227b9b0a3ee2f9da67dac321160868ff391` with six dirty production files (63 insertions / 15 deletions). Recovered the predecessor's completed full retry from `/tmp/patzer-phase1o.P7SmPY/full-retry.log`: 1781/1781, 179 files, 191.71s, exit zero. Phase 1p integrates the carried changes and additional connected Review/Openings/Insights work in 21 files, 381 insertions / 99 deletions. Exact final patch `candidate-browser-repair.patch` SHA256 `294f348eac40edbb44d0cdcf043349d40ab6127c75a243e27f70de49bb719584`; evidence `/tmp/patzer-phase1p.DAqWNb/`. Node 22.23.2; pinned Stockfish SHA256 `4c22bce76bb3b08b20d761e5c268b802df2d52bdbbd98494d558e880bd6beceb`. Host at resumption ~7.8 GiB available RAM, 2.9 GiB used swap, 14 GiB free disk (97% used). All expensive gates serial, disposable databases, no production data or real provider calls.

Actual Chromium authenticated keyboard and pointer probes cover both board colors: promotion focus enters on queen, Tab/Shift+Tab wrap, Escape cancels and restores exact initial FEN/focus, subsequent move opens picker again, keyboard knight selection commits the exact knight promotion and restores focus. The initial actual browser probe discovered that FEN-only rollback left the optimistic turn and destination state stale; restore authoritative turn, legal destinations, last move and selection on Chessground and lesson boards. Existing Training/Openings route history, tab/panel relationships and populated repertoire keyboard checks pass. No physical touch or comprehensive assistive-technology/WCAG certification.

Frozen diagnostics: five historical games/245 plies at d8 and d12, ten owner rows each, directional agreement 13/21 and 16/21 respectively; mappings are implementer-selected, not independently curated labels. Aggregate 30/300 games × 40 plies passed all nine oracle/owner scenarios and corruption controls. Signed cold Insights 33/84ms, legacy cold 467/3285ms, rotated cold 8/2710ms (library-first order distinct). Peak RSS across scenarios 131764/155368 KiB; no SLA claim. Attached real engine RSS 313776/251076 KiB, no enforced RSS cap. UTC date test passes independently in Dubai and Los Angeles TZ.


## Phase 1q private-note checkpoint — application `6918ba42112ba6f35acb7ee90962b09e29c50381`

Started at published Phase 1p documentation `4096376d3ec2beed1e9c17d7454bc1156e77cf41`. Note-specific revision/CAS, deleted-ID and owner-change fences, two-session conflict handling, explicit draft resolution, migration/restart, and all five UI locale strings. Application 15 files, 404 insertions / 27 deletions; exact `candidate-final.patch` SHA256 `8f65810985e44cc9bb302ae5422114362aece791fa53d3cc18d03ccfec69bbbd`. Evidence `/tmp/patzer-phase1q.E3N5rF/`, serial isolated environment and commands in `validate-frozen.sh`. Node 22.23.2; host 97% disk used/14 GiB free, ~7.8 GiB available RAM and 2.8 GiB swap at preflight. No production data or real upstream/network inference. Prior Phase 1p diagnostic evidence retained, not relabeled as Phase 1q reruns.


## Phase 1r — saved-evidence coaching and review navigation

Application `1bb5d95b8b59315d6a2754b82c2e1ab8760843b7`; parent `83f3480df6b6638c8c19d0b8eb037a70f6a8b538`. Evidence `/tmp/patzer-phase1r.BMVgLL/`: application.sha, candidate.patch, validate.sh, gates.tsv, resources.log and per-gate logs. Full 1806/1806, 180 files, 159.83s. Historical corpus still five games / 245 played plies / 21 directional labels; d8 13/21, d12 16/21. Root/child evidence and saved coaching text retained for disagreements; no classifier thresholds changed. Anderssen 19.Rad1 historical praise does not assert exclusive engine best; Chessage https://www.chessage.com/famous-games/evergreen-game distinguishes Be4 modern alternative. Period score through 20...Nxe7, illustrative continuation excluded: https://zeitnot-chess.com/en/musee/anderssen-dufresne-1852. Reti mate witness and published score retained: https://zeitnot-chess.com/en/musee/reti-tartakower-1910. Root recommendation and resulting-position evaluation can disagree; no independent adjudication or calibration claim. Node 22.23.2, disk 97%, 14 GiB free, swap ~2.8–2.9 GiB. No 10k real-analysis benchmark.


## Phase 1s — practice retention and lifetime coverage

Application `0db0afd82f69ff5049c3ed4975200e9d5c8cc9b7`; parent `89ee403276a3875201b945558f8d81b890753c0e`. 19 files, 300 insertions / 55 deletions. Candidate patch SHA256 `dc931671a9f5cc7fc89bf898205b76285da2b81aade97357ca1fe774ba1260b7`. Evidence `/tmp/patzer-phase1s.fng66e/`, including initial/preflight/final patches, validate scripts, application.sha, final-regression.sh, gates.tsv, resource samples and per-gate logs. Final focused 101/101, 9 files, 8.47s; full 1811/1811, 181 files, 161.73s. Actual Chromium completes a personal puzzle, receives an operation-bound canonical-line receipt, retains the event and presents deterministic post-solve coaching. Migration/rollback/restart rehearsal preserves old queue rows and does not invent historical events. Node 22.23.2, 97% disk use, 14 GiB free; ~7.2–7.4 GiB available memory, ~2.8 GiB swap. No heavy 10k real-analysis benchmark; existing lightweight synthetic SQLite regression fixtures retained.

Final serial diagnostics: all nine oracle/owner scenarios and corruption controls at 30 and 300 games × 40 plies passed; peak RSS 133240/160956 KiB, signed cold 29/87ms, legacy cold 484/3226ms, rotated cold 7/2927ms (library-first order distinct). Shared engine attached RSS 313884/251080 KiB, no enforced RSS cap. Six actual fixture cross-process import recovery gates passed; selected UTC normalization passed under Dubai and Los Angeles.


## Phase 1t — daily assignment, alternative evidence and learning aggregates

Application `369b3795ce1cf6c048d719b2fc3bb6fc3fbae4bf`, parent published `7d858eb04075079d46a7a2dd0ed85cdfe624248d`; 26 files, 646 insertions / 119 deletions. Evidence `/tmp/patzer-phase1t.r9ATpL/`; candidate SHA256 `f80093d645b51ded2659880f32553fdf7ed352e646128189dd80e91052508e0f`; application.sha, candidate.patch, run-gate.sh, final-regression.sh, gates.tsv, resource observations and logs.

| Gate | Observed |
|---|---|
| Initial focused | FAIL 62/63 (Home URL assertion); corrected 63/63 |
| Alternative typecheck | FAIL test response unknown; corrected PASS |
| Alternative focused | FAIL 43/44 (fixture order); corrected 44/44 |
| MCP Hono and mock | PASS 12/12 and 19/19 preflight; expanded mock 20/20 |
| Initial full on b26a143 | FAIL 1817/1818, real pinned-engine Boolean verdict; retained log |
| Corrected focused | PASS 50/50, preserves original real-engine test |
| Frozen full | PASS 1818/1818, 183 files, 162.70s |
| Frozen TypeScript/build | PASS; existing bundle warning |
| Frozen migration | PASS legacy rated history preserved, calendar restart, prior backup/rollback controls |
| Frozen Chromium | PASS real daily hint, separate rated/daily writes and pinned Asia/Dubai; earlier accessibility probes retained |
| Frozen MCP mock | PASS 20/20 |
| Frozen Insights 30/300 | PASS nine oracle/owner scenarios each and corruption controls |
| Frozen daily Dubai/Los Angeles | PASS 3/3 each, including explicit DST cutoff tests |

All ten final serial gates passed. Other operational/historical gates retain Phase 1r/1s evidence, not new standalone reruns. Cold signed/legacy/rotated Insights: 27/306/8ms (30), 84/2159/1523ms (300); legacy-library-first 7/1520ms. Baseline legacy 484/3226ms; preliminary 292/1889ms; final 37%/33% lower than baseline, timings variable, not SLA. Peak RSS 128068/154076 KiB. Host 97% disk, 14 GiB available, swap 2.7 GiB.


## Phase 1u — connected learning objectives

Application `806244a1311d5d8846cb29a65904ed3ec5198b43`, parent published `eed14d00ac2a20ed1e247290e6b8842dec6751f5`; 14 files, 151 insertions / 20 deletions. Evidence `/tmp/patzer-phase1u.d1h6wZ/`; patch SHA256 `123bed6b941e48b1975ceeb7deea001daa5989f82d075afc791a15e80651d58f`. `application.sha`, `candidate.patch`, `run-gate.sh`, `final-regression.sh`, `gates.tsv`, `resources.log` and retained logs.

Initial typecheck failed on unknown test JSON type; corrected typecheck passed. Initial focused 75/76 failed due to duplicate synthetic user ID; corrected fixture and 76/76 passed. Final metadata-cap regression included in frozen full 1823/1823 across 183 files, 161.72s. All six frozen serial gates pass: typecheck, full, build (existing chunk size warning), migration (legacy preservation, rollback and restart, interruption and recovery), authenticated Chromium (actual Review link/exact ply/source stamp, actual board solve and canonical receipt, retained daily/rated separation, two-session notes and existing keyboard/ARIA checks), MCP mock 20/20. Earlier Phase 1t oracle and timezone gates, Phase 1r historical scoring and Phase 1s standalone native/import gates retained as their own revision evidence; not rerun standalone for 1u.


## Phase 1v — revisioned study calendar and durable recall

Application `fbd02c140d6b6f639e916d975e09a343ea137212`, parent `f96fe64fc16f06249a32374313bf71a5e760dbb3`; 23 files, 705 insertions / 132 deletions. Evidence `/tmp/patzer-phase1v.pqyMfV/`, candidate patch SHA256 `b3436347ac1026f3cf5e0ebae2849c820cc8cbf5beef7b1b1c2517778772b910`, application.sha, run-gate.sh, final-regression.sh, gates.tsv and retained logs.

Recovered all ten frozen gates exit 0: typecheck, full 1830/1830 (184 files, 166.68s), build (existing chunk warning), existing migration/backup/rollback, existing authenticated Chromium, MCP mock 20/20, Dubai and Los Angeles 10/10 each, 30/300 nonneutral independent oracle and corruption controls. Initial focused 140/142 failed because fixture changed due dates without advancing study day; corrected relative date simulation, server retry 112/112, calendar 7/7, integrated focused 76/76. Retained failed logs. Cold signed/legacy/rotated Insights 32/290/8ms (30), 86/2299/1755ms (300); legacy library first 8/1968ms. Prior legacy 306/2159ms; 300-game cold load worsened, no new performance improvement claim. Peak RSS 133376/162344 KiB across scenarios. Disk 97%, 14 GiB available, swap 2.7 GiB.


## Phase 1w — distinct-game evidence and blind practice prompts

Application `b42a5aac6c71c1e12212e3183dac96b273d24298`, parent `d923d48c312dd43f822b5491967bf6211032fc95`; 12 files, 246 insertions / 34 deletions. Evidence `/tmp/patzer-phase1w.VavZeS/`, patch SHA256 `eff7dc8363873b4f6a162dc403d8400db52dfc55ddb6281d0dcfe9c4187b279f`; application.sha, run-gate.sh, final-regression.sh, gates.tsv and individual logs.

Focused 35/35 server, integrated 51/51, final 44/44; mock bridge 21/21. All eight frozen gates pass: TypeScript, full 1836/1836 (185 files, 172.89s), build (existing chunk warning), existing migration/rollback, existing authenticated Chromium, MCP mock 21/21, 30/300 nonneutral oracle including distinct-game counts and example ownership. Cold signed/legacy/rotated Insights 36/345/9ms (30), 110/1988/1733ms (300). Prior 1v legacy 290/2299ms, 1t 306/2159ms. Measured 300-game legacy 13.5% below 1v, 7.9% below 1t; 30-game legacy slower, signed path slower, response size ~17.5/28.7 KB from evidence examples; no SLA or causal attribution from single run. Max RSS 136472/162916 KiB. Disk 97%, 14 GiB free, swap 2.7 GiB.


## Phase 1x — bounded Explorer admission and fingerprinted static assets

Corrected application `c47bd5c26ac12cd6828e9575af6102debf81fbc3`, initial `ee0d2737cb3dda5b44737c97763f379c7072634f`, parent `1e7a789374ea1deac92d1d1e30dfeb7f53063212`; combined 16 files, 288 insertions / 45 deletions. Evidence `/tmp/patzer-phase1x.lzxMUp/`, corrected patch SHA256 `62e0db51faf63ee77a058f6154510d50706cf90d1296282836921559384dc301`; application.sha, corrected.sha, candidate.patch, corrected.patch, run-gate.sh, final-regression.sh, corrected-regression.sh, gates.tsv, resources.log and individual logs.

Initial focused 20/20, targeted 23/23, final focused 26/26. Initial frozen full 1844/1845 (186 files, 170.78s) failed one Review availability-text contract. Fixed actual translations and asserted status role; targeted correction 129/129 (three files). All five corrected frozen gates exit 0: typecheck, full 1845/1845 (186 files, 175.17s), build (existing chunk warning), actual static HTTP probe, existing authenticated Chromium. Ten same-key test requests coalesce to one upstream fetch. Actual loopback fingerprinted JS response 656770 bytes, 34ms cold / 9ms repeat, immutable header; HTML and missing-asset fallback 947 bytes, no-cache; theme-init.js 939 bytes, no-cache. Neither ETag/304 nor browser cache-hit performance established. Additional serial historical diagnostics both exit 0: five games, 245 played plies, ten owner rows per depth; directional annotation agreements 13/21 at depth 8, 16/21 at depth 12; actor isolation and aggregate parity pass.

## Phase 1y — exact cohorts and metric denominator reconciliation

Corrected application `18cef0a72b044fa468a0fb0b2dbe4dc6673fca25`, initial `f78cba2ad9a290b5a8aa1249b09d32a6d174195c`, parent `2c6b3266fa724bace0759a7dc94e89d38aacffc9`; 23 files, 629 insertions / 22 deletions. Evidence `/tmp/patzer-phase1y.xMR0w5/`, corrected patch SHA256 `c1b776d823d98a30b33caf61fa5d74a591d2c2b7092f17393017b82002edb6c2`; candidate.patch, corrected.patch, application.sha, corrected.sha, run-gate.sh, final-regression.sh, corrected-regression.sh, gates.tsv, resources.log and individual logs.

Focused 194/194 (8 files), TypeScript and 22/22 mock MCP, 30-game pre-oracle pass. Initial frozen full 1856/1856 (187 files, 173.08s), build/migration/existing browser pass; new real Chromium cohort gate failed waiting for the exact select accessible label. Corrected production localized explicit select names; targeted 141/141 (2 files), build and cohort probe pass. All eleven corrected frozen gates exit 0: TypeScript, full 1856/1856 (187 files, 170.62s), build (existing >600kB chunk warning), migration/rollback, existing browser, new cohort browser, MCP mock 22/22, Dubai/Los Angeles 3/3 each, 30/300 nonneutral oracle. Actual authenticated cohort probe verifies 75% known-result score vs 100% measured accuracy, provider switch to 0%/unmeasured, owner isolation, UTC boundary, invalid range alert, stale result clearing, keyboard and AX names, 390px viewport and 44px submit. Initial failed log retained.

Corrected 30-game cold signed/legacy/rotated/signed-library-first/legacy-library-first Insights 36/327/10/9/8ms; 300-game 92/1956/1651/60/1695ms. Exact independent cohort and lifetime numerical, corruption and owner oracles pass for every scenario. Warm filtered cohort 2–4ms (30), 11–15ms (300); bytes 980 and 990–992. Lifetime bytes 17927/29130 (30/300), max RSS across scenarios 135796/161672 KiB. Legacy 300-game 1956ms vs 1988ms Phase 1w and 2159ms Phase 1t (9.4% below 1t); 30-game 327ms vs 345ms 1w, 306ms 1t. Single runs are observations, not p95 or causal performance claims. Disk 97%, 14GiB free, swap 2.6–2.7GiB.

## Phase 1z — bounded Library rendering and literal search evidence

Application `5993c1e64be91b262f066d046d6a75907d53a825`, parent `3bcd9e2c1ecf1c37350c849bf57d3b8f7252ac9d`; 9 files, 379 insertions / 34 deletions. Evidence `/tmp/patzer-phase1z.TfreZ8/`, candidate patch SHA256 `d03b3b901d494590c0ab8983466e5a981a2460861fb019ef0a779d7cc864d7b2`; baseline.sha, application.sha, candidate.patch, run-gate.sh, final-regression.sh, gates.tsv, resources.log and retained individual logs.

Initial baseline failed a synthetic SQL placeholder mismatch; subsequent baseline oracle mismatches traced to boot-time analysis changing fixture opening metadata. Isolated synthetic owner backoff and verified eight unchanged analyses, zero auto-analysis jobs and exact stored metadata. Initial focused 191/192 failed because unrelated opening-summary mock returned invalid shape and created an extra alert; corrected fixture 192/192. All eight frozen gates exit 0: TypeScript, full 1857/1857 (187 files, 181.49s), build (existing >600kB warning), bounded Library browser, existing accessibility browser, cohort browser, existing migration/rollback and MCP mock 22/22. Recovered completion of original frozen session 11315, then ran migration and MCP serially at same clean application SHA; original failed logs retained.

Actual built-app Chromium on 2,000 owned synthetic games plus 20 other-owner controls; no engine or provider jobs. Desktop 40/400/2000 loaded baseline mounted 40/400/2000, corrected 40/200/200; DOM elements 1508/12316/60360 vs 1508/6320/6322. Desktop input-to-two-frame ms 16.6/42.5/167.5 vs 16.2/29.5/24.8; mobile 17.8/38.7/171.7 vs 19.3/26.5/24.0. At 2000 desktop observed JS heap 204945276 vs 38172128 bytes, mobile 227246152 vs 32695496 (GC not controlled); last load-to-render 853.8 vs 166ms. Cumulative observed long tasks 96 desktop/99 mobile vs 1/1, max 206 vs 71ms. Same game list body bytes 1058393; no bandwidth improvement claim. All 2000 IDs in order; every loaded group accessible with zero extra page requests; actual Back scroll 12949→12949; search resets window; no horizontal overflow at 1366/390. Seven exact query oracles and five samples each: NFC/case, Cyrillic, literal % and _, combined filters, stored-analysis filter, absent term. Baseline 4.4–18.4ms, final 4.3–20.6ms; no search speedup asserted. Representative count uses idx_games_user_opponent, page idx_games_user plus temporary B-tree for final ordering term. Single-run two-frame proxy, not React commit profiles, sustained p95, or production SLA.


## Phase 1aa — durable provider turns and calendar-revision learning evidence

Application `86bb9f33ec16f57340364b2fa208db27e035390a`, parent published `985664cbcc9cabec16ce339ea227915bdca3a407`; 22 files, 465 insertions / 61 deletions. Evidence `/tmp/patzer-phase1aa.ZZRju4/`; candidate patch SHA256 `cd2692b1e577abdfada299351fa0941edf3a193a449bf860d6592803702ffad8`; application.sha, candidate.patch, run-gate.sh, frozen.sh, gates.tsv, resources.log and individual logs.

Additive owner-provider turn table with no invented legacy provenance; atomic shared SQLite admission selects alternate eligible owner-provider work, retains separate provider/manual/background turns, cooldown, bounded 64-row candidate window, 16 manual waiters and 1.5-second deadline. Manual requests defer repeated provider admissions when opposite authorized background work can proceed; do not wait for a busy/cooling provider. Existing leases, session/link revision and receipt fences unchanged. Automatic policies remain process-local, so no universal fairness claim across differing policies, hosts or uncooperative upstreams.

Study offers v2 HMAC binds owner, exact evidence, day and calendar revision. Configured calendars require valid offers for personal/opening attempts; old uncommitted v1 or pre-configuration offers require refresh. Previous-day grace retained within revision; existing committed receipts replay after calendar changes/reanalysis. New nullable revision columns retain historical unknowns. Read snapshots tie personal/opening/tactics selection to the calendar. Same-day opening first miss remains evidence of assistance even across calendar edits; prior-day miss does not contaminate later independent recall; explicit retry is not independent. Rated and daily history, stable assignments and objective deduplication unchanged. Localized stale recovery preserves uncertainty/retry handling without fabricating success; blind prompt reference also revision-bound. No new MCP write permission or reference reveal.

Initial focused 241/241; final 243/243 (9 files), TypeScript and pre-freeze dual-provider probe pass. All ten serial frozen gates exit 0: TypeScript, full 1864/1864 (187 files, 178.83s), build (existing >600kB warning), existing migration/rollback, existing authenticated Chromium, MCP mock 22/22, new cross-provider probe, existing actual import-recovery probe, Dubai and Los Angeles calendar suites 10/10 each. Expected injected SQLite trigger and malformed/interrupted migration diagnostics retained, not gate failures. Synthetic provider probe uses 12 Chess.com monthly archives and 700 Lichess overlapping-range games, independent app processes, real authenticated loopback HTTP, owner-two MCP recent import during paused owner-one history, graceful worker restart and durable turn/receipt oracles. All 712 owner-one games exactly retained, 700 Lichess receipts, 12 month receipts, no duplicate/skipped Lichess records or remaining leases; ten alternate admissions while both histories ready, 13 claims total, three distinct worker PIDs in final run. Existing recovery probe confirms real lease expiry, no refetch of committed month, revoked queued session never fetches, automatic/manual fairness across actual workers, unrelated durable analysis claim capacity. No real provider traffic. The existing Chromium gate covers exact personal target, canonical practice receipt, daily hint receipt, two-session notes, promotion and keyboard/ARIA contracts; not a new end-to-end settings or stale-recall journey.

Partial PZ-039/040/041/042/043/051/054/060 advancement. Eight audits and 63 original rows unchanged; 17 IMPLEMENTED / 13 IN PROGRESS / 33 OPEN / 0 independently VERIFIED. Earlier blocked native pending-release/durable-wait/headroom operation and combined recall migration/browser expansion neither retried nor bypassed. No new targeted recall schema migration/restart proof beyond existing migration gate, independent assistive-technology acceptance, universal provider fairness, actual remote transport teardown, hard native RSS containment, Node20/native ABI, old-volume Docker recovery, new historical classifier or scale oracle. Prior evidence remains revision-specific. Disk 97%, 14 GiB free, swap 2.6 GiB. No 10k workload, production data, real credentials, paid inference, main merge or deploy. Phase 1 and overall certification withheld.


## Phase 1ab — optional kernel-enforced native address-space boundary

Application `f750e20e867f64cdf635f99f2c1711637cf0326d`, parent published `5eed5d8f60b5dee379ec94b4ee86f85f1510a18d`; 9 files, 305 insertions / 13 deletions. Evidence `/tmp/patzer-phase1ab.nhtrOU/`; candidate patch SHA256 `4b4dee18a572cdd7b72a093d1ff204a9d8baef6efccba4ac66aa0768c4287788`; application.sha, candidate.patch, run-gate.sh, frozen.sh, compose-check.sh, gates.tsv, resources.log and individual logs.

Optional STOCKFISH_MAX_ADDRESS_SPACE_MB (128–32768 integer MiB, unset/empty retains prior launch) uses trusted fixed Linux /usr/bin/prlimit without shell; hard and soft RLIMIT_AS applied before exec and exact child kernel limits verified after UCI handshake before work. Invalid configuration or unavailable/unverified requested boundary fails closed; no uncapped fallback. Direct child PID and pinned engine binary fingerprint retained; applies through central native Stockfish adapter including play and fallback. Limit is virtual address space per process, not aggregate RSS, CPU or arbitrary descendant/cgroup containment; each worker must opt in. Bound each complete or incomplete UCI line before concatenation and dispatch, while accepting larger batches of valid short lines. Existing shared-ledger lease release, reservation headroom and durable wait operations unchanged. Dockerfile explicitly includes util-linux; Compose optional setting pass-through verified without image build or container startup.

Initial focused 58/58 and final focused 59/59 (5 files, 13.06s), both TypeScript checks and pre-freeze actual three-worker capped probe passed. Initial Compose-check fixture failed from invalid JavaScript quoting, retained compose-pre.log; corrected Python config assertion passed, no production failure inferred. All eight serial frozen gates exit 0: TypeScript, full 1871/1871 (188 files, 174.59s), build (existing >600kB warning), existing migration/rollback, existing authenticated Chromium, MCP mock 22/22, new actual capped shared-worker probe, Compose config assertion. Full frozen Python UCI fixture PID 159820 verified exact 134217728-byte soft/hard RLIMIT_AS and kernel refusal of larger mapping; pinned Stockfish PID 159821 verified 1073741824-byte limit, legal depth-eight result, VmSize 336828 KiB and observed RSS 254928 KiB, binary SHA256 4c22bce76bb3b08b20d761e5c268b802df2d52bdbbd98494d558e880bd6beceb. Actual cancellation PID 159843 exited, 8ms observed. Frozen shared probe worker PIDs 164148/164160/164173; children 164185/164188 each exact 1 GiB soft/hard, observed RSS 254572/267640 KiB, excess analysis refused under unchanged weighted admission, reserved play preserved, cancellation confirmed actual child exit, replacement PID 164242 admitted and searched, observed RSS 254916 KiB. Probe explicitly reports aggregate_rss_enforced:false. No manual lease mutation or release of unknown reservations.

Partial PZ-019/020/021/022/061 advancement. Eight audits and 63 original rows unchanged; 17 IMPLEMENTED / 13 IN PROGRESS / 33 OPEN / 0 independently VERIFIED. Earlier blocked native pending-release/durable-wait/headroom operation and combined recall migration/browser expansion neither retried nor bypassed. Existing browser/migration/MCP gates are regression evidence, not fresh comprehensive acceptance of those areas. No aggregate RSS, CPU, arbitrary descendants, cross-host or universal entrypoint containment guarantee; no new Node20 ABI or old-volume Docker proof. Build warning retained. Disk 97%, 14 GiB free, final available RAM 5.1 GiB, swap used 2.8 GiB. No 10k workload, production data, real credentials, paid inference, image build, main merge or deploy. Prior evidence remains revision-specific; Phase 1 and overall certification withheld.


## Phase 1ac — shared kernel envelope, alternative proof fencing and consented coaching reveal (2026-12-09)

Runtime revision dce586d1652cc0bd331f55e04f5a9934fcbb8334 (21 files; 499 insertions, 33 deletions); parent published checkpoint c0f79ac56450b7ca0b9f28e74fb034df76164f3e. Phase 1ab publication was independently reconciled against remote and its frozen gate record (1871/1871; eight gates passed). Phase 1ac retained local evidence: /tmp/patzer-phase1ac.Wowi5L/ (application.sha, baseline.sha, candidate.patch, frozen.sh, run-gate.sh, gates.tsv, resources.log and individual logs). Candidate patch SHA256 6958474275d53fee68bde7893cbe1b5d518c261d4ec51f6ba4f515a08636fd5c.

**Production changes:** Optional STOCKFISH_REQUIRED_CGROUP and STOCKFISH_MAX_CGROUP_MEMORY_MB (128–131072 integer MiB), together with shared ledger, verify a canonical cgroup-v2 ancestor with a finite memory.max, filesystem/mount identity, device/inode and actual membership; checks before admission, after engine handshake and before control/search. Opted-in shared ledger binds actual envelope identity/limit; opt-out v3 metadata unchanged. Incompatible identity/configuration fails closed, requiring deliberate new ledger after old participants stop. Existing reservation reap/release, durable wait and reserved-play rules not changed. Application never creates, moves or kills cgroups. Envelope covers aggregate charged memory of all members, not summed process RSS, swap or CPU; not a guarantee of arbitrary per-search descendant termination. Unsupported mount layouts fail closed. Compose/env/README document contract. The companion scope (unlimited memory.max) and existing services were not modified.

Alternative-move HMAC receipt v2 binds exact offered study day and calendar revision, validated by /check and /attempt at initial snapshot and again after engine evaluation/before mint. Browser retains original operation/day/offer across retries; stale or substituted offers cannot rebind proof. Committed idempotent receipt replay precedes new proof validation; historic JSON/credit preserved, uncommitted v1 proof must refresh. Existing event schema reused. Two-session revision/day and concurrent settings-change tests retain actor/owner/source/digest guards. Consented read-only MCP get_practice_reveal requires explicit confirm_reveal, exact current prompt reference and five stamps; optional legal UCI root comparison to saved root or terminal mate, not proof of unaided recall/optimality. No engine, attempt, receipt credit or permission expansion. Strict query key/duplicate validation and game-ID bound aligned with bridge. Stale reference/evidence rejects, other owner/actor not found. Existing local learning grant required; no new HTTP/cloud scope.

**Failed pre-gates retained:** typecheck-pre exit 2 (Env Pick and nullable closure), corrected typecheck exit 0. focused exit 1 (86/87, secondary unhandled rejection): initial async boundary check changed existing synchronous option reservation ordering; corrected production ordering, did not weaken test. typecheck-integrated 0; focused-integrated 106/106; mcp-pre 23/23; cgroup-pre 0; final-focused 107/107 (8 files, 9.96s); supervised-crash-pre 0. Original failed logs remain available.

**Frozen gates:** exact runtime above; session 41435 completed exit 0. All 13 exit 0: typecheck, full regression 1879/1879 (189 files, 172.31s), production build, existing migration/rollback, existing authenticated browser, MCP 23/23, cgroup, supervised crash, shared-native, Dubai 38/38, Los Angeles 38/38, numerical 30-game and 300-game. Build existing >600kB chunk warning (main 658.12kB/207.08 gzip). Existing migration expected negative controls, four-game rehearsal/backup/rollback; no expanded blocked recall migration/browser probe. Browser existing selected keyboard/ARIA, Review/Training and daily-hint workflow; not new blind reveal browser, complete settings journey or assistive-technology certification.

**Actual kernel-backed evidence:** dedicated disposable systemd user scope patzer-marathon-cgroup-fixture-188941.scope; memory.max 1610612736 bytes, memory.current 576274432 bytes at observation, memory.swap.max 0 (externally configured). Workers 188959/188971/188986; native children 189017/189023 each soft/hard RLIMIT_AS 1073741824; observed RSS 254544/270884 KiB. Mismatched configured envelope refused, existing play reserve/weighted budget verified, cancellation child 189017 exited, replacement 189044 RSS 254932 KiB. aggregate_rss_enforced:false. Pre-gate observed charge 592764928 bytes. Dedicated supervised service patzer-marathon-crash-fixture-189061.service, memory.max 805306368, swap 0, KillMode=control-group, TimeoutStopSec=2s, RuntimeMaxSec=20s: intentional main exit 17; main 189066, real Stockfish 189083, synthetic noncooperative branch 189086 and leaf 189099 all observed exited; subtree empty, verification 4ms after supervisor completion (not total stop duration); read-only ledger still contained attached child_pid 189083. No manual release. application_process_tree_teardown:false. Evidence of deployment-level group supervision, not arbitrary per-search tree termination or tested OOM recovery. Shared-native frozen probe retained v3 opt-out compatibility: real processes, weighted cap, play reserve, configuration mismatch, live-release refusal, immutable attachment, actual PID disappearance, synthetic orphan/PID-reuse/unknown retention, insecure path rejection, empty v1/v2 migration and occupied preservation. RSS 313880/254312 KiB (sum 568192 KiB, not aggregate enforcement).

**Independent numerical oracles:** nonneutral 40 plies, 30/300 games; all lifetime/cohort/owner-isolation/corruption controls PASS. Cold signed/legacy/rotated/signed-library-first/legacy-library-first in ms: 30 games 38/341/10/14/8; 300 games 89/2111/1564/61/1739. Response bytes 17927/29130; maximum observed RSS 134640/162696 KiB; warm cohort 3–5/11–15 ms. 300 legacy 2111 vs 1956 Phase1y (+7.9%), 2159 Phase1t (-2.2%); 30 legacy 341 vs327 Phase1y and306 Phase1t. Single measurements, no new speedup or SLA claim. No new standalone import/historical/full 2000-library probe in this revision; earlier evidence remains attributable to earlier revisions. No 10k workload, real data/credentials, paid inference, deployment, or blocked native operations. Disk 97%, 14GiB free, RAM available 4.8GiB, swap 2.7GiB.

Partial progress on PZ-019/020/022/038/039/041/042/043/046/061 (not acceptance promotion); numerical regression evidence for PZ-055. All eight original audits and all 63 original acceptance rows byte-identical to baseline. Formal original row distribution unchanged: 17 IMPLEMENTED, 13 IN PROGRESS, 33 OPEN, 0 VERIFIED. Remaining gaps include aggregate RSS vs charged-memory distinction, application per-search process-tree teardown, OOM recovery, universal scheduling fairness, complete MCP transport/receipt workflows, Node20 ABI/old-volume Docker recovery, independent accessibility/historical quality and other unfinished original criteria. Existing CI only main/PR-main triggers; no Node20 proof on this branch. Phase 1 and overall Marathon certification withheld.


## Phase 1ad — bounded MCP wire transports and runtime compatibility gate (2026-12-09)

Runtime revision 910e4794455b5b9e60b873dc616dfaea6ab97f12 (7 files, 457 additions, 77 deletions), parent published Phase1ac 4612cd51cdd9e1774289c9ca3c74c20811b734a4. Evidence /tmp/patzer-phase1ad.lA1wlt/ (application.sha, baseline.sha, candidate.patch, pre/final MCP/transport logs, frozen.sh, run-gate.sh, gates.tsv, resources.log, frozen logs). Patch SHA256 045286a38fe0beb41ec0ae998c3b7bf1eccc955049f402658b0df1a1194f6e15.

**Production changes:** shared strict UTF-8 byte framing, 65536-byte input, 4MiB upstream body (64KiB login/identity), 8MiB serialized output ceiling. Stdio discards oversized frames through newline, rejects incomplete EOF, 16 admitted FIFO entries including active, reader backpressure and serialized output with 12s write deadline. Active duplicate ID suppressed; explicit cancellation of admitted queued/active requests prevents forwarding queued work and aborts active fetch/suppresses reply. Cancellation behind saturated input window can be delayed; completed IDs are not a durable replay key. HTTP single operation admission, 503 Retry-After overlap refusal, 16 connections, 12s absolute body deadline, disconnect abort, admission held until response flush/disconnect; socket inactivity timeout, not absolute output flush deadline. 12s login/identity and 180s tool fetch deadlines, overall 205s admitted request signal. No automatic retries; upstream redirects remain refused. Bounded SSE body and exactly one completion required. Raw upstream error bodies, parse details and transport exceptions no longer exposed. Strict ID shape and game ID schema-dispatch upper bound; null tool arguments rejected. Existing consent, owner identity and scope boundaries unchanged. HTTP cancellation is disconnect-based; stdio supports notifications for admitted IDs. Cancellation evidence is fetch/socket termination, not proof of native/server-side work termination or rollback of committed writes. No cloud invocation or durable exactly-once claim.

**Validation:** existing MCP 23/23 and new wire tests 7/7 passed pre/final and frozen. New tests cover frame recovery/incomplete EOF/invalid UTF-8 and IDs, actual split Unicode HTTP/stdio, 80 ordered pings through bounded FIFO, oversized and malformed upstream bodies and private-marker non-disclosure, admitted duplicate ID, queued cancellation and actual upstream disconnect of active request, HTTP 413/503 and recovery. Actual subprocess/loopback fixtures, synthetic credentials/data only. Frozen session 30472 exited 0, seven gates: MCP 23/23, transport 7/7, typecheck, full regression 1879/1879 (189 files, 174.38s), production build, four-game existing migration/backup/rollback, existing authenticated browser checks. Existing chunk warning 658.12kB main bundle; migration expected negative-control failures retained. Browser selected keyboard/ARIA and actual session workflows only, not WCAG/assistive-technology certification. Native/timezone/numerical gates not repeated because this change is transport/CI only; prior evidence remains revision-specific. No failed Phase1ad gate observed.

**Compatibility:** added branch-only, path-filtered, read-permission GitHub Actions workflow with sequential Node20/22 matrix, fresh npm ci, exact checked-out SHA, runtime ABI/SQLite load, actual WAL backup and integrity read, typecheck/build, synthetic migration/rollback and both local MCP suites. No Docker build, release or deployment action. Local Node v22.23.2; Node20 and remote workflow execution/results not verified at freeze. This prepares compatibility gates; no claim of remote success. Old-volume Docker, full runtime portability and independent certification still open.

Partial PZ-044/045/046/061 progress, not acceptance promotion. PZ-043 list continuation still unfinished: current bounded recent window reports has_more without a cursor. No universal cancellation, arbitrary process-tree teardown, durable exactly-once or broader transport permission claim. No 10k workload, real data/credentials, paid inference, heavy local Docker recovery or blocked operations. Original 8 audits and 63 acceptance rows byte-identical; 17 IMPLEMENTED, 13 IN PROGRESS, 33 OPEN, 0 VERIFIED. Phase 1 and overall Marathon certification remain withheld.


## Phase 1ae — filtered owner-scoped completed-game pagination and compatibility evidence

Application revision `80716175cad356878ad580b60e4ddec7cd8aca8f`, on the existing marathon integration branch, follows Phase 1ad `c8fd2a487ed2a76ad0109eba87435e267d811667`. Eight application/test/documentation files changed (180 insertions, 29 deletions). Partial PZ-043/PZ-046 implementation; PZ-034/PZ-036/PZ-055 regression coverage, no independent acceptance promotion.

MCP list_games now supports strict limit 1–100, result, source, time class, player color, ECO, provider-qualified opponent, PvP opponent ID, and UTC end-time range (inclusive from/exclusive until). Shared cohort SQL selection preserves existing metric metadata semantics. Unknown or duplicate parameters and invalid combinations are rejected. Owner- and normalized-filter-bound HMAC cursor authenticates the last scanned saved ID; page size may change. Each read authorizes the current owner and uses one transaction. Descending ID windows fetch at most limit+1 SQL candidates and admit only completed verified replays. Cursor advances over invalid candidates, even on an entirely empty replay page; omission counts describe scanned candidates, not all ineligible records. Size-ineligible PGNs/FENs and non-W/D/L records are outside that count. Higher-ID inserts do not enter an existing walk. This is a live sequence, not a frozen cross-request snapshot; older updates/deletes can affect later pages. SQL work is not universally bounded by replay window. Existing minimal output/no names, notes, raw PGN or prose, no engine work, no writes or added grant scopes. Discovery/dispatch and coaching skill guidance aligned with actual tools, explicit reveal and no unsupported claims from individual pages.

Focused server regression 20/20 in 2 files (2.55s); preliminary 19/19. Owner cookie/grant parity, cursor alteration/cross-owner/filter mismatch, strict parameters, empty invalid window, newer insertion, unchanged rows and no name leakage. Separate 1,000-candidate synthetic walk (plus 20 other-owner records), 10 windows of 100, exactly 900 valid records in descending order, 100 invalid omitted, no duplicates or cross-owner data, unchanged DB. The fixture subtest took 386ms, not an endpoint latency guarantee. MCP mock suite 24/24, transport suite 7/7, discovery and forwarding validation.

Frozen evidence directory `/tmp/patzer-phase1ae.vGMumC/`: application.sha, baseline.sha, candidate.patch, run-gate.sh, frozen.sh, gates.tsv, resources.log and individual logs. Candidate SHA256 `b95139ca3a6dc688c67658aed0f6d9e2c52fe705d6b4da5c39b7bbe257848c53`. Nine serial frozen gates all exit 0: MCP, transport, typecheck, full regression (1881/1881, 189 files, 172.40s), build, migration/rollback, existing authenticated browser probe, 30-game and 300-game nonneutral numerical oracles (40 plies/game). Build retains existing large-chunk warning. Migration expected malformed/interrupt refusal controls retained. No failed gate observed in this phase. No new standalone native/historical/import/timezone or 2,000-game library acceptance run; prior evidence stays revision-specific.

Numerical observations: 30/300 games (1,200/12,000 plies), signed restart first Insights 40/114ms, legacy restart 408/2104ms, signed library-first 28/36ms library and 10/78ms Insights, backfill 251/1716ms, backfilled first Insights 40/91ms. Maximum observed process RSS among restart variants 134636/159632 KiB. Standard Insights response 17927/29130 bytes. All independent lifetime/cohort/replay/owner-isolation oracles and corruption/tampering/ABA controls PASS. Synthetic observations, not an improvement attribution or production SLA.

Independent remote CI job execution (not independent audit acceptance) for prior published Phase 1ad revision `c8fd2a487ed2a76ad0109eba87435e267d811667`: GitHub Actions run [48239575525](https://github.com/MousaXD/patzer/actions/runs/48239575525), both jobs completed successfully and logs retrieved. Linux x64 Node v20.20.2 ABI 115 [job 148083031506](https://github.com/MousaXD/patzer/actions/runs/48239575525/job/148083031506); Node v22.23.5 ABI 127 [job 148083031088](https://github.com/MousaXD/patzer/actions/runs/48239575525/job/148083031088). Both loaded SQLite 3.49.2, passed WAL backup/integrity, fresh npm ci, typecheck, build, synthetic migration and interrupted mid-transaction rollback/retry, MCP 23/23 and transport 7/7. This establishes the tested Linux x64 runtime/ABI compatibility at that revision, not full Node20 native-engine regression or old-volume Docker recovery. Local Node22 only. No inferred success for subsequent pushes.

Disk remains 97% used (14 GiB available); no heavy Docker or 10,000-game workload. Existing deployment-level cgroup evidence is aggregate charged memory, not aggregate RSS; arbitrary per-search descendant termination, full scheduling/cancellation guarantees, unsupported environments, old-volume Docker recovery, cloud MCP, independent accessibility/classification and full acceptance remain open. Unknown reservations and previously blocked operations untouched. Original eight audits and 63 acceptance rows byte-identical: 17 IMPLEMENTED, 13 IN PROGRESS, 33 OPEN, 0 independently VERIFIED. No Phase 1 or Marathon certification, main merge or deployment.


## Phase 1af — exact personal queue streaming and admitted-summary reuse

Application revision `a16adf7f590e1e1334b2cc1a8f0bce92cf158ca8`, following published Phase 1ae `f921d5239e2cbe5d37d57cc312a8e44b93b99827`. Two files, 105 insertions and 29 deletions. Partial PZ-059; regression PZ-037/PZ-039/PZ-055; no acceptance promotion.

The game-grouped exact due-count pass now retains only the oldest admitted unskipped due candidate instead of materializing every historical attempt, sorting a second due list and replaying selected due candidates again. Equal due dates use an explicit game ID/ply tie-break (previous tie order was implicit). Due count remains owner-wide, including skipped and game-filtered selections; explicit stamped Review targeting is unchanged. Fresh selection uses the existing unique owner/game/ply index for per-puzzle attempt lookup, not an owner-wide attempt map. Exact-byte/source/version-bound personal summaries can rule out no-puzzle games, and complete-score coverage uses the existing admitted summary cache. Positive hints still require full admission and playable-line verification. Legacy or corrupt summaries cannot be treated as negative evidence without admission. No arbitrary first-N cutoff, no practice writes or altered receipt/recall policy. Cold positive candidates may require both summary derivation and full replay. This reduces retained attempt history and duplicate due replay, not a universal runtime/work bound: due totals and truthful exhausted/awaiting-analysis responses may still scan the owner's full eligible corpus. No new cursor protocol or schema changes.

New isolated authenticated-route synthetic 100/1000-game and attempt fixtures, two plies per game, including legitimate legacy-null and equal-date due records, stale source, solved historical records, skip traversal, exact game filter, exhaustion with missing analysis count, negative cache invalidation after fresh analysis and differing solution, and no changed attempts/events. All eight reads per size assert their expected result. Focused gate 45/45 across five files; initial first/warm exhausted reads 18/12ms (100), 97/76ms (1000). Frozen observations 20/14ms (100), 99/67ms (1000), eight-read totals 88/238ms respectively. These are signed-summary synthetic short-history observations, not realistic full-length scale certification, comparative speedups, or production p95; no 10k workload or hard latency claim.

Frozen evidence `/tmp/patzer-phase1af.3K6mOa/`: baseline.sha, application.sha, candidate.patch, frozen.sh, run-gate.sh, gates.tsv, resources.log and individual logs. Candidate SHA256 `c2af4be45a5adc9f826b1ea0ed8516b01fb3a843fa0f7e195537829dc6a61c49`. Nine serial frozen gates all exit 0: MCP 24/24, transport 7/7, typecheck, full regression 1883/1883 across 190 files (174.66s), build, migration/rollback, existing authenticated browser probe, 30- and 300-game nonneutral numerical oracles (40 plies/game). Full suite includes real Stockfish legal-PV and lifecycle tests; no new standalone full native scheduling or external deployment acceptance. Existing build chunk warning and expected migration refusal/interrupt controls retained. Browser confirms selected keyboard/ARIA contracts, private-note conflict, saved-coach review, exact targeted training, retained personal practice and separate daily/rated state; not comprehensive assistive-technology/WCAG certification. Numerical signed first Insights 33/92ms, legacy first 327/1966ms, backfill 208/1917ms, maximum observed variant process RSS 136840/161600 KiB (30/300). All lifetime/cohort/replay, owner-isolation, tampering/ABA and corruption oracles PASS. No failed gate observed in this phase.

Remote Phase 1ae compatibility evidence independently retrieved from GitHub job execution and logs for exact published revision `f921d5239e2cbe5d37d57cc312a8e44b93b99827`: run [48241199762](https://github.com/MousaXD/patzer/actions/runs/48241199762), both jobs completed successfully. Node v20.20.2 ABI115 Linux x64 [148088414998](https://github.com/MousaXD/patzer/actions/runs/48241199762/job/148088414998) and v22.23.5 ABI127 Linux x64 [148088415315](https://github.com/MousaXD/patzer/actions/runs/48241199762/job/148088415315), SQLite3.49.2 both, fresh installation/typecheck/build, WAL backup/integrity, migration and interruption rollback/retry, MCP24/24 and transport7/7. This evidence is revision- and environment-specific; not full Node20 native-engine suite, old-volume Docker recovery or independent audit acceptance.

Original eight audits and 63 acceptance rows remain byte-identical (17 IMPLEMENTED, 13 IN PROGRESS, 33 OPEN, 0 independently VERIFIED). Disk 97% (14 GiB available), no heavy Docker/10k workload, no actual production data, credentials or paid inference. Previously blocked operations and unknown reservations untouched. Remaining PZ-059 realistic long-history and bounded candidate traversal acceptance; full native lifecycle/scheduling and cancellation, arbitrary per-search descendant cleanup, aggregate charged-memory versus RSS distinction, unsupported runtime environments, old-volume Docker recovery, cloud MCP, independent classifier and accessibility acceptance, all other unmet acceptance criteria. Phase 1 and Marathon remain uncertified; no main merge or deployment.


## Phase 1ag — native authority at command/completion boundaries and first-answer continuity

Application `9e3687cd53ffeeae9576fed3db4b9323ac0f7720`, corrected frozen revision `cc272b7dc8a270cb09bca7a8fa67ae53919401fa`, parent checkpoint `6318bccf8b5f336af26d7fff88f5b65bbf96cba2`. Total 19 files, 247 insertions/29 deletions. Partial PZ-019/020/022/039/040/041/042/061; no acceptance promotion.

Native boundary inspection rereads memory.max along with ancestor identity and membership. Admission compares captured worker envelope and persisted shared-ledger metadata under SQLite's immediate writer lock. Attached reservation verification checks exact parent and child PID/start identities, parent relationship and reserved allocation before native commands, resource option changes/confirmation, startup readiness and returned control/search results. Captured process/lease identity and terminating state fence late successful results. Observed drift invalidates work and awaits direct-child shutdown; pre-spawn fingerprinting precedes reservation allocation. Existing unknown attachment and reservation-release rules, reserved play capacity and durable-wait policy are not relaxed. This is sampling at work boundaries, not continuous monitoring, a privileged-tamper defense or per-search arbitrary descendant teardown. An operator-provisioned finite memory.max enforces charged memory of that subtree, not summed RSS; RLIMIT_AS remains distinct.

Opening review first wrong answer is retained once per owner/card incarnation/exact position and expected move/study day, across card and calendar revisions. A partial SQLite index supports lookup; duplicate first-miss commands can retain distinct idempotency receipts without duplicating the observation. Existing events are immutable, other days/incarnations remain separate. Legacy non-opt-in streak behavior preserved, assisted flag returned to UI. Opening drill queue additions stamp authoritative commit-day and calendar revision; original receipt replay unchanged. Shared owner-scoped UI invalidation refreshes Insights/Plan/Home/achievements after acknowledged practice or calendar settings changes without replacing active exercise offers. Tactics stats/daily invalidation now owner-scoped. No new MCP write capability or alternative proof format; previous delayed-alternative fences retained.

Evidence `/tmp/patzer-phase1ag.6dxJ7M/`: baseline.sha, application.sha, candidate.patch, corrected.sha, corrected.patch, frozen.sh, corrected-frozen.sh, run-gate.sh, gates.tsv, resources.log, individual logs. Initial patch SHA256 `9b5f10aaf0a941c77aec28d61e87226072775a103767e5208e6b4049ac35fccf`; corrected patch SHA256 `21a069974a5e9be2e14dec9796eb1ba67457a7ade11bd5dfc6ebfdacc241d71a`. Focused 137/137 in 11 files (both runs). Initial frozen typecheck passed, full regression FAILED 1874/1884 (10 Settings.persistence cases lacked QueryClientProvider newly required by StudyCalendarSettings; production root already supplies it). Initial failure log retained; test harness aligned to production, all previous assertions retained, new matching-acknowledgement/retry/owner-scope/active-offer regression. Corrected focused 12/12.

All fourteen corrected frozen gates exit 0: typecheck; full 1885/1885 in 191 files (180.65s); production build (658.16 kB main chunk warning retained); migration/rollback incl expected refusal and interruption controls; existing authenticated accessibility/navigation/browser probe; MCP24/24; HTTP/stdio transport7/7; actual native authority-drift probe; cgroup contention probe; supervised service crash probe; Dubai and LA calendar/alternative tests 38/38 each; 30/300-game nonneutral numerical oracles. No new targeted combined expanded migration/browser operation.

Native authority fixture uses disposable systemd user scope with memory.max 805306368 (768 MiB), configured max 1073741824 (1 GiB), synthetic ledger and actual pinned Stockfish. In two cases after actual go write and before search completion, scratch metadata changed or scope memory.max changed to 1073741824. Attached row still observed at mutation; result refused (engine_shared_budget_mismatch / engine_cgroup_boundary_unverified), PID absence ESRCH and zero rows after quit; replacement with changed identity refused. Fixture PIDs 266454/266514. No reservation rows manually changed. Actual cgroup contention: 1610612736 byte memory.max, swap.max 0, observed 584351744 charged bytes, direct engine RSS 254520/270920 KiB (replacement 254872), RLIMIT_AS 1073741824 soft and hard; shared identity mismatch refused, weighted play admission and cancellation PID exit/replacement pass. Dedicated supervised crash fixture: service exits 17, four captured member identities observed gone, subtree empty, verification 3ms, attached engine reservation retained. External service supervisor tree cleanup only, not application per-search tree termination or universal crash recovery. Unknown reservations untouched.

30/300 game fixtures, 40 plies each, synthetic scores and independent lifetime/cohort/replay oracles, owner isolation, corruption controls PASS. Signed cold Insights 34/78ms; legacy cold 316/2181ms; backfill 178/1995ms; maximum observed process RSS 136564/162380 KiB. Legacy 300 cold slower than 1af 1966ms; isolated observations not statistically established regression or improvement/SLA. No 10k workload. Current disk 97%, 14 GiB available. Prior Node20/22 compatibility evidence remains revision-specific, not newly established here.

Original 8 audit files and 63 acceptance rows byte-identical; 17 IMPLEMENTED, 13 IN PROGRESS, 33 OPEN, 0 independently VERIFIED. Next production gap: opening-tree legal exposure versus Insights stored-ECO metadata population; retain stored-ECO provenance and separate legally replayable population. Remaining arbitrary descendant lifecycle/containment, cross-entrypoint fairness, realistic long-history scale, unsupported environments, old-volume Docker, cloud MCP, independent classifier/accessibility and all other original acceptance gaps. Previously prohibited native pending-release/durable-wait/headroom operations and combined expanded migration/browser probe not retried or bypassed. No production databases, real credentials, paid inference, main merge or deployment. Phase 1 and Marathon certification withheld.


## Phase 1ah — legal opening exposure population and cross-surface reconciliation

Application `78de618807a03bffa34a578198092cf4c4e23bb2`, parent published `446d3a442da65ffd5a56afab233ed372f24e7a3e`. 16 files, 227 insertions/71 deletions. Partial PZ-027/032/034/036/043/046/055; not independent acceptance.

Shared standard-start opening source gate for tree, trainer, lifetime Insights and cohort. Exact SQLite UTF-8 bytes, source revision, absent start_fen, initial header grammar (case-insensitive explicit FEN or setup=1 excluded; tag-shaped comments not mistaken for headers), nonempty legal main-line replay, 256000-byte and 2048-ply admission. A bounded 4096-entry process-local cache retains at most 20 canonical SAN/FEN positions per source, including negative replay outcomes, bound to owner/game/revision/exact bytes. Admitted analysis may supply already proven trajectory; unadmitted games still contribute replayable exposure, never measured accuracy or error claims. One streaming left join admits exact summaries once for lifetime and cohort metrics; only absent/rejected analyses need independent opening replay. All legal exposure counts include unknown side/result when applicable; ECO grouping requires valid stored code and known side, top ten of bounded groups, known-outcome score and measured-only accuracy denominators. Stored ECO is not a verified variation; legal main-line replay is not completed-game, outcome or actor certification. Existing saved-game metadata population, date and opponent semantics remain separate and unchanged. Consented MCP learning summaries include opening_population, no added grant or write; filtered cohort REST/MCP parity; five localized UI labels. Tree/trainer still may replay admitted evidence and retain history-dependent intermediate data.

Evidence `/tmp/patzer-phase1ah.CBAWKy/`: application.sha, baseline.sha, candidate.patch, run-gate.sh, frozen.sh, gates.tsv, resources.log, pre/optimized/frozen logs. Patch SHA256 `6cbe097d90466572cbbc8a40b45284a1bf58c4273dd74ef215c4cbbda1b36a25`. Preliminary typecheck exit2 (test unknown response typing), corrected; focused 188/188 twice across eight files. Independent fixture counts for illegal/empty PGN, explicit normal-board setup, case/inline tags, quoted comment FEN, malformed UTF-8, oversized record, unknown color/result, invalid ECO, rejected analysis, other owner, cross-connection PGN A-B-A and metadata changes. Actual authenticated browser cohort journey at desktop/390px, opening counts lifetime4 selected2 excluded1, existing keyboard/AX/date/provider/invalid range checks; auto-analysis backoff fixture ensures one analysis and zero automatic jobs.

Recovered frozen session42612 observed exit0; all ten frozen gates exit0: TypeScript, full 1886/1886 across191 files (183.93s), build (existing 658.38kB chunk warning), migration/rollback (expected refusal/interruption controls), existing authenticated browser, updated cohort browser, MCP24/24, transport7/7, 30/300-game nonneutral numerical oracles (40 plies/game). All lifetime/cohort/replay/owner-isolation/corruption oracles PASS including new opening coverage. No new standalone native, provider or calendar workload; prior evidence stays exact-revision specific.

Performance tradeoff retained: preliminary all-source replay signed first Insights 210/1191ms (30/300) versus optimized pre 38/88ms, frozen 35/89ms. Frozen warm reads 8/6ms and 35/31ms; legacy cold 330/2281ms, backfill206/1840ms; maximum observed variant RSS133800/159776 KiB; previous 1ag signed34/78 and legacy316/2181ms. Frozen standard response18040/29305 bytes. Reusing exact admitted summaries removed the unnecessary replay of admitted PGN but unanalysed large libraries still incur cold replay. Isolated synthetic observations, no production percentile/SLA or improvement guarantee. No new 10k, heavy Docker, real provider data/credentials or paid inference.

All eight original audits and 63 acceptance rows remain byte-identical (17 IMPLEMENTED, 13 IN PROGRESS, 33 OPEN, 0 independently VERIFIED). Next: restart-aware historical opening evidence and larger mixed-history oracle; remaining application-controlled arbitrary descendant termination, aggregate RSS vs charged memory, cross-worker/provider fairness, bounded long-history traversal, unsupported deployments, old-volume Docker, cloud MCP, independent classifier/accessibility and all original unmet criteria. Disk97%/14GiB available. Previously blocked native pending-release/durable-wait/headroom and combined expanded migration/browser operation untouched. No main merge, deployment or certification.


## Phase 1ai — signed source-only opening prefix evidence and cohort repertoire continuity

Application `e6bbe8ea16fcd828699d0b50161bc11292b54951`, parent published `e506cf9f08006940697ec5d5cd91163c94f0810e`. 23 files, 582 insertions/47 deletions. Partial implementation PZ-027/032/034/036/055 and scale evidence PZ-057; no independent acceptance promotion.

Additive opening_source_prefixes table with cascading game FK. Versioned HMAC domain, SHA256 exact SQLite UTF-8 bytes plus owner/game/source revision, at most 20 canonical SAN/FEN entries and 4096-byte signed payload. Only internally minted frozen preparation from legal standard-start replay can be persisted, under an import transaction or bounded maintenance CAS; no custom starts, empty/invalid games, changed ownership/source or mismatched bytes. New PGN, recent Chess.com, monthly Chess.com and Lichess batch imports persist optional derived source-only evidence with inserted rows; duplicates do not rewrite it. Existing histories fall back to replay; explicit operator script materializes 1–100 selected candidate IDs per batch, replay outside writer lock and compare current source inside immediate transaction. Uses existing installation secret; missing, rotated, copied, malformed or unverifiable evidence falls back to replay. No automatic backfill, read-side writes or new MCP capability. Outcomes, actor attribution and analysis accuracy remain current separately admitted evidence, not signed source claims.

Tree and trainer now use the same strict cohort selection as Insights, including provider-qualified opponent, source, side, time class, ECO and UTC dates; old color alias retained, duplicate/unknown/conflicting parameters rejected, expected owner fence retained. Cohort returns numeric top opening groups without names to match MCP privacy. Actual UI carries selected filters from Insights to repertoire and suggested trainer lines, persists them across tabs/history, explicit clearing; built-in drills and due reviews remain personal. Five localized labels. No stored ECO verification or changed learning receipt rules.

Evidence `/tmp/patzer-phase1ai.jU9UaK/`: baseline.sha, application.sha, candidate.patch, run-gate.sh, frozen.sh, gates.tsv, resources.log, individual pre/frozen logs. SHA256 `0d3099564a65ce7d62b24aa0a76e3bf4d1834a230a2d929cd561ae5fb0f9e855`. Pre typecheck, focused 230/230 across11 files and persistence 24/24 across3 files, build and cohort browser exit0. Initial larger fixture exit1: incorrectly assigned book labels beyond the established 20-ply evidence cap; corrected synthetic generation, added short no-choice control and independently calculated measurable-choice eligibility, did not weaken admission or count assertions. Failure retained; corrected pre probe exit0. Three new persistence cases cover exact imported proof/other owner, read-only independent connection, copy/tampering/key rotation fallback, revision and owner ABA, delayed write CAS, forged objects, invalid/custom/empty games, injected rollback, retry and cascading deletion.

Frozen session24910 observed exit0. All thirteen gates exit0: typecheck, full regression 1889/1889 across192 files (197.51s), build (main 658.57kB existing chunk warning), migration/rollback with expected refusal/interruption controls, existing authenticated browser, expanded cohort browser, MCP24/24, HTTP/stdio transport7/7, 30/300 nonneutral numerical oracles, 1,000-owned-game mixed-history oracle, cross-provider fairness and import-recovery. Actual authenticated browser follows cohort link via keyboard, observes 2/4 legal selected/lifetime games, matching trainer exposure/admission, preserved scope across Back/Forward and tab changes, explicit scope clear; prior AX/390px/44px/invalid-range/stale-selection checks retained. Not full accessibility certification.

30/300 (40 plies/game) signed cold Insights 40/107ms, legacy cold395/2156ms, signed warm7–10/40–44ms, backfill238/1859ms; maximum observed process RSS134660/164404 KiB. Oracles incl owner isolation, tampering/ABA/corruption pass. No production SLA.

Mixed workload: 1,000 owned +20 other-owner games, 80,141 generated plies (includes original trajectories for later invalid controls), actual import functions with injected Chess.com 4 months/400 games and Lichess 400 games, 200 legacy own rows, 118 admitted synthetic neutral-score analyses. Independent expected population: 960 legal standard-start owned, 30 excluded among 990 no-recorded-custom-start, 937 known sides/grouped, 960 stored ECO, 943 known outcomes. Actual forked authenticated route readers compare lifetime, filtered cohorts, root and first-move counts, trainer exposure/admission, consented MCP lifetime/cohort and other owner; no read writes. Separate live readers observe invalid source and corrupt analysis then PGN ABA and fresh analysis, fresh restart; stale source proof unchanged. Every oracle passed. Hono app.request, not external provider traffic or cloud transport.

Frozen mixed observations: import 17,050ms, 800 prefixes; bounded backfill checked1010/written980/skipped30 (includes other owner), 7,128ms, derived payload/signature/digest bytes1,827,603, DB file7,086,080 bytes. Cold lifetime imported/legacy/materialized 1367/5327/144ms, warm51/51/60ms. Tree first1373/1304/1295ms, warm1511/1264/1188ms, 1,930,009 bytes; filtered tree227–298ms, trainer234–260ms; materialized cohort8ms, MCP lifetime73ms and cohort11ms. Maximum reader RSS197876KiB. Preliminary corrected cold lifetime1296/5581/124ms. No general improvement guarantee; tree still repeats full admission and produces large recursive payload, trainer retained intermediate rows and unmaterialized cold replay remain scale gaps.

Actual loopback provider fairness fixture 12 monthly archives, 700 overlapping-range Lichess records, unrelated owner MCP recent import, worker restart and 10 alternating claims, PASS. Actual import recovery: cross-process browser/MCP/automatic exclusion, participant exit retains unfinished claim before real lease expiry, takeover after expiry skips committed month, revoked queued session never fetches, unrelated automatic and MCP owner service between slices, independent Node claim transactions respect global capacity. All six checks PASS; provider I/O expiry is a durable write fence, not native process termination or remote HTTP cancellation proof. No new provider scheduling policy this revision.

Prior exact published remote compatibility jobs retrieved and checked: Phase 1ag `446d3a442da65ffd5a56afab233ed372f24e7a3e`, [run 48245471314](https://github.com/MousaXD/patzer/actions/runs/48245471314), jobs 148102755915/148102756229; Phase 1ah `e506cf9f08006940697ec5d5cd91163c94f0810e`, [run 48248062173](https://github.com/MousaXD/patzer/actions/runs/48248062173), jobs 148111381993/148111381534. All successful Linux x64 Node20.20.2 ABI115 and Node22.23.5 ABI127, SQLite3.49.2 native loading, fresh install/typecheck/build, WAL backup integrity, 4-game migration/rollback/retry, MCP24 and transport7. Not full Node20 native-engine or old-volume Docker acceptance; no inferred CI success for this revision.

Original eight audits and 63 acceptance rows byte-identical; 17 IMPLEMENTED, 13 IN PROGRESS, 33 OPEN, 0 independently VERIFIED. Disk97%/14GiB available. No 10k workload, heavy Docker, actual production database, real credentials, paid inference or new standalone native envelope acceptance. Desktop scope inspected read-only: memory.max=max, not dedicated engine scope. Existing dedicated-scope aggregate charged-memory and supervised-exit evidence stays revision/environment specific. Unknown reservations untouched; previously blocked native pending-release/durable-wait/headroom and combined expanded migration/browser operations not retried or bypassed. Remaining application-controlled arbitrary descendant termination, scheduling/cancellation, aggregate RSS distinction, wider platform and scale/independent classifier/accessibility and all unmet acceptance criteria. No main merge, deployment or certification.


## Phase 1aj — opening-tree aggregate reuse and prefix-scoped trainer admission

Application `a16a8fc468582319c89a748350b5f2ddd44fb421`, parent published `e18b612e2308f10a864986648b9ad0c558477800`. Three files, 98 insertions/35 deletions; partial PZ-027/032/034/055/057 implementation. No acceptance promotion.

Tree and trainer share independent source-only legal opening prefix admission in one read transaction with any current analysis lookup. Tree counts reuse the existing exact joined-byte, source/generation/epoch and signature-fenced personal analysis aggregate; only nonempty admitted analysis contributes analyzed count, measured personal accuracy remains nullable. Legacy or corrupt aggregate proof falls back to existing full admission. Trainer rejects unknown-side and nonmatching source prefixes before fetching any analysis JSON, retaining full move-level admission, exact flaw/alternative evidence, ordering, exposure counts and branch logic for matching lines. No new persisted analysis projection or signature domain, altered scoring, changed receipts or expanded MCP authority. Root requests still admit matching move-level evidence; tree and trainer remain history-dependent CPU/memory work. Full recursive tree payload retained unchanged.

Focused TypeScript and 80/80 tests across six files (5.95s). New route regression checks signed source and aggregate reuse with zero additional full analysis admissions or PGN replays, matching line admits exactly one selected game, another owner excluded, cross-connection malformed analysis then byte restoration/epoch ABA forces admission, PGN ABA removes analysis eligibility without removing legal exposure, fresh analysis restores exact tree. Existing wrong-side, unscored, corrupt provenance, unknown outcome and engine-alternative cases retained.

Evidence `/tmp/patzer-phase1aj.Rvbc4l/`: baseline.sha, application.sha, candidate.patch, run-gate.sh, frozen.sh, gates.tsv, resources.log and individual logs. Patch SHA256 `3bb60e8376c42b0b0101594d04164b143f7b5472d1402e362528872ecdc0a9fa`. Frozen session15216 observed exit0, all eleven gates exit0: TypeScript, expanded 1,000-game oracle, full regression 1890/1890 across192 files (191.89s), production build (existing 658.57kB chunk warning), migration/rollback with expected refusal/interruption controls, existing authenticated accessibility/browser, cohort browser, MCP24/24, HTTP/stdio transport7/7, 30/300 nonneutral numerical oracles. Full native regression includes capped real Stockfish direct-child cancellation (observed exit in 10ms); no new standalone native scheduling, envelope, provider recovery or timezone probes on this revision. Prior 1ai provider fairness/recovery evidence stays revision-specific. No failed gate this phase.

Same deterministic larger fixture: 1,000 owned plus20 other-owner, 80,141 generated plies, 118 admitted synthetic neutral-score analyses, 960 legal owned, 943 known outcomes and 937 known sides. Extended independent fixture oracle compares every returned node at every depth against exact generated prefix, FEN, counts, sorted top eight children and hidden branches. All 6,168 returned owned tree nodes checked, including both live readers after source/analysis corruption and after source ABA and fresh analysis, and fresh restart. Other-owner, filtered tree, trainer and MCP/lifetime/cohort parity, read-only checks and orderly reader exits pass. Additional fresh tree-first process with materialized evidence. Actual provider import functions with injected data; no external traffic or cloud transport. Import16,179ms; backfill checked1010/written980/skipped30,6734ms,1,827,603 derived bytes. DB7,086,080 bytes.

Frozen 1ai -> 1aj observations in same synthetic workload (not controlled statistical benchmarking): materialized tree first after lifetime warm1295->150ms, warm1188->100ms; imported tree first1373->242ms and warm1511->68ms; legacy tree first1304->850ms and warm1264->70ms. Materialized filtered tree227->13ms, trainer253->4ms. New fresh tree-first293ms (no comparable 1ai standalone measurement). Recursive tree still1,930,009 bytes, filtered338,583 bytes. Cold lifetime imported/legacy/materialized1307/5674/143ms, warm49/56/51ms. No across-the-board acceleration: legacy cold lifetime slower than 1ai5327ms; max reader RSS214552KiB versus197876KiB in 1ai with extra full-tree/fixture-oracle work; cannot attribute this solely to application memory. Tree and trainer exact outputs remain history-dependent, payload and unmaterialized cold costs remain open. 30/300 nonneutral signed cold37/107ms, legacy372/2174ms, backfill202/1872ms, max variant RSS136648/159876KiB; all numerical, cohort, owner-isolation and corruption oracles PASS. No production latency or scale guarantee.

Remote exact published Phase1ai `e18b612e2308f10a864986648b9ad0c558477800` compatibility [run 48252148559](https://github.com/MousaXD/patzer/actions/runs/48252148559) completed successfully; jobs Node20 148124907462, Node22 148124907159; exact commit checkout in both logs, SQLite3.49.2 loaded with ABI115/127, install/typecheck/build/backup integrity/migration including interruption rollback/retry and MCP24/transport7 passed. Not full native-engine Node20, Docker-volume or independent acceptance. No inferred remote CI result for 1aj.

Original eight audits and 63 acceptance rows byte-identical (17 IMPLEMENTED, 13 IN PROGRESS, 33 OPEN, 0 independently VERIFIED). Disk97%/14GiB available, available RAM3.1GiB at completion. No 10k workload, heavy Docker, production DB/real credentials or paid inference. No native unknown reservation manipulation, prohibited pending-release/durable-wait/headroom operations or previously blocked combined expanded migration/browser probe. Remaining application-controlled arbitrary descendant termination, native scheduling/cancellation guarantees, unsupported deployments, bounded tree payload/traversal, wider provider/session fairness, cloud MCP, independent classifier/accessibility and other unmet acceptance. Phase 1 and Marathon not certified. No main merge or deployment.
