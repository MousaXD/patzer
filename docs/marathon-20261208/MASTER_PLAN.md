# Implementation control plan

Baseline f94e34df86d0700e1376b85d8a35aff76a5e73b9; eight audited docs integrated. MASTER_BACKLOG.md is the authoritative traceability ledger, not a replacement for the audits. No P0 established. Confirmed source defects require regression proof; suspected defects require reproduction before changes.

| Gate | Scope | Canonical IDs |
|---|---|---|
| 0 | Baseline, audit integration, dependency/engine verification, synthetic QA and measurements | All audit aliases mapped |
| 1a | Actor/score correctness, strict evidence admission, auth/goal safety, MCP scope foundations | 001–004, 010–015, 017 |
| 1b | Engine identity and stale consumers, transactional bot/PvP durability, opening save receipt, MCP projection | 005–009, 016, 018; remaining 1a work |
| 2 | Global bounded engine, lifecycle/parser, history, accuracy and reproducible classifier evidence | 019–025 |
| 3 | Board-first Review, source transitions, notes, identity, deterministic explanations | 026, 028–031 |
| 4 | Lifetime Insights and opening population/denominators, patterns, dates | 027, 032–036 |
| 5 | Personal exercise quality, real attempts, retention, opening/daily and weekly objectives | 037–042 |
| 6 | Private MCP evidence, read tools, protocol, transport and coaching | 043–046 |
| 7 | Responsive, keyboard, visual and onboarding improvements | 047–051 |
| 8 | Durable fair work, import and measured performance | 052–059 |
| 9 | Compatibility, backup, readiness, release and operational security | 060–062 |
| 10 | Independent certification and remediation | 063 |

P1 UI and scheduler findings may be promoted earlier if dependencies permit. For each phase use separate dedicated worktrees from last accepted checkpoint; workers commit locally only. Prime inspects complete diffs, runs combined checks, updates backlog, records checkpoint, and pushes once only if fully validated. No individual PRs, pushes or CI changes. Main untouched. Unverified findings remain OPEN/IMPLEMENTED, not VERIFIED. Reject migration or data-loss shortcuts. If a batch is incomplete, certify no phase checkpoint or push.

Initial ownership: A: actor/eval boundary and training routes; B: shared evidence admission and report/cache/detail routes (no keyMoments or training writes); C: auth/plan/database and WS input, own WS play edits including missing-score caller in coordination with A; D: MCP core/transport/delegation, own MCP-specific routes and scope adapter. Coordinate shared files before changes; split large work into additional batches without conflicting owners. A owns coach/coaching.ts, B owns coach/memory.ts and later opening evidence; C owns db/auth; D must not edit shared DB or auth files without agreed contracts. No worker changes to dependency manifests/lock or CI unless explicitly approved later.

Resource: use locked npm ci in independent worktrees, explicit pinned Stockfish path, scratch DB and synthetic sessions, target tests with bounded workers. Prime runs consolidated typecheck, test, build, relevant E2E and real-engine/MCP/migration/performance gates; log any baseline failures separately. Avoid duplicate full tests across workers and preserve host capacity. CI triggers main/other named branches/tags, not this integration branch. No CI-skip directive. Full Node 20/22 matrix, browser and Docker checks remain release gates, not assumed from one Node run.


## Phase 1f continuation (not accepted)

Application candidate `5a652df748044f370c531f24191282e156dcc6d9` and migration rehearsal `6247f49b5f3db8063079d620c7ddc6724003856c`. PZ-015 now has separate import authorization in addition to read and compute; PZ-001/004/005 remain partial despite materially expanded tests. PZ-019/026/030/055 advanced without changing their original acceptance gates.

Next major implementation body: finish Phase 1 historical/async consumer fencing and provenance coverage; then the shared engine broker and failure recovery (019–025) with bounded CPU/thread/hash budgets, interactive priority, fair bounded queues, exit proof and cancellation across all entrypoints. Continue source-bound durable analysis/import jobs (052–054), explicit historical materialization tooling and representative 1k/10k full-ply measurements (055), before claiming scale acceptance. Close exact filter/coverage semantics, Training receipts and remaining UI/a11y gates rather than promoting synthetic or partial checks. Node 20, isolated Docker build/old-volume boot, authorized cloud transport and independent review remain required. No phase push, deployment or upstream merge on a partial checkpoint.
