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
