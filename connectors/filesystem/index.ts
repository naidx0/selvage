import { readFile, readdir, stat } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { z } from 'zod';
import { chunkFile, isIndexableFile } from '../../core/chunking.js';
import type { Connector, NormalizedRecord, SyncContext } from '../../core/types.js';

/**
 * Filesystem / git-repo connector. Points at a directory, indexes every
 * known-text file, chunked with language-aware boundaries. Full sync:
 * deleted or renamed files disappear from the index on the next run.
 */
const ConfigSchema = z.object({
  path: z.string(),
  /** Directory names to skip anywhere in the tree (defaults cover the usual noise). */
  exclude: z.array(z.string()).default(['.git', 'node_modules', 'dist', 'build', 'target', '.venv', '__pycache__']),
  maxFileSizeKb: z.number().default(512),
  access_scope: z.string().optional(),
});

type Config = z.infer<typeof ConfigSchema>;

async function* walk(dir: string, excluded: Set<string>): AsyncGenerator<string> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith('.') || excluded.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full, excluded);
    else if (entry.isFile()) yield full;
  }
}

const MARKDOWN = /\.(md|mdx|markdown)$/i;

function cleanAuthor(raw: string): string {
  return raw
    .trim()
    .replace(/[·|*\s]+$/u, '') // trailing separators / bold markers left by mid-line labels
    .replace(/^["']+|["']+$/g, '') // surrounding quotes (frontmatter values)
    .trim();
}

/**
 * Best-effort author extraction for markdown. Scans the first 40 lines for,
 * in order: a YAML frontmatter `author:` field inside a leading `---` block,
 * then an inline `**Author:**` label (which may sit mid-line after a `·`/`|`
 * separator). Returns undefined when neither is present — callers then leave
 * `metadata.author` absent rather than guessing. Pure and fixture-tested per
 * the connector-authoring convention.
 */
export function extractAuthor(content: string): string | undefined {
  const head = content.split(/\r?\n/, 40);

  if (head[0]?.trim() === '---') {
    for (let i = 1; i < head.length; i++) {
      if (head[i].trim() === '---') break;
      const m = /^\s*author\s*:\s*(.+)$/i.exec(head[i]);
      if (m) {
        const name = cleanAuthor(m[1]);
        if (name) return name;
      }
    }
  }

  for (const line of head) {
    // Only treat `**Author:**` as a label when it's in a metadata-line context —
    // at line start, or after a `· `/`| ` separator — so prose like
    // "we renamed the **Author:** column" isn't mistaken for a byline. Capture up
    // to the next field separator (and cap at 60 chars) so a mid-line label
    // doesn't swallow the rest of the row (`**Author:** Priya · **Severity:** ...`).
    const m = /(?:^\s*|[·|]\s)\*\*\s*author\s*:?\s*\*\*\s*:?\s*([^·|*\n]{1,60})/i.exec(line);
    if (m) {
      const name = cleanAuthor(m[1]);
      if (name) return name;
    }
  }

  return undefined;
}

const filesystem: Connector<Config> = {
  name: 'filesystem',
  syncMode: 'full',

  validateConfig(raw: unknown): Config {
    return ConfigSchema.parse(raw);
  },

  async *sync(config: Config, ctx: SyncContext): AsyncIterable<NormalizedRecord> {
    const root = resolve(config.path);
    const rootStat = await stat(root).catch(() => null);
    if (!rootStat?.isDirectory()) {
      throw new Error(`[selvage] filesystem source "${ctx.sourceId}": ${root} is not a directory`);
    }
    const excluded = new Set(config.exclude);
    let files = 0;

    for await (const file of walk(root, excluded)) {
      if (!isIndexableFile(file)) continue;
      const info = await stat(file);
      if (info.size > config.maxFileSizeKb * 1024) {
        ctx.log(`skipping ${file} (${Math.round(info.size / 1024)}KB > maxFileSizeKb)`);
        continue;
      }
      const content = await readFile(file, 'utf8');
      const relPath = relative(root, file);
      const chunks = chunkFile(relPath, content);
      // One author per file, stamped onto every chunk so who-knows can attribute them.
      const author = MARKDOWN.test(relPath) ? extractAuthor(content) : undefined;
      files++;
      for (let i = 0; i < chunks.length; i++) {
        yield {
          externalId: `${relPath}#${i}`,
          document: chunks[i].text,
          metadata: {
            title: chunks[i].title ?? relPath,
            uri: file,
            path: relPath,
            chunk: i,
            ...(author ? { author } : {}),
            ...(config.access_scope ? { access_scope: config.access_scope } : {}),
          },
          // mtime, not git history — cheap and good enough for recency decay.
          authoredAt: info.mtime,
        };
      }
    }
    ctx.log(`scanned ${files} files under ${root}`);
  },
};

export default filesystem;
