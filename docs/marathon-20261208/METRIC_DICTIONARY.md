# Canonical metric dictionary (F5 / PZ-034)

Counts are private to the authenticated owner and one query snapshot. No inference or engine invocation is needed for these reads. `currentUserAnalysis.ts` and `personalAnalysisSummary.ts` provide shared exact-byte/source/generation admission; `insightsCohort.ts` owns the standard-start metadata selection and rates. A stale or malformed analysis never contributes measured values. Zero samples means unavailable (null, not zero accuracy).

| Metric | Definition and wire fields |
|---|---|
| saved_total | Every selected saved game row, regardless of result, actor, analysis or PGN validity. Home `saved_total`; Insights/cohort `coverage.saved_total`. |
| standard_start | `coverage.no_recorded_custom_start`: selected games with `start_fen IS NULL`. This metadata scope is not a proof of legal replay. Opening exposure separately checks legal replay and standard initial board; `opening_population.legal_replay` is that stricter denominator. |
| known_result | Recorded win/draw/loss only; other/null results excluded from score denominator. Home `results_known` uses all starts, Insights/cohort `coverage.known_result` uses no-recorded-custom-start. |
| player_color_known | Explicit white/black metadata in eligible games. Unknown never inferred from names or PGN. |
| current_analysis | Eligible rows admitted by source/generation/epoch, current scoring version, validated complete legal move representation and exact evidence bytes. Stored rows are a separate count; `unverified_analysis` is stored minus admitted; `missing_analysis` is eligible minus stored. |
| measured_player_accuracy | Current admitted games with attributable player side and sufficient scored non-book/non-forced choices; average over measured game accuracies, not all saved games. Home `accuracy_games` includes all starts; Insights/cohort `coverage.measured_player_accuracy` excludes recorded custom starts. |
| valid_analyzed_moves | `coverage.evaluated_actor_moves`: admitted evaluated moves of known player side, including evaluated book/forced classifications. Not the count of eligible accuracy choices or tactical opportunities. |
| identified_opponent | Provider-qualified Chess.com/Lichess username or local PvP opponent ID in eligible games; no inference for anonymous/unqualified players. |
| eco_recognized | Syntactically valid stored ECO code among eligible games, not a verified variation. Separate legal replay and curated-prefix/header-only/unknown provenance counts accompany opening groups. |
| phase accuracy | `phase_measurements` nullable percentage with exact measured-game sample for each phase. Opportunity moves count evaluated player plies in that phase; opportunity games count distinct eligible games with any such move. No other opportunity denominator is invented. |
| pattern evidence | Distinct affected games, eligible measured actor games, tagged moves and eligible actor moves, at most ten stamped examples; different categories may overlap. The legacy missed_mate key is a classifier miss, with a separate legal saved mating-line witness count. A mating PV is not a forced mate proof. |

Home intentionally includes custom starts; Insights, filtered cohorts, opening and pattern projections state their narrower scope. Opening scores use only known W/D/L in legal standard-start groups with known side; measured accuracy has its own denominator. Latest-50 accuracy chart is not lifetime average. Rating series uses local rating history, UTC timestamps, total counts and bounded extrema/endpoints. Consented MCP reads use the same server Insights/cohort projections and never add training credit.

The UI reports these populations and samples with the corresponding metric (Home, Insights coverage/phase/time-class/opening panels, filtered cohort and analysis coverage links). Legacy scalar fields retain compatibility; nullable coverage and phase measurements are authoritative for unavailable samples. These are descriptive measurements, not skill, mastery or causal improvement claims.
