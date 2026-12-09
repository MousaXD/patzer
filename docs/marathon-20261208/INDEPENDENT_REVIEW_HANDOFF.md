# Independent review handoff — Phase 1ax

Candidate infrastructure revision: `dfeba16f426356c57c6064d48dac05eb34d1052c`. Application source unchanged from `4b58eac`. This is a reviewer worksheet, not an acceptance decision.

## Evidence rules

The canonical acceptance text and statuses below are copied from MASTER_BACKLOG.md. Local implementation assessments for PZ-027/028/032/035/049/058 are supplemental only. All 63 independent decisions remain NOT REVIEWED. The section references are search leads for explicit criterion mentions, not proof of coverage; aliases and grouped references may require consulting all eight original audits and the six tracking documents.

For each criterion the reviewer must record the tested revision, environment, exact command/fixture, observed exit, retained log location, expected and observed result, negative controls, exclusions, and independent reviewer identity. Do not accept source changes, passing aggregate suites, mock results or unexecuted workflow definitions as substitutes for the specific acceptance gate. Do not run previously prohibited native operations or heavy/destructive workloads on the shared host. Preserve all original audit and acceptance bytes.

## Remaining environment gates

- PZ-019/020: separate authorized isolated environment and independent containment/lifecycle assessment. Existing limited direct-child and supervisor evidence does not establish arbitrary tree termination or aggregate RSS enforcement.
- PZ-061: actual AMD64/ARM64 candidate image executions, immutable image identity, fresh and reused disposable volume, older-schema volume migration and rollback, and authorized drain acceptance. QEMU-emulated ARM64 is not physical ARM64 validation. Candidate image checks do not establish identity with a separately rebuilt release artifact.
- PZ-062: independent operational privacy review on the real operator-controlled proxy/hosting topology. Local synthetic TLS and application log checks are retained.
- PZ-063: complete independent assessment across all original criteria including no-LLM journey, real-engine benchmarks, chess quality, accessibility, performance, migration and permitted MCP.

## All 63 criteria

| Criterion | Audit aliases | Canonical status | Supplemental local assessment | Independent decision |
|---|---|---|---|---|
| PZ-001 | R01 T01 | IN PROGRESS | See retained ledger | NOT REVIEWED |
| PZ-002 | SF-01 | IMPLEMENTED | See retained ledger | NOT REVIEWED |
| PZ-003 | SF-02 | IMPLEMENTED | See retained ledger | NOT REVIEWED |
| PZ-004 | R03 M03 | IN PROGRESS | See retained ledger | NOT REVIEWED |
| PZ-005 | R02 SF-05 | IN PROGRESS | See retained ledger | NOT REVIEWED |
| PZ-006 | F1 REL-07 | IMPLEMENTED | See retained ledger | NOT REVIEWED |
| PZ-007 | F2 T03 REL-07 | IMPLEMENTED | See retained ledger | NOT REVIEWED |
| PZ-008 | REL-01 | IMPLEMENTED | See retained ledger | NOT REVIEWED |
| PZ-009 | REL-02 | IMPLEMENTED | See retained ledger | NOT REVIEWED |
| PZ-010 | REL-03 | IMPLEMENTED | See retained ledger | NOT REVIEWED |
| PZ-011 | REL-04 | IMPLEMENTED | See retained ledger | NOT REVIEWED |
| PZ-012 | REL-05 | IMPLEMENTED | See retained ledger | NOT REVIEWED |
| PZ-013 | T04 REL-06 | IMPLEMENTED | See retained ledger | NOT REVIEWED |
| PZ-014 | M01 | IMPLEMENTED | See retained ledger | NOT REVIEWED |
| PZ-015 | M02 | IMPLEMENTED | See retained ledger | NOT REVIEWED |
| PZ-016 | M03 | IMPLEMENTED | See retained ledger | NOT REVIEWED |
| PZ-017 | T02 | IMPLEMENTED | See retained ledger | NOT REVIEWED |
| PZ-018 | T05 REL-07 | IMPLEMENTED | See retained ledger | NOT REVIEWED |
| PZ-019 | SF-03 PF-02 | IN PROGRESS | See retained ledger | NOT REVIEWED |
| PZ-020 | SF-04 SF-06 | IN PROGRESS | See retained ledger | NOT REVIEWED |
| PZ-021 | SF-07 | IMPLEMENTED | See retained ledger | NOT REVIEWED |
| PZ-022 | SF-08 | IMPLEMENTED | See retained ledger | NOT REVIEWED |
| PZ-023 | R05 | IN PROGRESS | See retained ledger | NOT REVIEWED |
| PZ-024 | R06 | IN PROGRESS | See retained ledger | NOT REVIEWED |
| PZ-025 | R04 | IN PROGRESS | See retained ledger | NOT REVIEWED |
| PZ-026 | R07 | IN PROGRESS | See retained ledger | NOT REVIEWED |
| PZ-027 | F2 T03 U6 | OPEN | Locally demonstrated (not independent) | NOT REVIEWED |
| PZ-028 | R08 | OPEN | Locally demonstrated (not independent) | NOT REVIEWED |
| PZ-029 | R09 | OPEN | See retained ledger | NOT REVIEWED |
| PZ-030 | U1 | IN PROGRESS | See retained ledger | NOT REVIEWED |
| PZ-031 | U2 | OPEN | See retained ledger | NOT REVIEWED |
| PZ-032 | F3 U6 | OPEN | Locally demonstrated (not independent) | NOT REVIEWED |
| PZ-033 | F4 U7 | OPEN | See retained ledger | NOT REVIEWED |
| PZ-034 | F5 U6 | OPEN | See retained ledger | NOT REVIEWED |
| PZ-035 | F6 | OPEN | Locally demonstrated (not independent) | NOT REVIEWED |
| PZ-036 | F9 | OPEN | See retained ledger | NOT REVIEWED |
| PZ-037 | T06 | OPEN | See retained ledger | NOT REVIEWED |
| PZ-038 | T07 | OPEN | See retained ledger | NOT REVIEWED |
| PZ-039 | T08 T11 | OPEN | See retained ledger | NOT REVIEWED |
| PZ-040 | T09 | OPEN | See retained ledger | NOT REVIEWED |
| PZ-041 | T10 | OPEN | See retained ledger | NOT REVIEWED |
| PZ-042 | T11 | OPEN | See retained ledger | NOT REVIEWED |
| PZ-043 | M04 F7 | OPEN | See retained ledger | NOT REVIEWED |
| PZ-044 | M05 U3 | OPEN | See retained ledger | NOT REVIEWED |
| PZ-045 | M06 | OPEN | See retained ledger | NOT REVIEWED |
| PZ-046 | M07 | OPEN | See retained ledger | NOT REVIEWED |
| PZ-047 | M08 U8 | OPEN | See retained ledger | NOT REVIEWED |
| PZ-048 | U4 | OPEN | See retained ledger | NOT REVIEWED |
| PZ-049 | U5 | OPEN | Locally demonstrated (not independent) | NOT REVIEWED |
| PZ-050 | U8 | OPEN | See retained ledger | NOT REVIEWED |
| PZ-051 | U9 | OPEN | See retained ledger | NOT REVIEWED |
| PZ-052 | PF-01 REL-08 | IN PROGRESS | See retained ledger | NOT REVIEWED |
| PZ-053 | REL-08 | IN PROGRESS | See retained ledger | NOT REVIEWED |
| PZ-054 | PF-03 PF-07 REL-09 | OPEN | See retained ledger | NOT REVIEWED |
| PZ-055 | F8 PF-04 | IN PROGRESS | See retained ledger | NOT REVIEWED |
| PZ-056 | PF-05 | OPEN | See retained ledger | NOT REVIEWED |
| PZ-057 | PF-06 | OPEN | See retained ledger | NOT REVIEWED |
| PZ-058 | PF-08 | OPEN | Locally demonstrated (not independent) | NOT REVIEWED |
| PZ-059 | T12 | OPEN | See retained ledger | NOT REVIEWED |
| PZ-060 | REL-10 | OPEN | See retained ledger | NOT REVIEWED |
| PZ-061 | REL-11 | OPEN | See retained ledger | NOT REVIEWED |
| PZ-062 | REL-12 | OPEN | See retained ledger | NOT REVIEWED |
| PZ-063 | cross-cutting | OPEN | See retained ledger | NOT REVIEWED |

## Criterion-specific acceptance and evidence navigation

### PZ-001 — Chess actor

Black-first moments, personal puzzle selection, stats, coach and UI actor use actual FEN/replay; preserve ply IDs; verify both colors and legacy derived data.

Original audit aliases: R01 T01. Dependencies: -.

Explicit ledger section mentions (navigation only): Phase 1f implementation ledger supplement; Phase 1g/1h implementation ledger supplement; Phase 1i local continuation; Phase 1j local continuation; Phase 1l checkpoint (status metadata unchanged); Phase 1m checkpoint (status metadata unchanged); Phase 1n checkpoint (status metadata unchanged); Phase 1o checkpoint (original acceptance rows unchanged)

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-002 — Score boundary

Coach adapter converts STM cp/mate to White exactly once; production fake-UCI Black/White and mate controls.

Original audit aliases: SF-01. Dependencies: -.

Explicit ledger section mentions (navigation only): No exact ID mention found in parsed supplements; inspect original audit aliases and tracking records.

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-003 — Score boundary

Reject absent/malformed scores at bot and puzzle boundaries; terminal mate zero distinguished, no false draw or accepted alternative.

Original audit aliases: SF-02. Dependencies: -.

Explicit ledger section mentions (navigation only): No exact ID mention found in parsed supplements; inspect original audit aliases and tracking records.

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-004 — Evidence

Strict evidence shape and source/generation snapshot gate on persist, detail, cache and report; synthetic corruption, ABA and two-connection negatives.

Original audit aliases: R03 M03. Dependencies: 001.

Explicit ledger section mentions (navigation only): Phase 1p checkpoint (original acceptance rows unchanged)

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-005 — Evidence

Actual engine/build/options, per-ply coverage and explicit perspective; cache mismatch and legacy unknown policy; no fabricated origin.

Original audit aliases: R02 SF-05. Dependencies: 004.

Explicit ledger section mentions (navigation only): No exact ID mention found in parsed supplements; inspect original audit aliases and tracking records.

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-006 — Coach evidence

Coach memory current verified source, known side, resilient parsing and invalidation; no stale personal claims.

Original audit aliases: F1 REL-07. Dependencies: 001 004.

Explicit ledger section mentions (navigation only): No exact ID mention found in parsed supplements; inspect original audit aliases and tracking records.

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-007 — Opening evidence

Opening accuracy/branches current validated source and exact FEN; unknown color null, malformed JSON tolerated; all-game population tracked in PZ-027.

Original audit aliases: F2 T03 REL-07. Dependencies: 001 004.

Explicit ledger section mentions (navigation only): No exact ID mention found in parsed supplements; inspect original audit aliases and tracking records.

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-008 — Persistence

Atomic stable bot finalization; durable acknowledged moves, stale-controller fence, recoverable terminal and exactly-one receipt under injected failure.

Original audit aliases: REL-01. Dependencies: -.

Explicit ledger section mentions (navigation only): Phase 1n checkpoint (status metadata unchanged)

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-009 — Persistence

Atomic challenge pair and finalization+ratings, stable reciprocal IDs, restart and deletion guards; fault/retry tests.

Original audit aliases: REL-02. Dependencies: -.

Explicit ledger section mentions (navigation only): No exact ID mention found in parsed supplements; inspect original audit aliases and tracking records.

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-010 — Auth/WS

Revocation, idle/expiry and account identity checked at mutation/private send incl async boundary; two sessions/accounts.

Original audit aliases: REL-03. Dependencies: -.

Explicit ledger section mentions (navigation only): Phase 1an — opening receipt authority and coherent calendar recovery; Phase 1ao — revisioned lesson progress, immutable receipts and browser identity generations; Phase 1ap — exact manual provider waiter authority; consolidated integration checkpoint

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-011 — Auth/WS

Validated bounded WS envelope incl null, arrays, oversize and errors; socket survives invalid input; bounded resources.

Original audit aliases: REL-04. Dependencies: -.

Explicit ledger section mentions (navigation only): No exact ID mention found in parsed supplements; inspect original audit aliases and tracking records.

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-012 — Auth

Issue/spend recovery token and credential/verification/revocation atomically; prevent login race; admin patch all-or-nothing; injected failure.

Original audit aliases: REL-05. Dependencies: -.

Explicit ledger section mentions (navigation only): No exact ID mention found in parsed supplements; inspect original audit aliases and tracking records.

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-013 — Plan

One transactional goal closure before expiry, restart/regenerate/seed idempotency, fixed window and no blind retro-awards.

Original audit aliases: T04 REL-06. Dependencies: -.

Explicit ledger section mentions (navigation only): No exact ID mention found in parsed supplements; inspect original audit aliases and tracking records.

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-014 — MCP

Immutable single-owner binding and revocable delegation; A/B isolation and mismatch/rotation controls; no password re-login after revocation.

Original audit aliases: M01. Dependencies: 010 012.

Explicit ledger section mentions (navigation only): No exact ID mention found in parsed supplements; inspect original audit aliases and tracking records.

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-015 — MCP

Read-only default and server-side enforced capabilities; opt-in writes/compute, local-only, completed-game gating; no live competitive assistance.

Original audit aliases: M02. Dependencies: 014.

Explicit ledger section mentions (navigation only): Phase 1f implementation ledger supplement; Phase 1g/1h implementation ledger supplement; Phase 1i local continuation; Phase 1j local continuation

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-016 — MCP

Minimize list/detail (no notes/prose default), bounded projection with explicit evidence status and score perspective; hostile text/corruption tests.

Original audit aliases: M03. Dependencies: 004 014 015.

Explicit ledger section mentions (navigation only): No exact ID mention found in parsed supplements; inspect original audit aliases and tracking records.

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-017 — Training

Neutral engine/busy/network/stale alternatives; actual UCI/step persisted; no penalty on unavailable evidence.

Original audit aliases: T02. Dependencies: 003.

Explicit ledger section mentions (navigation only): Phase 1al — versioned first-failure context and learning projection parity

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-018 — Opening saves

Acknowledged and retryable miss/review saves, stable operation IDs and transactional dedup; lost ack, queue full, account switch.

Original audit aliases: T05 REL-07. Dependencies: -.

Explicit ledger section mentions (navigation only): No exact ID mention found in parsed supplements; inspect original audit aliases and tracking records.

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-019 — Engine broker

Global process/thread/hash limits, priority for timed play, bounded queues, cancellation/dedup; all entrypoints instrumented.

Original audit aliases: SF-03 PF-02. Dependencies: 003.

Explicit ledger section mentions (navigation only): Phase 1f implementation ledger supplement; Phase 1g/1h implementation ledger supplement; Phase 1i local continuation; Phase 1j local continuation; Phase 1n checkpoint (status metadata unchanged); Phase 1ab — optional kernel-enforced native address-space boundary; Phase 1ac — shared kernel envelope, alternative proof fencing and consented coaching reveal (2026-12-09); Phase 1ag — native authority at command/completion boundaries and first-answer continuity; Phase 1av — production-only Node 20 boot, local TLS privacy and durable diagnostic minimization (local only); Phase 1aw — Docker acceptance gate and independent handoff (local only)

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-020 — Engine lifecycle

Timeout invalidates and reaps child; safe next-request lazy restart; fake late-ready/crash and ordered queue.

Original audit aliases: SF-04 SF-06. Dependencies: 019.

Explicit ledger section mentions (navigation only): No exact ID mention found in parsed supplements; inspect original audit aliases and tracking records.

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-021 — UCI parser

Reject fractional/nonterminal zero mate and malformed outputs; accept actual terminal evidence; legal PV regressions.

Original audit aliases: SF-07. Dependencies: 003.

Explicit ledger section mentions (navigation only): Phase 1g/1h implementation ledger supplement

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-022 — Engine cleanup

Prove PID exit before release after forced kill; bounded non-cooperative subprocess test.

Original audit aliases: SF-08. Dependencies: 019 020.

Explicit ledger section mentions (navigation only): No exact ID mention found in parsed supplements; inspect original audit aliases and tracking records.

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-023 — Search history

Compare FEN vs history-aware UCI and claimable vs actual terminal draws; bounded history, no unnecessary external disclosure.

Original audit aliases: R05. Dependencies: 005.

Explicit ledger section mentions (navigation only): Phase 1i local continuation; Phase 1j local continuation

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-024 — Classification

Paired same-root/child budget and book/custom-FEN fixtures; classify only supported evidence, no unvalidated thresholds; independent holdout before empirical claims.

Original audit aliases: R06. Dependencies: 005 019.

Explicit ledger section mentions (navigation only): Phase 1g/1h implementation ledger supplement; Phase 1i local continuation; Phase 1t — daily assignment, alternative evidence and learning aggregates

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-025 — Accuracy

Expose counts/availability per color/phase; actual 0 distinct from no eligible; test all-book and forced asymmetric cases.

Original audit aliases: R04. Dependencies: 004.

Explicit ledger section mentions (navigation only): Phase 1n checkpoint (status metadata unchanged)

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-026 — Review source

Synchronously gate UI by exact source+generation and before/after FEN; same-game refetch A/B, late responses, notes unaffected.

Original audit aliases: R07. Dependencies: 004 005.

Explicit ledger section mentions (navigation only): Phase 1f implementation ledger supplement; Phase 1g/1h implementation ledger supplement

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-027 — Opening population

All legally replayable standard-start games inform frequencies; validated analysis only for errors/accuracy; explicit exposure/known/measured coverage.

Original audit aliases: F2 T03 U6. Dependencies: 007.

Explicit ledger section mentions (navigation only): Phase 1ah — legal opening exposure population and cross-surface reconciliation; Phase 1ai — signed source-only opening prefix evidence and cohort repertoire continuity; Phase 1aj — opening-tree aggregate reuse and prefix-scoped trainer admission; Phase 1am — bounded exact repertoire traversal and request-local replay reuse; Phase 1aq — consolidated lesson recovery, current curriculum credit and UTC rating history; Phase 1ar — bounded opening acceptance, explorer contracts, training day and operational privacy

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-028 — Notes

Note-specific revision/CAS and conflict draft recovery, no analysis invalidation; two-session and retry tests.

Original audit aliases: R08. Dependencies: -.

Explicit ledger section mentions (navigation only): Phase 1p checkpoint (original acceptance rows unchanged); Phase 1q checkpoint (original acceptance rows unchanged); Phase 1ap — exact manual provider waiter authority; consolidated integration checkpoint; Phase 1aq — consolidated lesson recovery, current curriculum credit and UTC rating history; Phase 1ar — bounded opening acceptance, explorer contracts, training day and operational privacy

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-029 — Review navigation

Verified starting score, graph/keyboard/export bytes, correct flip, responsive and branch source; preserve board-first.

Original audit aliases: R09. Dependencies: 004 026.

Explicit ledger section mentions (navigation only): Phase 1r — saved-evidence coaching and review navigation; Phase 1u — connected learning objectives

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-030 — Review identity

Nullable player identity end-to-end; neutral board fallback, no personal phase/coach attribution.

Original audit aliases: U1. Dependencies: 001 004.

Explicit ledger section mentions (navigation only): No exact ID mention found in parsed supplements; inspect original audit aliases and tracking records.

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-031 — Deterministic coach

Expose facts-only explanations/report without model, optional model clearly labeled and no automatic external inference.

Original audit aliases: U2. Dependencies: 002 004.

Explicit ledger section mentions (navigation only): No exact ID mention found in parsed supplements; inspect original audit aliases and tracking records.

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-032 — Opening denominators

Known W/D/L only for score, separate unknown and accuracy sample; null for none; REST/UI parity.

Original audit aliases: F3 U6. Dependencies: 027.

Explicit ledger section mentions (navigation only): Phase 1s — practice retention and lifetime coverage; Phase 1y — exact cohorts and metric denominator reconciliation; Phase 1ar — bounded opening acceptance, explorer contracts, training day and operational privacy

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-033 — Weakness patterns

Distinct affected/eligible games, tagged moves/opportunity counts and bounded verified examples, honest support, actionable practice.

Original audit aliases: F4 U7. Dependencies: 006 004.

Explicit ledger section mentions (navigation only): Phase 1w — distinct-game evidence and blind practice prompts

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-034 — Metric coverage

Canonical scope/eligibility dictionary, current valid measured counts and cross-screen labels incl all saved and standard starts.

Original audit aliases: F5 U6. Dependencies: 025 032.

Explicit ledger section mentions (navigation only): Phase 1ae — filtered owner-scoped completed-game pagination and compatibility evidence

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-035 — Rating dates

Explicit UTC ISO and stable tie-break; test UTC/Dubai/LA DST; label local rated PvP source.

Original audit aliases: F6. Dependencies: -.

Explicit ledger section mentions (navigation only): Phase 1aq — consolidated lesson recovery, current curriculum credit and UTC rating history

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-036 — Cohorts

Provider-qualified opponent cohorts, rating origin, ECO provenance, no unsupported clock-pressure claims.

Original audit aliases: F9. Dependencies: 034.

Explicit ledger section mentions (navigation only): Phase 1ae — filtered owner-scoped completed-game pagination and compatibility evidence

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-037 — Puzzle quality

Verified exercise type and bounded confidence, deterministic due-first diversity and quality tests; no invented uniqueness.

Original audit aliases: T06. Dependencies: 001 003 004 024.

Explicit ledger section mentions (navigation only): Phase 1af — exact personal queue streaming and admitted-summary reuse

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-038 — Alternative replay

Distinguish alternative position solved vs verified line completed; actual board and terminal/draw/mate cases, no false completion.

Original audit aliases: T07. Dependencies: 017 037.

Explicit ledger section mentions (navigation only): No exact ID mention found in parsed supplements; inspect original audit aliases and tracking records.

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-039 — Retention/events

Append-only versioned idempotent attempts, validated vs self-reported distinction, monotonic study-day, wider recall; preserve legacy rows.

Original audit aliases: T08 T11. Dependencies: 017 018.

Explicit ledger section mentions (navigation only): Phase 1v — revisioned study calendar and durable recall; Phase 1aa — durable provider turns and calendar-revision learning evidence; Phase 1af — exact personal queue streaming and admitted-summary reuse

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-040 — Daily assignment

Stable per-day assignment/receipt with explicit timezone, midnight/travel/DST, separate rated/daily credit and preserve streaks.

Original audit aliases: T09. Dependencies: 039.

Explicit ledger section mentions (navigation only): Phase 1s — practice retention and lifetime coverage

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-041 — Learning loop

Evidence-based objectives with fixed-window distinct events, direct links/filters, no causal improvement claims or loss of historic credit.

Original audit aliases: T10. Dependencies: 013 033 037 039.

Explicit ledger section mentions (navigation only): No exact ID mention found in parsed supplements; inspect original audit aliases and tracking records.

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-042 — Training account

Account/day-scoped caches and stale mutation guards, lesson receipts; account switch in-flight negative.

Original audit aliases: T11. Dependencies: 010 039.

Explicit ledger section mentions (navigation only): Phase 1aq — consolidated lesson recovery, current curriculum credit and UTC rating history; Phase 1ar — bounded opening acceptance, explorer contracts, training day and operational privacy; Phase 1as — tactics assignment identity, provider log privacy, targeted dependency and release prerequisites (local only); Phase 1at — exact tactic receipt reload, production dependency remediation and release safeguards (local only); Phase 1au — zero reported npm advisories, personal receipt reload and toolchain integration (local only)

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-043 — MCP aggregates

Filtered paginated list, bounded REST-derived lifetime/cohort/evidence/training/plan and blind prompts; owner parity and no write/compute on reads.

Original audit aliases: M04 F7. Dependencies: 014 015 016 034 033 041.

Explicit ledger section mentions (navigation only): Phase 1ad — bounded MCP wire transports and runtime compatibility gate (2026-12-09); Phase 1ae — filtered owner-scoped completed-game pagination and compatibility evidence

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-044 — MCP transport

Verified local stdio, runtime key distinguished from inference key, port/readiness/rollback/revocation and fake OS transport tests; cloud invocation only with proof.

Original audit aliases: M05 U3. Dependencies: 014.

Explicit ledger section mentions (navigation only): Phase 1ad — bounded MCP wire transports and runtime compatibility gate (2026-12-09)

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-045 — MCP RPC

Bounded input/output/framing/queue/deadlines, cancellation, structured sanitized errors and no redirects, no duplicate side effects.

Original audit aliases: M06. Dependencies: 015.

Explicit ledger section mentions (navigation only): No exact ID mention found in parsed supplements; inspect original audit aliases and tracking records.

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-046 — MCP discovery

Schema-dispatch parity and versioned capability/evidence, safe deterministic coaching workflows, untrusted text and fair play documentation.

Original audit aliases: M07. Dependencies: 043 045.

Explicit ledger section mentions (navigation only): Phase 1ae — filtered owner-scoped completed-game pagination and compatibility evidence

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-047 — MCP wizard

Single flight polling, monotonic status, truthful local vs remote, clipboard fallback/live status, keyboard/responsive.

Original audit aliases: M08 U8. Dependencies: 044.

Explicit ledger section mentions (navigation only): No exact ID mention found in parsed supplements; inspect original audit aliases and tracking records.

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-048 — Promotion a11y

Focus enters/traps/restores on selection/cancel; both colors/orientation, keyboard/touch; no lost promotion/premove.

Original audit aliases: U4. Dependencies: -.

Explicit ledger section mentions (navigation only): No exact ID mention found in parsed supplements; inspect original audit aliases and tracking records.

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-049 — Tabs and tree

Shared roving tabs with named panels and URL/back, separate expand/select controls; keyboard tests.

Original audit aliases: U5. Dependencies: -.

Explicit ledger section mentions (navigation only): Phase 1m checkpoint (status metadata unchanged); Phase 1n checkpoint (status metadata unchanged); Phase 1aq — consolidated lesson recovery, current curriculum credit and UTC rating history

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-050 — Design/settings

Accessible coach mode, semantic design tokens/light-dark, retain identity; contrast and responsive tests.

Original audit aliases: U8. Dependencies: -.

Explicit ledger section mentions (navigation only): No exact ID mention found in parsed supplements; inspect original audit aliases and tracking records.

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-051 — Training UX

Honest empty/error/coverage and accessible keyboard board input; touch-size measurements and preserve blind practice.

Original audit aliases: U9. Dependencies: 037.

Explicit ledger section mentions (navigation only): No exact ID mention found in parsed supplements; inspect original audit aliases and tracking records.

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-052 — Auto-analysis fairness

Bounded retry/backoff and older-game progress with permanently failing recent games, no bogus completion.

Original audit aliases: PF-01 REL-08. Dependencies: 019.

Explicit ledger section mentions (navigation only): Phase 1j local continuation

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-053 — Durable analysis jobs

Durable lease/source-bound receipts and restart recovery across sources; no unapproved bulk reanalysis or shallow stale overwrite.

Original audit aliases: REL-08. Dependencies: 004 019 052.

Explicit ledger section mentions (navigation only): No exact ID mention found in parsed supplements; inspect original audit aliases and tracking records.

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-054 — Import jobs

Durable bounded queue/progress/month checkpoint and linked revision, fair shared fetch/retry admission, restart/unlink/ABA and dedup.

Original audit aliases: PF-03 PF-07 REL-09. Dependencies: -.

Explicit ledger section mentions (navigation only): Phase 1n checkpoint (status metadata unchanged); Phase 1ak — exact owner provider readiness and shared expiring automatic policy; Phase 1aq — consolidated lesson recovery, current curriculum credit and UTC rating history

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-055 — Insights scale

Real-shape history timings/RSS/event loop/bytes; exact lifetime oracle, safe invalidation and bounded rating series.

Original audit aliases: F8 PF-04. Dependencies: 034.

Explicit ledger section mentions (navigation only): Phase 1f implementation ledger supplement; Phase 1i local continuation; Phase 1j local continuation; Phase 1ac — shared kernel envelope, alternative proof fencing and consented coaching reveal (2026-12-09); Phase 1ae — filtered owner-scoped completed-game pagination and compatibility evidence; Phase 1af — exact personal queue streaming and admitted-summary reuse

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-056 — Library search

Measure plans, Unicode literal search/count under load; only index if evidence, no account/semantics drift.

Original audit aliases: PF-05. Dependencies: -.

Explicit ledger section mentions (navigation only): Phase 1z — bounded Library rendering and literal search evidence

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-057 — Library rendering

Profile 40/400/2000 cards, window or cap mounted pages preserving focus/scroll/filter/cursor.

Original audit aliases: PF-06. Dependencies: -.

Explicit ledger section mentions (navigation only): Phase 1ai — signed source-only opening prefix evidence and cohort repertoire continuity

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-058 — Static/explorer

Measured safe immutable static cache and same-key explorer coalescing, abort/negative cache.

Original audit aliases: PF-08. Dependencies: 005.

Explicit ledger section mentions (navigation only): Phase 1x — bounded Explorer admission and fingerprinted static assets; Phase 1ar — bounded opening acceptance, explorer contracts, training day and operational privacy

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-059 — Training scale

Realistic 100/1k/10k library and attempts, bounded candidate traversal without false exhausted state; cache source/version.

Original audit aliases: T12. Dependencies: 037 039.

Explicit ledger section mentions (navigation only): Phase 1af — exact personal queue streaming and admitted-summary reuse

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-060 — Migration and backup

Versioned additive migration/readiness, triggers/indexes/FK identity, online backup+restore with session revocation policy and interruption.

Original audit aliases: REL-10. Dependencies: 008 009 012 039 054.

Explicit ledger section mentions (navigation only): Phase 1n checkpoint (status metadata unchanged)

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-061 — Release engineering

Exact-head release gates, reproducible native ABI and Stockfish, Docker isolated boot/old-volume and graceful bounded drain; no publish.

Original audit aliases: REL-11. Dependencies: 060.

Explicit ledger section mentions (navigation only): Phase 1as — tactics assignment identity, provider log privacy, targeted dependency and release prerequisites (local only); Phase 1at — exact tactic receipt reload, production dependency remediation and release safeguards (local only); Phase 1au — zero reported npm advisories, personal receipt reload and toolchain integration (local only); Phase 1av — production-only Node 20 boot, local TLS privacy and durable diagnostic minimization (local only); Phase 1aw — Docker acceptance gate and independent handoff (local only)

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-062 — Operational privacy

Verify log masking and proxy/origin/cookie/OIDC boundaries with synthetic fixtures; no actual secrets.

Original audit aliases: REL-12. Dependencies: 010 014.

Explicit ledger section mentions (navigation only): Phase 1ar — bounded opening acceptance, explorer contracts, training day and operational privacy; Phase 1as — tactics assignment identity, provider log privacy, targeted dependency and release prerequisites (local only); Phase 1at — exact tactic receipt reload, production dependency remediation and release safeguards (local only); Phase 1au — zero reported npm advisories, personal receipt reload and toolchain integration (local only); Phase 1av — production-only Node 20 boot, local TLS privacy and durable diagnostic minimization (local only); Phase 1aw — Docker acceptance gate and independent handoff (local only)

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.

### PZ-063 — Independent certification

Independent reviewers verify all accepted gates, no-LLM journey, real-engine benchmarks, migration/recovery, MCP, accessibility and performance; no release claims without proof.

Original audit aliases: cross-cutting. Dependencies: 001-062.

Explicit ledger section mentions (navigation only): Phase 1av — production-only Node 20 boot, local TLS privacy and durable diagnostic minimization (local only); Phase 1aw — Docker acceptance gate and independent handoff (local only)

Independent reviewer / revision / environment / evidence / decision: NOT REVIEWED.



## Phase 1az — separate reviewer findings and addendum

Reviewer: delegated worker-4, separate ChatGPT worker conversation, read-only review. Initial candidate cf00f0d5a1f4330217342207ad033e57a7721d87; application image source 9735c4c957944fd69f132ca48ce8efbee2afb332. Reviewer inspected retained scripts/logs/manifests and source, did not independently execute tests, modify files, access production data, or perform native lifecycle operations. This is a separate AI evidence review, not a human/organizational certification.

| Criterion | Reviewed finding | Full acceptance |
|---|---|---|
| PZ-019 | Prior finite charged-memory cgroup, direct-child and authority evidence; normal actual packaged engine search added. Aggregate RSS, universal entrypoint fairness and arbitrary descendants not established. | NOT ACCEPTED |
| PZ-020 | Prior direct-child lifecycle evidence; normal completed packaged search and awaited ordinary close added. Independent forced timeout, full cancellation/reaping and lazy restart acceptance not established. | NOT ACCEPTED |
| PZ-061 | Actual AMD64 build/fresh/reused volume, actual published 7.19.0 to candidate normal-entrypoint upgrade and real packaged Stockfish searches demonstrated. Prior synthetic migration inner exit0 retained alongside outer wrapper1. | PARTIAL — in-flight drain, exact published candidate artifact and actual CI/release verification outstanding |
| PZ-062 | Local synthetic TLS, OIDC, cookie/origin and log-masking observations support local scope. Real operator topology unaudited. | PARTIAL |
| PZ-063 | Eleven criteria reviewed in this limited evidence pass, not full independent acceptance. | NOT CERTIFIED |

PZ-027/032: reviewed Phase1ar 7290feb bounded numerical oracle and real cohort browser; no representative independent chess corpus. PZ-028/049: reviewed Phase1aq b2dff757 real two-session note and selected keyboard/tab/URL/tree controls; no full accessibility certification. PZ-035: reviewed UTC/Dubai/LA 4/4 each on Phase1aq; source and deterministic ties supported. PZ-058: reviewed Phase1ar offline coalescing/cancellation/negative cache and actual HTTP static policy; not browser cache/remote termination/SLA proof. All six local supplemental assessments retained, canonical OPEN rows unchanged. The remaining 52 criteria were not individually reviewed; unreviewed is not a failing verdict. All 63 canonical independent decisions remain without final independent certification.

Addendum: /tmp/patzer-phase1az.ruR4fs/ old-release-manifest.json, old-image-pull.log, old-image-identity.txt, upgrade.sh, upgrade-seed.mjs, upgrade-verify.mjs, upgrade.log and packaged-engine-smoke.mjs/log independently inspected. Public old image digest sha256:9429190e93dfcc19f4f0e93fec5ec0d1c377d2bf27b5f9bdc7adac2357260d13 matches OCI version 7.19.0 and source b66cf711454b137ca16ca0ddff6ea964af077b50, local v7.19.0 tag commit. No signed supply-chain provenance claim. Exact new local image sha256:9b9ccb45203949adce1f83a7f884f94ddaca7fd48b469cce0e05540241f831ea. Normal old/new entrypoints, same isolated volume, original synthetic account and session retained/revoked, all 29 legacy game values preserved, new source/analysis/note revision columns, intact backup old schema and game rows, integrity/FK checks and authenticated Library; backup account/session rows not individually compared. Fixture cleanup confirmed. Stockfish15.1 ordinary searches with one thread/16MiB hash, legal PVs, mate1 and stalemate, awaited normal close; no forced cancellation or arbitrary tree proof. Old-image-volume and ordinary packaged-engine subgates demonstrated for AMD64. User explicitly excludes ARM64 from personal verification target; ARM64 remains NOT TESTED, not passed. No native restricted pending-release/durable-wait/headroom/unknown reservation-release operations attempted or authorized by review.


## Phase 1ba — remaining 52 criteria evidence review

Separate worker-4 completed its read-only triage at `638de8b6ce6ba2d8e6a8c7e7f930bd34659a376b`. Combined with its Phase1az assessment, all 63 canonical criteria have now been individually discussed. No new independent test execution by reviewer; no human or organizational certification. S = bounded supported local subgate (19 of these 52); P = partial evidence (33 of these 52); neither means canonical acceptance or independently VERIFIED. Every criterion still lacks final independent certification. No criterion status is overwritten. The primary exact application regression reference is /tmp/patzer-phase1av.KVzh6l/full-frozen.log, source 4b58eac (1980/1980, 199 files, eleven gates). Older phase labels refer to retained revision-bound evidence in the six tracking ledgers; named tests refer to the primary full log. Table is condensed from the reviewer's five messages, not a fresh rerun. PZ-031 additionally includes prime's newly completed offline packaged REST evidence.

| Criterion | Evidence grade | Scope | Retained navigation | Remaining limit |
|---|---|---|---|---|
| PZ-001 | P | Actor / Black-first / FEN | move-actor.test.ts; review-perspective.test.ts; Phase1i resume-ui.log | All-consumer and legacy actor gates incomplete |
| PZ-002 | S | STM to White score conversion | coach-engine-perspective.test.ts; live-classify-score.test.ts | Bounded cp/mate conversion only |
| PZ-003 | S | Malformed/absent/terminal scores | live-classify-score.test.ts; train-evaluation-evidence.test.ts; stockfish-real-legal-pv.test.ts | Bounded score and legal-result controls |
| PZ-004 | P | Signed source/epoch/ABA | analysis-source-integrity.test.ts; analysis-source-routes.test.ts; review-source-hono.test.ts | Not all consumers assessed |
| PZ-005 | P | Engine identity and provenance | analysis-source-routes.test.ts; review-claims-pipeline.test.ts; Phase1f explicit NNUE | Legacy/hosted identity remains uncertain |
| PZ-006 | S | Admitted coach memory | coach-coaching.test.ts; saved-coach.test.ts; Phase1r full.log | Bounded owner and stale source controls |
| PZ-007 | S | Opening evidence and neutral side | opening-trainer.test.ts; analysis-source-integrity.test.ts | Population acceptance separate |
| PZ-008 | S | Bot persistence and finalization | live-bot-games.test.ts; live-bot-discard.test.ts; Phase1i resume.log | Bounded receipt and fault controls |
| PZ-009 | S | PvP atomic pairs/finish/rating | pvp-pair-atomic.test.ts; pvp-finalization.test.ts; Phase1n-recovery pvp-shared.log | Bounded transactional controls |
| PZ-010 | S | Session mutation and async revocation | auth-transaction-boundaries.test.ts; mcp-read-grants.test.ts; Phase1n-recovery resume-shared.log and pvp-shared.log | Not every deployment proxy |
| PZ-011 | S | WS envelope bounds | play-ws-envelope.test.ts; Phase1n-recovery pvp-shared.log | Bounded malformed inputs |
| PZ-012 | S | Atomic account credential mutations | auth-transaction-boundaries.test.ts; Phase1n-recovery oidc.log | Bounded rollback/revocation controls |
| PZ-013 | S | Fixed-window plan closure | plan-progress-lifecycle.test.ts | Bounded goal lifecycle controls |
| PZ-014 | S | MCP owner and revocation | mcp-read-grants.test.ts; mcp-import-grants.test.ts; Phase1n-recovery mcp-real.log | Local owner scope |
| PZ-015 | S | MCP default read-only / consent | mcp-compute-lifecycle.test.ts; mcp-import-grants.test.ts; Phase1n-recovery mcp-real.log | Synthetic provider only |
| PZ-016 | S | MCP bounded minimized projections | mcp-read-grants.test.ts; Phase1ad mcp-frozen.log | Full transport/cloud not entailed |
| PZ-017 | S | Training neutral unavailable / attempts | train-evaluation-evidence.test.ts; train-review.test.ts; personal-evidence.test.ts | Bounded attempt evidence |
| PZ-018 | S | Opening save receipts | opening-save-receipts.test.ts; Phase1s browser-frozen.log | Bounded retry and rollback |
| PZ-021 | S | UCI malformed score and legal PV | engine-budget-lifecycle.test.ts; stockfish-real-legal-pv.test.ts; live-classify-score.test.ts | Bounded parser controls |
| PZ-022 | S | Earlier direct-child exit evidence | Phase1ab gates.tsv; engine-budget-lifecycle.test.ts | Direct child only; no arbitrary tree or restricted operation inferred |
| PZ-023 | P | History versus FEN / draws | search-history-prefix.test.ts; Phase1n-recovery holdout.log | 60 raw comparisons; three rank differences; not exhaustive |
| PZ-024 | P | Classification root/child evidence | live-classify-score.test.ts; Phase1n-recovery history8.log, history12.log, holdout.log; BASELINE.md v11 correction | Not independent blinded calibration; earlier v10 Reti contradiction corrected |
| PZ-025 | P | Missing vs zero accuracy | accuracy-aggregation-regression.test.ts; review-perspective.test.ts; insights-full-history.test.ts | Independent asymmetry corpus missing |
| PZ-026 | P | Review source and late response | review-cache-race.test.ts; review-source-integrity.test.ts; review-source-hono.test.ts; Phase1i resume-ui.log | Not all screen/account combinations |
| PZ-029 | P | Graph, timeline, report navigation | Phase1r browser.log and full.log; evalGraphModel.test.ts; reviewTimeline.test.ts | Export bytes/flip/mobile gate incomplete |
| PZ-030 | P | Nullable player identity | move-actor.test.ts; review-perspective.test.ts; Phase1i resume-ui.log | All legacy provenance not proven |
| PZ-031 | P | Deterministic no-model coaching | Phase1r browser.log; saved-coach.test.ts; coach-coaching.test.ts; new Phase1ba offline-image-frozen.log | Real packaged REST journey passed; synthetic player metadata; full browser journey not demonstrated |
| PZ-033 | P | Distinct affected/eligible games | Phase1w patterns.log and bench300-frozen.log; insights-pattern-evidence.test.ts | Independent taxonomy and pattern CTA browser incomplete |
| PZ-034 | P | Cross-screen metric coverage | Phase1y corrected-cohort-browser-frozen.log; Phase1ar acceptance-corrected.log; insights-full-history.test.ts; accuracy-aggregation-regression.test.ts | Full dictionary/filter parity incomplete |
| PZ-036 | P | Provider qualified cohorts / ECO | Phase1y corrected-cohort-browser-frozen.log; insights-cohort.test.ts | Stored ECO not independently verified variation |
| PZ-037 | P | Admitted exercise and due-first queue | train-review.test.ts; opening-trainer.test.ts; personal-evidence.test.ts; Phase1t full-frozen.log | Independent type/confidence/quality incomplete |
| PZ-038 | P | Alternative and terminal evidence | analysis-legal-multiplicity.test.ts; personal-evidence.test.ts; Phase1t mate-contract-retry.log | Full alternative line equivalence incomplete |
| PZ-039 | P | Versioned attempts and calendar | Phase1al gates.tsv; Phase1s migration-frozen.log; personal-evidence.test.ts | Broader recall/legacy details incomplete |
| PZ-040 | P | Daily offer and timezone | Phase1t daily-dubai.log, daily-la.log, browser-frozen.log; Phase1v calendar-dubai.log and calendar-la.log; tactics-daily-receipts.test.ts | Not universal travel or cross-device |
| PZ-041 | P | Fixed-window learning objectives | Phase1u gates.tsv; Phase1w patterns.log; plan-progress-lifecycle.test.ts | Full link/filter/language acceptance incomplete |
| PZ-042 | P | Owner/day and dispatched recovery | Phase1at gates.tsv; Phase1au browser-frozen.log; Phase1aq lesson-browser-frozen.log; TacticsPuzzles.saving.test.tsx; Train.saving.test.tsx; study-calendar-recall.test.ts | Cross-device, closed-tab, unsent and all account transitions incomplete |
| PZ-043 | P | MCP filtered lists and learning | Phase1ae mcp-frozen.log and gates.tsv; mcp-read-grants.test.ts | Live cursor not frozen snapshot; full parity/cloud incomplete |
| PZ-044 | P | Local stdio and HTTP transport | Phase1ad transport-frozen.log and mcp-frozen.log; Phase1av transport-frozen.log | No actual cloud invocation |
| PZ-045 | P | RPC framing and transport effects | Phase1ad transport-frozen.log; integrations/mcp/transport.test.mjs | Transport abort does not establish native termination or mutation durability |
| PZ-046 | P | Discovery and schema dispatch | Phase1ae mcp-frozen.log and transport-frozen.log; integrations/mcp/test.mjs | Independent workflow/transport parity incomplete |
| PZ-047 | P | Connection wizard | mcp-connection.test.ts; McpConnection.test.tsx | Single-flight polling, clipboard failure and keyboard/mobile journey incomplete |
| PZ-048 | P | Promotion focus and cancel | Phase1q browser-frozen.log; Phase1aq browser-frozen.log; ChessBoard.analysis.test.tsx | Physical touch/orientation/assistive technology incomplete |
| PZ-050 | P | Settings and coach semantics | Phase1v browser-frozen.log; Phase1aq browser-frozen.log | No comprehensive contrast/responsive proof |
| PZ-051 | P | Training accessibility and honest coverage | train-progress-coverage.test.ts; train-review.test.ts; Train.saving.test.tsx; Phase1aq browser-frozen.log | Full device and touch target acceptance incomplete |
| PZ-052 | P | Bounded cooldown and progress | auto-analysis-jobs.test.ts; durable-analysis-schedule.test.ts; Phase1n-recovery import-recovery.log | Sustained fairness not proven |
| PZ-053 | P | Durable analysis receipts / restart | finished-analysis-jobs.test.ts; durable-analysis-schedule.test.ts; Phase1n-recovery import-recovery.log | Commit fence not proof of remote/native stop |
| PZ-054 | P | Provider progress, fairness and ABA | Phase1ak provider-fairness-frozen.log and import-recovery-frozen.log; Phase1aa gates.tsv; full-history-import.test.ts | Synthetic provider and bounded histories only |
| PZ-055 | P | History numeric oracle / performance | Phase1j bench30.log, bench300.log, bench1000.log; Phase1ae bench300-frozen.log; insights-full-history.test.ts | 10k, sustained p95, aggregate RSS and representative corpus unproven |
| PZ-056 | S | Literal library search and counts | Phase1z library-bounded-frozen.log and gates.tsv | 2000 games; no production SLA |
| PZ-057 | S | Bounded mounted library and focus | Phase1z library-bounded-frozen.log; Phase1au browser-frozen.log | Loaded heap may grow; not WCAG certification |
| PZ-059 | P | Due-first streaming/exhaustion | Phase1af focused-pre.log and gates.tsv; train-queue-scale.test.ts | 100/1000 bounded; 10k and hard bounds incomplete |
| PZ-060 | P | Migration, backups and actual prior image | Phase1av node20-migration-frozen.log; Phase1az upgrade.log and upgrade-verify.mjs | Broader production restore/rollback, active writers and session policy incomplete |

Critical reviewer distinction: earlier v10 classification contradiction was corrected in v11, not proof of independent calibration. Direct-child tests and transport cancellation do not certify arbitrary process-tree containment. Prior failed controls remain retained. All original 63 canonical decisions still require independent acceptance, despite completion of evidence triage.
