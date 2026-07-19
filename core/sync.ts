import { createHash } from 'node:crypto';
import { loadConfig, type SourceDef } from './config.js';
import { loadConnector } from './connectors.js';
import { assertEmbeddingMeta, query, toVectorLiteral } from './db.js';
import { getEmbeddings } from './embeddings/index.js';
import type { NormalizedRecord, SyncContext } from './types.js';

const EMBED_BATCH = 32;

export interface SyncStats {
  sourceId: string;
  seen: number;
  embedded: number;
  /** Records whose content was unchanged but whose metadata was refreshed in place (no re-embed). */
  metaUpdated: number;
  pruned: number;
}

/**
 * Order-independent serialization so a metadata diff ignores jsonb key reordering.
 * Keys with an `undefined` value are skipped, matching how jsonb stores them
 * (absent) — otherwise they'd coerce to the string "undefined" and thrash the
 * refresh every sync. Exported for unit testing.
 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  // Serialize undefined (and other non-serializable) array elements as null, mirroring
  // JSON.stringify's array semantics — flush() stores them in jsonb as null, so a hole
  // here would false-diff against the stored value and thrash the refresh every sync.
  if (Array.isArray(value)) return `[${value.map((el) => stableStringify(el) ?? 'null').join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

/** Upserts sources/projects/mappings from selvage.config.json into the DB. */
export async function applyConfig(): Promise<void> {
  const config = loadConfig();
  for (const s of config.sources) {
    await query(
      `INSERT INTO sources (id, connector, config) VALUES ($1, $2, $3)
       ON CONFLICT (id) DO UPDATE SET connector = $2, config = $3`,
      [s.id, s.connector, JSON.stringify(s.config)],
    );
  }
  for (const [name, p] of Object.entries(config.projects)) {
    await query(
      `INSERT INTO projects (name, description) VALUES ($1, $2)
       ON CONFLICT (name) DO UPDATE SET description = $2`,
      [name, p.description ?? null],
    );
    await query(`DELETE FROM project_sources WHERE project = $1`, [name]);
    for (const sid of p.sources) {
      await query(`INSERT INTO project_sources (project, source_id) VALUES ($1, $2)`, [name, sid]);
    }
  }
}

export async function syncSource(def: SourceDef): Promise<SyncStats> {
  const connector = await loadConnector(def.connector);
  const config = connector.validateConfig(def.config);
  const provider = getEmbeddings();
  await assertEmbeddingMeta(provider);

  const ctx: SyncContext = {
    sourceId: def.id,
    async getState<T>(key: string): Promise<T | null> {
      const res = await query<{ value: T }>(
        `SELECT value FROM sync_state WHERE source_id = $1 AND key = $2`,
        [def.id, key],
      );
      return res.rowCount ? res.rows[0].value : null;
    },
    async setState(key: string, value: unknown): Promise<void> {
      await query(
        `INSERT INTO sync_state (source_id, key, value) VALUES ($1, $2, $3)
         ON CONFLICT (source_id, key) DO UPDATE SET value = $3`,
        [def.id, key, JSON.stringify(value)],
      );
    },
    log(msg: string): void {
      console.error(`[selvage:${def.id}] ${msg}`);
    },
  };

  // Existing hashes let a re-sync skip re-embedding unchanged records; the
  // stored metadata lets us still refresh it in place when only it changed.
  const hashRes = await query<{ external_id: string; content_hash: string; metadata: Record<string, unknown> }>(
    `SELECT external_id, content_hash, metadata FROM documents WHERE source_id = $1`,
    [def.id],
  );
  const existing = new Map(hashRes.rows.map((r) => [r.external_id, { hash: r.content_hash, metadata: r.metadata }]));

  const seen: string[] = [];
  let embedded = 0;
  let metaUpdated = 0;
  let batch: Array<NormalizedRecord & { hash: string }> = [];

  const flush = async () => {
    if (batch.length === 0) return;
    const vectors = await provider.embedDocuments(batch.map((r) => r.document));
    for (let i = 0; i < batch.length; i++) {
      const rec = batch[i];
      const metadata = { ...rec.metadata, source: connector.name };
      await query(
        `INSERT INTO documents (source_id, external_id, content, content_hash, embedding, metadata, authored_at)
         VALUES ($1, $2, $3, $4, $5::vector, $6, $7)
         ON CONFLICT (source_id, external_id) DO UPDATE SET
           content = $3, content_hash = $4, embedding = $5::vector,
           metadata = $6, authored_at = $7, indexed_at = now()`,
        [
          def.id,
          rec.externalId,
          rec.document,
          rec.hash,
          toVectorLiteral(vectors[i]),
          JSON.stringify(metadata),
          rec.authoredAt ?? null,
        ],
      );
    }
    embedded += batch.length;
    batch = [];
  };

  for await (const rec of connector.sync(config, ctx)) {
    if (!rec.document.trim()) continue;
    seen.push(rec.externalId);
    const hash = createHash('sha256').update(rec.document).digest('hex');
    const prior = existing.get(rec.externalId);
    if (prior?.hash === hash) {
      // Content unchanged, so no re-embed — but metadata may have moved (e.g. a
      // newly extracted author). Refresh only the metadata column when it differs.
      const metadata = { ...rec.metadata, source: connector.name };
      if (stableStringify(prior.metadata) !== stableStringify(metadata)) {
        await query(
          `UPDATE documents SET metadata = $3 WHERE source_id = $1 AND external_id = $2`,
          [def.id, rec.externalId, JSON.stringify(metadata)],
        );
        metaUpdated++;
      }
      continue;
    }
    batch.push({ ...rec, hash });
    if (batch.length >= EMBED_BATCH) await flush();
  }
  await flush();

  let pruned = 0;
  if (connector.syncMode === 'full') {
    const res = await query(
      `DELETE FROM documents WHERE source_id = $1 AND NOT (external_id = ANY($2))`,
      [def.id, seen],
    );
    pruned = res.rowCount ?? 0;
  }

  return { sourceId: def.id, seen: seen.length, embedded, metaUpdated, pruned };
}
