import type { EmbeddingProvider } from '../types.js';

/**
 * Default provider: bge-small-en-v1.5 via Transformers.js (ONNX, runs on CPU,
 * ~34MB one-time download, no account or API key). Chosen over MiniLM for
 * noticeably better retrieval quality at the same 384 dimensions and speed;
 * see docs/architecture.md for the comparison.
 *
 * BGE is asymmetric: queries get an instruction prefix, passages do not.
 */
const DEFAULT_MODEL = 'Xenova/bge-small-en-v1.5';
const QUERY_PREFIX = 'Represent this sentence for searching relevant passages: ';

type Extractor = (
  texts: string[],
  opts: { pooling: 'cls' | 'mean'; normalize: boolean },
) => Promise<{ tolist(): number[][] }>;

export class LocalEmbeddings implements EmbeddingProvider {
  readonly model = process.env.SELVAGE_EMBED_MODEL ?? DEFAULT_MODEL;
  /** q8 is ~3-4x faster than fp32 on plain CPUs for a negligible quality cost. */
  readonly dtype = process.env.SELVAGE_EMBED_DTYPE ?? 'q8';
  // dtype is part of the identity: q8 and fp32 vectors are almost — not
  // exactly — the same, so an index must be built and queried with one dtype.
  readonly id = `local:${this.model}@${this.dtype}`;
  readonly dimension = Number(process.env.SELVAGE_EMBED_DIM ?? 384);
  private extractor: Promise<Extractor> | null = null;

  private load(): Promise<Extractor> {
    if (!this.extractor) {
      this.extractor = import('@huggingface/transformers').then(async ({ pipeline }) => {
        console.error(`[selvage] loading embedding model ${this.model} (first run downloads it)`);
        return (await pipeline('feature-extraction', this.model, {
          dtype: this.dtype as 'q8',
        })) as unknown as Extractor;
      });
    }
    return this.extractor;
  }

  private async embed(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const extractor = await this.load();
    const output = await extractor(texts, { pooling: 'cls', normalize: true });
    const vectors = output.tolist();
    if (vectors[0].length !== this.dimension) {
      throw new Error(
        `[selvage] Model ${this.model} produced ${vectors[0].length}-dim vectors but ` +
          `SELVAGE_EMBED_DIM is ${this.dimension}. Set SELVAGE_EMBED_DIM to match and re-run setup.`,
      );
    }
    return vectors;
  }

  embedDocuments(texts: string[]): Promise<number[][]> {
    return this.embed(texts);
  }

  async embedQuery(text: string): Promise<number[]> {
    const [vec] = await this.embed([QUERY_PREFIX + text]);
    return vec;
  }
}
