# Contributing to Selvage

Thanks for helping. Bug reports, connector requests, and pull requests are all
welcome. Adding a connector is the most valuable thing you can contribute, and
it's designed to be easy.

## Dev setup

Needs **Node 20+** and **Docker**.

```bash
git clone https://github.com/naidx0/selvage.git && cd selvage
npm install
npm run setup          # starts Postgres+pgvector in Docker (port 5433), migrates schema
npm run sync           # indexes the sample corpus so search returns something
```

The first sync downloads ~40MB of ONNX models from the Hugging Face hub and
caches them; later runs are offline. From here, `npx tsx cli.ts search "..."`
works against the local DB.

## Repo layout

```
core/          shared schema, embeddings, chunking, retrieval (RRF, rerank, recency)
  config.ts       loads and validates selvage.config.json
  db.ts           pool, migrate, embedding-identity check
  sync.ts         drives a connector, embeds, upserts, prunes
  chunking.ts     markdown / code / prose chunkers
  embeddings/     local ONNX + OpenAI-compatible providers
  retrieval/      search.ts, rrf.ts, recency.ts, rerank.ts, whoKnows.ts
  types.ts        the shared contracts (Connector, NormalizedRecord, ...)
connectors/    one self-contained folder per connector (filesystem, slack, postgres)
mcp-server/    MCP tool exposure over stdio
web/           minimal reference UI + the Ask agent loop
docs/          architecture.md, connector-authoring.md, finish-plan.md
examples/      sample corpus + postgres-seed.sql
scripts/       mcp-smoke.mts
tests/         vitest unit + integration suites
cli.ts         migrate / sync / search / who-knows / sources / projects
```

The layering is strict: connectors normalize, core stores and retrieves and
knows nothing about sources, clients (CLI, MCP, web) own orchestration. Keep
changes on the right side of those lines.

## Adding a connector

This is the headline contribution path. A connector is one folder,
`connectors/<name>/index.ts`, with one default export implementing the contract:

```ts
import type { Connector, NormalizedRecord, SyncContext } from '../../core/types.js';

const myConnector: Connector<MyConfig> = {
  name: 'my-connector',        // must equal the folder name
  syncMode: 'full',            // or 'incremental'
  validateConfig(raw) { ... }, // parse + validate, throw on bad input
  async *sync(config, ctx) { ... }, // yield NormalizedRecords
};
export default myConnector;
```

Core handles embedding, batching, upserts, change detection, pruning, and
project scoping. You never touch core to add a connector.
[docs/connector-authoring.md](docs/connector-authoring.md) is the full walkthrough
(a complete ~50-line example plus reference notes on all three shipped
connectors). Before you open the PR:

- [ ] Config is validated with a **Zod** schema; bad input throws with a message
      that names the offending field.
- [ ] **Secrets come from env vars**, never from the config file. Take the *name*
      of the env var in config, read it in `sync`, and throw a clear error naming
      the var and any required scopes if it's missing.
- [ ] Long content is **chunked** (`chunkText` / `chunkFile` from
      `core/chunking.js`), not embedded whole.
- [ ] `externalId` is **stable across runs**; `metadata.uri` points somewhere a
      human can open; `authoredAt` is set when the source has a timestamp.
- [ ] The raw-record → `NormalizedRecord` mapping is a **pure exported function**
      with a **fixture test** in `tests/connectors.test.ts` (see `messageToRecord`
      for the pattern).
- [ ] The connector **fails loudly**: no empty catch, no silently skipping a
      failing API call.

## Tests

Two commands are the gate:

```bash
npm run typecheck      # tsc --noEmit, must be clean
npx vitest run         # unit + integration, all green
```

**The integration suite needs the Docker DB up** (`npm run setup`). It runs
migrate → sync → search → scoping → metadata-refresh against a disposable
`selvage_test` database, separate from your working `selvage` DB, and fails
loudly if the DB isn't reachable rather than skipping. Unit tests (connector
normalization, chunking, RRF, rare-terms) don't need the DB.

Match the existing test style: pure functions get fixture tests, DB-backed
behavior goes in `tests/integration.test.ts`.

## Pull requests

- **Small scope.** One change per PR. If you notice unrelated problems, mention
  them rather than folding them in.
- **Tests for behavior changes.** A bug fix comes with a test that reproduces
  the bug; a new feature comes with tests that cover it.
- **Docs in the same PR.** If your change makes any README, doc, comment, or
  `.env.example` line wrong, fix it in the same PR. Docs-later means docs-never.
- **Match the existing code.** Follow the style, naming, and structure already
  in the repo. No new dependencies without discussing it first in an issue.
- **Green gate.** `npm run typecheck` and `npx vitest run` both pass before you
  ask for review.

See [.github/PULL_REQUEST_TEMPLATE.md](.github/PULL_REQUEST_TEMPLATE.md) for the
checklist the PR body should follow.

## License

By contributing, you agree that your contributions are licensed under the
[MIT License](LICENSE).
