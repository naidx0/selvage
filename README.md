# Loom

**One hybrid-searchable layer over your scattered knowledge — Slack, wikis, code,
databases — queryable by humans, MCP clients, and agents.**

Every growing team reinvents the same broken thing: a half-searchable wiki, a
Slack history nobody can find, docs that go stale. The fix isn't "put everything
in one place" — that never survives contact with how people actually work. The
fix is a thin, common interface over data *wherever it already lives*. Loom is
that interface, open-sourced (MIT).

- **Pluggable connectors** — a small contract, not a fixed integration list.
  Ships with filesystem/git-repo, Slack, and generic Postgres-table connectors;
  writing your own takes [under an hour](docs/connector-authoring.md).
- **One unified store** — Postgres + pgvector. Every source lands in the same
  table; nothing connector-specific leaks into retrieval.
- **Hybrid retrieval, not vector-only** — full-text + vector + rare-term lists,
  fused with Reciprocal Rank Fusion, recency-decayed, cross-encoder reranked.
  Exact error codes *and* paraphrased questions both work.
- **MCP-native** — narrow, LLM-free tools (`loom_search`, `loom_who_knows`, ...)
  any agent can compose. A minimal web UI adds a planner → parallel fan-out →
  synthesis loop for humans.
- **Projects** — named bundles of sources that scope a query, so you don't get
  cross-domain noise. A source can live in many projects without duplication.
- **Local by default** — embeddings and reranking run on your CPU via ONNX.
  The quickstart needs no API key, no cloud account, no tokens.

## Quickstart (~5 minutes, needs Node 20+ and Docker)

```bash
git clone <this-repo> loom && cd loom
npm install
npm run setup          # starts Postgres+pgvector in Docker, migrates schema
npm run sync           # indexes examples/docs via the filesystem connector
npx tsx cli.ts search "ERR_GRIPPER_TIMEOUT_0x2F"        # exact-token query
npx tsx cli.ts search "how do new engineers get set up" # semantic query
npx tsx cli.ts who-knows "gripper stalls"               # who has written about a topic
```

Point it at your own docs: edit `loom.config.json`, change the filesystem
source's `path` to any folder of markdown/code/text, and `npm run sync` again.

### Web UI

```bash
npm run web            # http://localhost:3000
```

Search mode is fully local. Ask mode (planner → tool fan-out → synthesized,
cited answer) additionally needs `ANTHROPIC_API_KEY` set.

### MCP (Claude Code or any MCP client)

```bash
claude mcp add loom -- npx tsx /absolute/path/to/loom/mcp-server/index.ts
```

Then ask Claude Code things like *"search loom for the gripper timeout
postmortem"* or *"who knows about firmware rollouts?"*. Tools exposed:
`loom_search`, `loom_who_knows`, `loom_list_sources`, `loom_list_projects` —
deliberately narrow and LLM-free so they're fast, cheap, and composable.
Smoke-test the server anytime with `npx tsx scripts/mcp-smoke.mts`.

## Architecture

```mermaid
flowchart LR
  subgraph sources [Your data, where it already lives]
    FS[Folder / git repo]
    SL[Slack]
    PG[(Any Postgres table)]
    X[Your connector...]
  end

  subgraph loom [Loom]
    subgraph connectors [Connectors]
      C1[normalize]
    end
    DB[(Postgres + pgvector\nunified documents table)]
    subgraph retrieval [Hybrid retrieval — LLM-free]
      FTS[full-text GIN]
      VEC[vector HNSW]
      RARE[rare-term IDF]
      RRF[RRF fusion k=60]
      DECAY[recency decay]
      RERANK[cross-encoder rerank]
      FTS --> RRF
      VEC --> RRF
      RARE --> RRF
      RRF --> DECAY --> RERANK
    end
    C1 -->|shared schema + embeddings| DB
    DB --> FTS & VEC & RARE
  end

  subgraph clients [Clients own orchestration]
    MCP[MCP server\nClaude Code, any agent]
    WEB[Web UI\nplanner → fan-out → synthesis]
    CLI[CLI]
  end

  FS & SL & PG & X --> C1
  RERANK --> MCP & WEB & CLI
```

Every connector normalizes into one shared shape — a `NormalizedRecord` of
`{externalId, document, metadata: {title?, uri?, author?, access_scope?}, authoredAt?}`.
Core is what adds the rest at sync time: the embedding, a content hash,
`metadata.source` (the connector name), and the `source_id` column. Authored
time rides on `authoredAt` (stored in the `authored_at` column), not in
metadata. Everything downstream (storage, retrieval, MCP, UI) works only with
that shape.

**Why hybrid?** Pure vector search loses on exact tokens (error codes, flag
names), and short-but-rare messages lose to generic filler under cosine
similarity. Loom runs three ranked lists per query and fuses them with
Reciprocal Rank Fusion (score = Σ 1/(60+rank); Cormack, Clarke & Büttcher,
SIGIR 2009), applies a recency-decay factor so stale answers don't outrank
current ones, then reranks the fused top-N against the query with a local
cross-encoder.

Full detail and the decision log: [docs/architecture.md](docs/architecture.md).

## Repo structure

```
core/          shared schema, embeddings, chunking, retrieval (RRF, rerank, recency)
connectors/    one self-contained folder per connector (filesystem, slack, postgres)
mcp-server/    MCP tool exposure (stdio)
web/           minimal reference UI + agent loop
docs/          architecture + connector-authoring guide
examples/      sample corpus + postgres seed to try everything without real data
cli.ts         migrate / sync / search / who-knows / sources / projects
```

## Writing a connector

Implement `{name, syncMode, validateConfig, sync}` in
`connectors/<name>/index.ts` — that's the whole contract, and core never needs
touching. The [connector-authoring guide](docs/connector-authoring.md) walks
through a complete example in ~50 lines.

## License

MIT. Fork it, extend it, ship it.
