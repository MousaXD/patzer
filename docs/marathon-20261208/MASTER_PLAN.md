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

## Phase 1g/1h implementation continuation — not accepted

Candidate 253e292620d153f238a3cf8dc357922d6f71138a integrates archive/epoch/resource/summary/import/coverage changes from prior partial work and this continuation. Preserve original phase gates. Latest owner instruction prohibits **all remote pushes, PRs, deployments and remote-main changes**, including after a future phase acceptance; supersedes earlier conditional push allowance. Keep auditable local commits only.

Next major body: complete remaining historical and all-consumer source/actor verification, then history-aware bounded local search and matched-budget classifier evidence (PZ-005/023/024), phase-specific coverage and true-zero/forced asymmetry (025), and shared fair resource scheduling and durable recovery (019/020,052–054). Extend exact independent aggregation oracle, library-first cold diagnostics, 10k/full rating-series workload (055/056), browser source-change/account/notes and practice receipts, accessibility and readiness. Full Node20/native ABI, isolated Docker fresh/old-volume recovery, authorized cloud transport and independent acceptance remain distinct gates. Never imply all of Phase 1 or whole marathon is certified from passing local regression.

Final application 87bf47c7655d39c16cbbd341dcc47aea5138a812 passes typecheck, 1701/1701 serial pinned-engine regression and build after the Settings guard correction. Operational/benchmark checks at 253e292 passed. This records a local implementation checkpoint, not independent acceptance. The remaining work and gates above retain priority.

## Phase 1i local continuation (not phase acceptance)

Application candidate `c38a0a67bcce81d015e811fa35a5a607419ff154`: v3 bounded history-aware local UCI archive, actual study actor, browser session/source-epoch fencing and shared HTTP owner admission, matched variation MultiPV/candidate checks, exact v4 signed-summary digest, bounded rating chart and independent library-first synthetic oracle. Original gates remain unchanged. The locally authored direct-UCI holdout checks actual pinned executable scores and legal ranked roots at depths 8/12; it is not an independently curated classification-quality certificate. Next work: long/mixed real-game search history and actual draw/result semantics, independent classifier holdout with matched nodes/limits and stable provenance across all consumers; finish source-bound account-switch/async review/practice proof, fair durable engine/import scheduling and recovery across entrypoints/processes, exact admitted lifetime filter membership and 10k load with bounded resources. Node20/native ABI, isolated Docker fresh/old-volume/restore, authorized cloud transport, comprehensive accessibility and independent acceptance remain distinct gates.

## Phase 1j local continuation (not phase acceptance)

Application candidate `3f087f9fd67caf4953e55b44ffde26b19db42d79` advances epoch admission and one-time upgrade, v4 actual native node observations, v2 ad-hoc explicit FEN-only limit evidence, rule-derived automatic draws, receipt-bound background analysis, scoped import actual-body consent, optional cooperating Linux shared weighted engine ledger, and durable Chess.com automatic-analysis claims/retries. The independent nonneutral synthetic aggregation diagnostic and expanded raw-UCI comparison complement earlier neutral baselines. Preserve all original gates and owner prohibition of any remote operation beyond read-only verification. Next major body: unify owner-aware engine admission and durable jobs across manual/browser/MCP, bot/PvP and import entrypoints, durable import/link checkpoints, complete long/mixed history and independently curated label-quality verification, source-bound Review/Training/account-change evidence, lifetime exact coverage/filters, and release/security/accessibility gates. Node20/native ABI, Docker old-volume/restore, authorized cloud, 10k and independent acceptance remain separate unmet gates. No phase acceptance implied.


## Phase 1k local continuation (not phase acceptance)

Final tested candidate `1d895ab3a4808dbbbf37b7f715d9d8ab20038e5a`: owner-keyed bounded FIFO for opted-in browser/MCP analysis, v2 private ledger and immutable native attachment, pending cleanup commit semantics, exact SQL text bytes with v6 summary domain, Training async byte equality, additive source kind/ID incarnation fence, stats read snapshot, before-consent linked authority, strict hosted numeric parser, bounded per-validation position facts, exact incremental history prefix and rule-derived ad hoc 75-move draw. 17/17 final serial gates exited zero; all listed gates completed successfully. See REGRESSION_MATRIX and BASELINE. Original 63 backlog acceptance rows and all eight independent audit files are byte-for-byte unchanged. Status remains 17 IMPLEMENTED / 13 IN PROGRESS / 33 OPEN / 0 independently VERIFIED. Phase 1 is not certified.

Next implementation body: universal durable owner-aware resource and job coordination across browser/manual/MCP, automatic imports, bot/PvP, coaching and Training, durable import/link checkpoints, complete source-bound actor/evidence and account-switch proof, independent real-history classification and candidate-quality holdout, remaining scale and accessibility/release gates. No universal owner-aware broker across all entrypoints, cross-host broker, RSS enforcement, independently curated classifier labels, all-consumer actor/source proof, diverse real-score aggregate acceptance, 10k workload, Node20/native ABI, isolated Docker old-volume restore, authorized cloud or comprehensive accessibility/release certification. Host ~13 GiB RAM, substantial swap, disk 96–97% used; 10k deliberately deferred. Unknown pre-attachment reservations remain charged; stopped-system operator recovery only. Existing deleted identities before upgrade cannot be reconstructed. No external competitive activity detection claim. No push, PR, deployment or production change; read-only remote verification only.
