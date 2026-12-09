# Phase 1 audit — chess intelligence and learning

**Scope and baseline:** MousaXD/patzer independent fork, commit `f94e34df86d0700e1376b85d8a35aff76a5e73b9`, branch `marathon/audit-insights-20261208`, 2026-12-08. Read-only audit of lifetime statistics, accuracy and rating series, opening/opponent/time-control cohorts, move taxonomy, repeated mistakes, learning actions, evidence lineage, and private MCP access. No source, test, database, deployment, account, provider, or inference changes were made.

**Priority:** No P0 issue confirmed. **P1:** coach memory and opening repertoire/trainer can reuse stale or unattributable analysis. **P2:** opening outcome denominators, cross-screen coverage, repeat-pattern evidence, rating timestamps, and MCP analytics access need correction. Performance and additional provenance issues require measurement before optimization.

## Evidence and method

Read the implementation and callers at `server/src/routes/{insights,insightsV2,stats,ratings,openings,games}.ts`, `server/src/{coach/memory.ts,chess/analysisSource.ts,chess/importOpening.ts,db.ts}`, `web/src/pages/{Insights,Openings}.tsx`, `integrations/mcp/core.mjs`, and related tests. Reviewed the corrections already recorded in `docs/agent-handoffs/platform-backend.md:38-45,231-239`, `docs/agent-handoffs/chess-backend.md`, and `docs/ACCURACY_METHOD_AND_MIGRATION.md:1-99`. Findings below concern remaining source behavior at the stated baseline; previous completed fixes are strengths, not new work items.

**Checks actually executed, on disposable data only:**

- An **in-memory SQLite 3.45.1** fixture with five synthetic games (four for one account and one for another; among the owned games, one stale revision, one unanalysed, one unknown player color) executed predicates copied from the live read paths. `/api/insights/v2` provenance predicates selected IDs **[1, 4]**; opening tree and coach memory predicates selected **[1, 3, 4]**, including stale ID 3. The opening tree `CASE` attributed unknown-color game 4 its **Black** accuracy (90). No account-2 game entered these owned queries.
- The same in-memory fixture gave one win, one loss, one unknown outcome in one ECO/color cohort: `played=3`, W/D/L = 1/0/1. The UI expression yields **33.3%**; considering the **two known results** yields **50%**. Both calculations were checked against the precise SQL selection and frontend formula.
- `TZ=Asia/Dubai node -e` confirmed that `new Date('2026-01-01 00:30:00')` becomes `2025-12-31T20:30:00.000Z`, whereas explicit UTC `2026-01-01T00:30:00Z` remains `2026-01-01T00:30:00.000Z`. This proves the ambiguity when UTC SQLite timestamps lacking a suffix reach browser/Node parsers; it does **not** establish an observed customer-facing incident.
- Attempted `npm test -- --run server/test/insights-full-history.test.ts server/test/insights-time-class-coverage.test.ts`: **not run**; exit 127, `sh: 1: vitest: not found`. `node_modules` was absent; no install, network calls, or real database was attempted. All named automated tests below are *existing tests inspected* or *tests proposed*, unless specifically described as the disposable checks above.

## What already works

1. **Account-scoped, complete lifetime aggregates:** `server/src/routes/insightsV2.ts:56-63,93-143,198-221` includes all owned standard-start games for eligible analyses and streams every matching analysis rather than the old 200/500 cutoff. The recent accuracy **chart** deliberately samples the last **50 measured games**; the taxonomy and move quality do not use that sample. `server/test/insights-full-history.test.ts:38-77` exercises the distinction on 260 saved / 230 analysed games.
2. **Version and source revision gate:** `insightsV2.ts:50-54`, `server/src/db.ts:182-191,210-225`, and `server/src/chess/analysisSource.ts:31-91,103-149` establish source revisions, a SHA-256 analysis fingerprint, and server-side guarded writes; detailed game reads can replay the PGN. Aggregates check current scoring, non-null hash, matching revision, positive analysis generation. The legacy Insights route `server/src/routes/insights.ts:24-33,70-79` also attributes custom-FEN moves by `fen_before` side when available.
3. **Honest analysed/accuracy counts in time-control stats:** `insightsV2.ts:93-130` distinguishes all result-bearing games, current analyses, and games with actual measured **player-side** accuracy. `insightsV2.ts:295-306` publishes phase samples; `web/src/pages/Insights.tsx:324-338,341-418` shows unmeasured accuracy as unavailable and doesn't treat unknown outcomes as losses. `server/test/insights-time-class-coverage.test.ts:48-68` covers this path.
4. **All ECO games in the top-opening summary:** `insightsV2.ts:161-183` counts imported opening records even before individual Stockfish review; the average uses current analyses only. The opening display is limited to the ten most-played ECO/color pairs by design.
5. **Defensive analysis decoding and practical actions:** `server/src/routes/analysisData.ts:11-66` drops corrupt/duplicate moves, negative CPL, and invalid phase accuracy. `insightsV2.ts:229-237` checks an actual playable first puzzle move before offering personal practice; `web/src/pages/Insights.tsx:160-219` explicitly notes taxonomy overlap and avoids claiming that the largest count proves a recurring habit.
6. **Appropriate boundaries for other metrics:** `web/src/lib/ratingHistory.ts:15-59` preserves endpoints and extrema while limiting plotted SVG points; one rating observation is not called a trend. `server/src/routes/games.ts:170-201` scopes known online opponent identities to their Chess.com/Lichess provider. `server/src/coach/memory.ts:17-44` already has deterministic tactical motifs and per-game mistake de-duplication; reuse that method after validating its inputs. The accuracy method is documented as Patzer's v10 Stockfish-based score, not an identical Chess.com CAPS2 estimate (`docs/ACCURACY_METHOD_AND_MIGRATION.md:3-10,26-39`).

## Findings, proof, and actions

### F1 — P1 confirmed: coach's personal memory trusts unverified analysis and unknown sides

**Evidence:** `server/src/coach/memory.ts:49-59` selects the latest 30 analysis rows on `user_id` and `scoring_version` alone; it lacks the source-hash/revision/generation predicates of `insightsV2.ts:50-54`. At `memory.ts:67-89` it defaults an unknown `user_color` to **White**, assumes ply parity, and directly parses `phase_split_json` without the defensive decoder. `memory.ts:29-31,49-52,96-105` retains the result for five minutes; a repository search found `forgetPlayerMemory()` called by `server/test/coach-coaching.test.ts:128`, with no production call. Coaching exposes that memory as actual pattern/weak-phase advice in `server/src/coach/coaching.ts:470-487,557-578`. In-memory SQL verification reproduced inclusion of a stale revision. The unsafely parsed phase JSON is a **source-confirmed exception path**; it was not executed through the unavailable test runner.

**Impact:** Historical version-10 analyses with missing provenance, altered game PGNs, unknown player sides, or custom starts may contaminate the "you repeatedly..." claim or phase score. Corrupt phase JSON can interrupt coaching. New analyses may remain invisible to coaching until TTL expiry.

**Action (coach owner, with analysis/platform evidence contract):** Extract a shared `currentUserAnalysis` predicate/decoder and use it consistently for coach, Insights, tree and personal trainer. Reject missing user color for personal evidence, use authoritative FEN mover where required, tolerate invalid JSON, exclude out-of-scope custom-position evidence unless explicitly classified, and invalidate cached memory on analysis generation/source-revision changes. Keep `gamesReviewed` as the count of eligible **valid user-attributed games**, with separate missing/legacy coverage. Update tests that currently insert only a scoring version (`server/test/coach-coaching.test.ts:97-113`), rather than silently weakening the gate.

### F2 — P1 confirmed: opening tree/trainer mix stale accuracy with incomplete game populations

**Evidence:** `server/src/routes/openings.ts:106-115` starts its repertoire tree from `analyses JOIN games`, filters only by scoring version and standard-start. `openings.ts:143-170` counts those analysis rows as its repertoire games. `openings.ts:110` uses `CASE WHEN g.user_color='white' THEN a.accuracy_white ELSE a.accuracy_black END`; NULL side is attributed Black. `openings.ts:215-236` makes the personal trainer from the same unverified analysis-only query and raw move JSON. This differs from the complete ECO-game definition in `insightsV2.ts:161-183`. The disposable SQL fixture selected an untrusted source revision and misattributed Black-side accuracy for NULL color.

**Impact:** Importing 100 games without analyzing them can produce substantial "top openings" yet no corresponding lines in the repertoire; stale analysis can influence tree accuracy and trainer fault markers. Missing color may create a fabricated personal score.

**Action (openings owner with analysis owner):** Build **played/branch frequencies** from every legally replayable, owned, standard-start game; join optional current, validated analysis only for accuracy and engine mistakes. Use a nullable per-color accuracy expression. Differentiate total played / result known / analyzed / measured counts on the tree and trainer; provide a visible review coverage explanation. Preserve curated opening/EPD behavior and existing deterministic trainer queue, and avoid treating an imported ECO header as proof of an engine-confirmed variation.

### F3 — P2 confirmed: opening win score's denominator includes unknown results

**Evidence:** `insightsV2.ts:164-183` groups all owned eligible ECO/color games, `COUNT(*) AS played` and W/D/L sums, without requiring a result. `web/src/pages/Insights.tsx:780-799` computes `(wins + 0.5*draws) / played`, assigning zero value to games whose outcome is NULL or unrecognized. Such games are intentionally retained on Chess.com import (`server/src/chess/chesscomImport.ts:88-100`). The disposable fixture proved 1 W / 0 D / 1 L / 1 unknown is shown as 33% rather than 50% of known outcomes.

**Action (stats/Insights API + UI):** Keep `played` to show exposure, add `results_known = wins+draws+losses` and `other_results = played-results_known` as separate public fields; compute `score_pct` only for known results, and return NULL/“unmeasured” for zero known outcomes. Add `accuracy_games` alongside opening `analyzed_games`, because these are not equivalent. Do not reinterpret unknown results as losses.

### F4 — P2 confirmed: leading taxonomy count is not evidence of a repeated weakness

**Evidence:** `insightsV2.ts:150-159,224-275` increments overlapping move buckets such as high CPL, opening phase, back rank, miss, and advantage flip. No `distinct_games`, sample denominator, repeated-position key, or game/ply evidence list accompanies them. `web/src/pages/Insights.tsx:160-196` chooses the highest **raw count** as the next step, and responsibly warns that the count need not represent recurrence. `web/src/pages/Insights.tsx:703-745` similarly renders only raw counts. Separate `server/src/coach/memory.ts:17-44,82-89` already computes motif candidates and de-duplicates each motif by game, but currently has the evidence defect F1.

**Action (chess intelligence + coach/Insights owners):** Implement deterministic pattern evidence from validated individual mistakes: `affected_games`, `eligible_games`, `tagged_moves`, `eligible_user_moves`, category-specific opportunity counts where defensible, source version and up to 10 verified examples. Count a motif **once per game** for recurrence; do not automatically label "hung pieces" from a centipawn-loss threshold (the existing UI correctly calls this a high-cost evaluation loss). Prefer a reproducible ranked action when e.g. at least three separate games contain the verified motif, enough eligible games exist, and an actual exercise is available; otherwise present "worth investigating" and a coverage action. Keep distinct `missed_win` vs demonstrated mate (e.g. only label “missed mate” when legal winning line verifies it). Never make claims of improvement from a single game.

### F5 — P2 confirmed: coverage and source definitions diverge across home, Insights and openings

**Evidence:** `server/src/routes/stats.ts:15-37` includes any result-bearing game and any valid analysis (including `start_fen` games) in Home lifetime stats, whereas Insights `insightsV2.ts:59-63,113-115,141-143,175-176` excludes `start_fen` from cohorts/taxonomy and only includes eligible ECO/color records. The Insights API returns `games_eligible` but the frontend type/header `web/src/pages/Insights.tsx:30-50,108-118` does not display it. `insightsV2.ts:198-205` counts valid metadata as `games_analyzed` even if malformed `moves_json` decodes to no usable moves. Opening rows return `analyzed_games` (`insightsV2.ts:278-283`) but frontend `OpeningRow` and table do not present this sample (`web/src/pages/Insights.tsx:31,749-804`).

**Action (platform/stats and web owners):** Document a canonical metric dictionary and cohort eligibility matrix shared by endpoints: `saved_total`, `standard_start`, `known_result`, `player_color_known`, `current_analysis`, `measured_player_accuracy`, `valid_analyzed_moves`, `identified_opponent`, `eco_recognized`. A coverage count should say exactly what it counts; do not hide valid unanalyzed games. Add measured sample numbers to chart legends/tooltips and an analysis-coverage CTA. Keep Home's all-game semantics if desired, but distinguish them visibly from the standard-game Insights population.

### F6 — P2 confirmed parsing ambiguity: historical rating timestamps are UTC without timezone

**Evidence:** `server/src/db.ts:95-106` sets `rating_history.created_at TEXT DEFAULT (datetime('now'))`; `insightsV2.ts:79-91` transmits that bare UTC string unmodified. `web/src/lib/ratingHistory.ts:47-57` parses it with `Date.parse`; `web/src/pages/Insights.tsx:570-615` converts timestamps to local dates. The executed Asia/Dubai probe shows that a SQLite UTC timestamp is interpreted as local time and shifted by four hours. Heatmap's use of UTC calendar days at `insightsV2.ts:65-77` and `web/src/lib/insightsActivity.ts:1-42` is deliberate and already tested.

**Action (ratings API/web owners):** Serialize every historical rating timestamp as explicit UTC ISO 8601 (`Z`), validate existing inputs before canonicalization, define a stable `created_at, id` tie breaker, and display an honest UTC/calendar convention. Rate and accuracy histories must explicitly state different origins; preserve recorded values and avoid inferring a rating from estimated Elo. For date-specific insights, require `timezone` only for presentation boundaries, store canonical UTC instants.

### F7 — P2 confirmed functionality gap: private MCP cannot read aggregates or cite pattern evidence

**Evidence:** `integrations/mcp/core.mjs:42-55,105-116` advertises only `list_games` (maximum 100), `get_game`, analysis/review tools, and import tools. It exposes no Insights or cohort read tool. The existing MCP README `integrations/mcp/README.md:16-18` acknowledges the 100-game listing cap. Coaches using account-scoped MCP cannot reproduce a lifetime pattern from these calls without manually paging other REST routes or sampling recent games.

**Action (MCP + platform owners):** Add *read-only* tools over authenticated Patzer REST analytics, never direct SQLite, external provider or paid inference. A suggested versioned, additive contract (illustrative, not implemented):

```json
{
  "schema_version": "insights.v1",
  "as_of_utc": "2026-12-08T00:00:00Z",
  "scope": {"owner": "authenticated", "date_from_utc": null, "date_to_utc": null},
  "metric": "opening_result_score",
  "cohort": {"source": "chesscom", "eco": "C20", "player_color": "white"},
  "coverage": {
    "saved_games": 23, "eligible_games": 21, "known_results": 18,
    "current_analyses": 5, "measured_accuracy_games": 4
  },
  "summary": {"wins": 9, "draws": 3, "losses": 6, "score_pct_known_results": 58.3},
  "provenance": {"scoring_version": 10, "opening_origin": "pgn_or_curated", "utc_days": true},
  "evidence": [{"game_id": 123, "ply": 21, "kind": "opening_mistake"}],
  "truncated": false
}
```

**Contract discipline:** Values above illustrate the *shape*, not observed account data. Define `get_insights_overview` (optional UTC range/source/time-class, explicit coverage), `compare_game_cohorts` (whitelisted opening ECO/side, time-class, source, provider+opponent and month; bounded groups), `list_mistake_evidence` (bounded, provenance-verified game/ply/FEN/best move and lesson target), and `get_rating_series` (Glicko pool + source). Each accepts a strict schema with fixed enum filters, max groups/examples, pagination cursor or bounded range, null on insufficient evidence, `method_version`, `sample_size`, and `as_of_utc`. All fetches remain account-scoped using existing authenticated APIs; return no other users' private PGNs, credentials, or unvalidated/uncurrent analysis. Include review-game links/IDs only for owned games. A model may *explain* those facts through existing private coaching, but deterministic server results are authoritative.

### F8 — P2 suspected scale risk: every Insights request parses all verified move JSON

**Evidence:** `insightsV2.ts:132-143,198-276` uses a streaming SQL iterator (good bounded row memory) but deserializes every current analysed game's `moves_json` every request, O(total stored player plies). `insightsV2.ts:81-91` retrieves the complete local rating history into memory and over the wire; `web/src/lib/ratingHistory.ts:15-59` reduces only plotted SVG points after transfer. Existing `server/test/platform-backend-scale.test.ts:37-44,97-107` uses 20,000 games/5,000 current analyses, but with `moves_json='[]'`; it does **not** establish latency or allocations with realistic 50–150-ply games.

**Action (platform/performance owner, after measurement):** Benchmark authenticated read-only Insights with disposable full-move fixtures and `EXPLAIN QUERY PLAN`; record P50/P95 time, response bytes and peak memory. If needed, persist keyed, incrementally updated **deterministic** rollups per user/game-analysis generation plus scoring version, with invalidation on new analysis, revision, deletion and importer updates. Make snapshots reconciliable to raw SQL totals; retain current no-truncation behavior. Do not assert a production bottleneck without benchmark evidence.

### F9 — P3 coverage limitations to document before claiming richer intelligence

- **Opponents:** `server/src/routes/games.ts:170-201` correctly restricts online identity to source-qualified Chess.com/Lichess usernames; current Insights v2 has **no opponent cohort** (`insightsV2.ts:285-309`). Reuse the provider-qualified identity, separate anonymous/non-provider games, and only cross-match by explicit stable ID. A local PvP counterpart is `opponent_user_id`, not an online username; see `server/src/db.ts:44-59` and `server/src/routes/players.ts:106-140`.
- **Rating trends:** `server/src/ws/play.ts:1148-1221` writes local **rated PvP Glicko** history; `insightsV2.ts:79-91` reads it. Chess.com/Lichess imports do **not** thereby establish a Patzer Glicko rating trend. Label the existing origin, provisional confidence, and sparse samples; only propose provider rating snapshots through a separately scoped data-source design. No prediction from game accuracy.
- **ECO confidence:** `server/src/chess/importOpening.ts:15-20` can retain a valid `[ECO]` PGN header even if curated position lookup does not agree; in that case it refuses a verified opening name. Grouped `insightsV2.ts:164-180` ECO cohorts do not surface which origin supplied the code. Expose provenance before ranking “weak repertoire lines”; do not assume all ECO codes are engine-confirmed.
- **Time pressure:** `server/src/routes/insights.ts:136-137` explicitly leaves clock-pressure classification as a placeholder. The archive's stored PGN and per-game clocks do not currently establish per-move remaining time for the full imported set. Avoid asserting a “time trouble” habit until provenance and clock coverage exist.

## Required metric/evidence rules

| Measure | Population/denominator | Null or low-evidence behavior | Audit trail |
| --- | --- | --- | --- |
| Lifetime record | All owned games with **recognized** W/D/L; present other/null outcomes separately | Score unknown when no recognized outcomes | Source, game ID, `result`, start type |
| Time-class results | Standard-start recognized W/D/L **within class** | Include separate unclassified/other count; no false losses | `time_class`, recorded `result` |
| Opening success | Standard-start ECO+player side, **known results only** for percentage; all `played` still reported | Unknown outcome excluded from score but visible in coverage | ECO source, `user_color`, game ID |
| Accuracy | Current-version, source-revision-matched analysis with known player side and numeric user score | NULL, no average, show `accuracy_games`; never use other side | Scoring version, source hash/revision, analysis generation, depth |
| Phase accuracy | Current analyses whose phase score has valid bounds for known side | NULL with zero `phase_samples` | Engine phase boundaries and score source |
| Mistake rate / recurring kind | Eligible **user moves** and **distinct eligible games**; motif dedup per game | Low n is “not enough evidence,” not “never happens” | Verified game/ply/FEN, engine verdict and motif reason |
| Recent accuracy trend | Latest at most 50 **measured** games ordered by (end time, ID) | 1 point is an observation, not improvement | Window, `sample_games`, date UTC, method version |
| Rating trajectory | Actual rated **local PvP** entries, per Glicko time class | Sparse/provisional labels; no cross-provider averaging | Rating source, prior/after, RD and date with `Z` |

**Cohort comparison acceptance:** Report wins, draws, losses, known results, analyzed games, accuracy games and missing/unverified games **in the same cohort**. A 3/3 clean sample may be shown descriptively but must never outrank an 80-game sample as proof of skill without a minimum-support rule. Opponent cohorts must use a provider+normalized identity or local `opponent_user_id`, never unqualified display names. Avoid silently excluding unattributed/partial data from coverage counts.

## Acceptance tests proposed (not executed)

1. **F1/F2 provenance + integrity:** In a disposable DB, seed one valid current analysis, one missing hash, one stale source revision, one zero-generation row, a NULL `user_color`, a second user's row, and malformed phase/move JSON. Confirm identical current/attributable coverage in Insights/coach/tree/trainer, no false White/Black metrics, no crash, no cross-user leak, no stale pattern after a source revision or new analysis. Assert idempotent regeneration and correct memory-cache invalidation. Include Black-to-move custom FEN and zero-ply controls.
2. **F2 population:** Import several legal standard-start PGNs without analysis, and a reviewed subset. Verify tree played branches use **all** matching PGNs, move evaluations are NULL/absent for unanalysed or unverified ones, trainer flaw markers only use current validated moves, and tree/header coverage matches all-ECO summaries where applicable.
3. **F3/F5 denominator:** Unknown/null result in an ECO cohort, known W/D/L, unknown player side, known result but null accuracy and stale analysis; assert `played`, `results_known`, `other_results`, `analyzed_games`, `accuracy_games`, scores, and Home-vs-Insights scope labels. Verify sample counts cover the exact displayed average.
4. **F4 repeat evidence:** Three errors in one game must **not** be called three recurring-game failures; same verified motif across three games may qualify with count, denominator and reproducible game/ply examples. Confirm overlapping categories don't double-count affected games; legal tactic, missed mate and positional error controls remain distinguishable.
5. **F6 ratings/time:** Run parsing under `TZ=UTC`, `TZ=Asia/Dubai`, and `TZ=America/Los_Angeles` across midnight and DST boundaries; assert canonical server instants and stable graph order for identical-second rating entries, while UTC activity-grid tests remain unchanged.
6. **F7 MCP security/contract:** Schema validation rejects arbitrary SQL/user IDs/unbounded `limit`, prevents cross-account enumeration, returns declared coverage and version, matches REST calculations, and restricts evidence to owned proven games. No write, external AI request, or inference is required for read tools.
7. **F8 performance:** Re-run the existing 20k-game-scale scenario with realistic full move JSON, recorded P50/P95 and allocation budgets, bounded response and no silent history cutoff; compare any cache result to a full raw-recalculation oracle after source edits, deletions and a rescore.

Existing, **not run here**, regression suites relevant to the above include `server/test/{insights-full-history,insights-time-class-coverage,insights-move-quality,insights-opening-phase-label,insights-personal-practice-cta,platform-backend-scale,coach-coaching}.test.ts` and `web/src/lib/{ratingHistory,insightsActivity}.test.ts`. Resolve missing local dependencies only in an approved, isolated verification environment; no production data or external provider is required.

## Suggested small implementation batches and ownership

1. **Batch A — evidence parity (P1, backend/coaching/openings; analysis interface owner reviews):** Shared account/source/revision/generation gate and resilient decoder; correct player-side attribution; protect coach memory and opening tree/trainer; update tests/fixtures and cache invalidation. Acceptance: no stale/legacy/unknown-side analysis participates in personal learning anywhere, and verified current scores remain unchanged.
2. **Batch B — denominator and coverage (P2, platform API + web):** Additive `results_known`, `other_results`, opening `accuracy_games`, and explicit eligible/analysed/measured source labels. Populate the repertoire from all legal owned standard-start games. Acceptance: recognized-result percentages and game counts reconcile, with no silent exclusion or false zero.
3. **Batch C — deterministic patterns/cohorts (P2, chess intelligence + coach/web):** Shared immutable evidence rows, per-game motif de-duplication, minimum support thresholds, honest comparison across ECO/color, time-class, source and provider-scoped opponent. Use existing `moveMotifs`, `phaseFor`, opening trainer and personal-puzzle eligibility; no new model service. Acceptance: a ranked recommendation links to an owned verifiable example and can be recomputed from stored current game evidence.
4. **Batch D — MCP contracts (P2, MCP/platform):** Read-only, scoped, bounded versioned aggregate/cohort/evidence tools; no server-side engine work on an analytics read. Acceptance: payload parity with REST, privacy tests, schema caps, no cross-account access.
5. **Batch E — temporal clarity + scale (P2/P3, ratings + performance owners):** Canonicalize UTC timestamps, annotate Glicko-only provenance and chart samples; benchmark full-move load before deciding on incremental snapshots/indexes. Acceptance: timezone tests and measured latency/memory regression budgets agreed with owner.

**Compatibility and migration risks:** Keep existing `/api/insights/v2` fields and legacy taxonomy keys stable; additive versioned counts should not break current pages or private MCP clients. Correcting opening/coach gates can temporarily reduce analyzed counts or scores because legacy caches lack proof; show that as **coverage loss**, never silently reclassify old caches as verified. Replaying PGNs and building all-game trees increases CPU until measured/optimized; bound analysis JSON parsing and heavy aggregation without truncating lifetime denominators. Do not bulk reanalyze, rewrite game PGNs, invalidate production history, regenerate paid prose, or deploy automatically. If a persisted summary/cache is later introduced, invalidate it transactionally on source revision, analysis generation, rescoring and game deletion, and reconcile against a read-only query before cutover.

**Final verification status:** Audit-only source review and the two offline reproducibility probes completed. Application Vitest was **blocked by absent installed dependencies** (`vitest: not found`); no application test pass is claimed. No production DB, accounts, network API, Stockfish or AI inference were used.
