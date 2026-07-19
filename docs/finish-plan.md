*Historical note: written when the project was named Loom; renamed to Selvage before publication.*

# Finish plan — v0.1.0 verified end-to-end

**Status: COMPLETE (2026-07-17).** All phases executed. Standing gate: typecheck
clean, 37/37 tests (9 of them DB-backed integration). Adversarial review loop
converged to RELEASABLE with zero findings over three rounds. Live verification:
README quickstart verbatim, `who-knows` with filesystem authors, the
connector-authoring postgres-seed flow, MCP smoke, and the web UI (search +
no-key Ask degradation) in a real browser. One extra fix landed beyond the list
below: `core/sync.ts` previously skipped the upsert entirely for hash-matched
records, so metadata changes could never reach an already-synced DB — it now
does a metadata-only UPDATE (no re-embedding), surfaced as `metaUpdated`.

**Goal:** every promise in README.md works when executed verbatim against the live
Docker Postgres, DB-backed behavior is locked by automated integration tests, and
docs match code exactly.

Exploration verdict (3 parallel sweeps, 2026-07-17): core pipeline, connectors,
CLI, MCP server, and web UI are all real and stub-free. The gaps are coverage,
duplication, one degraded feature, and doc drift — listed per phase below.

## Decisions (settled, not findings)

- **`access_scope`**: stays stored-but-unenforced. Fix the "filterable" wording in
  docs/architecture.md instead of building a filter param — Loom's own decision
  log scopes it as a retrieval layer, not an authorization system.
- **`who-knows` on filesystem sources**: teach the filesystem connector to extract
  authors (markdown frontmatter `author:` + leading `**Author:** Name` line) so
  the shipped feature is demonstrable on the shipped corpus. Small, tested.
- **`bin: dist/cli.js`**: unchanged — valid after `npm run build`, standard npm.
- **Migration versioning, `{{EMBED_DIM}}` templating, dual pg pools, Slack
  edit/delete gap**: all intentional v0.1 trade-offs already documented in
  docs/architecture.md. Out of scope.

## Phase 1 — one wave, three builders, disjoint file ownership

- **Builder T (tests)**: DB-backed integration suite in `tests/integration.test.ts`
  against the live Docker Postgres using a dedicated `loom_test` database (never
  the user's `loom` DB): migrate → sync example-docs → exact-token search hits the
  postmortem, semantic search hits onboarding, project scoping, unknown-project
  error, listings. Owns: `tests/integration.test.ts`, `package.json`.
- **Builder A (dedup + efficiency)**: `core/listing.ts` with `listSources()` /
  `listProjects()` replacing the six copy-pasted SQL blocks in `cli.ts`,
  `mcp-server/index.ts`, `web/server.ts`, `web/agent.ts`; batch the rare-term
  per-token df counts (up to 12 sequential round-trips) into one query. Owns those
  six files + `core/retrieval/search.ts`.
- **Builder B (author extraction + doc truth)**: filesystem author extraction with
  unit tests; fix README normalized-shape paragraph; fix `access_scope`
  "filterable" wording; add `LOOM_CONFIG`, `LOOM_RERANK_MODEL`, `LOOM_WEB_PORT`
  to `.env.example`. Owns: `connectors/filesystem/index.ts`,
  `tests/connectors.test.ts`, `README.md`, `docs/*.md`, `.env.example`.

**Done when:** typecheck clean; full vitest run (unit + integration) green against
live Docker; no file touched outside the ownership lists.

## Standing gate (after every phase)

```bash
npm run typecheck && npx vitest run
```

Integration tests require the Docker DB from `npm run setup` to be up. They fail
loudly if it is not — no silent skips.

## Phase 2 — authoritative re-verification (orchestrator)

Re-run the standing gate plus the live e2e sequence: `npm run setup`, `npm run
sync`, both README search queries, `who-knows` (now with authors), `sources`,
`projects`, `scripts/mcp-smoke.mts`, web UI search in a real browser, postgres-seed
flow from docs/connector-authoring.md.

## Phase 3 — adversarial review loop

External reviewer (Codex) over the full diff, fix passes with locking regression
tests, re-gate, re-review scoped to the fixes. Repeat until RELEASABLE with zero
findings. Requires the git baseline commit made before Phase 1.

## Phase 4 — final gate

Standing gate green + live e2e green + web UI screenshot proof + scope check
(diff touches only planned files) + this plan updated to reflect what shipped.
Ask mode: verified to gracefully report disabled without `ANTHROPIC_API_KEY`
(no key in this environment); full Ask-loop verification needs a key.
