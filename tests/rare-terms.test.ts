import { describe, expect, it } from 'vitest';
import { rareTermTokens, selectRareTerms } from '../core/retrieval/search.js';

describe('rareTermTokens', () => {
  it('lowercases and keeps exact-token characters (_ . / -)', () => {
    expect(rareTermTokens('ERR_GRIPPER_TIMEOUT_0x2F')).toEqual(['err_gripper_timeout_0x2f']);
    expect(rareTermTokens('see core/retrieval/search.ts --no-rerank')).toEqual([
      'see',
      'core/retrieval/search.ts',
      'no-rerank',
    ]);
  });

  it('drops tokens shorter than 3 chars and dedupes in query order', () => {
    expect(rareTermTokens('is it up')).toEqual([]);
    expect(rareTermTokens('gripper timeout gripper stall timeout')).toEqual([
      'gripper',
      'timeout',
      'stall',
    ]);
  });

  it('caps at the first 12 unique tokens', () => {
    const q = Array.from({ length: 15 }, (_, i) => `word${i}`).join(' ');
    const tokens = rareTermTokens(q);
    expect(tokens).toHaveLength(12);
    expect(tokens[0]).toBe('word0');
    expect(tokens[11]).toBe('word11');
  });
});

describe('selectRareTerms', () => {
  it('keeps 0 < df <= cutoff with a floor of 5 on small corpora', () => {
    // corpus 100 → 2% = 2 → cutoff stays at the floor of 5
    const df = new Map([['hit5', 5], ['hit6', 6], ['miss', 0]]);
    expect(selectRareTerms(['hit5', 'hit6', 'miss'], df, 100)).toEqual(['hit5']);
  });

  it('uses ceil(2% of corpus) once that beats the floor', () => {
    // corpus 1000 → cutoff 20; corpus 251 → ceil(5.02) = 6
    const df = new Map([['a', 20], ['b', 21]]);
    expect(selectRareTerms(['a', 'b'], df, 1000)).toEqual(['a']);
    expect(selectRareTerms(['a', 'b'], new Map([['a', 6], ['b', 7]]), 251)).toEqual(['a']);
  });

  it('preserves token order and drops tokens absent from the df map', () => {
    const df = new Map([['x', 1], ['z', 2]]);
    expect(selectRareTerms(['z', 'unknown', 'x'], df, 500)).toEqual(['z', 'x']);
  });
});
