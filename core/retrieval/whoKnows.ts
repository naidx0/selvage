import type { SearchOptions } from '../types.js';
import { hybridSearch } from './search.js';

export interface KnowledgeHolder {
  author: string;
  hits: number;
  score: number;
  latest: string | null;
  sources: string[];
  sample: { title?: string; uri?: string; snippet: string };
}

/**
 * "Who knows about X": aggregate the authors behind the top matches.
 * Pure metadata aggregation over the same hybrid retrieval — no LLM.
 */
export async function whoKnows(
  queryText: string,
  opts: Pick<SearchOptions, 'project' | 'sources'> = {},
): Promise<KnowledgeHolder[]> {
  const results = await hybridSearch(queryText, { ...opts, limit: 30, rerank: false });
  const byAuthor = new Map<string, KnowledgeHolder>();

  for (const r of results) {
    const author = r.metadata.author;
    if (!author) continue;
    let entry = byAuthor.get(author);
    if (!entry) {
      entry = {
        author,
        hits: 0,
        score: 0,
        latest: null,
        sources: [],
        sample: { title: r.metadata.title, uri: r.metadata.uri, snippet: r.content.slice(0, 200) },
      };
      byAuthor.set(author, entry);
    }
    entry.hits += 1;
    entry.score += r.score;
    if (!entry.sources.includes(r.sourceId)) entry.sources.push(r.sourceId);
    if (r.authoredAt && (!entry.latest || r.authoredAt > entry.latest)) {
      entry.latest = r.authoredAt;
    }
  }

  return [...byAuthor.values()].sort((a, b) => b.score - a.score).slice(0, 10);
}
