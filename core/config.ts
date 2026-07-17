import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

const SourceDef = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]+$/, 'source id must be [a-zA-Z0-9_-]+'),
  connector: z.string().regex(/^[a-z0-9-]+$/, 'connector name must be [a-z0-9-]+'),
  config: z.record(z.unknown()).default({}),
});

const ProjectDef = z.object({
  description: z.string().optional(),
  sources: z.array(z.string()),
});

const LoomConfig = z.object({
  sources: z.array(SourceDef).default([]),
  projects: z.record(ProjectDef).default({}),
});

export type SourceDef = z.infer<typeof SourceDef>;
export type LoomConfig = z.infer<typeof LoomConfig>;

export function configPath(): string {
  return resolve(process.env.LOOM_CONFIG ?? 'loom.config.json');
}

export function loadConfig(): LoomConfig {
  const path = configPath();
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    throw new Error(
      `[loom] Config not found at ${path}. Create loom.config.json (see loom.config.json ` +
        `in the repo root for the shape) or point LOOM_CONFIG at yours.`,
    );
  }
  const parsed = LoomConfig.parse(JSON.parse(raw));
  const ids = new Set(parsed.sources.map((s) => s.id));
  if (ids.size !== parsed.sources.length) {
    throw new Error(`[loom] Duplicate source ids in ${path}`);
  }
  for (const [name, project] of Object.entries(parsed.projects)) {
    for (const sid of project.sources) {
      if (!ids.has(sid)) {
        throw new Error(`[loom] Project "${name}" references unknown source "${sid}"`);
      }
    }
  }
  return parsed;
}
