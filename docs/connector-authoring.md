# Writing a connector

A connector is one folder with one default export. You never touch core:
`connectors/<name>/index.ts` is loaded dynamically when a source in
`selvage.config.json` names it.

## The contract

```ts
import type { Connector, NormalizedRecord, SyncContext } from '../../core/types.js';

const myConnector: Connector<MyConfig> = {
  name: 'my-connector',        // must equal the folder name
  syncMode: 'full',            // or 'incremental' — see below
  validateConfig(raw) { ... }, // parse + validate config, throw on bad input
  async *sync(config, ctx) {   // yield NormalizedRecords
    yield {
      externalId: 'stable-id-within-this-source',
      document: 'the text to index (chunk long content!)',
      metadata: { title: '...', uri: 'https://link-back-to-origin', author: '...' },
      authoredAt: new Date('2026-01-01'),
    };
  },
};
export default myConnector;
```

That's the whole surface. Core handles everything else: embedding, batching,
upserts, change detection (content hashes — re-yielding unchanged records is
free), pruning, and project scoping.

### The four fields that matter

- **`externalId`** — stable identity of a record *within your source*. File
  path + chunk index, `channel:timestamp`, row primary key. If it changes
  between runs you'll re-index (and, in `full` mode, orphan the old row —
  which then gets pruned, so it self-heals but wastes embeddings).
- **`document`** — what gets embedded and full-text indexed. Chunk long
  content: import `chunkText` / `chunkMarkdown` / `chunkFile` from
  `core/chunking.js` and emit one record per chunk (`id#0`, `id#1`, ...).
- **`metadata.uri`** — the citation pointer. Everything downstream (MCP
  results, web UI links) uses it; a record without a uri can't be clicked.
- **`authoredAt`** — feeds recency decay. Omit it and the record is treated
  as old (decay floor). `metadata.author` feeds `selvage_who_knows`.

### `syncMode`

- **`full`** — every run yields every live record. Core deletes rows whose
  externalId didn't appear this run. Right for sources you can enumerate
  cheaply (filesystem, database table).
- **`incremental`** — yield only new/changed records, resume from a cursor you
  keep in `ctx.getState()/setState()` (durable, per-source, survives
  restarts). Right for append-mostly streams (chat, event logs). Nothing is
  ever pruned.

### Rules

1. **Secrets come from env vars, never from config.** Take the *name* of an
   env var in config (`tokenEnv`), read it in `sync`, and throw a clear error
   naming the var and the scopes/permissions needed if it's missing.
2. **Fail loudly.** No empty-catch, no silently skipping a failing API call.
   If the source is unreachable or a scope is missing, throw with the fix in
   the message. A sync that "succeeds" with half the data is worse than one
   that fails.
3. **Keep normalization pure and exported.** Put the raw-record → 
   NormalizedRecord mapping in a plain exported function and unit-test it with
   a fixture (see `messageToRecord` in the slack connector and
   `tests/connectors.test.ts`). The API-walking part then stays trivial.
4. **Log through `ctx.log`** — it writes to stderr. stdout belongs to the MCP
   protocol; a stray `console.log` in a connector corrupts the stream.

## Complete example: a JSON-lines connector (~50 lines)

Indexes a `.jsonl` file where each line is `{"id": "...", "text": "...",
"title": "...", "date": "..."}`:

```ts
// connectors/jsonl/index.ts
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';
import { chunkText } from '../../core/chunking.js';
import type { Connector, NormalizedRecord, SyncContext } from '../../core/types.js';

const ConfigSchema = z.object({ path: z.string() });
type Config = z.infer<typeof ConfigSchema>;

const Line = z.object({
  id: z.string(),
  text: z.string(),
  title: z.string().optional(),
  date: z.string().optional(),
});

const jsonl: Connector<Config> = {
  name: 'jsonl',
  syncMode: 'full',
  validateConfig: (raw) => ConfigSchema.parse(raw),

  async *sync(config: Config, ctx: SyncContext): AsyncIterable<NormalizedRecord> {
    const path = resolve(config.path);
    const lines = (await readFile(path, 'utf8')).split('\n').filter((l) => l.trim());
    for (const [i, line] of lines.entries()) {
      const parsed = Line.safeParse(JSON.parse(line));
      if (!parsed.success) {
        throw new Error(`[selvage] ${path}:${i + 1} is not a valid record: ${parsed.error.message}`);
      }
      const rec = parsed.data;
      const chunks = chunkText(rec.text);
      for (const [c, chunk] of chunks.entries()) {
        yield {
          externalId: chunks.length > 1 ? `${rec.id}#${c}` : rec.id,
          document: chunk.text,
          metadata: { title: rec.title ?? rec.id, uri: `${path}:${i + 1}` },
          authoredAt: rec.date ? new Date(rec.date) : undefined,
        };
      }
    }
    ctx.log(`read ${lines.length} records from ${path}`);
  },
};

export default jsonl;
```

Register it in `selvage.config.json` and sync:

```json
{ "id": "notes", "connector": "jsonl", "config": { "path": "./notes.jsonl" } }
```

```bash
npx tsx cli.ts sync notes
npx tsx cli.ts search "anything in your notes"
```

## Shipped connectors as references

| Connector | Shows how to | Config essentials |
|---|---|---|
| `filesystem` | walk + language-aware chunking, `full` pruning | `path`, `exclude`, `maxFileSizeKb` |
| `slack` | polling with durable cursors, thread fetching, secrets-from-env, rate limits (SDK built-in) | `channels: [C...]`, `tokenEnv`, `lookbackDays` |
| `postgres` | bring-your-own-database, keyset pagination, column mapping | `table` or `query`, `columns: {id, content, title?, author?, timestamp?, uri?}`, `connectionStringEnv` |

Slack source example (bot scopes: `channels:history`, `channels:read`,
`users:read`, `team:read`; bot must be in each channel):

```json
{
  "id": "eng-slack",
  "connector": "slack",
  "config": { "channels": ["C0123ABC", "C0456DEF"], "lookbackDays": 180 }
}
```

Postgres source example (see `examples/postgres-seed.sql` for a ready-made
sample table):

```json
{
  "id": "tickets",
  "connector": "postgres",
  "config": {
    "table": "support_tickets",
    "columns": { "id": "id", "content": "body", "title": "subject", "author": "agent", "timestamp": "updated_at" }
  }
}
```

## Checklist before you ship one

- [ ] `validateConfig` rejects nonsense with messages that name the field
- [ ] Missing credentials throw an error that says which env var and which scopes
- [ ] Long content is chunked, not embedded whole
- [ ] `externalId` is stable across runs
- [ ] `uri` points somewhere a human can open
- [ ] Normalization is a pure exported function with a fixture test
- [ ] `npx tsx cli.ts sync <id>` twice in a row: second run embeds 0 records
      (hash skip working) and prunes only what actually disappeared
