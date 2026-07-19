#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { loadConfig } from './core/config.js';
import { closePool, migrate } from './core/db.js';
import { getEmbeddings } from './core/embeddings/index.js';
import { listProjects, listSources } from './core/listing.js';
import { hybridSearch } from './core/retrieval/search.js';
import { whoKnows } from './core/retrieval/whoKnows.js';
import { applyConfig, syncSource } from './core/sync.js';

const USAGE = `selvage — pluggable knowledge base

Usage:
  selvage migrate                 create/upgrade the schema, register config
  selvage sync [sourceId ...]     sync all (or the named) sources from selvage.config.json
  selvage search <query>          hybrid search
      --project <name>  --sources <a,b>  --limit <n>  --json  --no-rerank
  selvage who-knows <query>       rank people by authored matches
      --project <name>  --sources <a,b>  --json
  selvage sources                 list sources with document counts
  selvage projects                list projects and their sources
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
      if (targets.length === 0) throw new Error('No sources configured in selvage.config.json');
      for (const def of targets) {
        console.log(`Syncing ${def.id} (${def.connector})...`);
        const stats = await syncSource(def);
        const metaRefreshed = stats.metaUpdated > 0 ? `, ${stats.metaUpdated} metadata-refreshed` : '';
        console.log(
          `  ${stats.seen} records seen, ${stats.embedded} embedded/updated, ${stats.pruned} pruned${metaRefreshed}`,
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
      const sources = await listSources();
      if (sources.length === 0) {
        console.log('No sources registered. Run: selvage migrate && selvage sync');
        break;
      }
      for (const s of sources) {
        console.log(`${s.id}  (${s.connector})  ${s.documents} documents${s.lastIndexed ? `, last indexed ${s.lastIndexed}` : ''}`);
      }
      break;
    }

    case 'projects': {
      const projects = await listProjects();
      if (projects.length === 0) {
        console.log('No projects defined in selvage.config.json.');
        break;
      }
      for (const p of projects) {
        console.log(`${p.name}  [${p.sources.join(', ')}]${p.description ? `  — ${p.description}` : ''}`);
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
