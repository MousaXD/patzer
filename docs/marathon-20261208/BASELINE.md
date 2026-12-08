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
