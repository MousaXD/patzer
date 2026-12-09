# Master backlog — independent Patzer marathon

Baseline `f94e34df86d0700e1376b85d8a35aff76a5e73b9`; audit integration `cbdfd5f`. Canonical IDs below consolidate eight audits; aliases preserve source traceability. C = source-confirmed/confirmed narrow probe, S = suspected or runtime impact unmeasured, C/S = mixed. No P0 established by the audits. Every item starts OPEN; implementation and verification require recorded evidence. Dependencies are canonical PZ IDs (digits only). The audit documents contain exact source paths, test fixtures and reproduction steps; acceptance below is a concise gate, not a substitute for their detail.

| ID | Priority | Evidence | Phase | Owner | Audit aliases | Dependencies | Status | Acceptance |
|---|---|---|---|---|---|---|---|---|
| PZ-001 | P1 | C | 1 | Chess actor | R01 T01 | - | IN PROGRESS | Black-first moments, personal puzzle selection, stats, coach and UI actor use actual FEN/replay; preserve ply IDs; verify both colors and legacy derived data. |
| PZ-002 | P1 | C | 1 | Score boundary | SF-01 | - | IMPLEMENTED | Coach adapter converts STM cp/mate to White exactly once; production fake-UCI Black/White and mate controls. |
| PZ-003 | P1 | C | 1 | Score boundary | SF-02 | - | IMPLEMENTED | Reject absent/malformed scores at bot and puzzle boundaries; terminal mate zero distinguished, no false draw or accepted alternative. |
| PZ-004 | P1 | C/S | 1 | Evidence | R03 M03 | 001 | IN PROGRESS | Strict evidence shape and source/generation snapshot gate on persist, detail, cache and report; synthetic corruption, ABA and two-connection negatives. |
| PZ-005 | P1 | C | 1 | Evidence | R02 SF-05 | 004 | IN PROGRESS | Actual engine/build/options, per-ply coverage and explicit perspective; cache mismatch and legacy unknown policy; no fabricated origin. |
| PZ-006 | P1 | C | 1 | Coach evidence | F1 REL-07 | 001 004 | IMPLEMENTED | Coach memory current verified source, known side, resilient parsing and invalidation; no stale personal claims. |
| PZ-007 | P1 | C | 1 | Opening evidence | F2 T03 REL-07 | 001 004 | IMPLEMENTED | Opening accuracy/branches current validated source and exact FEN; unknown color null, malformed JSON tolerated; all-game population tracked in PZ-027. |
| PZ-008 | P1 | C | 1 | Persistence | REL-01 | - | IMPLEMENTED | Atomic stable bot finalization; durable acknowledged moves, stale-controller fence, recoverable terminal and exactly-one receipt under injected failure. |
| PZ-009 | P1 | C | 1 | Persistence | REL-02 | - | IMPLEMENTED | Atomic challenge pair and finalization+ratings, stable reciprocal IDs, restart and deletion guards; fault/retry tests. |
| PZ-010 | P1 | C | 1 | Auth/WS | REL-03 | - | IMPLEMENTED | Revocation, idle/expiry and account identity checked at mutation/private send incl async boundary; two sessions/accounts. |
| PZ-011 | P1 | C | 1 | Auth/WS | REL-04 | - | IMPLEMENTED | Validated bounded WS envelope incl null, arrays, oversize and errors; socket survives invalid input; bounded resources. |
| PZ-012 | P1 | C | 1 | Auth | REL-05 | - | IMPLEMENTED | Issue/spend recovery token and credential/verification/revocation atomically; prevent login race; admin patch all-or-nothing; injected failure. |
| PZ-013 | P1 | C | 1 | Plan | T04 REL-06 | - | IMPLEMENTED | One transactional goal closure before expiry, restart/regenerate/seed idempotency, fixed window and no blind retro-awards. |
| PZ-014 | P1 | C | 1 | MCP | M01 | 010 012 | IMPLEMENTED | Immutable single-owner binding and revocable delegation; A/B isolation and mismatch/rotation controls; no password re-login after revocation. |
| PZ-015 | P1 | C | 1 | MCP | M02 | 014 | IMPLEMENTED | Read-only default and server-side enforced capabilities; opt-in writes/compute, local-only, completed-game gating; no live competitive assistance. |
| PZ-016 | P1 | C | 1 | MCP | M03 | 004 014 015 | IMPLEMENTED | Minimize list/detail (no notes/prose default), bounded projection with explicit evidence status and score perspective; hostile text/corruption tests. |
| PZ-017 | P1 | C | 1 | Training | T02 | 003 | IMPLEMENTED | Neutral engine/busy/network/stale alternatives; actual UCI/step persisted; no penalty on unavailable evidence. |
| PZ-018 | P1 | C | 1 | Opening saves | T05 REL-07 | - | IMPLEMENTED | Acknowledged and retryable miss/review saves, stable operation IDs and transactional dedup; lost ack, queue full, account switch. |
| PZ-019 | P1 | C | 2 | Engine broker | SF-03 PF-02 | 003 | IN PROGRESS | Global process/thread/hash limits, priority for timed play, bounded queues, cancellation/dedup; all entrypoints instrumented. |
| PZ-020 | P2 | C | 2 | Engine lifecycle | SF-04 SF-06 | 019 | IN PROGRESS | Timeout invalidates and reaps child; safe next-request lazy restart; fake late-ready/crash and ordered queue. |
| PZ-021 | P2 | C | 2 | UCI parser | SF-07 | 003 | IMPLEMENTED | Reject fractional/nonterminal zero mate and malformed outputs; accept actual terminal evidence; legal PV regressions. |
| PZ-022 | P3 | S | 2 | Engine cleanup | SF-08 | 019 020 | IMPLEMENTED | Prove PID exit before release after forced kill; bounded non-cooperative subprocess test. |
| PZ-023 | P2 | C/S | 2 | Search history | R05 | 005 | IN PROGRESS | Compare FEN vs history-aware UCI and claimable vs actual terminal draws; bounded history, no unnecessary external disclosure. |
| PZ-024 | P2 | C/S | 2 | Classification | R06 | 005 019 | IN PROGRESS | Paired same-root/child budget and book/custom-FEN fixtures; classify only supported evidence, no unvalidated thresholds; independent holdout before empirical claims. |
| PZ-025 | P2 | C | 2 | Accuracy | R04 | 004 | IN PROGRESS | Expose counts/availability per color/phase; actual 0 distinct from no eligible; test all-book and forced asymmetric cases. |
| PZ-026 | P2 | S | 3 | Review source | R07 | 004 005 | IN PROGRESS | Synchronously gate UI by exact source+generation and before/after FEN; same-game refetch A/B, late responses, notes unaffected. |
| PZ-027 | P2 | C | 4 | Opening population | F2 T03 U6 | 007 | OPEN | All legally replayable standard-start games inform frequencies; validated analysis only for errors/accuracy; explicit exposure/known/measured coverage. |
| PZ-028 | P2 | C/S | 3 | Notes | R08 | - | OPEN | Note-specific revision/CAS and conflict draft recovery, no analysis invalidation; two-session and retry tests. |
| PZ-029 | P3 | C | 3 | Review navigation | R09 | 004 026 | OPEN | Verified starting score, graph/keyboard/export bytes, correct flip, responsive and branch source; preserve board-first. |
| PZ-030 | P1 | C | 3 | Review identity | U1 | 001 004 | IN PROGRESS | Nullable player identity end-to-end; neutral board fallback, no personal phase/coach attribution. |
| PZ-031 | P1 | C | 3 | Deterministic coach | U2 | 002 004 | OPEN | Expose facts-only explanations/report without model, optional model clearly labeled and no automatic external inference. |
| PZ-032 | P2 | C | 4 | Opening denominators | F3 U6 | 027 | OPEN | Known W/D/L only for score, separate unknown and accuracy sample; null for none; REST/UI parity. |
| PZ-033 | P2 | C | 4 | Weakness patterns | F4 U7 | 006 004 | OPEN | Distinct affected/eligible games, tagged moves/opportunity counts and bounded verified examples, honest support, actionable practice. |
| PZ-034 | P2 | C | 4 | Metric coverage | F5 U6 | 025 032 | OPEN | Canonical scope/eligibility dictionary, current valid measured counts and cross-screen labels incl all saved and standard starts. |
| PZ-035 | P2 | C | 4 | Rating dates | F6 | - | OPEN | Explicit UTC ISO and stable tie-break; test UTC/Dubai/LA DST; label local rated PvP source. |
| PZ-036 | P3 | C | 4 | Cohorts | F9 | 034 | OPEN | Provider-qualified opponent cohorts, rating origin, ECO provenance, no unsupported clock-pressure claims. |
| PZ-037 | P2 | C | 5 | Puzzle quality | T06 | 001 003 004 024 | OPEN | Verified exercise type and bounded confidence, deterministic due-first diversity and quality tests; no invented uniqueness. |
| PZ-038 | P2 | C | 5 | Alternative replay | T07 | 017 037 | OPEN | Distinguish alternative position solved vs verified line completed; actual board and terminal/draw/mate cases, no false completion. |
| PZ-039 | P2 | C | 5 | Retention/events | T08 T11 | 017 018 | OPEN | Append-only versioned idempotent attempts, validated vs self-reported distinction, monotonic study-day, wider recall; preserve legacy rows. |
| PZ-040 | P2 | C/S | 5 | Daily assignment | T09 | 039 | OPEN | Stable per-day assignment/receipt with explicit timezone, midnight/travel/DST, separate rated/daily credit and preserve streaks. |
| PZ-041 | P2 | C | 5 | Learning loop | T10 | 013 033 037 039 | OPEN | Evidence-based objectives with fixed-window distinct events, direct links/filters, no causal improvement claims or loss of historic credit. |
| PZ-042 | P2 | C/S | 5 | Training account | T11 | 010 039 | OPEN | Account/day-scoped caches and stale mutation guards, lesson receipts; account switch in-flight negative. |
| PZ-043 | P2 | C | 6 | MCP aggregates | M04 F7 | 014 015 016 034 033 041 | OPEN | Filtered paginated list, bounded REST-derived lifetime/cohort/evidence/training/plan and blind prompts; owner parity and no write/compute on reads. |
| PZ-044 | P2 | C/S | 6 | MCP transport | M05 U3 | 014 | OPEN | Verified local stdio, runtime key distinguished from inference key, port/readiness/rollback/revocation and fake OS transport tests; cloud invocation only with proof. |
| PZ-045 | P2 | C/S | 6 | MCP RPC | M06 | 015 | OPEN | Bounded input/output/framing/queue/deadlines, cancellation, structured sanitized errors and no redirects, no duplicate side effects. |
| PZ-046 | P2 | C | 6 | MCP discovery | M07 | 043 045 | OPEN | Schema-dispatch parity and versioned capability/evidence, safe deterministic coaching workflows, untrusted text and fair play documentation. |
| PZ-047 | P3 | C | 7 | MCP wizard | M08 U8 | 044 | OPEN | Single flight polling, monotonic status, truthful local vs remote, clipboard fallback/live status, keyboard/responsive. |
| PZ-048 | P1 | C | 7 | Promotion a11y | U4 | - | OPEN | Focus enters/traps/restores on selection/cancel; both colors/orientation, keyboard/touch; no lost promotion/premove. |
| PZ-049 | P2 | C/S | 7 | Tabs and tree | U5 | - | OPEN | Shared roving tabs with named panels and URL/back, separate expand/select controls; keyboard tests. |
| PZ-050 | P2/P3 | C | 7 | Design/settings | U8 | - | OPEN | Accessible coach mode, semantic design tokens/light-dark, retain identity; contrast and responsive tests. |
| PZ-051 | P2/P3 | C/S | 7 | Training UX | U9 | 037 | OPEN | Honest empty/error/coverage and accessible keyboard board input; touch-size measurements and preserve blind practice. |
| PZ-052 | P1 | C | 8 | Auto-analysis fairness | PF-01 REL-08 | 019 | IN PROGRESS | Bounded retry/backoff and older-game progress with permanently failing recent games, no bogus completion. |
| PZ-053 | P2 | C | 8 | Durable analysis jobs | REL-08 | 004 019 052 | IN PROGRESS | Durable lease/source-bound receipts and restart recovery across sources; no unapproved bulk reanalysis or shallow stale overwrite. |
| PZ-054 | P2 | C | 8 | Import jobs | PF-03 PF-07 REL-09 | - | OPEN | Durable bounded queue/progress/month checkpoint and linked revision, fair shared fetch/retry admission, restart/unlink/ABA and dedup. |
| PZ-055 | P2 | C/S | 8 | Insights scale | F8 PF-04 | 034 | IN PROGRESS | Real-shape history timings/RSS/event loop/bytes; exact lifetime oracle, safe invalidation and bounded rating series. |
| PZ-056 | P2 | C/S | 8 | Library search | PF-05 | - | OPEN | Measure plans, Unicode literal search/count under load; only index if evidence, no account/semantics drift. |
| PZ-057 | P2 | C/S | 8 | Library rendering | PF-06 | - | OPEN | Profile 40/400/2000 cards, window or cap mounted pages preserving focus/scroll/filter/cursor. |
| PZ-058 | P3 | C | 8 | Static/explorer | PF-08 | 005 | OPEN | Measured safe immutable static cache and same-key explorer coalescing, abort/negative cache. |
| PZ-059 | P2/P3 | C/S | 8 | Training scale | T12 | 037 039 | OPEN | Realistic 100/1k/10k library and attempts, bounded candidate traversal without false exhausted state; cache source/version. |
| PZ-060 | P2 | C/S | 9 | Migration and backup | REL-10 | 008 009 012 039 054 | OPEN | Versioned additive migration/readiness, triggers/indexes/FK identity, online backup+restore with session revocation policy and interruption. |
| PZ-061 | P2 | C | 9 | Release engineering | REL-11 | 060 | OPEN | Exact-head release gates, reproducible native ABI and Stockfish, Docker isolated boot/old-volume and graceful bounded drain; no publish. |
| PZ-062 | P3 | S | 9 | Operational privacy | REL-12 | 010 014 | OPEN | Verify log masking and proxy/origin/cookie/OIDC boundaries with synthetic fixtures; no actual secrets. |
| PZ-063 | P1 | C | 10 | Independent certification | cross-cutting | 001-062 | OPEN | Independent reviewers verify all accepted gates, no-LLM journey, real-engine benchmarks, migration/recovery, MCP, accessibility and performance; no release claims without proof. |

Cross-cutting: preserve existing optional integrations and data; never introduce paid inference, public unauthenticated MCP, upstream sync, destructive migrations or automatic deployment. Historical audit observations are not current runtime proofs.


## Phase 1f implementation ledger supplement

- PZ-015: IMPLEMENTED, not VERIFIED. Exclusive local read, analysis and provider-bound public-import grants are now independently enforced through actual Hono routes and persistent stdio. Explicit consent, linked account epoch and revocation rechecks protect import commit; no claim of detecting external competitive play or instant reversal of an already issued provider request. Legacy cookie mode is cooperative, not scoped. Cloud and independent certification remain open.
- PZ-001/004/005: remain IN PROGRESS. Actor and source coverage, authenticated summary materialization and actual explicit NNUE tests improved; historical/all-consumer proof, evidence epoch admission at remaining async consumers, complete search provenance and independent coverage remain incomplete.
- PZ-019: process-local child ceiling and reserved live-play slot implemented. Thread/hash limits, queue fairness, cancellation/dedup across all entrypoints and multiple server processes are not yet certified.
- PZ-026/030: source-bound review rendering, account-specific queries, exact-FEN positions, delayed-response fences and nullable actor UI substantially implemented. Do not certify every route, legacy history, branch navigation or accessibility solely from the targeted React tests.
- PZ-055: fresh-process signed and unsigned full-ply benchmarks with exact corruption controls are now available; optional historical materialization costs measured separately. No 10k full-history RSS/event-loop/rating-series certificate yet.

Counts: 15 IMPLEMENTED, 7 IN PROGRESS, 41 OPEN, 0 VERIFIED (63 total). Status changes are narrow implementation assessments, not phase acceptance.

## Phase 1g/1h implementation ledger supplement

- PZ-001/004/005 remain IN PROGRESS: epoch fences, actual FEN actors, bounded v2 archive and explicit-NNUE cache proof materially improve admission. Still need independent full historical/all-consumer coverage, history-aware search and runtime identity evidence.
- PZ-015 remains IMPLEMENTED: narrower concurrency, revocation during body read, completed-result/actor checks and real stdio regression. No external competitive-game detection or cloud certificate.
- PZ-019/020 remain IN PROGRESS: process-local child/Threads/configured-Hash budget, live headroom, bounded live FIFO, timeout cleanup and restart improved. Broader shared fair scheduler, all-entrypoint contention/recovery and cross-process accounting remain open.
- PZ-021/022 IMPLEMENTED (not VERIFIED): actual malformed score/bestmove/terminal controls and pinned-engine legal PV regressions, non-cooperative child forced-kill exit proof before releasing reserved resources; real PID checks. Narrow implementation only, not full Phase 2 acceptance.
- PZ-024/025 IN PROGRESS: archived observed classifier inputs and independently measured bilateral accuracy; no matched-budget history-aware quality holdout, complete per-phase counts or full true-zero/forced-asymmetric gate yet.
- PZ-026/030/055 remain IN PROGRESS: epoch-aware source/UI, unmeasured/unknown handling, signed bilateral library summaries with exact corruption controls and 1k full-ply diagnostics. No exact lifetime admitted filter membership, independent aggregate oracle, 10k-scale or comprehensive browser/accessibility proof.

Counts: 17 IMPLEMENTED, 10 IN PROGRESS, 36 OPEN, 0 VERIFIED (63 total). No phase acceptance or remote operations authorized.


## Phase 1i local continuation

- PZ-001/004/005 remain IN PROGRESS: exact Black-first study start and new archive actor rejection, original browser session and evidence-epoch cancellation/receipt checks, v3 actual UCI history and candidate verification. Independent all-consumer/historical review, full runtime identity and long-trajectory proof remain outstanding.
- PZ-019/020 remain IN PROGRESS: single owner admission across HTTP browser/MCP routes, observed cancellation/transaction authority; not a global fair scheduler or durable recovery certificate.
- PZ-023 moves OPEN → IN PROGRESS: actual bounded local UCI prefixes and fresh-process raw-UCI history-vs-FEN comparison, matched root/child budget and claimable-draw distinction. Hosted position-only/unknown and pre-custom-start history remain explicit limits. Broader automatic draw semantics, independent review and long/mixed trajectory checks remain.
- PZ-024/025 remain IN PROGRESS: stronger ranked evidence, matched MultiPV and no fabricated missing-score swing; no threshold or independently curated classification-quality claim.
- PZ-055 remains IN PROGRESS: epoch/domain-bound compact evidence, independently cold library-first and lifetime oracle protocol, bounded rating chart retaining counts/endpoints/extrema. Production distributions, sustained concurrent percentiles, 10k-scale and full independent aggregate verification remain outstanding.
- PZ-015 remains IMPLEMENTED: scoped import authorization and legacy distinction unchanged; not externally certified. No status promoted to VERIFIED.

Total: 63 findings — 17 IMPLEMENTED, 11 IN PROGRESS, 35 OPEN, 0 VERIFIED. Original acceptance text retained.

## Phase 1j local continuation

- PZ-001/004/005 remain IN PROGRESS: correct bare-custom-FEN opening admission, impossible epoch/generation rejection, legacy epoch initialization without rewriting historical evidence, v5 exact-digest summary reuse, receipt-bound deferred analysis and actual v4 native node observations. All-consumer proof, complete runtime identity and independent verification still unmet.
- PZ-015 remains IMPLEMENTED, not VERIFIED: bounded actual consent bytes/UTF-8/time and same-snapshot import authority, stricter automatic-draw completion checks. Existing exclusive scope and transactional revocation protection preserved; no external detection or cloud certificate.
- PZ-019/020 remain IN PROGRESS: optional same-host/boot/PID-namespace SQLite resource reservations proven with separate real engine processes; controlled orphan identity remains charged until absence. Unknown attachment state fails closed. No universal owner-fair or distributed broker.
- PZ-023/024/025 remain IN PROGRESS: automatic draw history and new search telemetry, eight fixed legal raw-UCI cases, depths 8/12 and 30,000 requested nodes; actual Black missed mate classified. Independent label-quality dataset and full phase/coverage certification remain open.
- PZ-052/053 move OPEN → IN PROGRESS: durable auto-analysis sweep leases and bounded retry cooldown, oldest eligible and least-recently-served owner ordering, source/epoch/owner/token transaction fence, renewal/expiry and stale completion tests using two independent SQLite connections. Scope is the existing Chess.com background sweep, not universal job routing or sustained production fairness.
- PZ-055 remains IN PROGRESS: nonneutral independent numerical/replay aggregate oracle, rotation, corruption, exact ABA, bilateral and owner isolation controls. New and prior benchmark workloads are distinct; no sustained-load, 10k or diverse real-engine-score history certification.

Total: 63 findings — 17 IMPLEMENTED, 13 IN PROGRESS, 33 OPEN, 0 VERIFIED. Original acceptance criteria retained; no phase acceptance.


### Phase 1k checkpoint (status metadata unchanged)

Application `1d895ab3a4808dbbbf37b7f715d9d8ab20038e5a`. Original 63 backlog acceptance rows and all eight independent audit files are byte-for-byte unchanged. Status remains 17 IMPLEMENTED / 13 IN PROGRESS / 33 OPEN / 0 independently VERIFIED. Phase 1 is not certified. Partial work advances PZ-001/004/005/015/019/020/023/024/052/053/055; original acceptance criteria, dependencies, phases and ownership remain exactly as written above. See PROGRESS, BASELINE and REGRESSION_MATRIX for actual gates and failures. No independent acceptance inferred from local tests.

## Phase 1l checkpoint (status metadata unchanged)

Application `8b1b22288d3b919b9068c4265b74d04de73096a9`. Progress on PZ-001/004/005, 019/020, 023/024/025, 052/053 and 055: shared canonical pair admission, durable finished-game transactional receipt and restart recovery, owner/session/source fences, strict score checks and small real-score history diagnostic. Original acceptance criteria, phases, dependencies and ownership unchanged; no acceptance inferred from local implementation/testing. Original eight independent audit files and all 63 original backlog rows byte-for-byte unchanged. Ledger remains 17 IMPLEMENTED / 13 IN PROGRESS / 33 OPEN / 0 independently VERIFIED. Phase 1 is not certified.

See PROGRESS, REGRESSION_MATRIX and BASELINE for exact results and retained failures. Shared admission requires all participating processes to opt in, same local private SQLite ledger, same boot/PID namespace and compatible resource caps. Durable auto-import claims and new finished-game receipts remain separate queues; no universal fairness, cross-host broker, RSS enforcement, exact-once computation, or arbitrary process-crash recovery proof. Lease takeover fences completion but cannot establish a crashed child is absent; unknown pre-attachment stays charged. Default opt-out remains process-local. Historical games are not bulk-enqueued; invalidated/deleted pair sources cannot be silently reconstituted. No independent classifier label-quality certificate, all-consumer source/account-switch acceptance, 10k or sustained-load SLA, Node20/native ABI, isolated Docker old-volume restore, authorized cloud, or comprehensive accessibility/release certification. Disk 97%, swap in use; 1000 not rerun this phase (Phase 1k prior evidence retained), 10k deferred. Node22 and installed Docker daemon observed; no local Node20 or relevant built image found, no heavy image build/download attempted. No provider/paid inference/private game data, remote write, push, deployment or ordinary-checkout changes.

## Phase 1m checkpoint (status metadata unchanged)

Application `6b3793936f36be7a2a5ddbcf81b871d75c36d44b`. Partial evidence advances PZ-001/004/005, 010/015, 019/020, 023/024, 052/053/054/055 and observes PZ-049 accessibility gaps. Original acceptance criteria, dependencies, phases, owners and status rows retained exactly; no promotion solely on local evidence. Original eight independent audit files and all 63 original backlog rows byte-for-byte unchanged. 17 IMPLEMENTED / 13 IN PROGRESS / 33 OPEN / 0 independently VERIFIED. Phase 1 certification withheld.

See PROGRESS, BASELINE and REGRESSION_MATRIX for exact results, commands and failures. Unresolved: previous safety-blocked native pending-release / durable waiting / headroom operation did not land; no attempt to bypass it. v3 native ledger and five-second interactive/durable ticket wait unchanged; unknown pre-attachment stays charged. Native PID disappearance observed in original rerun, orphan/PID reuse/unknown fixtures synthetic, no evidence of recovery from unobserved native pre-attachment crash. No RSS enforcement or distributed cross-host broker. Durable claim expiry fences writes, not proof of remote I/O or native child exit. Application DB-local two-claim fairness assumes participating processes and monotonic game IDs, finite older ready work, bounded sweeps and healthy workers; no guarantee against continuous interactive traffic, expired/uncertain native resources or hostile/non-cooperating processes. Explicit ready history precedence can starve recurring fetch under endless arrivals; no unified provider/compute scheduling or exact-once upstream calls; no automatically replayed interactive requests. All-consumer source/account-switch acceptance, independently representative classifier quality, lifetime filters, accessibility and scale SLA not met. Node 22.23.2 only; no installed Node20 or relevant local Docker image identified. 97% disk, 16 GiB free, swap pressure; no heavy downloads/build of alternative ABI or isolated old-volume Docker restore, no 1k rerun this phase (prior evidence retained) or 10k workload. No authorized cloud/deployment or independent external verification; no push, deploy, paid inference, actual upstream import traffic, production data or ordinary checkout modifications.

## Phase 1n checkpoint (status metadata unchanged)

Application `7f5c90ba3574cb9f3cb956cee65e89b932131f32`, incorporating `c2ff4458d3ff77b3cf8ca9d4fb18c3e0a93d57d5`. Original acceptance rows, owners, dependencies, phase mappings and status metadata remain unchanged: 17 IMPLEMENTED / 13 IN PROGRESS / 33 OPEN / 0 independently VERIFIED. Reassessment of the original Phase 1 and dependent platform scope:

- PZ-001/004/005/023/024: v11 reconciles root/child contradiction without relaxing score or exact-byte provenance admission. Actual depth 8/12 public historical diagnostics classify Réti 8...Nxe4 as blunder despite rank-one recommendation; four games, 205 plies, eight owner rows per depth. Published direction comparisons 10/15 and 12/15; retain disagreements. Full representative independent label adjudication and all-consumer actor/source coverage remain open.
- PZ-008/009/010/015/016/017/018: preserve transactional completion and original-session/owner/link/source guards, paired rollback and existing local browser/MCP tests. No independent acceptance inferred from implementation or regression runs.
- PZ-019/020/022/052/053: recheck durable lease at completion, paired rollback, cross-process SQLite claims and existing shared native tests. Five-second shared native wait, unknown pre-attach charge, weighted play reserve and opt-out remain unchanged; earlier safety-blocked native operation not attempted by another route. No cross-host resource broker, enforced RSS headroom, universal owner-fair admission or arbitrary crash proof.
- PZ-049: repair Training/Openings tabs, separate opening-tree selection and expansion; real browser keyboard/ARIA fixture pass. Full assistive-technology, mobile, contrast, history/back and all-screen accessibility coverage not established.
- PZ-054: persistent alternating Chess.com background lanes, bounded two-month slices, durable receipts/cumulative progress, transient backoff and restart recovery; per-provider pumps, original linked-incarnation/session authority. Same-provider Lichess work remains non-preemptive, manual recent and all-source scheduling not universally fair; no real provider/network SLA or exactly-once fetch guarantee.
- PZ-025/026/027–048/050/051/055–059: remaining phase/coverage, account-switch and exact lifetime filtering, broader review, training/insights, UX and sustained-load requirements stay in scope; bounded diagnostic results do not satisfy 10k or production scale.
- PZ-060/061/062/063: local migration/release/security evidence only; no Node20/native ABI, isolated Docker old-volume restore, authorized cloud/deployment, independent release or Phase 1 certification.

See REGRESSION_MATRIX, BASELINE and PROGRESS for exact gate outcomes and retained failures. No audit acceptance row is rewritten to reflect partial progress; no push or deployment.

## Phase 1o checkpoint (original acceptance rows unchanged)

Partial implementation advances provider admission/cooldown, bounded history restart accounting, durable analysis contention, request/session/link fences, Training/Openings navigation and accessibility, and diagnostic coverage. Reassess PZ-001/004/005/019/020/023/024/049/052/053/054/055 against evidence, not completion claims. Remaining: universal starvation-resistant weighted compute/provider scheduling; sustained interactive contention and long slice bounds; native teardown failure and abort races/unknown reservation recovery; all-consumer source and account incarnation/evidence fencing; independent representative scoring labels; comprehensive accessibility/assistive technology; scale, Node20/native ABI and isolated Docker old-volume recovery; independent external verification. Retain ledger 17 IMPLEMENTED / 13 IN PROGRESS / 33 OPEN / 0 independently VERIFIED. Phase 1 certification withheld. See REGRESSION_MATRIX for actual checkpoint gate results; prior results are not current certification.


## Phase 1p checkpoint (original acceptance rows unchanged)

Partial PZ-004/027/032/034/035/048/049/054 advancement: byte-exact import enrichment, bounded/cancellable provider stream and capacity deferral, compatible history candidate selection, replayable opening exposure independent of analysis, explicit known-result and measured-accuracy denominators, UTC rating date normalization, actual promotion keyboard focus/rollback and Training/Openings browser evidence. Keep all original acceptance rows/status metadata unchanged: 17 IMPLEMENTED / 13 IN PROGRESS / 33 OPEN / 0 independently VERIFIED. PZ-028 note revision/CAS and concurrent draft resolution still open (last-writer-wins identified). All earlier unresolved native containment, cross-source fairness, source/account coverage, independent scoring labels, complete lifetime scope, sustained-load, accessibility and deployment gates remain. See REGRESSION_MATRIX for observed tests, not independent acceptance.


## Phase 1q checkpoint (original acceptance rows unchanged)

PZ-028 partial advancement: note-specific CAS/revision/floor, two-session conflicts, idempotent retry, draft/source/account fencing, localized explicit recovery UI and legacy migration. Targeted 189/189 on exact final candidate; final frozen evidence in REGRESSION_MATRIX. Preserve 17 IMPLEMENTED / 13 IN PROGRESS / 33 OPEN / 0 independently VERIFIED and all original audit rows; local implementation and test passes are not independent acceptance. Remaining Review navigation/export, actor coverage, deterministic coaching, lifetime Insights and training/MCP/UX/scale/runtime gates, plus previous unresolved native containment and independent verification, remain in scope.


## Phase 1r — saved-evidence coaching and review navigation

Partial PZ-029/030/031/037/042 progress: saved evidence coach and local report, starting-position score/timeline navigation, actual mover and nullable identity, exact saved practice source. Still open: live Play external inference policy, all-consumer account-switch coverage, independent classifier calibration, full neutral report and broader practice quality/retention. Original 63 rows unchanged (17 IMPLEMENTED / 13 IN PROGRESS / 33 OPEN / 0 independently VERIFIED).


## Phase 1s — practice retention and lifetime coverage

Partial PZ-032/034/038/039/041/042 advancement: outcome-independent measured time-class coverage; practice events and legacy displacement archive, idempotent receipts, monotonic per-puzzle day, exact canonical sequence vs self-report, fresh-queue vs historic credit separation, account/source guards, fixed-window distinct objectives. Local focused and full regressions plus actual authenticated browser/migration evidence; not independent acceptance. Remaining: alternative replay proof and terminal cases, stable timezone daily assignment and separate daily/rated credit (PZ-040), wider recall, direct goal links/filters and evidence of learning, all-consumer account/session guards, complete metric dictionary/cohorts, native containment and cross-source fairness, MCP parity, independent scoring and accessibility verification, sustained-scale and runtime/deployment compatibility. Retain 17 IMPLEMENTED / 13 IN PROGRESS / 33 OPEN / 0 independently VERIFIED; original rows unchanged.


## Phase 1t — daily assignment, alternative evidence and learning aggregates

Persist account study timezone and daily assignment snapshot/cutoff; separate rated attempt and daily completion, operation receipts and atomic writes. Verify actual canonical/terminal mating tactics lines; alternative personal proof binds exact owner/source/generation/epoch/operation and played line, distinguishes legal terminal and bounded engine estimates, rejects clearly inferior estimates and abstains on saturated nonmate evidence against a winning mate. Preserve legacy self-reported evidence and records. Share existing Insights and practice functions through bounded opt-in local MCP learning read; existing grants remain restricted and no assignment, goal seed, engine or model work is initiated. Legacy validation uses bounded legal multiplicity with exact replay intact; complete provenance validation unchanged.

Partial PZ-024/034/037/038/039/040/041/042/043/046/055 advancement; no independent acceptance. Fixed first study timezone across travel; no calendar settings change yet; previous-day assignment grace; stale catalog rejected; no comprehensive recall schedule or all-consumer day/actor fences. Receipt proof depends on installation key and is not proof of unaided recall or minimax equivalence. MCP cap refuses larger histories (2,000 games, 300 analyses, 32 MiB evidence, 5,000 rows per checked table, 64 KiB result), no cloud, full cohort/plan/blind prompt parity or complete transport verification. All earlier native containment, fairness, independent classifier/UX/scale and runtime blockers retained; no previously blocked native operation, main merge, deployment, production data, live upstream or prohibited heavy 10k workload. Original 63 rows unchanged, 17 IMPLEMENTED / 13 IN PROGRESS / 33 OPEN / 0 independently VERIFIED.


## Phase 1u — connected learning objectives

Exact owner-scoped Review-to-Training target with game/ply/revision/generation/epoch admission in a read snapshot; stale or unavailable target never silently substitutes a different exercise. Explicit selected-position practice preserves existing counted-event/receipt rules. Opening objective links to owner-scoped legal historical repertoire filtered by stored ECO and player side; this population is not the weekly goal denominator. Distinct rated and daily successful tactics union by puzzle ID and fixed goal time window, including a daily success after earlier rated failure. Bounded explicitly consented MCP learning read includes existing active goal progress via shared computeProgress, without auto-seeding or completing goals; no private title/description returned, refuse more than 20 active goals or metadata over 4096 bytes rather than silently truncating.

Partial PZ-029/037/039/040/041/042/043/046/049/051 advancement. Original ledger 17 IMPLEMENTED / 13 IN PROGRESS / 33 OPEN / 0 independently VERIFIED unchanged. No independent acceptance. No proof of unaided recall, comprehensive retention schedule, timezone settings change, full lifetime cohort/blind-prompt or cloud/transport parity, all-consumer account/day fences, universal native process containment/enforced RSS, cross-provider fairness, independent representative classifier calibration, comprehensive assistive technology, 10k engine-scale or Node20/native ABI/old-volume Docker recovery. Host remains 97% disk utilization; no prohibited native lifecycle operation, heavy 10k workload, real provider traffic, production data, main merge or deployment. Phase 1 and overall certification withheld.


## Phase 1v — revisioned study calendar and durable recall

Revisioned settings receipts and scheduled timezone changes after both local midnights, including skipped-date semantics. Opt-in personal/tactics/opening recall, 1/3/7/14/30-day intervals, immutable rated first attempts, exact personal evidence/study offers and replay of committed receipts after reanalysis; retained opening observations distinguish first wrong answers and assisted retries. Shared retention summaries in Insights/MCP and distinct verified tactics recall credit for goals. Reuse canonical root legality only after exact source trajectory comparison.

Partial PZ-039/040/041/042/043/050/051/055 advancement; original ledger 17 IMPLEMENTED / 13 IN PROGRESS / 33 OPEN / 0 independently VERIFIED unchanged. Combined expanded migration/browser-probe edit was blocked by tool safety restriction and not retried; existing probes passed, but new Settings journey and targeted recall migration/restart are not independently verified. Opt-in schedules do not establish unaided recall, complete alternative legal solutions or mastery. Standalone native/import/historical gates retain previous revision evidence, not fresh 1v results. No blocked native lifecycle action, heavy 10k workload, production data, main merge or deployment. Phase 1 and overall certification withheld.


## Phase 1w — distinct-game evidence and blind practice prompts

Distinct affected and eligible games, tagged and measured actor moves, measured phase opportunity counts, bounded admitted examples and exact practice links; recurrence recommendation requires three distinct affected games and a matching exercise. Existing taxonomy keys preserved with explicit non-mate/non-material proof semantics. Signed summary domain v7 invalidates previous projections, exact evidence digest unchanged; reuse admission-proved legal first root for exercise availability. Consented local MCP learning grant adds blind explicit game/ply prompt with revision/generation/epoch rejection on stale evidence, exact opaque source/day reference, no scores, answers, played move, names, notes, writes or engine work. Aggregate pattern examples omit played SAN. Bridge validates required stamps and checks consent before forwarding. No reference-based reveal/write tool yet.

Partial PZ-033/034/037/043/046/051/055; all 63 original rows and eight audits unchanged, 17 IMPLEMENTED / 13 IN PROGRESS / 33 OPEN / 0 independently VERIFIED. Measured player moves include evaluated book/forced moves, not category-specific tactical opportunities; phase counts only where defensible. No proof of independent recurrence diagnosis, full cohort filtering, external expert classifier quality or blind grading. Existing browser probe does not exercise new pattern CTA or study settings, component tests do; expanded migration/browser-probe edit previously blocked and not retried. Node 22.23.2 ABI 127 SQLite 3.49.2; Node20/matching Docker image unavailable, no heavy downloads or Docker old-volume proof. Earlier standalone native/import/historical evidence revision-specific; no prohibited heavy 10k workload, blocked native operation, main merge or deploy. Certification withheld.
