/**
 * Minimal reference web UI server. node:http — two JSON endpoints and a
 * static page don't warrant a framework.
 */
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listProjects, listSources } from '../core/listing.js';
import { hybridSearch } from '../core/retrieval/search.js';
import { ask } from './agent.js';

const here = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.SELVAGE_WEB_PORT ?? 3000);

async function readBody(req: import('node:http').IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString('utf8');
  if (raw.length > 100_000) throw new Error('Request body too large');
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

const server = createServer(async (req, res) => {
  const sendJson = (status: number, payload: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
  };

  try {
    if (req.method === 'GET' && (req.url === '/' || req.url === '/index.html')) {
      const html = await readFile(join(here, 'public', 'index.html'));
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }

    if (req.method === 'GET' && req.url === '/api/meta') {
      const projects = await listProjects();
      const sources = await listSources();
      sendJson(200, {
        projects,
        sources: sources.map((s) => ({ id: s.id, connector: s.connector, documents: s.documents })),
        askEnabled: Boolean(process.env.ANTHROPIC_API_KEY),
      });
      return;
    }

    if (req.method === 'POST' && req.url === '/api/search') {
      const body = await readBody(req);
      const results = await hybridSearch(String(body.query ?? ''), {
        project: body.project ? String(body.project) : undefined,
        sources: Array.isArray(body.sources) ? body.sources.map(String) : undefined,
        limit: body.limit ? Number(body.limit) : 10,
      });
      sendJson(200, { results });
      return;
    }

    if (req.method === 'POST' && req.url === '/api/ask') {
      const body = await readBody(req);
      const result = await ask(
        String(body.question ?? ''),
        body.project ? String(body.project) : undefined,
      );
      sendJson(200, result);
      return;
    }

    sendJson(404, { error: 'Not found' });
  } catch (err) {
    sendJson(500, { error: err instanceof Error ? err.message : String(err) });
  }
});

server.listen(PORT, () => {
  console.error(`[selvage] web UI on http://localhost:${PORT} (ask mode: ${process.env.ANTHROPIC_API_KEY ? 'enabled' : 'disabled — set ANTHROPIC_API_KEY'})`);
});
