# Patzer independent improvement marathon — 2026-12-08

Baseline: `f94e34df86d0700e1376b85d8a35aff76a5e73b9` (MousaXD/patzer main).
Integration branch: `marathon/audits-20261208`. All eight audit branches start from the same baseline. No upstream synchronization.

## Product direction

Stockfish and deterministic application data are the source of chess evidence. ChatGPT through the existing private, account-scoped MCP integration is the coaching interface. Do not introduce external AI providers, API keys, paid inference, or an embedded LLM requirement. Existing optional functionality must remain compatible; removal is a separate decision. No live competitive assistance through MCP. Preserve fork history, existing data, migration compatibility, UX, deployment and security.

## Phase 1 — chess intelligence and learning

| Area | Branch suffix | Audit document |
|---|---|---|
| Game Review | game-review | 01-game-review.md |
| Stockfish | stockfish | 02-stockfish.md |
| Insights | insights | 03-insights.md |
| Training | training | 04-training.md |

- Game Review: provenance, classification, accuracy, perspective, alternatives, PGN/FEN, stale cache, key moments, review workflow, board synchronization, notes/bookmarks, accessibility, and MCP evidence contracts.
- Stockfish: lifecycle, cancellation, deadlines, resource bounds, concurrency, PV legality, evaluation normalization/mate, cache and classification inputs, real-engine benchmark corpus and fake-engine tests.
- Insights: lifetime aggregation, denominators, coverage, ratings/opening/opponent/time-control cohorts, recurring mistakes, sampling, timezone, data lineage and actionable deterministic MCP contracts.
- Training: own-game tactics, alternative solutions, legality, difficulty, repertoire, spaced repetition, progress, weekly plans, links from review and insights, deterministic outcome measures.

## Phase 2 — platform and operational quality

Dispatch after Phase 1 releases worker slots (app concurrency limit: four). Use Phase 1 findings as input when available, but inspect the same baseline. Record cross-team handoffs explicitly.

| Area | Branch suffix | Audit document |
|---|---|---|
| MCP / ChatGPT | mcp-chatgpt | 05-mcp-chatgpt.md |
| UI / UX | ui-ux | 06-ui-ux.md |
| Performance | performance | 07-performance.md |
| Reliability | reliability | 08-reliability.md |

- MCP / ChatGPT: current account-scoped tools, transport, auth/authorization, wizard, schemas, pagination, context bounds, errors, evidence/provenance, injection resistance, privacy, fair play, read-only default; design no-API-key workflows for games, positions, weaknesses, training and plans. Preserve existing transport and security.
- UI / UX: design system, Review, Library, Insights, Training, Settings, MCP onboarding, mobile/responsive layout, keyboard accessibility, error/loading/empty states and discoverability. Preserve visual identity; propose no-LLM engine facts and MCP coaching flows. Use isolated fixtures only.
- Performance: import and analysis latency, queueing, retries, dedupe, cache, indexes, volume, bundles, rendering, network and contention. Define reproducible p50/p95 and RSS/process budgets. Stockfish owns engine correctness; performance owns system measurement. Label proposed targets separately from measured values.
- Reliability: auth isolation, migrations, SQLite transactions, backup/restore, crash recovery, job idempotency, imports, websocket failures, dependencies, CI, release and deployment. Prioritize data loss/security, fault injection, no-LLM E2E and safe migration/restore gates.

Branches are named `marathon/audit-<suffix>-20261208`. Worktrees are in the sibling `patzer-marathon-worktrees-20261208/<suffix>` directory.

## Audit contract

Audit only: write and commit exactly one new Markdown report on each worker's branch. No production code or test edits, upstream merges, resets, pushes, deployments or other worktrees. No production databases, real account data, secrets or external inference. Review past audit notes but verify against current source. Tests may be run in isolated fixtures when dependencies are available; distinguish actual and proposed tests.

Each audit must contain scope and baseline, existing strengths, severity P0/P1/P2/P3, confirmed versus suspected findings, code paths and line/function evidence, reproduction or verification, concrete improvement recommendations, acceptance criteria and tests, migration/data/security/performance risks, ownership/dependencies, small sequenced implementation batches, and limitations. No fabricated test or benchmark results. Commit the report and provide its SHA and top findings.

P0 = data loss/security/critical correctness or core workflow failure; P1 = serious correctness/reliability/major usability; P2 = valuable improvements; P3 = optional polish. Severity requires evidence.

## Integration gates (after audits)

1. Review and consolidate all eight audit documents without changing application code.
2. Dedupe findings, validate claims and cross-workstream dependencies, prioritize blockers and define explicit acceptance tests.
3. Implement in small isolated branches only after audit review; additive migrations, no data rollback or forced history changes.
4. Require no-LLM regression coverage, real Stockfish test corpus, MCP account isolation, browser checks, build/type checks, migration safety and measured performance before release.
5. Main stays untouched until explicit approval and validated pull requests. Do not chase upstream commit count.
