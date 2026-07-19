import { assertEmbeddingMeta, query, toVectorLiteral } from '../db.js';
import { getEmbeddings } from '../embeddings/index.js';
import type { DocMetadata, SearchOptions, SearchResult } from '../types.js';
import { recencyDecay } from './recency.js';
import { rerank } from './rerank.js';
import { rrf } from './rrf.js';

const CANDIDATES = 50; // depth of each ranked list feeding the fusion
const RERANK_POOL = 12; // fused top-N handed to the cross-encoder (CPU latency budget)

/**
 * The hybrid pipeline, deliberately LLM-free (fast + cheap to call directly):
 *
 *   full-text (GIN) ─┐
 *   vector (HNSW)  ──┼─ RRF ─ recency decay ─ cross-encoder rerank ─ results
 *   rare terms (IDF)─┘
 */
export async function hybridSearch(
  queryText: string,
  opts: SearchOptions = {},
): Promise<SearchResult[]> {
  if (!queryText.trim()) throw new Error('[selvage] Empty query');
  const provider = getEmbeddings();
  await assertEmbeddingMeta(provider);

  const scope = await resolveScope(opts);
  const limit = opts.limit ?? 10;
  const useRerank = opts.rerank ?? process.env.SELVAGE_RERANK !== 'false';
  const halfLife = opts.halfLifeDays ?? Number(process.env.SELVAGE_HALF_LIFE_DAYS ?? 90);

  const [fts, vector, rare] = await Promise.all([
    ftsList(queryText, scope),
    vectorList(queryText, scope),
    (opts.rareTerms ?? true) ? rareTermList(queryText, scope) : Promise.resolve([]),
  ]);

  const lists = [
    { name: 'fts', ids: fts },
    { name: 'vector', ids: vector },
  ];
  if (rare.length > 0) lists.push({ name: 'rare', ids: rare });

  const fused = rrf(lists);
  if (fused.size === 0) return [];

  const rows = await query<{
    id: number;
    source_id: string;
    external_id: string;
    content: string;
    metadata: DocMetadata;
    authored_at: string | null;
  }>(
    `SELECT id, source_id, external_id, content, metadata, authored_at
     FROM documents WHERE id = ANY($1)`,
    [[...fused.keys()]],
  );

  const now = Date.now();
  let candidates = rows.rows.map((row) => {
    const entry = fused.get(row.id)!;
    const recency = recencyDecay(row.authored_at, halfLife, now);
    return { row, entry, recency, prelim: entry.score * recency };
  });
  candidates.sort((a, b) => b.prelim - a.prelim);
  // Pool never truncates below the caller's limit.
  candidates = candidates.slice(0, useRerank ? Math.max(RERANK_POOL, limit) : limit);

  // Rerank orders the pool by true query relevance; recency still multiplies
  // in so a stale near-duplicate can't outrank the current version. Logits are
  // min-max normalized within the pool (to [0.1, 1] so the weakest candidate
  // still feels recency): scores are pool-relative, not comparable across queries.
  const rerankLogits = useRerank
    ? await rerank(queryText, candidates.map((c) => c.row.content))
    : null;
  let rerankScores: number[] | null = null;
  if (rerankLogits) {
    const min = Math.min(...rerankLogits);
    const max = Math.max(...rerankLogits);
    rerankScores = rerankLogits.map((l) =>
      max === min ? 1 : 0.1 + 0.9 * ((l - min) / (max - min)),
    );
  }

  const results: SearchResult[] = candidates.map((c, i) => ({
    id: c.row.id,
    sourceId: c.row.source_id,
    externalId: c.row.external_id,
    content: c.row.content,
    metadata: c.row.metadata,
    // pg hands timestamptz back as a Date; the public type is an ISO string.
    authoredAt: c.row.authored_at ? new Date(c.row.authored_at).toISOString() : null,
    score: rerankScores ? rerankScores[i] * c.recency : c.prelim,
    signals: {
      ftsRank: c.entry.ranks.fts,
      vectorRank: c.entry.ranks.vector,
      rareTermRank: c.entry.ranks.rare,
      rrf: c.entry.score,
      recency: c.recency,
      ...(rerankLogits ? { rerank: rerankLogits[i] } : {}),
    },
  }));

  results.sort((a, b) => b.score - a.score);
  return results.slice(0, limit);
}

/** project + explicit sources → source-id scope; null = unscoped (all sources). */
export async function resolveScope(opts: SearchOptions): Promise<string[] | null> {
  const ids = new Set(opts.sources ?? []);
  if (opts.project) {
    const known = await query(`SELECT 1 FROM projects WHERE name = $1`, [opts.project]);
    if (known.rowCount === 0) {
      const all = await query<{ name: string }>(`SELECT name FROM projects ORDER BY name`);
      throw new Error(
        `[selvage] Unknown project "${opts.project}". Known: ${all.rows.map((r) => r.name).join(', ') || '(none)'}`,
      );
    }
    const res = await query<{ source_id: string }>(
      `SELECT source_id FROM project_sources WHERE project = $1`,
      [opts.project],
    );
    for (const r of res.rows) ids.add(r.source_id);
    return [...ids]; // possibly empty: an empty project matches nothing, by design
  }
  return ids.size > 0 ? [...ids] : null;
}

async function ftsList(q: string, scope: string[] | null): Promise<number[]> {
  const res = await query<{ id: number }>(
    `SELECT d.id
     FROM documents d, websearch_to_tsquery('english', $1) tsq
     WHERE d.tsv @@ tsq AND ($2::text[] IS NULL OR d.source_id = ANY($2))
     ORDER BY ts_rank_cd(d.tsv, tsq) DESC
     LIMIT $3`,
    [q, scope, CANDIDATES],
  );
  return res.rows.map((r) => r.id);
}

async function vectorList(q: string, scope: string[] | null): Promise<number[]> {
  const embedding = await getEmbeddings().embedQuery(q);
  const res = await query<{ id: number }>(
    `SELECT id FROM documents
     WHERE embedding IS NOT NULL AND ($2::text[] IS NULL OR source_id = ANY($2))
     ORDER BY embedding <=> $1::vector
     LIMIT $3`,
    [toVectorLiteral(embedding), scope, CANDIDATES],
  );
  return res.rows.map((r) => r.id);
}

/** Rare-term candidate tokens: lowercased, deduped in query order, capped at 12. */
export function rareTermTokens(q: string): string[] {
  return [...new Set(q.toLowerCase().match(/[a-z0-9_][a-z0-9_./-]{2,}/g) ?? [])].slice(0, 12);
}

/**
 * Pure selection step: a token is rare when it matches at least one document
 * but no more than max(5, 2% of corpus). Preserves token order.
 */
export function selectRareTerms(
  words: string[],
  dfByWord: Map<string, number>,
  corpusSize: number,
): string[] {
  const rareCutoff = Math.max(5, Math.ceil(corpusSize * 0.02));
  return words.filter((w) => {
    const df = dfByWord.get(w) ?? 0;
    return df > 0 && df <= rareCutoff;
  });
}

/**
 * IDF-style rare-term list: query tokens that appear in almost no documents
 * (error codes, flag names, ticket ids) get their own ranked list so one rare
 * exact match can't drown under generic-but-frequent matches in the other two.
 */
async function rareTermList(q: string, scope: string[] | null): Promise<number[]> {
  const words = rareTermTokens(q);
  if (words.length === 0) return [];

  // Corpus size + per-token document frequency in one round-trip
  // (was one count(*) query per token, up to 13 sequential queries).
  const stats = await query<{ word: string; df: number; n: number }>(
    `WITH corpus AS (
       SELECT count(*)::int AS n FROM documents
       WHERE ($2::text[] IS NULL OR source_id = ANY($2))
     )
     SELECT w.word, count(d.id)::int AS df, (SELECT n FROM corpus) AS n
     FROM unnest($1::text[]) AS w(word)
     LEFT JOIN documents d
       ON d.tsv @@ plainto_tsquery('english', w.word)
      AND ($2::text[] IS NULL OR d.source_id = ANY($2))
     GROUP BY w.word`,
    [words, scope],
  );
  const n = stats.rows[0].n;
  if (n === 0) return [];

  const rare = selectRareTerms(words, new Map(stats.rows.map((r) => [r.word, r.df])), n);
  if (rare.length === 0) return [];

  const res = await query<{ id: number }>(
    `SELECT d.id
     FROM documents d, websearch_to_tsquery('english', $1) tsq
     WHERE d.tsv @@ tsq AND ($2::text[] IS NULL OR d.source_id = ANY($2))
     ORDER BY ts_rank(d.tsv, tsq) DESC
     LIMIT $3`,
    [rare.join(' OR '), scope, CANDIDATES],
  );
  return res.rows.map((r) => r.id);
}
