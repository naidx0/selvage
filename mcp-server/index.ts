#!/usr/bin/env node
/**
 * Loom MCP server (stdio). Exposes retrieval as narrow, composable,
 * LLM-decision-free tools — the calling agent owns orchestration.
 * Protocol rides stdout; every log in core goes to stderr.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { query } from '../core/db.js';
import { hybridSearch } from '../core/retrieval/search.js';
import { whoKnows } from '../core/retrieval/whoKnows.js';

const server = new McpServer({ name: 'loom', version: '0.1.0' });

const scopeShape = {
  project: z
    .string()
    .optional()
    .describe('Named project to scope the search to (see loom_list_projects).'),
  sources: z
    .array(z.string())
    .optional()
    .describe('Explicit source ids to search (see loom_list_sources). Unions with project.'),
};

function ok(payload: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 1) }] };
}

function fail(err: unknown) {
  return {
    content: [{ type: 'text' as const, text: err instanceof Error ? err.message : String(err) }],
    isError: true as const,
  };
}

server.registerTool(
  'loom_search',
  {
    title: 'Search the knowledge base',
    description:
      'Hybrid search (full-text + vector + rare-term, RRF-fused, recency-weighted, ' +
      'cross-encoder reranked) over every connected source. Returns matching chunks with ' +
      'their origin uri for citation. Works for exact tokens (error codes, flag names) ' +
      'and paraphrased questions alike. Issue multiple concurrent calls for multi-part questions.',
    inputSchema: {
      query: z.string().min(1).describe('The search query — keywords or a natural-language question.'),
      ...scopeShape,
      limit: z.number().int().min(1).max(30).default(8).describe('Max results.'),
    },
    annotations: { readOnlyHint: true },
  },
  async ({ query: q, project, sources, limit }) => {
    try {
      const results = await hybridSearch(q, { project, sources, limit });
      return ok(
        results.map((r) => ({
          content: r.content,
          title: r.metadata.title,
          uri: r.metadata.uri,
          author: r.metadata.author,
          source: r.sourceId,
          authored_at: r.authoredAt,
          score: Number(r.score.toFixed(4)),
        })),
      );
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  'loom_who_knows',
  {
    title: 'Find who knows about a topic',
    description:
      'Ranks people by how much indexed content they authored on a topic (metadata ' +
      'aggregation over the same hybrid search). Use to route questions to humans, ' +
      'e.g. "who knows about the gripper firmware?".',
    inputSchema: { query: z.string().min(1).describe('Topic to find knowledgeable people for.'), ...scopeShape },
    annotations: { readOnlyHint: true },
  },
  async ({ query: q, project, sources }) => {
    try {
      return ok(await whoKnows(q, { project, sources }));
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  'loom_list_sources',
  {
    title: 'List connected sources',
    description:
      'Lists every connected source with its connector type and document count. ' +
      'Use the ids to scope loom_search via its `sources` parameter.',
    inputSchema: {},
    annotations: { readOnlyHint: true },
  },
  async () => {
    try {
      const res = await query<{ id: string; connector: string; documents: number; last_indexed: string | null }>(
        `SELECT s.id, s.connector, count(d.id)::int AS documents, max(d.indexed_at)::text AS last_indexed
         FROM sources s LEFT JOIN documents d ON d.source_id = s.id
         GROUP BY s.id, s.connector ORDER BY s.id`,
      );
      return ok(res.rows);
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  'loom_list_projects',
  {
    title: 'List projects (search scopes)',
    description:
      'Lists named projects — bundles of sources that define a query scope. ' +
      'Pass a project name to loom_search to avoid irrelevant cross-domain results.',
    inputSchema: {},
    annotations: { readOnlyHint: true },
  },
  async () => {
    try {
      const res = await query<{ name: string; description: string | null; sources: string[] }>(
        `SELECT p.name, p.description,
                coalesce(array_agg(ps.source_id) FILTER (WHERE ps.source_id IS NOT NULL), '{}') AS sources
         FROM projects p LEFT JOIN project_sources ps ON ps.project = p.name
         GROUP BY p.name, p.description ORDER BY p.name`,
      );
      return ok(res.rows);
    } catch (err) {
      return fail(err);
    }
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error('[loom] MCP server ready on stdio');
