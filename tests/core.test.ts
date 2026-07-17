import { describe, expect, it } from 'vitest';
import { chunkCode, chunkMarkdown, chunkText, isIndexableFile } from '../core/chunking.js';
import { recencyDecay } from '../core/retrieval/recency.js';
import { rrf } from '../core/retrieval/rrf.js';

describe('rrf', () => {
  it('computes 1/(k+rank) sums across lists', () => {
    const fused = rrf([
      { name: 'a', ids: [1, 2, 3] },
      { name: 'b', ids: [3, 1] },
    ]);
    // doc 1: rank 1 in a, rank 2 in b
    expect(fused.get(1)!.score).toBeCloseTo(1 / 61 + 1 / 62, 10);
    // doc 3: rank 3 in a, rank 1 in b — beats doc 2 (single list)
    expect(fused.get(3)!.score).toBeCloseTo(1 / 63 + 1 / 61, 10);
    expect(fused.get(2)!.score).toBeCloseTo(1 / 62, 10);
    expect(fused.get(1)!.ranks).toEqual({ a: 1, b: 2 });
  });

  it('multi-list agreement outranks a single first place', () => {
    const fused = rrf([
      { name: 'a', ids: [10, 20] },
      { name: 'b', ids: [20, 10] },
      { name: 'c', ids: [99] },
    ]);
    // 10 and 20 each appear in two lists; 99 tops one list only.
    expect(fused.get(10)!.score).toBeGreaterThan(fused.get(99)!.score);
  });
});

describe('recencyDecay', () => {
  const day = 86_400_000;
  it('fresh content scores 1, half-life halves the bonus above the floor', () => {
    const now = Date.now();
    expect(recencyDecay(new Date(now), 90, now)).toBeCloseTo(1, 5);
    // one half-life old: floor + (1-floor)/2 = 0.75
    expect(recencyDecay(new Date(now - 90 * day), 90, now)).toBeCloseTo(0.75, 5);
  });
  it('never decays below the floor; undated gets the floor', () => {
    const now = Date.now();
    expect(recencyDecay(new Date(now - 36500 * day), 90, now)).toBeGreaterThanOrEqual(0.5);
    expect(recencyDecay(null, 90, now)).toBe(0.5);
  });
});

describe('chunkMarkdown', () => {
  it('splits on headings and carries the breadcrumb as title', () => {
    const md = `# Guide\n\nIntro paragraph.\n\n## Setup\n\n${'setup text. '.repeat(150)}\n\n## Usage\n\nUsage text.`;
    const chunks = chunkMarkdown(md);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(chunks.some((c) => c.title === 'Guide › Setup')).toBe(true);
    // No chunk blows past the hard cap
    for (const c of chunks) expect(c.text.length).toBeLessThanOrEqual(2200);
  });

  it('ignores # lines inside code fences', () => {
    const md = '# Real\n\n```bash\n# not a heading\necho hi\n```\n\ntext';
    const chunks = chunkMarkdown(md);
    expect(chunks).toHaveLength(1);
    expect(chunks[0].text).toContain('# not a heading');
  });
});

describe('chunkCode', () => {
  it('splits at top-level declaration boundaries, not mid-function', () => {
    const fn = (name: string) =>
      `function ${name}() {\n${`  console.log('${name}');\n`.repeat(30)}}\n`;
    const code = [fn('alpha'), fn('beta'), fn('gamma')].join('\n');
    const chunks = chunkCode(code);
    expect(chunks.length).toBeGreaterThan(1);
    // A function body never gets torn from its declaration line.
    for (const c of chunks) {
      const opens = (c.text.match(/function \w+\(\) \{/g) ?? []).length;
      const closes = (c.text.match(/^\}/gm) ?? []).length;
      expect(opens).toBe(closes);
    }
  });
});

describe('chunkText', () => {
  it('accumulates paragraphs and respects the cap', () => {
    const text = Array.from({ length: 30 }, (_, i) => `Paragraph ${i}. ${'word '.repeat(40)}`).join('\n\n');
    const chunks = chunkText(text);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.text.length).toBeLessThanOrEqual(2200);
  });
});

describe('isIndexableFile', () => {
  it('whitelists known text, rejects binaries', () => {
    expect(isIndexableFile('docs/readme.md')).toBe(true);
    expect(isIndexableFile('src/app.ts')).toBe(true);
    expect(isIndexableFile('Makefile')).toBe(true);
    expect(isIndexableFile('logo.png')).toBe(false);
    expect(isIndexableFile('build.bin')).toBe(false);
  });
});
