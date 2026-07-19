-- Selvage unified store. {{EMBED_DIM}} is substituted by `selvage migrate` from the
-- active embedding provider so the column always matches the model.
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS sources (
  id         TEXT PRIMARY KEY,
  connector  TEXT NOT NULL,
  config     JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS documents (
  id           BIGSERIAL PRIMARY KEY,
  source_id    TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  external_id  TEXT NOT NULL,
  content      TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  embedding    vector({{EMBED_DIM}}),
  metadata     JSONB NOT NULL DEFAULT '{}',
  authored_at  TIMESTAMPTZ,
  indexed_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  tsv          tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED,
  UNIQUE (source_id, external_id)
);

CREATE INDEX IF NOT EXISTS documents_tsv_idx       ON documents USING gin (tsv);
CREATE INDEX IF NOT EXISTS documents_embedding_idx ON documents USING hnsw (embedding vector_cosine_ops);
CREATE INDEX IF NOT EXISTS documents_source_idx    ON documents (source_id);

CREATE TABLE IF NOT EXISTS projects (
  name        TEXT PRIMARY KEY,
  description TEXT
);

-- A source can belong to many projects; membership is a mapping, never a copy.
CREATE TABLE IF NOT EXISTS project_sources (
  project   TEXT NOT NULL REFERENCES projects(name) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  PRIMARY KEY (project, source_id)
);

-- Durable connector state (poll cursors etc.)
CREATE TABLE IF NOT EXISTS sync_state (
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  key       TEXT NOT NULL,
  value     JSONB NOT NULL,
  PRIMARY KEY (source_id, key)
);

-- Records which embedding provider/dimension the index was built with, so a
-- provider swap fails loudly instead of silently comparing incompatible vectors.
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value JSONB NOT NULL
);
