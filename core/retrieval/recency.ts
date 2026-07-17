const FLOOR = 0.5; // old content is discounted, never erased — exact-token hits on old docs must survive

/**
 * Multiplicative recency factor in [FLOOR, 1]: fresh = 1.0, decaying with the
 * configured half-life toward the floor. Undated documents get the floor —
 * "no timestamp" is treated as "old", which keeps sources that can't supply
 * timestamps from floating above genuinely fresh content.
 */
export function recencyDecay(
  authoredAt: Date | string | null,
  halfLifeDays: number,
  nowMs = Date.now(),
): number {
  if (!authoredAt) return FLOOR;
  const ageMs = nowMs - new Date(authoredAt).getTime();
  if (!Number.isFinite(ageMs) || ageMs <= 0) return 1;
  const ageDays = ageMs / 86_400_000;
  return FLOOR + (1 - FLOOR) * Math.pow(0.5, ageDays / halfLifeDays);
}
