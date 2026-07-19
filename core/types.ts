/** Shared contracts. Connectors and embedding providers implement these;
 *  nothing connector-specific may leak past NormalizedRecord. */

export interface DocMetadata {
  /** Connector type that produced the record ("filesystem", "slack", ...). Set by core. */
  source: string;
  title?: string;
  /** Pointer back to the origin: file path, Slack permalink, row URL... Used for citations. */
  uri?: string;
  author?: string;
  /** Opaque access label. Stored and surfaced in results, but not enforced and
   *  not exposed as a search filter — enforcement is the caller's job. */
  access_scope?: string;
  [key: string]: unknown;
}

/** The shared schema every connector normalizes into. Embeddings are computed
 *  by core at sync time — connectors never embed. */
export interface NormalizedRecord {
  /** Stable id within the source (file path + chunk index, slack channel:ts, row pk). */
  externalId: string;
  document: string;
  metadata: Omit<DocMetadata, 'source'> & { source?: string };
  authoredAt?: Date;
}

export interface SyncContext {
  sourceId: string;
  /** Durable per-source key/value state (poll cursors etc.), backed by the sync_state table. */
  getState<T>(key: string): Promise<T | null>;
  setState(key: string, value: unknown): Promise<void>;
  /** Logs to stderr (stdout belongs to the MCP protocol — never write to it from core). */
  log(msg: string): void;
}

export interface Connector<C = unknown> {
  /** Connector type name. Must match its folder: connectors/<name>/index.ts */
  name: string;
  /** 'full': every run yields every live record and core prunes the rest.
   *  'incremental': runs yield only new records; nothing is pruned. */
  syncMode: 'full' | 'incremental';
  /** Parse + validate raw config from selvage.config.json. Throw on anything invalid. */
  validateConfig(raw: unknown): C;
  /** Yield normalized records. Batching, embedding, and upserts are core's job. */
  sync(config: C, ctx: SyncContext): AsyncIterable<NormalizedRecord>;
}

export interface EmbeddingProvider {
  /** Identity persisted to the meta table; a mismatch at query time fails loudly. */
  id: string;
  dimension: number;
  embedDocuments(texts: string[]): Promise<number[][]>;
  embedQuery(text: string): Promise<number[]>;
}

export interface SearchSignals {
  ftsRank?: number;
  vectorRank?: number;
  rareTermRank?: number;
  rrf: number;
  recency: number;
  /** Raw cross-encoder logit (unbounded; higher = more relevant). */
  rerank?: number;
}

export interface SearchResult {
  id: number;
  sourceId: string;
  externalId: string;
  content: string;
  metadata: DocMetadata;
  authoredAt: string | null;
  /** Final ranking score (rerank * recency when reranking is on, else rrf * recency). */
  score: number;
  signals: SearchSignals;
}

export interface SearchOptions {
  /** Scope to a named project (a bundle of sources). */
  project?: string;
  /** Scope to explicit source ids. Combines with project as a union. */
  sources?: string[];
  limit?: number;
  /** Cross-encoder rerank of the fused top-N. Default true (env SELVAGE_RERANK). */
  rerank?: boolean;
  /** IDF-style rare-term list feeding the fusion. Default true. */
  rareTerms?: boolean;
  halfLifeDays?: number;
}
