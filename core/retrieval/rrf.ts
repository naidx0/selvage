/**
 * Reciprocal Rank Fusion: score(d) = Σ over lists of 1 / (k + rank_d),
 * with k = 60 as the standard default.
 *
 * Cormack, Clarke & Büttcher, "Reciprocal Rank Fusion Outperforms Condorcet
 * and Individual Rank Learning Methods", SIGIR 2009.
 * https://plg.uwaterloo.ca/~gvcormac/cormacksigir09-rrf.pdf
 *
 * RRF needs only ranks, not scores, which is exactly why it works here:
 * ts_rank and cosine similarity live on incomparable scales.
 */
export interface FusedEntry {
  score: number;
  /** 1-based rank the document held in each contributing list, by list name. */
  ranks: Record<string, number>;
}

export function rrf(
  lists: Array<{ name: string; ids: number[] }>,
  k = 60,
): Map<number, FusedEntry> {
  const fused = new Map<number, FusedEntry>();
  for (const list of lists) {
    list.ids.forEach((id, i) => {
      const rank = i + 1;
      const entry = fused.get(id) ?? { score: 0, ranks: {} };
      entry.score += 1 / (k + rank);
      entry.ranks[list.name] = rank;
      fused.set(id, entry);
    });
  }
  return fused;
}
