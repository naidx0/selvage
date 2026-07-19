import type { EmbeddingProvider } from '../types.js';

/**
 * Any OpenAI-compatible /v1/embeddings endpoint (OpenAI, Ollama, vLLM, ...).
 * Plain fetch — the endpoint shape is one POST, an SDK isn't warranted.
 */
export class OpenAICompatEmbeddings implements EmbeddingProvider {
  readonly baseUrl = (process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1').replace(/\/$/, '');
  readonly model = process.env.SELVAGE_EMBED_MODEL ?? 'text-embedding-3-small';
  readonly id = `openai:${this.baseUrl}:${this.model}`;
  readonly dimension = Number(process.env.SELVAGE_EMBED_DIM ?? 1536);

  private async embed(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const key = process.env.OPENAI_API_KEY;
    if (!key && this.baseUrl.startsWith('https://api.openai.com')) {
      throw new Error('[selvage] SELVAGE_EMBEDDINGS=openai requires OPENAI_API_KEY');
    }
    const res = await fetch(`${this.baseUrl}/embeddings`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(key ? { authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify({ model: this.model, input: texts }),
    });
    if (!res.ok) {
      throw new Error(`[selvage] Embeddings request failed (${res.status}): ${await res.text()}`);
    }
    const body = (await res.json()) as { data: Array<{ index: number; embedding: number[] }> };
    const vectors = body.data.sort((a, b) => a.index - b.index).map((d) => d.embedding);
    if (vectors[0].length !== this.dimension) {
      throw new Error(
        `[selvage] ${this.model} returned ${vectors[0].length}-dim vectors but SELVAGE_EMBED_DIM ` +
          `is ${this.dimension}. Set SELVAGE_EMBED_DIM to match and re-run setup.`,
      );
    }
    return vectors;
  }

  embedDocuments(texts: string[]): Promise<number[][]> {
    return this.embed(texts);
  }

  async embedQuery(text: string): Promise<number[]> {
    const [vec] = await this.embed([text]);
    return vec;
  }
}
