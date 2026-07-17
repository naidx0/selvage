/**
 * Language-aware chunking. Markdown splits on heading structure, code on
 * top-level declaration boundaries, prose on paragraphs — never a fixed
 * character window through the middle of a function or sentence.
 */

export interface Chunk {
  text: string;
  title?: string;
}

const TARGET = 1400; // soft chunk size (chars) — small enough for the embedder, big enough for context
const MAX = 2200; // hard cap; oversize blocks are split at line boundaries

const MARKDOWN_EXT = new Set(['md', 'mdx', 'markdown']);
const CODE_EXT = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'rb', 'go', 'rs', 'java', 'kt',
  'c', 'h', 'cpp', 'hpp', 'cc', 'cs', 'php', 'swift', 'scala', 'sh', 'bash',
  'zsh', 'sql', 'lua', 'ex', 'exs', 'zig', 'hs', 'clj', 'proto',
]);
const TEXT_EXT = new Set([
  'txt', 'rst', 'adoc', 'json', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf',
  'html', 'htm', 'css', 'csv', 'tsv', 'xml', 'env', 'properties', 'tf', 'graphql',
]);

function ext(path: string): string {
  const m = /\.([a-zA-Z0-9]+)$/.exec(path);
  return m ? m[1].toLowerCase() : '';
}

/** Whitelist-based: only file types we know are text get indexed. */
export function isIndexableFile(path: string): boolean {
  const e = ext(path);
  return MARKDOWN_EXT.has(e) || CODE_EXT.has(e) || TEXT_EXT.has(e) ||
    /(^|\/)(Makefile|Dockerfile|LICENSE|README)$/i.test(path);
}

export function chunkFile(path: string, content: string): Chunk[] {
  const e = ext(path);
  if (MARKDOWN_EXT.has(e)) return chunkMarkdown(content);
  if (CODE_EXT.has(e)) return chunkCode(content);
  return chunkText(content);
}

// ---------------------------------------------------------------- markdown

interface Section {
  breadcrumb: string[]; // heading path, e.g. ["Deploy runbook", "Rollback"]
  lines: string[];
}

export function chunkMarkdown(content: string): Chunk[] {
  const lines = content.split('\n');
  const sections: Section[] = [{ breadcrumb: [], lines: [] }];
  const stack: Array<{ level: number; text: string }> = [];
  let inFence = false;

  for (const line of lines) {
    if (/^(```|~~~)/.test(line.trim())) inFence = !inFence;
    const heading = !inFence && /^(#{1,6})\s+(.+)/.exec(line);
    if (heading) {
      const level = heading[1].length;
      while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
      stack.push({ level, text: heading[2].trim() });
      sections.push({ breadcrumb: stack.map((h) => h.text), lines: [line] });
    } else {
      sections[sections.length - 1].lines.push(line);
    }
  }

  const chunks: Chunk[] = [];
  let buf: string[] = [];
  let bufTitle: string | undefined;

  const flush = () => {
    const text = buf.join('\n\n').trim();
    if (text) chunks.push({ text, title: bufTitle });
    buf = [];
    bufTitle = undefined;
  };

  for (const section of sections) {
    const body = section.lines.join('\n').trim();
    if (!body) continue;
    const title = section.breadcrumb.join(' › ') || undefined;
    for (const piece of splitOversize(body, splitParagraphs)) {
      const pending = buf.join('\n\n').length;
      if (pending > 0 && pending + piece.length > TARGET) flush();
      if (buf.length === 0) bufTitle = title;
      buf.push(piece);
    }
  }
  flush();
  return chunks;
}

// -------------------------------------------------------------------- code

/**
 * Boundary heuristic: a new top-level block starts at a non-indented,
 * non-closing line that follows a blank line or a closing brace. That tracks
 * function/class/def boundaries across brace languages and Python alike.
 * ponytail: regex heuristic, not a parser — swap in tree-sitter per-language
 * grammars if chunk precision ever matters more than zero native deps.
 */
export function chunkCode(content: string): Chunk[] {
  const lines = content.split('\n');
  const segments: string[][] = [[]];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const prev = i > 0 ? lines[i - 1] : '';
    const isBoundary =
      /^\S/.test(line) &&
      !/^[}\])`]/.test(line) &&
      (prev.trim() === '' || /^[}\])]/.test(prev.trim()));
    if (isBoundary && segments[segments.length - 1].some((l) => l.trim() !== '')) {
      segments.push([]);
    }
    segments[segments.length - 1].push(line);
  }

  const chunks: Chunk[] = [];
  let buf: string[] = [];
  const flush = () => {
    const text = buf.join('\n').trim();
    if (text) chunks.push({ text, title: firstCodeLine(text) });
    buf = [];
  };
  for (const seg of segments) {
    const body = seg.join('\n');
    if (!body.trim()) continue;
    for (const piece of splitOversize(body, (t) => t.split('\n'), '\n')) {
      const pending = buf.join('\n').length;
      if (pending > 0 && pending + piece.length > TARGET) flush();
      buf.push(piece);
    }
  }
  flush();
  return chunks;
}

function firstCodeLine(text: string): string {
  const line = text.split('\n').find((l) => l.trim() !== '') ?? '';
  return line.trim().slice(0, 100);
}

// -------------------------------------------------------------------- text

export function chunkText(content: string): Chunk[] {
  const chunks: Chunk[] = [];
  let buf: string[] = [];
  const flush = () => {
    const text = buf.join('\n\n').trim();
    if (text) chunks.push({ text });
    buf = [];
  };
  for (const para of splitParagraphs(content)) {
    for (const piece of splitOversize(para, (t) => t.split('\n'), '\n')) {
      const pending = buf.join('\n\n').length;
      if (pending > 0 && pending + piece.length > TARGET) flush();
      buf.push(piece);
    }
  }
  flush();
  return chunks;
}

// ----------------------------------------------------------------- helpers

function splitParagraphs(text: string): string[] {
  return text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
}

/** Keep pieces under MAX by re-splitting with `split`, joining greedily. */
function splitOversize(
  block: string,
  split: (t: string) => string[],
  joiner = '\n\n',
): string[] {
  if (block.length <= MAX) return [block];
  const parts = split(block);
  const out: string[] = [];
  let buf: string[] = [];
  let size = 0;
  for (const part of parts) {
    // A single unsplittable monster part gets hard-cut rather than dropped.
    if (part.length > MAX) {
      if (buf.length) out.push(buf.join(joiner));
      buf = [];
      size = 0;
      for (let i = 0; i < part.length; i += MAX) out.push(part.slice(i, i + MAX));
      continue;
    }
    if (size > 0 && size + part.length > TARGET) {
      out.push(buf.join(joiner));
      buf = [];
      size = 0;
    }
    buf.push(part);
    size += part.length + joiner.length;
  }
  if (buf.length) out.push(buf.join(joiner));
  return out.filter((p) => p.trim() !== '');
}
