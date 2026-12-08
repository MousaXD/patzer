# Engineering decisions

- D001 — Audit commits are each a one-file Markdown addition descending from f94e34d. Cherry-pick them onto 97de93d; no application changes, upstream merge or rewrite. Preserve original SHA mapping in PROGRESS.md.
- D002 — Canonical PZ identifiers deduplicate overlaps while preserving audit aliases, severity, source-vs-suspected evidence and explicit acceptance.
- D003 — Stockfish 17 from existing setup.sh, SHA-256 4c22bce76bb3b08b20d761e5c268b802df2d52bdbbd98494d558e880bd6beceb, UCI id name Stockfish 17 and ready handshake observed. Pin this binary for comparison; no host-wide package install.
- D004 — No new AI provider, paid inference or OpenAI inference key. Preserve optional existing functions behind their existing compatibility constraints. Distinguish runtime tunnel credential from inference key; no public unauthenticated endpoint and no claim of verified cloud connectivity. Only use synthetic data/mocks during development.
- D005 — Keep legacy data, notes, ratings, training, source revisions and generations. Mark unknown/unverified as such; no fabricated score, engine identity or retroactive event. Additive migrations and explicit rollback/restore.
- D006 — Phase 1 split into bounded 1a/1b batches to avoid shared-file conflicts. No phase push until all accepted changes and combined required checks pass. Use one integration branch; main unchanged.
- D007 — Baseline dependency audit reported 13 vulnerabilities (5 moderate, 6 high, 2 critical); do not automatically npm audit fix or alter lockfile. Classify applicability and remediation under PZ-061.
- D008 — Initial read performance harness has aggregate-only analyses (empty move JSON) and does not certify realistic per-move performance. Preserve exact workload for before/after and extend separately under PZ-055.
- D009 — No measured classifier-threshold improvement and no sealed holdout. Existing legal PV/scoring protections remain; any empirical classifier change needs reproducible data and independent review.
