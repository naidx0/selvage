import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import type { EmbeddingProvider } from './types.js';

const here = dirname(fileURLToPath(import.meta.url));

export const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgres://selvage:selvage@localhost:5433/selvage';

let pool: pg.Pool | null = null;

export function getPool(): pg.Pool {
  if (!pool) {
    pool = new pg.Pool({ connectionString: DATABASE_URL, max: 10 });
    pool.on('error', (err) => {
      console.error(`[selvage] postgres pool error: ${err.message}`);
    });
  }
  return pool;
}

export async function query<R extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  params?: unknown[],
): Promise<pg.QueryResult<R>> {
  try {
    return await getPool().query<R>(text, params);
  } catch (err) {
    if (err instanceof Error && /ECONNREFUSED|does not exist/.test(err.message)) {
      err.message += `\n[selvage] Is the database up? Try: npm run setup  (DATABASE_URL=${DATABASE_URL})`;
    }
    throw err;
  }
}

export async function closePool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
}

/** pgvector wire format: '[0.1,0.2,...]' passed as text and cast with ::vector. */
export function toVectorLiteral(embedding: number[]): string {
  return `[${embedding.join(',')}]`;
}

export async function migrate(provider: EmbeddingProvider): Promise<void> {
  const template = readFileSync(join(here, 'schema.sql'), 'utf8');
  const sql = template.replaceAll('{{EMBED_DIM}}', String(provider.dimension));
  await query(sql);

  const existing = await query<{ value: { id: string; dimension: number } }>(
    `SELECT value FROM meta WHERE key = 'embedding'`,
  );
  if (existing.rowCount === 0) {
    await query(`INSERT INTO meta (key, value) VALUES ('embedding', $1)`, [
      JSON.stringify({ id: provider.id, dimension: provider.dimension }),
    ]);
  } else {
    assertProviderMatches(existing.rows[0].value, provider);
  }
}

/** Fails loudly when the configured provider doesn't match what the index was built with. */
export async function assertEmbeddingMeta(provider: EmbeddingProvider): Promise<void> {
  const res = await query<{ value: { id: string; dimension: number } }>(
    `SELECT value FROM meta WHERE key = 'embedding'`,
  );
  if (res.rowCount === 0) {
    throw new Error(`[selvage] Database not migrated. Run: npm run setup`);
  }
  assertProviderMatches(res.rows[0].value, provider);
}

function assertProviderMatches(
  stored: { id: string; dimension: number },
  provider: EmbeddingProvider,
): void {
  if (stored.id !== provider.id || stored.dimension !== provider.dimension) {
    throw new Error(
      `[selvage] Embedding provider mismatch: index was built with "${stored.id}" ` +
        `(dim ${stored.dimension}) but the current config is "${provider.id}" ` +
        `(dim ${provider.dimension}). Vectors from different models are not comparable. ` +
        `Either restore the original SELVAGE_EMBEDDINGS/SELVAGE_EMBED_MODEL settings, or ` +
        `rebuild the index: docker compose down -v && npm run setup && npm run sync`,
    );
  }
}
