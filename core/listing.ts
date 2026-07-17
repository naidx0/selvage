/**
 * Shared sources/projects listings — the one home for SQL that was previously
 * copy-pasted across the CLI, MCP server, web server, and web agent. Each
 * call site keeps its own output formatting; these return the column superset.
 */
import { query } from './db.js';

export interface SourceListing {
  id: string;
  connector: string;
  documents: number;
  /** max(indexed_at) in Postgres text format (e.g. "2026-07-17 04:30:09.28+00"); null when no documents. */
  lastIndexed: string | null;
}

export interface ProjectListing {
  name: string;
  description: string | null;
  sources: string[];
}

/** Every registered source with its document count and last index time. */
export async function listSources(): Promise<SourceListing[]> {
  const res = await query<{
    id: string;
    connector: string;
    documents: number;
    last_indexed: string | null;
  }>(
    `SELECT s.id, s.connector, count(d.id)::int AS documents, max(d.indexed_at)::text AS last_indexed
     FROM sources s LEFT JOIN documents d ON d.source_id = s.id
     GROUP BY s.id, s.connector ORDER BY s.id`,
  );
  return res.rows.map((r) => ({
    id: r.id,
    connector: r.connector,
    documents: r.documents,
    lastIndexed: r.last_indexed,
  }));
}

/** Every project with the source ids it bundles. */
export async function listProjects(): Promise<ProjectListing[]> {
  const res = await query<ProjectListing>(
    `SELECT p.name, p.description,
            coalesce(array_agg(ps.source_id) FILTER (WHERE ps.source_id IS NOT NULL), '{}') AS sources
     FROM projects p LEFT JOIN project_sources ps ON ps.project = p.name
     GROUP BY p.name, p.description ORDER BY p.name`,
  );
  return res.rows;
}
