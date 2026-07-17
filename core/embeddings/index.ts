import type { EmbeddingProvider } from '../types.js';
import { LocalEmbeddings } from './local.js';
import { OpenAICompatEmbeddings } from './openai.js';

let provider: EmbeddingProvider | null = null;

/** Provider chosen by LOOM_EMBEDDINGS: "local" (default) or "openai". */
export function getEmbeddings(): EmbeddingProvider {
  if (provider) return provider;
  const kind = process.env.LOOM_EMBEDDINGS ?? 'local';
  if (kind === 'local') provider = new LocalEmbeddings();
  else if (kind === 'openai') provider = new OpenAICompatEmbeddings();
  else {
    throw new Error(
      `[loom] Unknown LOOM_EMBEDDINGS="${kind}". Use "local" or "openai", or add a ` +
        `provider class in core/embeddings/ and register it here.`,
    );
  }
  return provider;
}
