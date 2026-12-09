# Regression matrix

| Gate | Baseline | Phase acceptance |
|---|---|---|
| git diff --check; inspect files, no unrelated changes | PASS | All batches |
| Locked npm ci, native SQLite, Node 22 | PASS | Build changes; Node 20 separately |
| npm run typecheck | PASS | Integrated phases |
| npm test | PASS 1497/1497; 153 files | Integrated phases, real-engine env set |
| npm run build | PASS; existing large chunk warning | Integrated phases |
| Stockfish handshake and real legal PV suite | PASS (enabled in full suite) | Score/engine/review phases; new Black-first/mate/unscored controls |
| MCP mock RPC | PASS 7/7 | Scope, privacy, no upstream effects when denied, bounded protocol and real disposable two-account endpoint tests |
| PvP protocol, resume, OIDC | PASS | Durable state, no revocation races, no malformed input crash; baseline results to append |
| Existing migration rehearsal/backup | PASS | Preserve IDs/rows/triggers/indexes/FKs and restore; baseline results to append |
| Read budget | PASS; 60 samples each, aggregate-only | Same workload and realistic full-move benchmark; exact result oracle |
| Independent UCI smoke | PASS 9/9 searches | Repeat pinned binary and extend positions, fault injection and independent holdout |
| No-LLM end-to-end | OPEN | Setup/auth → import → review → training → insights/plan → reconnect without inference |
| Existing Chrome PvP UI and resume UI | PASS | Both E2E scripts passed using separate scratch Playwright and Chrome |
| Full browser UI a11y/responsive | OPEN | Real browser and keyboard, mobile/desktop/zoom, measured contrast, no hidden regressions |
| Docker image build/boot; Node 20 CI-equivalent | OPEN | Release phase; no image publish or service deployment |
| Actual cloud transport | BLOCKED pending owner-authorized supported transport proof | Local mock ≠ verified ChatGPT cloud; no insecure fallback |
| Independent final certification | OPEN | Four cross-reviewers where possible; failed items remediate |

Statuses refer to executed baseline checks only, not implementation findings. Every verified backlog item must identify targeted regression, exact commit, commands, outcome and integrated phase. No production data or paid inference. Existing test scripts and docs/audit references provide detailed fixtures.

## Phase 1a partial integration

Exact tested application commit `0b67d9e7f0fc3d1d423adab925af5c7a11ab05cf`: diff check PASS; typecheck PASS; real-engine-enabled full suite PASS 1552/1552 (159 files); build PASS; isolated PvP protocol PASS. These gates certify the tested candidate only, not completion of Phase 1 or the full marathon. Individual backlog acceptance and remaining integration gates are documented in PROGRESS.md.

## Phase 1b partial integration

- 65236d4d1a6ff6f916e1493ee9346643a2ea86a8: typecheck, 1587/1587 tests (163 files, pinned real Stockfish), build, 16/16 MCP mock tests, PvP protocol, extended real-Stockfish resume including eight added failure/recovery checks, OIDC and existing migration/backup/retry rehearsal PASS. Logs /tmp/patzer-phase1b-checks.KxdRpj and /tmp/patzer-phase1b-resume.la4i7q.
- ef96d734737fc323d515a396fbd6e5abe65bfaf8: final integrated typecheck, 1590/1590 tests (163 files, pinned real Stockfish), build and diff check PASS. Logs /tmp/patzer-phase1b-final.wHP92x. The protocol and migration runs above were not repeated after the actor-only slice. Full browser/Docker/Node20/cloud, dedicated legacy bot/grant migration and performance certification remain open. No phase acceptance claimed.


## Phase 1c partial integration

- 4c5cf0d797dc27ca28769d84cf2072f13e4cf033: diff check, typecheck, pinned real Stockfish full suite 1615/1615 (165 files, 121.46s), production build, MCP mock 16/16, real local MCP+Stockfish integration, isolated PvP negotiation, extended resume, local OIDC and synthetic review migration/backup/restore/retry rehearsal PASS.
- Disposable approximation of pre-1c schema upgraded and reopened in separate processes; game/analysis/opening/goal rows preserved, legacy provenance null, new tables empty, quick_check and foreign_key_check clean. Does not certify all receipt crash/restart paths or actual production upgrades.
- Logs /tmp/patzer-phase1c-checks.YJJYM3. Earlier full-browser, Node20/Docker, cloud, performance and independent final certification gaps remain. Existing large bundle warning persists. No phase acceptance claimed.

## Phase 1d partial integration

- ab9eadc459d88fd294773c809224a97cc5580ba9: typecheck, full suite 1623/1623 (167 files, pinned real Stockfish), build, 18/18 MCP mock, actual scoped/legacy local MCP+Stockfish seven checkpoints PASS. Logs /tmp/patzer-phase1d-checks.rRFxZg.
- 502d652984288ea7fb942c67ec39b417cc43d0ec: final combined typecheck, full suite 1627/1627 (167 files, 86.51s), build and diff check PASS. Logs /tmp/patzer-phase1d-final.YBn427.
- Prior grant-scope upgrade on disposable synthetic DB: preserve existing grant as cached_game_reads on two separate process reopenings, integrity/FK checks PASS.
- Complete legal synthetic Insights diagnostic 30 games/1200 plies: 845,792,853 ms; exact same-stamp corruption omitted PASS. Not a latency target or lifetime-scale pass. Original aggregate-only benchmark oracle no longer matches intentionally stricter evidence semantics.
- Real external NNUE-file engine proof, lifetime performance, full browser/Node20/Docker/cloud, and independent certification remain open. No phase acceptance claimed.

## Phase 1e partial integration

- ab71800fc4343edbbf65b7cb183ffba0a837e564: typecheck, build, MCP mock 19/19, real local read/compute stdio and legacy integration ten checkpoints PASS. First pinned-engine full test: 1644/1646, two test and two teardown timeouts (four failed files, 173.65s). Four affected files rerun with one worker, unchanged timeouts: 106/106 PASS. This establishes isolated recovery, not by itself a clean integrated run.
- 10e8fd2824eea24826499e76620d0c3d9bd41802: synthetic legacy migration fixture corrected for the additive owner-revision trigger; full fresh/legacy upgrade, backup/restore, idempotence, malformed input and interrupted rollback/retry rehearsal PASS. No application code change. Initial fixture failure retained in logs.
- Complete legal synthetic Insights workloads: 30 games/1200 plies 727 ms cold, 7/6 ms warm; 300 games/12000 plies 5666 ms cold, 97/30 ms warm; exact same-stamp corruption excluded. Bounded process-local memo, not durable or lifetime-scale certification. No browser, Docker/Node20, external-game detection, cloud or independent certification proof added.
- Logs /tmp/patzer-phase1e-final.nAJH8M and /tmp/patzer-phase1e-target.Prx3Vd.
- Final pinned-engine serial suite at 10e8fd2824eea24826499e76620d0c3d9bd41802: 1646/1646 tests, 168/168 files PASS (220.78s); no timeout changes. Application code identical to ab71800. Phase 1 acceptance still incomplete.

## Phase 1f partial integration

- Application 5a652df748044f370c531f24191282e156dcc6d9: pinned Stockfish full suite 1666/1666 (170 files, 192.56s), PASS. Prior targeted failures (old generation exact-increment assertion, cascading state, old stamp-only list fixture) corrected without relaxing admission; long benchmark fixture corrected for terminal-position validity.
- 6247f49b5f3db8063079d620c7ddc6724003856c (migration rehearsal-only follow-up): typecheck, production build, MCP mock 19/19, persistent stdio + actual local Hono/Stockfish 11 checkpoints incl import with simulated public provider, synthetic fresh/legacy schema, exact epoch advance, failed-backfill rollback, verified online backup restoration and idempotent reopen PASS.
- Actual pinned Stockfish 17 explicit NNUE observation/identity and engine process-cap tests included; no hosted inference or live provider request. Existing bundle warning retained.
- Fresh-process synthetic full-ply Insights diagnostic: 30/1,200 signed cold 50ms vs unsigned 1,161ms; 300/12,000 102 vs 5,452ms; 300/29,623 131 vs 16,280ms. Both tamper and exact-payload corruption controls PASS; separate initial validation cost and warm results in BASELINE.md. Not a 10k lifetime, independent engine quality or resource-budget certification.
- Logs /tmp/patzer-phase1f.rJDopd; Node22 verified, Node20/Docker/cloud and comprehensive a11y/independent review remain open.
- Additional local isolated gates at same application revision: PvP protocol 20 checks, resume/fault recovery 32, OIDC 23, Chrome PvP UI 35, Chrome resume UI 17 — all PASS/exit 0. Existing Playwright scratch installation, Chrome 158.0.8127.88, fresh production assets. Includes mobile/desktop gameplay and finished review entry, not comprehensive review UX or accessibility certification.

## Phase 1g/1h partial integration

- 0eeabe7f799f0e30e41d616a657cff88c1387ecf: initial integrated suite 1693/1694, 171/172 files, 265.73s; Unicode pagination test timeout (original 5s, overlapped diagnostic). Subsequent targeted platform rerun passes; not a certified clean integrated result.
- 253e292620d153f238a3cf8dc357922d6f71138a: typecheck PASS after correcting test-only JSON typing. Serial pinned-engine full suite 1699/1700, 171/172 files, 197.14s. Settings.persistence immediate post-save navigation showed stale discard prompt, not an engine or pagination failure. Retained failing log; do not count this run as a pass.
- At that frozen candidate production build PASS (existing >600 kB bundle warning), MCP mock 19/19 PASS, actual persistent local stdio/Hono/Stockfish 11 checkpoints PASS (exclusive read/compute/import, origin authority, owner/scope, rated-game denial, revocation, simulated public provider, no fallback), synthetic fresh/legacy migration, verified SQLite backup/restore, idempotent upgrade and interrupted rollback/retry PASS. Pinned Stockfish SHA256 4c22bce76bb3b08b20d761e5c268b802df2d52bdbbd98494d558e880bd6beceb. Isolated PvP 20, resume/fault 32, local OIDC 23, Chrome PvP UI 35 checks PASS. No actual private provider credentials or production data.
- Earlier targeted suites and worker attribution in PROGRESS; actual 1,000-game before/after diagnostic and measurement limits in BASELINE. No timeout increase, dependency/lock/CI edits, remote write, deployment, or certification based solely on worker reports. Node22 only; Node20, Docker old-volume/runtime, authorized cloud, full a11y and independent acceptance remain open. Logs /tmp/patzer-phase1g.nLXABm and /tmp/patzer-phase1h.TOxHOO.
- At 253e292, Chrome resume UI 17/17 PASS; both refreshed 30/300 full-ply benchmarks PASS including corruption controls. See BASELINE for timing, RSS and byte values. All operational jobs ran sequentially.
- Follow-up 87bf47c7655d39c16cbbd341dcc47aea5138a812: stable Settings navigation predicate and deterministic regression; focused Settings persistence 10/10 PASS (3.48s). No server or other application changes relative to preceding candidate. Prior browser assets/gates refer to 253e292.
- Final application 87bf47c7655d39c16cbbd341dcc47aea5138a812: exact-head typecheck, full pinned-engine serial suite 1701/1701 across 172/172 files (188.15s), production build all PASS. No timeout changes. New Settings persistence 10/10, engine budget/lifecycle 22/22 and real loopback queue 1/1 included. Existing bundle-size warning retained. Operational/browser/benchmark gates above passed at 253e292; no claim they were repeated after the Settings-only follow-up. All jobs completed; no deployment or phase acceptance.

## Phase 1i integrated history and evidence

- Application c38a0a67bcce81d015e811fa35a5a607419ff154: exact-head typecheck, full pinned-engine serial suite 1717/1717 across 172/172 files (210.02s), production build PASS; original timeouts unchanged. Existing >600 kB bundle warning retained. Targeted runs 61/61, 69/69, 16/16, 35/35 overlap; not added to full count. Direct-UCI local holdout at depths 8 and 12, 20/20 root/child comparisons, two history-vs-FEN differences; locally authored scenarios, not independent classifier-quality certification. Pinned SF SHA256 4c22bce76bb3b08b20d761e5c268b802df2d52bdbbd98494d558e880bd6beceb.
- Mock MCP 19/19; real local stdio/Hono/Stockfish 11/11 checkpoints including exclusive read/compute/import, authority/revocation, scope/owner, rated local-game denial and simulated public provider. No scope enlargement. Browser analysis session and source-epoch races, one-owner HTTP admission and transaction reauthorization tested. No actual private provider credentials, production data or external live-game detection claims.
- Fresh/legacy migration rehearsal, online backup verified and restored, idempotent reopening and interrupted-backfill rollback/retry PASS. Isolated PvP 20, resume/fault 32, OIDC 23 and Chrome PvP UI 35 checks PASS. Extended Chrome resume UI 22/22 PASS (test-only 02fe3d05bb1da9adad63312422f0785b174e2294 on c38a0a6 application build); exact Black-first study, actual first move actor, saved/resumed FEN and finished receipt/Review entry. No claim of comprehensive accessibility or device coverage.
- Raw logs /tmp/patzer-phase1i.x7fXNc. Node22 only; no Node20/native ABI, Docker old-volume/runtime or authorized cloud certificate. No remote writes or deployment.
- Serial PZ-055 diagnostics 30/1200, 300/12000, 1000/39889: all 24 child cases independent neutral replay/count oracle and second-owner isolation PASS; forged summary, exact-byte ABA, raw-payload corruption controls PASS at each size. Separate signed/unsigned library-first fresh process and Insights-first fresh process; exact timing, bytes, RSS and turn-delay values in BASELINE. Final 30 repeat after test-only browser commit, 300/1000 same application build. No 10k due resource pressure, no sustained p95 or independent diverse real-game oracle certification. Initial 30 smoke and final variable timing both retained.
- Final typecheck after 02fe3d0 PASS. All scheduled gates exited zero; no timeouts relaxed, no failing gate discarded. 30 repeat was confirmation, not a failure retry. Status remains 17 IMPLEMENTED / 11 IN PROGRESS / 35 OPEN / 0 VERIFIED, no phase certification.

## Phase 1j shared resources, durable background claims and nonneutral evidence

- Exact application 3f087f9fd67caf4953e55b44ffde26b19db42d79: typecheck PASS, serial full pinned-engine regression 1726/1726 across 174/174 files (222.75s), build PASS with existing >600 kB warning. Original timeouts unchanged. Initial candidate 6691fe9 integrated typecheck TS2783 duplicate ID, interrupted sequence retained, fixed in 3f087f9 before full successful rerun. Two reproduced epoch/custom-start failures; corrected targeted 40/40; engine/import/source 110/110; two ad-hoc fixture misses from newly required observations corrected with missing-telemetry negative controls (rerun 7/7); Black missed-mate selected route PASS. Counts overlap.
- Pre-freeze direct native UCI comparison: pinned SF SHA256 4c22bce76bb3b08b20d761e5c268b802df2d52bdbbd98494d558e880bd6beceb, eight locally authored positions/trajectories, depths 8/12 and requested 30000 nodes, MultiPV 3, threads 1, hash 16 MiB, 48/48 root/child comparisons, three history/FEN top differences. Actual iteration node counts, not exact total CPU. Native relevant code unchanged at final application. No independent curated classifier corpus or full dynamic runtime identity claim.
- Optional same-host cooperating Linux shared resource ledger: separate real-process weighted cap/play reserve/config mismatch PASS; controlled orphan identity retained until absence PASS. Unknown pre-attach crash conservatively charged, no universal fairness or cross-host broker. Durable Chess.com sweep regression uses two separate SQLite connections, one owner active claim, different-owner progress, bounded failure cooldown, source reset, renewal, expiry/takeover, stale completion rejection. Not universal cross-entrypoint job routing.
- MCP mock 19/19 and real local stdio/Hono/pinned SF 11/11, including exclusive import scope with simulated provider, bounded actual-body consent and transactional authorization/revocation. No live provider, private credentials or external competitive-play detection claim.
- Fresh/legacy schema, verified online backup/restore, idempotent reopening, positive legacy generation initializes epoch only when absent, corrupt later epoch and historical evidence not rewritten, malformed backfill refused without partial changes, injected interruption rollback/retry PASS. Isolated PvP 20/20, resume/fault 32/32, local OIDC 23/23, installed Chrome PvP 35/35 and extended resume/Black-first study UI 22/22 PASS on exact application build. No comprehensive a11y/device coverage.
- Logs /tmp/patzer-phase1j.z6vqHm. No Node20/native ABI, isolated Docker old-volume/recovery or authorized cloud gate; no dependency/CI changes, external provider credentials, production data or deployment.
- Nonneutral independent synthetic oracle at 30/1200, 300/12000, 1000/39889: all 27 child cases (nine at each size) numerical/replay oracle and second-owner isolation PASS; rotated signing key, forged content/signature, exact-byte epoch ABA and malformed payload controls PASS. See BASELINE.md for cold/warm, scheduled-turn delay, RSS, bytes and separately timed materialization. 10k deferred under resource pressure; no diverse real-engine-score corpus, sustained p95 or independent classification acceptance. All fourteen final serial gates exited 0, no remaining validation jobs. Original acceptance rows preserved, no finding independently VERIFIED, phase certification withheld.


## Phase 1k — exact final application validation

`1d895ab3a4808dbbbf37b7f715d9d8ab20038e5a`, Node22, pinned local Stockfish SHA256 4c22bce76bb3b08b20d761e5c268b802df2d52bdbbd98494d558e880bd6beceb, env -i with synthetic sessions, unique scratch DBs, disabled update/Chess.com sync; all heavyweight gates serial, original timeout policy. 17/17 final serial gates exited zero; all listed gates completed successfully. Initial resume-ui could not bind 127.0.0.1:8895 (EADDRINUSE; existing tunnel-client listener); original log retained as resume-ui-port-conflict.log and unchanged runner retried with PATZER_RESUME_UI_PORT=18895, after all benchmarks, no service stopped. Retry exit recorded separately in resume-ui-retry.tsv.

| Gate | Outcome | Details |
|---|---|---|
| typecheck | PASS | See typecheck.log |
| full | PASS | Test Files  175 passed (175); Tests  1735 passed (1735); Duration  251.09s (transform 9.23s, setup 0ms, collect 34.33s, tests 148.17s, environment 17.26s, prepare 16.12s) |
| build | PASS | See build.log |
| shared-budget | PASS | See shared-budget.log |
| shared-http | PASS | 14 checkpoints: cross-process browser/MCP same-owner exclusion; same-owner native reservation excluded while real HTTP runs; different owners; actual native global weighted use with play headroom; FIFO non-overtaking across actual browser/MCP routes; browser session and MCP grant revocation while computing; actual PID disappearance; MCP revocation while queued; actual HTTP disconnect cancels queued ticket before expiry; bounded five-second HTTP waiting; real successful browser and MCP scores after cleanup; abort-aware shared ticket cancellation (direct API); SQLite contention and deferred release recovery; pending cleanup survives transaction rollback; actual separate databases with identical numeric owner IDs; actual abandoned HTTP ticket recovery after process restart |
| holdout | PASS | 60 exact root/child comparisons, 10 scenarios, 3 history/FEN rank-one differences |
| mcp-mock | PASS | # tests 19; # pass 19; # fail 0 |
| mcp-real | PASS | 11 PASS checkpoints |
| migration | PASS | See migration.log |
| pvp | PASS | 20 ok lines, 0 FAIL lines |
| resume | PASS | 32 ok lines, 0 FAIL lines |
| oidc | PASS | 23 ok lines, 0 FAIL lines |
| pvp-ui | PASS | 35 ok lines, 0 FAIL lines |
| resume-ui | PASS | 22 ok lines, 0 FAIL lines |
| bench30 | PASS | See bench30.log |
| bench300 | PASS | See bench300.log |
| bench1000 | PASS | See bench1000.log |

Initial 40229e7 full run 1715/1730 (15 failures across 2 Training files), typecheck/build/native passed; not represented as successful full gate. Exact-byte Buffer equality fix and same-decoding mutation regression. Earlier live-child premature release, legacy link ABA and source-kind ABA reproduced before fixes; first HTTP harness setup failure retained. Targeted 41/41 and 21/21, recovery 109/109 in seven files plus failed syntax-only prefix fixture, corrected prefix 2/2. Counts overlap. See PROGRESS and /tmp/patzer-phase1k.sIB10Y. Native stale identity fixtures explicitly synthetic. Actual HTTP loopback uses independent Node processes and real pinned Stockfish, synthetic cookies/grants, no external provider. HTTP FIFO applies to opted-in routes, not universal scheduling. No real native orphan-crash certificate.

Original 63 backlog acceptance rows and all eight independent audit files are byte-for-byte unchanged. Status remains 17 IMPLEMENTED / 13 IN PROGRESS / 33 OPEN / 0 independently VERIFIED. Phase 1 is not certified. No universal owner-aware broker across all entrypoints, cross-host broker, RSS enforcement, independently curated classifier labels, all-consumer actor/source proof, diverse real-score aggregate acceptance, 10k workload, Node20/native ABI, isolated Docker old-volume restore, authorized cloud or comprehensive accessibility/release certification. Host ~13 GiB RAM, substantial swap, disk 96–97% used; 10k deliberately deferred. Unknown pre-attachment reservations remain charged; stopped-system operator recovery only. Existing deleted identities before upgrade cannot be reconstructed. No external competitive activity detection claim.

## Phase 1l integrated validation (local, not certification)

Application `8b1b22288d3b919b9068c4265b74d04de73096a9`; 16/16 serial gates, supplemental test-only `a964b2a90bfaad01a2f2c399153fa4ed1e60720e` on same application. Logs `/tmp/patzer-phase1l.k0CE4O`.

| Gate | Outcome | Evidence |
|---|---|---|
| typecheck | PASS | TypeScript; server, web and test types |
| full | PASS | 176 files / 1752 tests, 171.95 s |
| build | PASS | Production bundle; existing >600 kB warning retained |
| shared-budget | PASS | Real weighted cap, play reserve, immutable attachment, observed child exit, live release refusal; synthetic orphan/PID reuse/unknown; empty v1/v2 migrate, occupied remain |
| shared-http | PASS | 21 checkpoints: cross-process browser/MCP same-owner exclusion; actual Training and coach adapter abstain under cross-process same-owner contention; different-owner real coach pair completes both searches and releases its ticket; different-owner actual Training evaluation completes without recording an attempt; same-owner native reservation excluded while real HTTP runs; different owners; actual native global weighted use with play headroom; FIFO non-overtaking across actual browser/MCP routes; browser session and MCP grant revocation while computing; actual PID disappearance; MCP revocation while queued; actual HTTP disconnect cancels queued ticket before expiry; bounded five-second HTTP waiting; real successful browser and MCP scores after cleanup; abort-aware shared ticket cancellation (direct API); SQLite contention and deferred release recovery; pending cleanup survives transaction rollback; atomic paired admission and both owner keys retained on native lease until release; queued pair cancellation removes both reservations; real durable PvP worker excludes both browser/MCP owners, shares search, and completes once; actual separate databases with identical numeric owner IDs; actual abandoned HTTP ticket recovery after process restart; actual durable bot claim abandoned by exiting process, real lease expiry and restart completion |
| holdout | PASS | 60 exact raw UCI root/child comparisons, 10 cases, 3 history/FEN rank-one differences |
| mcp-mock | PASS | 19/19 |
| mcp-real | PASS | 11 actual local MCP/HTTP/engine checkpoints |
| migration | PASS | Fresh/legacy, verified backup/restore, epoch and rollback/retry |
| pvp-shared | PASS | 20 ok checkpoints |
| resume-shared | PASS | 32 ok checkpoints |
| oidc | PASS | 23 ok checkpoints |
| pvp-ui-shared | PASS | 35 ok checkpoints |
| resume-ui-shared | PASS | 22 ok checkpoints |
| bench30 | PASS | 9/9 independent synthetic oracle / owner checks + corruption |
| bench300 | PASS | 9/9 independent synthetic oracle / owner checks + corruption |

Prior unfinished focused run 93/93. Initial durable target 55/56: new fixture incorrectly expected differing performance estimates with unknown opponent RD (confidence zero); corrected oracle to actual per-perspective existing scoring policy, no production threshold change. Integrated 101/101, final targeted 114/114 across eight files. Retained durable-target.log and earlier incomplete typecheck-first.log (no diagnostic); subsequent full typecheck passed. Pre-freeze real HTTP 21/21 and v3 native budget passed, both repeated on final application.

Supplemental diagnostic a964b2a90bfaad01a2f2c399153fa4ed1e60720e (script-only; tested application unchanged): three published historical scores, 155 actually played plies, six owner-perspective stored rows, actual pinned local Stockfish depth 8 with history, exact trajectory/provenance and API aggregation/owner isolation. Seven published move anchors recorded with actual classifier labels, not independent adjudication. Reti score stops at contemporary reported resignation; no invented final moves. Source URLs in script and raw log. Not a representative independent curated label-quality corpus.

Original eight independent audit files and all 63 original backlog rows byte-for-byte unchanged. Ledger remains 17 IMPLEMENTED / 13 IN PROGRESS / 33 OPEN / 0 independently VERIFIED. Phase 1 is not certified. Shared admission requires all participating processes to opt in, same local private SQLite ledger, same boot/PID namespace and compatible resource caps. Durable auto-import claims and new finished-game receipts remain separate queues; no universal fairness, cross-host broker, RSS enforcement, exact-once computation, or arbitrary process-crash recovery proof. Lease takeover fences completion but cannot establish a crashed child is absent; unknown pre-attachment stays charged. Default opt-out remains process-local. Historical games are not bulk-enqueued; invalidated/deleted pair sources cannot be silently reconstituted. No independent classifier label-quality certificate, all-consumer source/account-switch acceptance, 10k or sustained-load SLA, Node20/native ABI, isolated Docker old-volume restore, authorized cloud, or comprehensive accessibility/release certification. Disk 97%, swap in use; 1000 not rerun this phase (Phase 1k prior evidence retained), 10k deferred. Node22 and installed Docker daemon observed; no local Node20 or relevant built image found, no heavy image build/download attempted. No provider/paid inference/private game data, remote write, push, deployment or ordinary-checkout changes.

## Phase 1m integrated local gates

Application `6b3793936f36be7a2a5ddbcf81b871d75c36d44b`, 19/19 serial gates passed. Raw local evidence: /tmp/patzer-phase1m.NSvqtR; application.sha, gates.tsv, reproduction.txt, all logs, browser screenshots, historical assessments and prior failure artifacts. Pinned engine SHA256 4c22bce76bb3b08b20d761e5c268b802df2d52bdbbd98494d558e880bd6beceb.

| Gate | Outcome | Evidence |
|---|---|---|
| typecheck | PASS | All server, web and test types |
| full | PASS | 178 files, 1759/1759, 212.82 s |
| build | PASS | Production build; existing large-bundle warning |
| shared-budget | PASS | Weighted process/thread/hash and live-play reserve; attached child disappearance observed; synthetic orphan/PID reuse/unknown retained; v1/v2 migration controls |
| shared-http | PASS | 21 actual cross-process checkpoints: cross-process browser/MCP same-owner exclusion; actual Training and coach adapter abstain under cross-process same-owner contention; different-owner real coach pair completes both searches and releases its ticket; different-owner actual Training evaluation completes without recording an attempt; same-owner native reservation excluded while real HTTP runs; different owners; actual native global weighted use with play headroom; FIFO non-overtaking across actual browser/MCP routes; browser session and MCP grant revocation while computing; actual PID disappearance; MCP revocation while queued; actual HTTP disconnect cancels queued ticket before expiry; bounded five-second HTTP waiting; real successful browser and MCP scores after cleanup; abort-aware shared ticket cancellation (direct API); SQLite contention and deferred release recovery; pending cleanup survives transaction rollback; atomic paired admission and both owner keys retained on native lease until release; queued pair cancellation removes both reservations; real durable PvP worker excludes both browser/MCP owners, shares search, and completes once; actual separate databases with identical numeric owner IDs; actual abandoned HTTP ticket recovery after process restart; actual durable bot claim abandoned by exiting process, real lease expiry and restart completion |
| import-recovery | PASS | 4 actual Node/HTTP checkpoints with fixture upstream: actual cross-process browser/MCP and automatic import exclusion while a history batch is active; actual participant exit retains unfinished provider claim before its original expiry; actual restart takeover after real lease expiry; committed batch deduped; revoked queued session never fetched; no repeat completion; actual independent Node claim transactions exclude overlapping durable queues and respect global capacity |
| holdout | PASS | 60 raw UCI root/child comparisons, 10 cases |
| mcp-mock | PASS | 19/19 |
| mcp-real | PASS | 11 real local MCP/HTTP/engine checkpoints |
| migration | PASS | Fresh and legacy additive schema, verified SQLite backup/restore, epoch and transaction rollback/retry |
| pvp-shared | PASS | 20 checkpoints |
| resume-shared | PASS | 32 checkpoints |
| oidc | PASS | 23 checkpoints |
| pvp-ui-shared | PASS | 35 checkpoints |
| resume-ui-shared | PASS | 22 checkpoints |
| bench30 | PASS | 9/9 synthetic nonneutral aggregate oracle / owner cases plus corruption controls |
| bench300 | PASS | 9/9 synthetic nonneutral aggregate oracle / owner cases plus corruption controls |
| history8 | PASS | 155 played plies, 6 perspective rows, actual engine + exact actor aggregate checks; external annotation assessment below |
| history12 | PASS | 155 played plies, 6 perspective rows, actual engine + exact actor aggregate checks; external annotation assessment below |

Retained failures: typecheck-current.log TS2322 inferred string kind fixed by explicit transaction return type; typecheck-second.log and frozen typecheck passed. target-final.log 74 passed / one existing 5-second platform lookup timeout (7226 ms), host memory/swap pressure plausible but cause not independently isolated; platform-retry.log 48/48, same unchanged timeout, frozen full 1759/1759. target-initial.log 68/68, target-expanded.log 73/73, both new browser authorization tests passed in 74/75 run. import-recovery-first.log 4/4 pre-freeze, repeated frozen. No failing tests removed, no timeout increases. One transient native connector disconnection during resume UI recovered without restarting the gate; all serial sessions completed.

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

Original eight independent audit files and all 63 original backlog rows byte-for-byte unchanged. 17 IMPLEMENTED / 13 IN PROGRESS / 33 OPEN / 0 independently VERIFIED. Phase 1 certification withheld. Unresolved: previous safety-blocked native pending-release / durable waiting / headroom operation did not land; no attempt to bypass it. v3 native ledger and five-second interactive/durable ticket wait unchanged; unknown pre-attachment stays charged. Native PID disappearance observed in original rerun, orphan/PID reuse/unknown fixtures synthetic, no evidence of recovery from unobserved native pre-attachment crash. No RSS enforcement or distributed cross-host broker. Durable claim expiry fences writes, not proof of remote I/O or native child exit. Application DB-local two-claim fairness assumes participating processes and monotonic game IDs, finite older ready work, bounded sweeps and healthy workers; no guarantee against continuous interactive traffic, expired/uncertain native resources or hostile/non-cooperating processes. Explicit ready history precedence can starve recurring fetch under endless arrivals; no unified provider/compute scheduling or exact-once upstream calls; no automatically replayed interactive requests. All-consumer source/account-switch acceptance, independently representative classifier quality, lifetime filters, accessibility and scale SLA not met. Node 22.23.2 only; no installed Node20 or relevant local Docker image identified. 97% disk, 16 GiB free, swap pressure; no heavy downloads/build of alternative ABI or isolated old-volume Docker restore, no 1k rerun this phase (prior evidence retained) or 10k workload. No authorized cloud/deployment or independent external verification; no push, deploy, paid inference, actual upstream import traffic, production data or ordinary checkout modifications.

## Phase 1n recovered integrated gate

Frozen application `7f5c90ba3574cb9f3cb956cee65e89b932131f32`; 20/20 serial gates exited zero. Raw evidence /tmp/patzer-phase1n-recovery.GhMbON. Commands and isolated environment in reproduction.txt; gates.tsv and application.sha pin the actual candidate. Typecheck, regression and production build run from repository root; environment cleared except PATH/HOME, synthetic session secret, scratch DB, loopback, pinned local engine, one thread/hash16, no real provider requests or paid inference. Private per-gate ledgers for shared browser/PvP/resume. Resume UI used port 18895 (avoid unrelated 8895 listener).

| Gate | Command (from repository root) | Actual result |
|---|---|---|
| typecheck | npm run typecheck | PASS |
| full | npm test -- --maxWorkers=1 | PASS 1771/1771, 179 files, 211.96s |
| build | npm run build | PASS, existing large bundle warning |
| history8 | node --import tsx scripts/marathon-real-history-aggregates.mjs 8 | PASS 205 plies, 8 owner rows, 10/15 mapped directions |
| history12 | node --import tsx scripts/marathon-real-history-aggregates.mjs 12 | PASS 205 plies, 8 owner rows, 12/15 mapped directions |
| accessibility | node --import tsx scripts/marathon-accessibility-probe.mjs | PASS actual Chromium contracts, populated tree fixture |
| shared-budget | node --import tsx scripts/marathon-shared-engine-budget.mjs | PASS actual weighted native admission, play reserve, config mismatch, live release refusal, immutable attach, PID disappearance; synthetic orphan/reuse/unknown, private storage checks, empty/nonempty v1/v2 migration policy |
| shared-http | node --import tsx scripts/marathon-shared-http-admission.mjs | PASS 21 actual loopback/independent process checkpoints, including same owner browser/MCP, Training/coach, weighted use, FIFO, revocation/disconnect/abort, 5s wait, SQLite contention/rollback, atomic pair, real durable PvP, different DB owner IDs, abandoned ticket and bot claim recovery |
| import-recovery | node --import tsx scripts/marathon-import-recovery.mjs | PASS 5 actual independent process checkpoints; provider fixture only. Active history excludes same provider/owner, real participant exit retains claim, real expiry/restart skips committed month, revoked session never fetched, second automatic owner served between history slices, overlapping durable claims excluded |
| holdout | node --import tsx scripts/marathon-history-holdout.mjs | PASS 60 exact raw-UCI root/child comparisons, 10 cases, 3 rank-one history/FEN differences |
| mcp-mock | node --test --test-concurrency=1 integrations/mcp/test.mjs | PASS 19/19 |
| mcp-real | node integrations/mcp/integration-real.mjs | PASS 11 checks, real read/compute/import grants (provider fixture), revocation, no credential fallback, real pinned local analysis, cached review |
| migration | node scripts/test-review-migration.mjs | PASS fresh/legacy, verified backup restore, v9→v10 idempotence, legacy epoch, malformed evidence refusal, mid-transaction rollback/retry |
| pvp-shared | npm run test:e2e | PASS 20 checks |
| resume-shared | npm run test:resume | PASS 32 checks |
| oidc | npm run test:oidc | PASS 23 checks |
| pvp-ui-shared | npm run test:ui -- <scratch screens dir> | PASS 35 checks |
| resume-ui-shared | npm run test:resume-ui -- <scratch screens dir> | PASS 22 checks |
| bench30 | node --import tsx scripts/marathon-insights-evidence-budget.mjs 30 40 --nonneutral | PASS 9/9 oracle / owner cases and corruption |
| bench300 | node --import tsx scripts/marathon-insights-evidence-budget.mjs 300 40 --nonneutral | PASS 9/9 oracle / owner cases and corruption |

Retained initial failures in /tmp/patzer-phase1n.elbt2F: target-initial.log 101/103, stale row.id variable in automatic claim corrected before first commit; target-expanded.log 82/83, 5s history alternation timeout, fair-isolated.log 1/1 (7 not selected), target-retry.log 135/135. Frozen incomplete candidate full.log 1765/1767, helper contract completed=2 expected 1; MCP read projection test timeout 7613 ms at unchanged 5s deadline. Typecheck passed. Gate runner stopped before build and other gates. Recovery /tmp/patzer-phase1n-recovery.GhMbON: repair-focused.log 30/30 incl MCP projection 338 ms with unchanged code/deadline; expanded.log 106/107 history alternation timeout 5189 ms; history-retry.log 10/10 (case 1858 ms). durable-target.log 23/23 tests passed but suite failed 10s afterAll hook; durable-retry.log 3/3 pass at unchanged deadline. typecheck-pre.log passed. Exact causes of timing excursions not independently isolated; host pressure observed. No tests removed or deadlines increased. Full frozen 1771/1771 plus all other gates passed.

Scoring v11 actual historical reconciliation and full annotation table in BASELINE; 10/15 and 12/15 directional agreement (not independent expert labels); exact raw score/mate and discrepancy records retained. Accessibility limited to observed keyboard/ARIA contracts. RSS sampling 313784/250980 KiB from real attached fixtures, not enforced bounds; unknown reservation remains charged. Durable lease expiry fences writes, not proof of stopped remote I/O/engine. Original native pending-release/durable-wait/headroom operation was safety-blocked previously; not retried or bypassed. Native ledger v3 and five-second wait unchanged. No Node20/native ABI, isolated Docker old-volume restore, real provider, cloud or 10k gate. Original 63 rows and eight independent audits unchanged; 0 independently VERIFIED, Phase 1 certification withheld.

## Phase 1o integration checkpoint

Exact application `1751a832be1ec502d56074eda78997427666b5eb`; evidence `/tmp/patzer-phase1o.P7SmPY/`, prior evidence `/tmp/patzer-phase1n-recovery.GhMbON/`. Initial focused 55/55 and expanded focused 85/85 precede final range validation regression; these are not the final full-suite count. Final candidate patch verified byte-for-byte before commit; final TypeScript exit 0. `checkpoint-reproduction.txt` records isolated environment and serial commands; `checkpoint-gates.tsv` records actual exits. Original eight audits and 63 criteria unchanged; no independent VERIFIED promotions. Results below distinguish observed gates from pending or retained prior-phase evidence.

Checkpoint publication requested before completion of validation. Runtime application `1751a832be1ec502d56074eda78997427666b5eb`; test-only correction `83959deb6b636e984341669f8d04c68c66e17ebc`. Initial full suite 1769/1781 (12 failures after persistent cooldown leaked between independent test scenarios); fixture now asserts same- and other-owner cooldown and expires only scratch cooldown between scenarios. Typecheck retry passed; platform retry 48/48 passed. Full retry started but not complete at documentation capture. Eight other initial gates passed: typecheck, build, accessibility, migration, shared-budget, import-recovery, history8, history12. Historical diagnostic five games/245 plies, 13/21 and 16/21 proposed directional agreement, not independent label validation. Native diagnostic attached RSS 313752 and 254244 KiB; summed RSS 567996 KiB, not enforced; observed child disappearance and synthetic cases distinguished. Remaining Phase 1n operational gates not rerun at this checkpoint. Original failure logs retained. Publication is not acceptance.


## Phase 1p frozen application regression

Exact application `8a9a72a907159e2c915000afb8d066f1a2b60be2`, evidence `/tmp/patzer-phase1p.DAqWNb/`. Final patch `candidate-browser-repair.patch` SHA256 `294f348eac40edbb44d0cdcf043349d40ab6127c75a243e27f70de49bb719584`, verified against working diff before commit. `validate-frozen.sh` records exact isolated environment and serial commands. Recovered predecessor `full-retry.log` 1781/1781 (179 files / 191.71s) from `/tmp/patzer-phase1o.P7SmPY/`; predecessor failed logs retained.

| Gate | Actual result |
|---|---|
| Initial targeted | 63 passed / 3 failed; mounted duplicate Transport controls from parameterized cases; added explicit cleanup |
| Expanded targeted | 95/95, 10 files |
| Initial typecheck | exit 2, two test response types unknown (TS2571); annotations corrected |
| Final targeted before browser repair | 98/98, 10 files |
| Initial actual browser | exit 1, second promotion attempt after cancellation did not open dialog within 30s |
| Corrected typecheck | PASS |
| Corrected board-focused regression | 14/14, 2 files |
| Corrected production build | PASS, existing build warning retained |
| Corrected authenticated Chromium | PASS, both colors and exact knight selection after cancel, tab history/AX and populated repertoire |
| Full frozen regression | PASS 1794/1794, 179 files, 159.30s |
| Migration | PASS, online backup, malformed analysis and interrupted backfill rollback controls |
| Shared native budget | PASS, actual attached fixture engine RSS 313776/251076 KiB (sum 564852 KiB), no RSS enforcement; real PID disappearance distinct from synthetic orphan/unknown cases |

All intermediate failed logs retained. No weakened deadlines or removed assertions. Actual provider import recovery uses fixture upstream, not live providers. No independent certification or original acceptance-row changes.

| Additional serial gate | Actual result |
|---|---|
| Import recovery | PASS six actual cross-process/loopback fixture checks, including exit/real lease expiry/takeover, committed month not refetched, revoked queued session never fetched, manual/MCP and automatic interleaving, global durable capacity |
| Historical depth 8 | PASS five games, 245 plies, ten owner rows, 13/21 mapped directional agreement |
| Historical depth 12 | PASS same coverage, 16/21 mapped directional agreement |
| 30 × 40 nonneutral aggregate | PASS nine oracle/owner cases and corruption control |
| 300 × 40 nonneutral aggregate | PASS nine oracle/owner cases and corruption control |
| Rating UTC normalization (Asia/Dubai) | PASS selected regression (1 passed / 6 intentionally unselected) |
| Rating UTC normalization (America/Los_Angeles) | PASS selected regression (1 passed / 6 intentionally unselected) |

All ten frozen serial gate exits zero; final candidate typecheck, build and actual Chromium also zero. Evidence retained for earlier failures. No real-provider SLA, independent representative classifier label set, enforced native RSS/unknown-reservation recovery, universal owner fairness, complete lifetime filters, physical touch/assistive technology, 10k or runtime ABI/Docker restore, cloud/deployment or independent certification. Operational gates not rerun in this checkpoint retain their earlier dated evidence only.


## Phase 1q private-note frozen regression

Exact application `6918ba42112ba6f35acb7ee90962b09e29c50381`; evidence `/tmp/patzer-phase1q.E3N5rF/`. `candidate-final.patch` SHA256 `8f65810985e44cc9bb302ae5422114362aece791fa53d3cc18d03ccfec69bbbd`; exact diff compared before application commit. `validate-preflight.sh`, `validate-frozen.sh`, `gates.tsv`, individual logs and resource snapshots retained. Initial focused five files 187/187; preflight typecheck/build/migration/browser exits zero. Final focused five files 189/189, includes actual Hono/SQLite same-revision race with two sessions, owner isolation, same-text lost-ack retry, direct note ABA and deleted-ID reuse, unmodified source/analysis bytes and admitted detail; React refetch conflict, explicit local/saved choice, ordered acknowledgement, missing revision, queued account switch; pure snapshot/conflict and locale tests. Browser real sessions use disposable authenticated API, not a mocked note mutation.

| Exact final frozen gate | Actual result |
|---|---|
| TypeScript | PASS |
| Full regression | PASS 1801/1801, 179 files, 158.82s |
| Production build | PASS, existing chunk-size warning retained |
| Migration | PASS including legacy note preservation, independent revision and restart, existing backup and failed-backfill rollback controls |
| Authenticated Chromium | PASS previous keyboard/ARIA and both-color promotion contracts plus actual two-session private note conflict, preserved draft, blocked navigation, explicit choices, source unchanged, restored editor focus |

All five final frozen gates exit zero. Earlier focused/preflight gates also exit zero. Original eight audit files and 63 rows byte-identical. No independent acceptance; prior operational/historical/scale diagnostics not rerun at this exact revision. No production data, deployment or heavy 10k workload.


## Phase 1r — saved-evidence coaching and review navigation

Application `1bb5d95b8b59315d6a2754b82c2e1ab8760843b7`; parent `83f3480df6b6638c8c19d0b8eb037a70f6a8b538`. Evidence `/tmp/patzer-phase1r.BMVgLL/`: application.sha, candidate.patch, validate.sh, gates.tsv, resources.log and per-gate logs. | Gate | Observed |
|---|---|
| Initial focused | FAIL 176/177; wrong mating-reply witness index |
| Initial typecheck | FAIL test fixture duplicate spread typing |
| Corrected focused | PASS 204/204, 11 files, 10.53s |
| Corrected typecheck | PASS |
| Build | PASS existing bundle-size warning |
| Actual authenticated Chromium | PASS prior probe plus source-bound initial score, keyboard endpoints, legal mate reply, local persisted report; synthetic scored fixture |
| Full | PASS 1806/1806, 180 files, 159.83s |
| Migration/backup/rollback | PASS |
| Historical d8/d12 | PASS execution and canonical aggregate assertions; 13/21 and 16/21 proposed label agreement, not independent accuracy certification |

All final gates above passed. Shared-budget, provider recovery, timezone and heavy-scale diagnostics not rerun on this exact revision. Earlier retained evidence remains distinct. No independent certification. No production data/deployment.


## Phase 1s — practice retention and lifetime coverage

Application `0db0afd82f69ff5049c3ed4975200e9d5c8cc9b7`; parent `89ee403276a3875201b945558f8d81b890753c0e`. Evidence `/tmp/patzer-phase1s.fng66e/`; exact candidate patch SHA256 `dc931671a9f5cc7fc89bf898205b76285da2b81aade97357ca1fe774ba1260b7`; final-regression.sh, validate-frozen.sh, gates.tsv, application.sha, resources.log and individual logs.

| Gate | Observed |
|---|---|
| Initial focused | FAIL 98/99; reappearing position incorrectly revived old queue state |
| Corrected/preflight focused | PASS 99/99 then 100/100 |
| Final focused | PASS 101/101, 9 files, 8.47s |
| Final TypeScript | PASS |
| Final build | PASS; existing chunk-size warning |
| Actual authenticated Chromium | PASS prior probe plus real personal practice solve, canonical receipt, retained event, saved-evidence post-solve coaching |
| Migration/backup/rollback/restart | PASS including legacy rows and new event retention |
| Full final | PASS 1811/1811, 181 files, 161.73s |
| Shared engine budget | PASS actual process/PID/reserve gates plus synthetic retained-unknown controls; attached RSS 313884/251080 KiB, not enforced cap |
| Import recovery | PASS six actual cross-process/loopback fixture gates, real lease expiry and takeover, owner/MCP service, revoked session exclusion, durable global capacity |
| Insights 30 games / 1200 plies | PASS all nine oracle/owner scenarios and corruption control; peak RSS 133240 KiB |
| Insights 300 games / 12000 plies | PASS all nine oracle/owner scenarios and corruption control; peak RSS 160956 KiB |
| UTC timestamp Dubai | PASS selected test; 6 unrelated tests skipped by filter |
| UTC timestamp Los Angeles | PASS selected test; 6 unrelated tests skipped by filter |

All final frozen gates pass. Cold signed/legacy/rotated Insights times: 29/484/7ms at 30 games and 87/3226/2927ms at 300 games; library-first order distinct. No SLA claim. Phase 1r historical diagnostics retained separately (not rerun for 1s). No heavy 10k real-analysis run, production data, live upstream, model inference, independent verification, main merge or deployment. Previous native safety-blocked operation not attempted. Original acceptance ledger and audits byte-identical.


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

Partial PZ-024/034/037/038/039/040/041/042/043/046/055 advancement; no independent acceptance. Fixed first study timezone across travel; no calendar settings change yet; previous-day assignment grace; stale catalog rejected; no comprehensive recall schedule or all-consumer day/actor fences. Receipt proof depends on installation key and is not proof of unaided recall or minimax equivalence. MCP cap refuses larger histories (2,000 games, 300 analyses, 32 MiB evidence, 5,000 rows per checked table, 64 KiB result), no cloud, full cohort/plan/blind prompt parity or complete transport verification. All earlier native containment, fairness, independent classifier/UX/scale and runtime blockers retained; no previously blocked native operation, main merge, deployment, production data, live upstream or prohibited heavy 10k workload.


## Phase 1u — connected learning objectives

Application `806244a1311d5d8846cb29a65904ed3ec5198b43`, parent published `eed14d00ac2a20ed1e247290e6b8842dec6751f5`; 14 files, 151 insertions / 20 deletions. Evidence `/tmp/patzer-phase1u.d1h6wZ/`; patch SHA256 `123bed6b941e48b1975ceeb7deea001daa5989f82d075afc791a15e80651d58f`. `application.sha`, `candidate.patch`, `run-gate.sh`, `final-regression.sh`, `gates.tsv`, `resources.log` and retained logs.

Initial typecheck failed on unknown test JSON type; corrected typecheck passed. Initial focused 75/76 failed due to duplicate synthetic user ID; corrected fixture and 76/76 passed. Final metadata-cap regression included in frozen full 1823/1823 across 183 files, 161.72s. All six frozen serial gates pass: typecheck, full, build (existing chunk size warning), migration (legacy preservation, rollback and restart, interruption and recovery), authenticated Chromium (actual Review link/exact ply/source stamp, actual board solve and canonical receipt, retained daily/rated separation, two-session notes and existing keyboard/ARIA checks), MCP mock 20/20. Earlier Phase 1t oracle and timezone gates, Phase 1r historical scoring and Phase 1s standalone native/import gates retained as their own revision evidence; not rerun standalone for 1u.

Partial PZ-029/037/039/040/041/042/043/046/049/051 advancement. Original ledger 17 IMPLEMENTED / 13 IN PROGRESS / 33 OPEN / 0 independently VERIFIED unchanged. No independent acceptance. No proof of unaided recall, comprehensive retention schedule, timezone settings change, full lifetime cohort/blind-prompt or cloud/transport parity, all-consumer account/day fences, universal native process containment/enforced RSS, cross-provider fairness, independent representative classifier calibration, comprehensive assistive technology, 10k engine-scale or Node20/native ABI/old-volume Docker recovery. Host remains 97% disk utilization; no prohibited native lifecycle operation, heavy 10k workload, real provider traffic, production data, main merge or deployment. Phase 1 and overall certification withheld.


## Phase 1v — revisioned study calendar and durable recall

Application `fbd02c140d6b6f639e916d975e09a343ea137212`, parent `f96fe64fc16f06249a32374313bf71a5e760dbb3`; 23 files, 705 insertions / 132 deletions. Evidence `/tmp/patzer-phase1v.pqyMfV/`, candidate patch SHA256 `b3436347ac1026f3cf5e0ebae2849c820cc8cbf5beef7b1b1c2517778772b910`, application.sha, run-gate.sh, final-regression.sh, gates.tsv and retained logs.

Recovered all ten frozen gates exit 0: typecheck, full 1830/1830 (184 files, 166.68s), build (existing chunk warning), existing migration/backup/rollback, existing authenticated Chromium, MCP mock 20/20, Dubai and Los Angeles 10/10 each, 30/300 nonneutral independent oracle and corruption controls. Initial focused 140/142 failed because fixture changed due dates without advancing study day; corrected relative date simulation, server retry 112/112, calendar 7/7, integrated focused 76/76. Retained failed logs. Cold signed/legacy/rotated Insights 32/290/8ms (30), 86/2299/1755ms (300); legacy library first 8/1968ms. Prior legacy 306/2159ms; 300-game cold load worsened, no new performance improvement claim. Peak RSS 133376/162344 KiB across scenarios. Disk 97%, 14 GiB available, swap 2.7 GiB.

Partial PZ-039/040/041/042/043/050/051/055 advancement; original ledger 17 IMPLEMENTED / 13 IN PROGRESS / 33 OPEN / 0 independently VERIFIED unchanged. Combined expanded migration/browser-probe edit was blocked by tool safety restriction and not retried; existing probes passed, but new Settings journey and targeted recall migration/restart are not independently verified. Opt-in schedules do not establish unaided recall, complete alternative legal solutions or mastery. Standalone native/import/historical gates retain previous revision evidence, not fresh 1v results. No blocked native lifecycle action, heavy 10k workload, production data, main merge or deployment. Phase 1 and overall certification withheld.


## Phase 1w — distinct-game evidence and blind practice prompts

Application `b42a5aac6c71c1e12212e3183dac96b273d24298`, parent `d923d48c312dd43f822b5491967bf6211032fc95`; 12 files, 246 insertions / 34 deletions. Evidence `/tmp/patzer-phase1w.VavZeS/`, patch SHA256 `eff7dc8363873b4f6a162dc403d8400db52dfc55ddb6281d0dcfe9c4187b279f`; application.sha, run-gate.sh, final-regression.sh, gates.tsv and individual logs.

Focused 35/35 server, integrated 51/51, final 44/44; mock bridge 21/21. All eight frozen gates pass: TypeScript, full 1836/1836 (185 files, 172.89s), build (existing chunk warning), existing migration/rollback, existing authenticated Chromium, MCP mock 21/21, 30/300 nonneutral oracle including distinct-game counts and example ownership. Cold signed/legacy/rotated Insights 36/345/9ms (30), 110/1988/1733ms (300). Prior 1v legacy 290/2299ms, 1t 306/2159ms. Measured 300-game legacy 13.5% below 1v, 7.9% below 1t; 30-game legacy slower, signed path slower, response size ~17.5/28.7 KB from evidence examples; no SLA or causal attribution from single run. Max RSS 136472/162916 KiB. Disk 97%, 14 GiB free, swap 2.7 GiB.

Partial PZ-033/034/037/043/046/051/055; all 63 original rows and eight audits unchanged, 17 IMPLEMENTED / 13 IN PROGRESS / 33 OPEN / 0 independently VERIFIED. Measured player moves include evaluated book/forced moves, not category-specific tactical opportunities; phase counts only where defensible. No proof of independent recurrence diagnosis, full cohort filtering, external expert classifier quality or blind grading. Existing browser probe does not exercise new pattern CTA or study settings, component tests do; expanded migration/browser-probe edit previously blocked and not retried. Node 22.23.2 ABI 127 SQLite 3.49.2; Node20/matching Docker image unavailable, no heavy downloads or Docker old-volume proof. Earlier standalone native/import/historical evidence revision-specific; no prohibited heavy 10k workload, blocked native operation, main merge or deploy. Certification withheld.


## Phase 1x — bounded Explorer admission and fingerprinted static assets

Corrected application `c47bd5c26ac12cd6828e9575af6102debf81fbc3`, initial `ee0d2737cb3dda5b44737c97763f379c7072634f`, parent `1e7a789374ea1deac92d1d1e30dfeb7f53063212`; combined 16 files, 288 insertions / 45 deletions. Evidence `/tmp/patzer-phase1x.lzxMUp/`, corrected patch SHA256 `62e0db51faf63ee77a058f6154510d50706cf90d1296282836921559384dc301`; application.sha, corrected.sha, candidate.patch, corrected.patch, run-gate.sh, final-regression.sh, corrected-regression.sh, gates.tsv, resources.log and individual logs.

Initial focused 20/20, targeted 23/23, final focused 26/26. Initial frozen full 1844/1845 (186 files, 170.78s) failed one Review availability-text contract. Fixed actual translations and asserted status role; targeted correction 129/129 (three files). All five corrected frozen gates exit 0: typecheck, full 1845/1845 (186 files, 175.17s), build (existing chunk warning), actual static HTTP probe, existing authenticated Chromium. Ten same-key test requests coalesce to one upstream fetch. Actual loopback fingerprinted JS response 656770 bytes, 34ms cold / 9ms repeat, immutable header; HTML and missing-asset fallback 947 bytes, no-cache; theme-init.js 939 bytes, no-cache. Neither ETag/304 nor browser cache-hit performance established. Additional serial historical diagnostics both exit 0: five games, 245 played plies, ten owner rows per depth; directional annotation agreements 13/21 at depth 8, 16/21 at depth 12; actor isolation and aggregate parity pass.

Partial PZ-058/PF-08 and classifier evidence only. Explorer caps are per process, not shared provider fairness; stream cancellation request is not proof of remote teardown; no live upstream benchmark. Static probe is HTTP policy/timing, not bandwidth or browser cache-hit SLA. Historical disagreements reproduced: Rotlewi–Rubinstein Rxc3 changes from miss (221 cp loss) at depth 8 to best (28 cp loss) at depth 12; Qd2 remains good (46/31 cp loss) despite negative annotation; Anderssen–Dufresne Rad1 remains blunder (549/521 cp loss), Qxf3 remains great (77/0 cp loss), illustrating search/annotation differences; same-root/result disagreement is explicitly disclosed in saved coaching. No threshold optimization against selected labels; no independently representative blinded expert corpus. Original eight audits and 63 criteria byte-identical; 17 IMPLEMENTED / 13 IN PROGRESS / 33 OPEN / 0 independently VERIFIED. No new standalone native/import/recovery or 30/300 benchmark gates for 1x; earlier 1v/1w migration, timezone, MCP and oracle evidence remains revision-specific. Expanded recall migration/settings browser probe and native lifecycle operation previously blocked, not retried or bypassed. Node20/native ABI and Docker old-volume compatibility unverified; disk 97%, 14 GiB free, swap 2.7 GiB. No prohibited heavy 10k, real upstream accounts, production data, main merge or deployment. Phase 1 and overall certification withheld.

## Phase 1y — exact cohorts and metric denominator reconciliation

Corrected application `18cef0a72b044fa468a0fb0b2dbe4dc6673fca25`, initial `f78cba2ad9a290b5a8aa1249b09d32a6d174195c`, parent `2c6b3266fa724bace0759a7dc94e89d38aacffc9`; 23 files, 629 insertions / 22 deletions. Evidence `/tmp/patzer-phase1y.xMR0w5/`, corrected patch SHA256 `c1b776d823d98a30b33caf61fa5d74a591d2c2b7092f17393017b82002edb6c2`; candidate.patch, corrected.patch, application.sha, corrected.sha, run-gate.sh, final-regression.sh, corrected-regression.sh, gates.tsv, resources.log and individual logs.

Focused 194/194 (8 files), TypeScript and 22/22 mock MCP, 30-game pre-oracle pass. Initial frozen full 1856/1856 (187 files, 173.08s), build/migration/existing browser pass; new real Chromium cohort gate failed waiting for the exact select accessible label. Corrected production localized explicit select names; targeted 141/141 (2 files), build and cohort probe pass. All eleven corrected frozen gates exit 0: TypeScript, full 1856/1856 (187 files, 170.62s), build (existing >600kB chunk warning), migration/rollback, existing browser, new cohort browser, MCP mock 22/22, Dubai/Los Angeles 3/3 each, 30/300 nonneutral oracle. Actual authenticated cohort probe verifies 75% known-result score vs 100% measured accuracy, provider switch to 0%/unmeasured, owner isolation, UTC boundary, invalid range alert, stale result clearing, keyboard and AX names, 390px viewport and 44px submit. Initial failed log retained.

Corrected 30-game cold signed/legacy/rotated/signed-library-first/legacy-library-first Insights 36/327/10/9/8ms; 300-game 92/1956/1651/60/1695ms. Exact independent cohort and lifetime numerical, corruption and owner oracles pass for every scenario. Warm filtered cohort 2–4ms (30), 11–15ms (300); bytes 980 and 990–992. Lifetime bytes 17927/29130 (30/300), max RSS across scenarios 135796/161672 KiB. Legacy 300-game 1956ms vs 1988ms Phase 1w and 2159ms Phase 1t (9.4% below 1t); 30-game 327ms vs 345ms 1w, 306ms 1t. Single runs are observations, not p95 or causal performance claims. Disk 97%, 14GiB free, swap 2.6–2.7GiB.

Partial PZ-032/034/035/036/043/046/055 only. All eight audits and 63 original criteria byte-identical; 17 IMPLEMENTED / 13 IN PROGRESS / 33 OPEN / 0 independently VERIFIED. Cohort metadata is not independently replayed legal-game or verified opening evidence; stored ECO is a code, not a verified variation. Existing lifetime phase legacy sentinel remains with samples; no full filter parity for every historical chart or independent tactical diagnosis. Selectable time-class vocabulary is bounded; no full MCP HTTP/cloud parity or blind reveal/grade. No fresh native lifecycle/import/historical probes in this batch; previous evidence remains revision-specific. Earlier blocked native operation and combined recall migration/settings browser edit not retried or bypassed. Node20/native ABI and old-volume Docker proof still absent; no heavy pulls. No 10k workload, real private data/provider traffic, main merge or deployment. Phase 1 and overall certification withheld.

## Phase 1z — bounded Library rendering and literal search evidence

Application `5993c1e64be91b262f066d046d6a75907d53a825`, parent `3bcd9e2c1ecf1c37350c849bf57d3b8f7252ac9d`; 9 files, 379 insertions / 34 deletions. Evidence `/tmp/patzer-phase1z.TfreZ8/`, candidate patch SHA256 `d03b3b901d494590c0ab8983466e5a981a2460861fb019ef0a779d7cc864d7b2`; baseline.sha, application.sha, candidate.patch, run-gate.sh, final-regression.sh, gates.tsv, resources.log and retained individual logs.

Initial baseline failed a synthetic SQL placeholder mismatch; subsequent baseline oracle mismatches traced to boot-time analysis changing fixture opening metadata. Isolated synthetic owner backoff and verified eight unchanged analyses, zero auto-analysis jobs and exact stored metadata. Initial focused 191/192 failed because unrelated opening-summary mock returned invalid shape and created an extra alert; corrected fixture 192/192. All eight frozen gates exit 0: TypeScript, full 1857/1857 (187 files, 181.49s), build (existing >600kB warning), bounded Library browser, existing accessibility browser, cohort browser, existing migration/rollback and MCP mock 22/22. Recovered completion of original frozen session 11315, then ran migration and MCP serially at same clean application SHA; original failed logs retained.

Actual built-app Chromium on 2,000 owned synthetic games plus 20 other-owner controls; no engine or provider jobs. Desktop 40/400/2000 loaded baseline mounted 40/400/2000, corrected 40/200/200; DOM elements 1508/12316/60360 vs 1508/6320/6322. Desktop input-to-two-frame ms 16.6/42.5/167.5 vs 16.2/29.5/24.8; mobile 17.8/38.7/171.7 vs 19.3/26.5/24.0. At 2000 desktop observed JS heap 204945276 vs 38172128 bytes, mobile 227246152 vs 32695496 (GC not controlled); last load-to-render 853.8 vs 166ms. Cumulative observed long tasks 96 desktop/99 mobile vs 1/1, max 206 vs 71ms. Same game list body bytes 1058393; no bandwidth improvement claim. All 2000 IDs in order; every loaded group accessible with zero extra page requests; actual Back scroll 12949→12949; search resets window; no horizontal overflow at 1366/390. Seven exact query oracles and five samples each: NFC/case, Cyrillic, literal % and _, combined filters, stored-analysis filter, absent term. Baseline 4.4–18.4ms, final 4.3–20.6ms; no search speedup asserted. Representative count uses idx_games_user_opponent, page idx_games_user plus temporary B-tree for final ordering term. Single-run two-frame proxy, not React commit profiles, sustained p95, or production SLA.

Partial PZ-056/057 and related cache/UX advancement; original eight audits and 63 rows unchanged; 17 IMPLEMENTED / 13 IN PROGRESS / 33 OPEN / 0 independently VERIFIED. Cached records still grow with loaded pages; cap is mounted cards, not bounded lifetime heap/network. No full mobile assistive-technology or WCAG acceptance. Prior native/import/historical/30/300 numerical evidence revision-specific; no new standalone native or import gates in this batch. Earlier blocked native lifecycle and combined recall migration/settings probe not retried. Node20/native ABI and old-volume Docker proof absent; disk 97%, 14GiB available. No 10k workload, real private traffic, production data, main merge or deployment. Phase 1 and overall certification withheld.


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
