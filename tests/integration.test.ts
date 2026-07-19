import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';

/**
 * DB-backed integration suite. Runs against a dedicated `selvage_test` database in
 * the same Postgres container as the demo `selvage` DB — the `selvage` database is
 * never written to (the maintenance connection below only issues CREATE DATABASE).
 *
 * Determinism strategy: create selvage_test once (42P04 = already exists is fine),
 * run the idempotent migrate(), then TRUNCATE the app tables. TRUNCATE beats
 * drop+recreate here because DROP DATABASE ... WITH (FORCE) is version-dependent
 * and racy against lingering connections, while schema.sql is all IF NOT EXISTS
 * so migrate() on an existing DB is a safe no-op. `meta` is deliberately left
 * alone: it pins the embedding provider identity, and a mismatch from a stale
 * run should fail loudly in migrate() rather than be silently erased.
 */

// Derive the selvage_test connection from DATABASE_URL when the harness supplies one
// (swap the db name to selvage_test), else default to the local demo container. The
// maintenance connection issues only CREATE DATABASE and never writes app tables,
// so the base database is never mutated.
const BASE_URL = process.env.DATABASE_URL ?? 'postgres://selvage:selvage@localhost:5433/selvage';
const MAINTENANCE_URL = BASE_URL;
const TEST_URL = (() => {
  const u = new URL(BASE_URL);
  u.pathname = '/selvage_test';
  return u.toString();
})();

// core/db.ts snapshots DATABASE_URL into a module-level const at import time, so
// this must run before ANY app-module import (BASE_URL is read from it just above
// first). Only vitest and pg are imported statically (neither reads this env);
// every app module is dynamically imported in beforeAll, after this line takes effect.
process.env.DATABASE_URL = TEST_URL;

let db: typeof import('../core/db.js');
let syncMod: typeof import('../core/sync.js');
let searchMod: typeof import('../core/retrieval/search.js');
let whoKnowsMod: typeof import('../core/retrieval/whoKnows.js');
let sourceDef: import('../core/config.js').SourceDef;
let firstSync: import('../core/sync.js').SyncStats;

describe('integration: selvage_test end-to-end', () => {
  beforeAll(async () => {
    const admin = new pg.Client({ connectionString: MAINTENANCE_URL });
    await admin.connect();
    try {
      await admin.query('CREATE DATABASE selvage_test');
    } catch (err) {
      // 42P04 duplicate_database: fine, reuse it. Anything else is a real failure.
      if ((err as { code?: string }).code !== '42P04') throw err;
    } finally {
      await admin.end();
    }

    db = await import('../core/db.js');
    if (db.DATABASE_URL !== TEST_URL) {
      throw new Error(`pool bound to ${db.DATABASE_URL}, expected ${TEST_URL} — env set too late`);
    }
    syncMod = await import('../core/sync.js');
    searchMod = await import('../core/retrieval/search.js');
    whoKnowsMod = await import('../core/retrieval/whoKnows.js');
    const { loadConfig } = await import('../core/config.js');
    const { getEmbeddings } = await import('../core/embeddings/index.js');

    await db.migrate(getEmbeddings());
    // CASCADE reaches documents, project_sources, and sync_state via their FKs.
    await db.query('TRUNCATE sources, projects RESTART IDENTITY CASCADE');

    await syncMod.applyConfig();
    const config = loadConfig();
    const def = config.sources.find((s) => s.id === 'example-docs');
    if (!def) throw new Error('selvage.config.json has no "example-docs" source');
    sourceDef = def;

    firstSync = await syncMod.syncSource(sourceDef);
    expect(firstSync.seen).toBeGreaterThan(0);
    expect(firstSync.embedded).toBe(firstSync.seen); // fresh tables: everything embeds
  }, 120_000);

  afterAll(async () => {
    await db?.closePool();
  });

  it(
    'exact-token search ranks the error-registry chunk and postmortem top-2',
    async () => {
      const results = await searchMod.hybridSearch('ERR_GRIPPER_TIMEOUT_0x2F');
      expect(results.length).toBeGreaterThanOrEqual(2);
      const top2 = results.slice(0, 2);
      const uris = top2.map((r) => String(r.metadata.uri ?? ''));
      expect(uris.some((u) => u.includes('api-reference.md'))).toBe(true);
      expect(uris.some((u) => u.includes('postmortem-2026-03-12.md'))).toBe(true);
      const apiHit = top2.find((r) => String(r.metadata.uri ?? '').includes('api-reference.md'))!;
      expect(String(apiHit.metadata.title ?? '')).toMatch(/error registry/i);
      expect(results[0].score).toBeGreaterThan(0.9);
    },
    // First search of the run: rerank is on (locks the full pipeline) and may
    // lazily download/load the cross-encoder on a cold cache — allow 120s.
    120_000,
  );

  it(
    'semantic search ranks onboarding first for a paraphrased question',
    async () => {
      const results = await searchMod.hybridSearch('how do new engineers get set up');
      expect(results.length).toBeGreaterThan(0);
      expect(String(results[0].metadata.uri ?? '')).toContain('onboarding.md');
    },
    60_000,
  );

  it(
    'project "handbook" scopes results to the example-docs source',
    async () => {
      const results = await searchMod.hybridSearch('how do we deploy a release', {
        project: 'handbook',
      });
      expect(results.length).toBeGreaterThan(0);
      for (const r of results) expect(r.sourceId).toBe('example-docs');
    },
    60_000,
  );

  it(
    'unknown project fails loudly, naming the project',
    async () => {
      await expect(searchMod.hybridSearch('anything', { project: 'nope' })).rejects.toThrow(/nope/);
    },
    60_000,
  );

  it(
    'whoKnows surfaces the postmortem author for a gripper query',
    async () => {
      const holders = await whoKnowsMod.whoKnows('gripper');
      expect(holders.length).toBeGreaterThan(0);
      expect(holders.map((h) => h.author)).toContain('Priya Raman');
    },
    60_000,
  );

  it(
    'a second sync is idempotent: same seen count, zero re-embeds, stable row count',
    async () => {
      const before = await db.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM documents WHERE source_id = $1',
        [sourceDef.id],
      );
      const second = await syncMod.syncSource(sourceDef);
      expect(second.seen).toBe(firstSync.seen);
      expect(second.embedded).toBe(0); // unchanged content hashes are skipped
      expect(second.pruned).toBe(0);
      const after = await db.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM documents WHERE source_id = $1',
        [sourceDef.id],
      );
      expect(after.rows[0].n).toBe(before.rows[0].n);
    },
    120_000,
  );

  it(
    'the top hit carries the documented ranking signals',
    async () => {
      const [top] = await searchMod.hybridSearch('ERR_GRIPPER_TIMEOUT_0x2F', { limit: 1 });
      expect(top).toBeDefined();
      expect(typeof top.signals.rrf).toBe('number');
      expect(top.signals.rrf).toBeGreaterThan(0);
      expect(typeof top.signals.recency).toBe('number');
      expect(top.signals.recency).toBeGreaterThan(0);
      expect(top.signals.recency).toBeLessThanOrEqual(1);
    },
    60_000,
  );

  it(
    'refreshes metadata in place when a row synced before author extraction is re-synced',
    async () => {
      // Reproduce the real upgrade: a DB synced before author extraction existed
      // has no `author` key. Strip it from the postmortem's rows, then re-sync.
      const stripped = await db.query(
        `UPDATE documents SET metadata = metadata - 'author'
         WHERE source_id = $1 AND metadata->>'path' = $2`,
        [sourceDef.id, 'postmortem-2026-03-12.md'],
      );
      expect(stripped.rowCount).toBe(2);

      const refreshed = await syncMod.syncSource(sourceDef);
      expect(refreshed.metaUpdated).toBe(2); // both postmortem chunks re-stamped
      expect(refreshed.embedded).toBe(0); // content unchanged: metadata-only, no re-embed

      const back = await db.query<{ author: string | null }>(
        `SELECT metadata->>'author' AS author FROM documents
         WHERE source_id = $1 AND metadata->>'path' = $2`,
        [sourceDef.id, 'postmortem-2026-03-12.md'],
      );
      expect(back.rows).toHaveLength(2);
      for (const row of back.rows) expect(row.author).toBe('Priya Raman');

      // Now that author is present again, another sync must not thrash the column.
      const stable = await syncMod.syncSource(sourceDef);
      expect(stable.metaUpdated).toBe(0);
    },
    120_000,
  );

  it(
    'listSources and listProjects report the synced example-docs and handbook project',
    async () => {
      const { listSources, listProjects } = await import('../core/listing.js');

      const sources = await listSources();
      const docs = sources.find((s) => s.id === 'example-docs');
      expect(docs).toBeDefined();
      expect(docs!.documents).toBe(12);
      expect(docs!.lastIndexed).not.toBeNull();

      const projects = await listProjects();
      const handbook = projects.find((p) => p.name === 'handbook');
      expect(handbook).toBeDefined();
      expect(handbook!.sources).toEqual(['example-docs']);
    },
    60_000,
  );
});
