import { z } from 'zod';
import { chunkText } from '../../core/chunking.js';
import type { Connector, NormalizedRecord, SyncContext } from '../../core/types.js';

/**
 * Generic Postgres/MySQL-style table connector — the reference
 * "bring your own database" example. Point it at a table (or arbitrary
 * SQL) and map columns onto the shared schema. Full sync: rows deleted
 * at the source disappear from the index on the next run.
 *
 * The id column must be orderable (keyset pagination sorts on it).
 */
const ConfigSchema = z
  .object({
    /** Env var holding the source database URL — credentials never live in config. */
    connectionStringEnv: z.string().default('SELVAGE_PG_SOURCE_URL'),
    /** Either a table name... */
    table: z.string().optional(),
    /** ...or an arbitrary SQL query to index (must expose the mapped columns). */
    query: z.string().optional(),
    columns: z.object({
      id: z.string(),
      content: z.string(),
      title: z.string().optional(),
      author: z.string().optional(),
      timestamp: z.string().optional(),
      uri: z.string().optional(),
    }),
    batchSize: z.number().default(500),
    access_scope: z.string().optional(),
  })
  .refine((c) => Boolean(c.table) !== Boolean(c.query), {
    message: 'Provide exactly one of "table" or "query"',
  });

type Config = z.infer<typeof ConfigSchema>;

function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

/** Pure row → records mapping (chunks long content) — exported for tests. */
export function rowToRecords(
  row: Record<string, unknown>,
  config: Config,
  sourceLabel: string,
): NormalizedRecord[] {
  const cols = config.columns;
  const id = String(row[cols.id]);
  const content = String(row[cols.content] ?? '');
  const base = {
    metadata: {
      title: cols.title ? String(row[cols.title] ?? '') || `${sourceLabel} #${id}` : `${sourceLabel} #${id}`,
      ...(cols.uri && row[cols.uri] ? { uri: String(row[cols.uri]) } : {}),
      ...(cols.author && row[cols.author] ? { author: String(row[cols.author]) } : {}),
      ...(config.access_scope ? { access_scope: config.access_scope } : {}),
    },
    authoredAt:
      cols.timestamp && row[cols.timestamp] ? new Date(row[cols.timestamp] as string) : undefined,
  };
  const chunks = chunkText(content);
  if (chunks.length <= 1) {
    return [{ externalId: id, document: content, ...base }];
  }
  return chunks.map((chunk, i) => ({
    externalId: `${id}#${i}`,
    document: chunk.text,
    ...base,
  }));
}

const postgres: Connector<Config> = {
  name: 'postgres',
  syncMode: 'full',

  validateConfig(raw: unknown): Config {
    return ConfigSchema.parse(raw);
  },

  async *sync(config: Config, ctx: SyncContext): AsyncIterable<NormalizedRecord> {
    const url = process.env[config.connectionStringEnv];
    if (!url) {
      throw new Error(
        `[selvage] Postgres source "${ctx.sourceId}": env var ${config.connectionStringEnv} is not set.`,
      );
    }
    const pg = await import('pg');
    const pool = new pg.default.Pool({ connectionString: url, max: 2 });
    const idCol = quoteIdent(config.columns.id);
    const relation = config.table ? quoteIdent(config.table) : `(${config.query}) AS selvage_src`;
    const label = config.table ?? 'row';

    try {
      let lastId: unknown = null;
      let total = 0;
      for (;;) {
        const res = await pool.query(
          lastId === null
            ? `SELECT * FROM ${relation} ORDER BY ${idCol} LIMIT $1`
            : `SELECT * FROM ${relation} WHERE ${idCol} > $2 ORDER BY ${idCol} LIMIT $1`,
          lastId === null ? [config.batchSize] : [config.batchSize, lastId],
        );
        if (res.rows.length === 0) break;
        for (const row of res.rows) {
          lastId = row[config.columns.id];
          if (lastId === null || lastId === undefined) {
            throw new Error(`[selvage] Postgres source "${ctx.sourceId}": null id in column ${config.columns.id}`);
          }
          yield* rowToRecords(row, config, label);
          total++;
        }
        if (res.rows.length < config.batchSize) break;
      }
      ctx.log(`read ${total} rows from ${config.table ?? 'query'}`);
    } finally {
      await pool.end();
    }
  },
};

export default postgres;
