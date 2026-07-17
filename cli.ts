#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { loadConfig } from './core/config.js';
import { closePool, migrate, query } from './core/db.js';
import { getEmbeddings } from './core/embeddings/index.js';
import { hybridSearch } from './core/retrieval/search.js';
import { whoKnows } from './core/retrieval/whoKnows.js';
import { applyConfig, syncSource } from './core/sync.js';

const USAGE = `loom — pluggable knowledge base

Usage:
  loom migrate                 create/upgrade the schema, register config
  loom sync [sourceId ...]     sync all (or the named) sources from loom.config.json
  loom search <query>          hybrid search
      --project <name>  --sources <a,b>  --limit <n>  --json  --no-rerank
  loom who-knows <query>       rank people by authored matches
      --project <name>  --sources <a,b>  --json
  loom sources                 list sources with document counts
  loom projects                list projects and their sources
`;

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      project: { type: 'string' },
      sources: { type: 'string' },
      limit: { type: 'string' },
      json: { type: 'boolean', default: false },
      'no-rerank': { type: 'boolean', default: false },
    },
  });
  const scope = {
    project: values.project,
    sources: values.sources?.split(',').map((s) => s.trim()).filter(Boolean),
  };

  switch (command) {
    case 'migrate': {
      await migrate(getEmbeddings());
      await applyConfig();
      console.log('Schema ready, config registered.');
      break;
    }

    case 'sync': {
      await applyConfig();
      const config = loadConfig();
      const wanted = positionals.length > 0 ? new Set(positionals) : null;
      const targets = config.sources.filter((s) => !wanted || wanted.has(s.id));
      if (wanted) {
        for (const id of wanted) {
          if (!config.sources.some((s) => s.id === id)) {
            throw new Error(`Unknown source "${id}". Configured: ${config.sources.map((s) => s.id).join(', ')}`);
          }
        }
      }
      if (targets.length === 0) throw new Error('No sources configured in loom.config.json');
      for (const def of targets) {
        console.log(`Syncing ${def.id} (${def.connector})...`);
        const stats = await syncSource(def);
        console.log(
          `  ${stats.seen} records seen, ${stats.embedded} embedded/updated, ${stats.pruned} pruned`,
        );
      }
      break;
    }

    case 'search': {
      const q = positionals.join(' ');
      const results = await hybridSearch(q, {
        ...scope,
        limit: values.limit ? Number(values.limit) : undefined,
        rerank: values['no-rerank'] ? false : undefined,
      });
      if (values.json) {
        console.log(JSON.stringify(results, null, 2));
        break;
      }
      if (results.length === 0) {
        console.log('No results.');
        break;
      }
      results.forEach((r, i) => {
        const s = r.signals;
        const parts = [
          s.ftsRank ? `fts#${s.ftsRank}` : null,
          s.vectorRank ? `vec#${s.vectorRank}` : null,
          s.rareTermRank ? `rare#${s.rareTermRank}` : null,
          `rrf=${s.rrf.toFixed(4)}`,
          `recency=${s.recency.toFixed(2)}`,
          s.rerank !== undefined ? `rerank=${s.rerank.toFixed(2)}` : null,
        ].filter(Boolean);
        console.log(`\n${i + 1}. [${r.score.toFixed(3)}] ${r.sourceId} · ${r.metadata.title ?? r.externalId}`);
        if (r.metadata.uri) console.log(`   ${r.metadata.uri}`);
        console.log(`   ${r.content.replace(/\s+/g, ' ').slice(0, 220)}`);
        console.log(`   ${parts.join('  ')}`);
      });
      break;
    }

    case 'who-knows': {
      const holders = await whoKnows(positionals.join(' '), scope);
      if (values.json) {
        console.log(JSON.stringify(holders, null, 2));
        break;
      }
      if (holders.length === 0) {
        console.log('No authored matches (do your sources carry author metadata?).');
        break;
      }
      holders.forEach((h, i) => {
        console.log(
          `${i + 1}. ${h.author} — ${h.hits} match${h.hits === 1 ? '' : 'es'} ` +
            `(sources: ${h.sources.join(', ')}${h.latest ? `, latest ${h.latest.slice(0, 10)}` : ''})`,
        );
      });
      break;
    }

    case 'sources': {
      const res = await query<{ id: string; connector: string; docs: string; last: string | null }>(
        `SELECT s.id, s.connector, count(d.id)::text AS docs, max(d.indexed_at)::text AS last
         FROM sources s LEFT JOIN documents d ON d.source_id = s.id
         GROUP BY s.id, s.connector ORDER BY s.id`,
      );
      if (res.rowCount === 0) {
        console.log('No sources registered. Run: loom migrate && loom sync');
        break;
      }
      for (const r of res.rows) {
        console.log(`${r.id}  (${r.connector})  ${r.docs} documents${r.last ? `, last indexed ${r.last}` : ''}`);
      }
      break;
    }

    case 'projects': {
      const res = await query<{ name: string; description: string | null; sources: string[] }>(
        `SELECT p.name, p.description, coalesce(array_agg(ps.source_id) FILTER (WHERE ps.source_id IS NOT NULL), '{}') AS sources
         FROM projects p LEFT JOIN project_sources ps ON ps.project = p.name
         GROUP BY p.name, p.description ORDER BY p.name`,
      );
      if (res.rowCount === 0) {
        console.log('No projects defined in loom.config.json.');
        break;
      }
      for (const r of res.rows) {
        console.log(`${r.name}  [${r.sources.join(', ')}]${r.description ? `  — ${r.description}` : ''}`);
      }
      break;
    }

    default:
      console.log(USAGE);
      if (command) throw new Error(`Unknown command "${command}"`);
  }
}

main()
  .then(() => closePool())
  .catch(async (err) => {
    console.error(err instanceof Error ? err.message : err);
    await closePool();
    process.exit(1);
  });
