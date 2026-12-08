# Marathon progress

Current phase: 1a — partial critical fixes integrated locally; full phase not certified. Baseline core plus existing browser E2E passed. No implementation completion percentage claimed. Main remote initial SHA f94e34df86d0700e1376b85d8a35aff76a5e73b9.

## Audit integration (local)

| Audit | Original | Cherry-pick |
|---|---|---|
| Game Review | dbe3a88 | 00ec5d0 |
| Stockfish | 20ce29f | d4d7e85 |
| Insights | 6249fbd | 25cf04d |
| Training | 35d99c5 | 6145d3d |
| MCP | 62824e4 | c426ee2 |
| UI/UX | a85f110 | 6b92632 |
| Performance | b963afe | 89bfd13 |
| Reliability | 5f70511 | cbdfd5f |

All original commits add exactly one Markdown doc; initial tree clean, all branch tips verified. All audit documents reviewed. Added MASTER_BACKLOG, MASTER_PLAN, BASELINE, DECISIONS, REGRESSION_MATRIX and this progress ledger. Baseline typecheck/test/build and pinned Stockfish and MCP mock passed. Benchmarks in BASELINE. PvP protocol, resume, OIDC and synthetic migration/backup/restore all passed. Existing Chrome PvP UI and resume UI also passed; Docker, Node 20, full review/accessibility and cloud gates remain open.

At baseline checkpoint 7644116 there were no source modifications. No remote pushes, no CI modifications, no changes to main. Known limitations: dependency audit warnings; no full browser/Docker/Node20/real cloud certification; aggregate-only benchmark.

## Phase 1a — local partial implementation

Worker run b0ee0e2a-dc15-488e-bdfb-75ddb2203e76. Four dedicated implementation worktrees created at 7644116. Worker 1 initially delivered no commit; narrowed and successfully revived. Worker 2 delivered shared analysis admission at c56f28d; cherry-picked after review. Worker 3 (reliability) and worker 4 (MCP) failed at browser-worker startup before task pickup; no reported changes, no replacement spawned against the same failure. Prime took bounded persistence and WS tasks directly.

| ID | Commit | Evidence and remaining gate |
|---|---|---|
| PZ-001 | worker 1581fc7, integrated 0084cd3; WS actor 367d8b0 | Worker 53/53 targeted passed; FEN mover in key moments/personal puzzles/current attempts. Insights, memory, frontend parity and legacy derived summaries outstanding. |
| PZ-002 | d89360f | Production coach adapter converts STM scores to White. Mock engine boundary tests reproduced five failures pre-fix, 7/7 passed after; coach suite 45/45 combined. Fake UCI end-to-end negative still outstanding. |
| PZ-003 | 367d8b0 | Bot quickClassify rejects missing, nonfinite, noninteger mate, dual score and nonterminal mate zero. Seven controls including real zero and terminal mate; 10/10 combined with socket. Training side assigned to worker 1; shared parser/other call sites not implied fixed. |
| PZ-009 | b0cb40d | Transactional pair + acceptance CAS + stable reciprocal receipt and guarded decline/cancel. Three fault/retry tests failed before fix; 5/5 combined with expiry passed afterward. PvP finalization/rating/rematch and deletion/restart gates outstanding. |
| PZ-011 | df9400f | Real localhost bot and PvP null messages reproduced two unhandled rejections before fix. Validated envelopes, 16 KiB limit, WS error handling; 13/13 combined with PvP utility tests passed. Full per-message resource and abuse controls outstanding. |

Exact candidate head 367d8b0cbd53f143f8fa1ce193ba34680f5f897c; combined typecheck/full tests/build/PvP protocol launched; record actual results separately. No phase-completion push. Main remote verified unchanged f94e34df86d0700e1376b85d8a35aff76a5e73b9 and marathon branch absent remotely. At this candidate, PZ-004/PZ-017 worker changes not yet accepted. No unverified item closed.

### Additional integrated work

- Exact 367d8b0 candidate: npm run typecheck PASS; npm test -- --maxWorkers=2 with pinned real Stockfish 158 files, 1523/1523 tests PASS (105.34s); npm run build PASS (existing large-chunk warning); isolated npm run test:e2e PvP ALL OK. Full logs /tmp/patzer-marathon-20261208.N8vBHo/phase1-checks.
- PZ-013: 2b2601c, shared goal closure service used at startup/maintenance and Plan GET/regenerate. Fault tests reproduced two failures: earned overdue goal expired and failed seed destroyed prior active status. After patch 13/13 plan lifecycle tests passed. Transactional reseeding/latching, no retroactive legacy rewrite; explicit idempotency receipt and full two-connection/restart scenarios remain open.
- PZ-003 training/PZ-017: worker 7af7618 and 1545568, cherry-picked 31bd98b and f36e359 together. Worker backend 42/42 targeted + server/test tsc; UI 14/14 + web tsc. Prime combined five targeted files 56/56 passed. Missing/malformed score and network/busy return neutral, client retains clean attempt, stale separate, explicit false alone penalizes, verified alternative saves actual UCI. Later-step receipt/schema and alternate-line completion policy remain outstanding; no real-engine fault or browser certification claimed.
- PZ-004: worker c56f28d, integrated candidate 0b67d9e. Shared structural/semantic evidence gate, atomic generation-aware persistence, coherent read snapshots, source and review/cache admission, explicit White perspective and Black-first actor projection. Worker reports 65/65 across five files and 29/29 after final guard across three impacted files, server typechecks passed; pinned real Stockfish and two-connection corruption/ABA cases exercised. Prime targeted 78 passed, 8 skipped without real-engine env, typecheck passed with pinned binary configured. Full integrated gate passed (see final candidate record below). Actual engine/build provenance, historical absent scores, unarchived candidate scores and wider consumer/benchmark certification remain outstanding; no PZ-004/PZ-005 closure claimed.

### Phase 1a integration checkpoint (partial, not phase completion)

- Tested code SHA: `0b67d9e7f0fc3d1d423adab925af5c7a11ab05cf`. Subsequent changes are documentation only.
- `git diff --check 7644116..0b67d9e`: PASS. `npm run typecheck`: PASS. `npm test -- --maxWorkers=2` with `PATZER_TEST_STOCKFISH` and `STOCKFISH_PATH` set to the pinned repository binary: PASS, 159 files, 1552/1552 tests, 100.46s. `npm run build`: PASS (existing large-bundle warning). Isolated `PORT=18999 DB_PATH=<scratch>/pvp.db npm run test:e2e`: PASS, ALL OK. Logs: `/tmp/patzer-marathon-20261208.N8vBHo/phase1-integrated/`.
- Nine implementation commits integrated locally; eight findings touched, none promoted to VERIFIED without all their individual acceptance criteria. PZ-005 remains OPEN. No additional MCP scope implementation, no real cloud proof, no production deployment.
- Worker 3 and 4 browser-worker startup failure prevented their assigned work; prime delivered bounded reliability fixes directly but remaining authentication, persistence and MCP tasks are open. No active unattended implementation work is claimed. Phase 1a is incomplete; phases 1b through 10 not certified or completed. No push authorized by the phase gate. Resume from this local checkpoint and the master backlog; preserve all original audit and worker worktrees.

## Phase 1b — partial local continuation

Continued from documentation checkpoint 34db2bac53817234a6d4f3ea1eab70742722b8b8; remote main still f94e34df86d0700e1376b85d8a35aff76a5e73b9, marathon branch still absent remotely. Reused workers 1 and 2 with separate phase1b worktrees; previous browser startup failures of workers 3/4 persisted, so prime handled auth and reliability directly. Eight application commits integrated; no production data, provider credentials, dependency or CI changes.

| Finding | Integrated commit | Evidence and remaining boundary |
|---|---|---|
| PZ-012 | 11edc7d | Eight injected transaction/race failures reproduced; token replacement/spend, reset+verification, login credential recheck, admin password/profile/role/permission recheck under transaction. Combined 18/18 targeted. Other admin operations and full multi-process fault matrix not asserted. |
| PZ-010/011 | 884f2f8, 65236d4 | Exact signed session check on WS mutation and private delivery, revocation/idle/absolute expiry, async bot boundary and lobby limits. 17/17 combined; additional mixed bearer+cookie WS rejection tests included in integrated suite. Periodic proactive expiry and wider async fault matrix remain. |
| PZ-009 | 74f3b58 | Four prior-code fault cases reproduced; atomic exact reciprocal PvP finalization+ratings, move/takeback acknowledgement after persistence, revision/ABA guard, reject live deletion, terminal recovery. Three suites 17/17; real PvP protocol and resume PASS. Durable rematch idempotency across process restarts and inconsistent legacy pair repair outstanding. |
| PZ-006/007 | worker 197539b -> 9b7b9c2 | Owner/actual-FEN mover and current admitted analysis required for coaching memory and opening analysis, exact joined-content cache key. Corruption and source invalidation tests; 76/76 targeted. Synthetic 30-game memory cold ~2.4–4.4s observed (under existing 6s test threshold), worker warm ~6–8ms. Not a lifetime scalability certification; opening population remains analyzed standard-start games only, PZ-027 open. |
| PZ-014/015 | worker fc8e2aa -> c42aa42; worker db70c68 -> 2edcae7 | Default three cached-read tools, explicit legacy opt-in, owner/identity checks, no password re-login on 401/mismatch, redirects denied. New opt-in local hashed read grant bound to immutable owner+origin session, explicit issue/revoke, no idle refresh, exact GET allowlist; no password fallback. Bridge 16/16; actual Hono/SQLite local grant suite 7/7 in integration. Both WS upgrades reject Authorization mixed with cookies in 65236d4. Legacy full-session compute paths are not scope-equivalent; completed-game/local-only engine enforcement and PZ-016 minimization still outstanding. No cloud proof. |
| PZ-008 | 65236d4 | Additive nullable bot game/controller identity plus state revision, explicit resume adopts legacy row; exact CAS for updates/finalization, move rollback before ack, receipt insert+delete in one immediate transaction, terminal recovery. 10/10 bot tests plus discard test passed. Extended real Stockfish resume protocol passes all 32 checks including failed move ack, failed finalization rollback, stale discarded controller, terminal recovery. Does not prove all cross-process crashes, durable delivery of a lost final ack, or all asynchronous fault permutations. |
| PZ-001 | worker 6134317 -> ef96d73 | Insights personal move taxonomy uses valid recorded FEN, Review move explanations/classification counts and selection use actual actor; no inferred White identity when user side unknown. Worker 55/55 targeted across 14 files; typechecks passed. SQL-only Insights admission and historical evidence, other pages' numbering, browser interactions and large-history performance remain. |

First integrated application candidate 65236d4d1a6ff6f916e1493ee9346643a2ea86a8: full typecheck, pinned-engine full test 1587/1587 (163 files, 128.56s), build (existing bundle warning), MCP mock 16/16, isolated PvP protocol, OIDC and synthetic migration/backup/retry rehearsal all PASS. Logs /tmp/patzer-phase1b-checks.KxdRpj; extended resume logs /tmp/patzer-phase1b-resume.la4i7q. Existing migration rehearsal is not a dedicated legacy bot/grant schema migration or restore proof.

Final integrated application candidate ef96d734737fc323d515a396fbd6e5abe65bfaf8: typecheck PASS, pinned-engine full test PASS 1590/1590 (163 files, 128.86s), production build PASS (existing >600 kB bundle warning), diff check PASS. Logs /tmp/patzer-phase1b-final.wHP92x. Earlier protocol, SSO, resume, MCP and migration checks were executed at 65236d4 (before the independent Insights/Review actor slice), not misrepresented as repeated on ef96d73. Final backlog: 10 IMPLEMENTED, 5 IN PROGRESS, 48 OPEN, no VERIFIED items claimed. Phase 1 remains incomplete. Next priority: PZ-005 actual engine provenance, PZ-016 MCP bounded projection/completed-game guards, PZ-018 opening save receipts; close remaining actor/evidence/goal and durable rematch gaps before phase certification/push. No unattended workers active at checkpoint.
