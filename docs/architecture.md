# Architecture

Selvage is three layers with hard boundaries:

1. **Connectors** turn source-specific records into one shared shape.
2. **The store + retrieval pipeline** knows nothing about sources beyond that
   shape. It is deliberately LLM-free.
3. **Clients** (MCP tools, web UI, CLI) own orchestration and synthesis.

## Data flow

```
connector.sync() ──► NormalizedRecord ──► core/sync.ts
                                            │  content-hash skip, batch embed
                                            ▼
                              documents (Postgres + pgvector)
                    tsv GENERATED tsvector · embedding vector(384) · metadata jsonb
                                            │
        ┌──────────────────┬────────────────┼──────────────────┐
        ▼                  ▼                ▼                  │
   full-text (GIN)   vector (HNSW)   rare-term (IDF)           │
        └────────┬─────────┴────────┬───────┘                  │
                 ▼                  │                          │
          RRF fusion (k=60)         │                          │
                 ▼                  ▼                          ▼
          recency decay ──► cross-encoder rerank ──► SearchResult + signals
```

### The shared schema

Every connector normalizes to `NormalizedRecord` (see `core/types.ts`):
`externalId` (stable within the source), `document` (the chunk text),
`metadata` (`title`, `uri`, `author`, `access_scope`, plus anything
source-specific), and `authoredAt`. Core adds the embedding, a content hash
(so re-syncs skip unchanged records), and `metadata.source`.

`access_scope` is stored and surfaced on every result, but **not enforced and
not exposed as a search filter** — Selvage is a retrieval layer, not an
authorization system. There is no `access_scope` filter parameter anywhere in
the query path; callers that need enforcement read the label off each result
and drop what the user may not see.

### Sync semantics

Connectors declare `syncMode`:

- `full` — every run yields every live record; core prunes rows whose
  `externalId` didn't appear (filesystem, postgres). Deletes and renames just
  work.
- `incremental` — runs yield only new records, resuming from durable cursors
  in `sync_state` (slack). Nothing is pruned.

## Retrieval pipeline (`core/retrieval/`)

Per query, three ranked lists (top 50 each), all scoped to the resolved
project/source filter:

1. **Full-text** — `websearch_to_tsquery` over a stored generated `tsvector`
   with a GIN index, ranked by `ts_rank_cd`. Wins on exact tokens.
2. **Vector** — pgvector HNSW, cosine. The query is embedded with the BGE
   query instruction prefix. Wins on paraphrase.
3. **Rare-term** (optional, on by default) — query tokens whose document
   frequency is ≤ max(5, 2% of corpus) get their own ranked list. This is the
   IDF-style guard: one rare exact match (an error code, a flag name) can't
   drown under generic-but-frequent matches in the other lists. df is counted
   per token with one indexed query each (capped at 12 tokens).

**Fusion — RRF.** `score(d) = Σ over lists of 1/(60 + rank_d)`. k=60 is the
standard default from Cormack, Clarke & Büttcher, *"Reciprocal Rank Fusion
Outperforms Condorcet and Individual Rank Learning Methods"*, SIGIR 2009.
RRF needs only ranks — which is precisely why it's right here: `ts_rank_cd`
and cosine similarity live on incomparable scales.

**Recency decay.** Multiplicative factor in `[0.5, 1]`:
`0.5 + 0.5 · 2^(−age/half-life)`, half-life 90 days (`SELVAGE_HALF_LIFE_DAYS`).
The floor means old content is discounted, never erased — an exact-token hit
on a two-year-old postmortem must still surface. Undated documents get the
floor: "no timestamp" is treated as "old" so timestamp-less sources can't
float above genuinely fresh content.

**Rerank.** The fused, decayed top-12 goes through a local cross-encoder
(`Xenova/ms-marco-MiniLM-L-6-v2`), which reads query and document *together*
and catches relevance that bi-encoder cosine misses. Raw logits are min-max
normalized within the pool to `[0.1, 1]` — deliberately not sigmoid-squashed,
because sigmoid saturates at both ends and erases real differences between
strong candidates. Final score = normalized rerank × recency. Consequence:
scores are pool-relative, comparable within one response, not across queries.
`signals` on every result carries the raw per-list ranks, RRF score, decay
factor, and raw logit, so ranking is always debuggable.

## Decision log

**Embedding model: `bge-small-en-v1.5` (384-dim, ONNX via Transformers.js).**
Requirements: runs locally on CPU with no account (the quickstart promise),
small enough to download in seconds, strong retrieval quality. BGE-small beats
all-MiniLM-L6-v2 noticeably on retrieval benchmarks (MTEB) at the same
dimension and comparable speed; gte-small is a near-peer and would also be
fine. Asymmetric usage (query instruction prefix, cls pooling) is handled in
the provider. Swappable via `EmbeddingProvider` — `SELVAGE_EMBEDDINGS=openai`
points at any OpenAI-compatible `/v1/embeddings` endpoint. The provider
identity (model + dtype) is recorded in the `meta` table at migrate time and
checked on every sync/search: vectors from different models are not
comparable, so a mismatch fails loudly with rebuild instructions instead of
silently returning garbage.

**Quantization: q8 by default.** fp32 ONNX on a plain CPU made warm queries
take >10s on weak hardware; q8 is ~2-4x faster for negligible retrieval-quality
loss. dtype is part of the provider identity (q8 and fp32 vectors are *almost*
but not exactly equal), hence part of the mismatch check.

**Reranker input cap: 256 tokens.** Cross-encoder attention is quadratic in
sequence length. Chunks lead with their heading breadcrumb, so the topic
signal survives truncation. On a modern laptop a full hybrid query is
sub-second; on a 2-core fanless Intel it's ~3-4s — `SELVAGE_RERANK=false` drops
that to ~400ms when latency matters more than the last bit of precision.

**Chunking: structure-aware heuristics, not fixed windows, not tree-sitter.**
Markdown splits at headings (breadcrumb kept as title and prepended context),
code at top-level declaration boundaries (col-0 line after a blank/closing
line), prose at paragraphs; targets ~1400 chars, hard cap 2200. A fixed
character window through the middle of a function or sentence measurably hurts
both FTS and embeddings. Full tree-sitter parsing per language would be more
precise but adds a native-dependency build matrix for marginal gain at this
chunk size — the seam to swap it in is one function (`chunkCode`).

**Slack: polling, not Socket Mode.** Polling works from a one-shot
`selvage sync` or a cron job with only a bot token, needs no long-lived process,
and resumes from durable per-channel cursors. Socket Mode gives near-real-time
indexing but requires an app-level token and a persistent daemon — the right
upgrade for a team that outgrows cron cadence. Known polling limitation: edits
and deletions of already-indexed messages aren't picked up (fetches are
"newer than cursor" only).

**Single npm package, folder-per-concern — not a workspace monorepo.** One
`npm install`, one tsconfig, one node_modules for a stranger's 10-minute
path. Connectors stay self-contained folders loaded dynamically by name
(`connectors/<name>/index.ts`), so adding one never touches core. Splitting
into published workspace packages later is mechanical.

**Retrieval is LLM-free by design.** The MCP tools do retrieval only, so
they're fast and cheap for an agent to fan out over. The single place an LLM
appears is the web UI's ask loop (`web/agent.ts`): plan → parallel tool calls
→ synthesize with citations — the same pattern any MCP client (e.g. Claude
Code) implements itself on top of the same tools.

**Postgres for everything.** Store, FTS index, vector index, sync cursors,
project scoping — one database, one backup, one mental model. At the scale
where pgvector HNSW or GIN stops being enough you have a search-infrastructure
team and this document is no longer your bottleneck.

## Operational notes

- First model use downloads ~40MB into
  `node_modules/@huggingface/transformers/.cache` (repo-local; wiped by
  reinstalls).
- The db healthcheck forces TCP (`pg_isready -h localhost`) to dodge the
  false-ready window during Postgres's first-boot init.
- onnxruntime sometimes prints a `libc++abi ... mutex lock failed` line when a
  process is killed mid-teardown (e.g. an MCP client closing the server). It's
  after all output has been delivered; harmless noise.
- `signals` in every search result is the debugging story: if a ranking looks
  wrong, it shows which list(s) proposed the document and every factor applied.
