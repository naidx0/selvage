/**
 * Cross-encoder reranker: Xenova/ms-marco-MiniLM-L-6-v2 via Transformers.js
 * (~23MB, CPU, no account). Unlike the bi-encoder used for retrieval, it reads
 * query and document *together*, so it catches relevance that cosine
 * similarity misses. Only the fused top-N ever reaches it, so cost stays flat.
 */
let loaded: Promise<{
  tokenizer: (
    q: string[],
    opts: { text_pair: string[]; padding: boolean; truncation: boolean; max_length: number },
  ) => unknown;
  model: (inputs: unknown) => Promise<{ logits: { tolist(): number[][] } }>;
}> | null = null;

const MODEL = process.env.SELVAGE_RERANK_MODEL ?? 'Xenova/ms-marco-MiniLM-L-6-v2';

function load() {
  if (!loaded) {
    loaded = import('@huggingface/transformers').then(async (t) => {
      console.error(`[selvage] loading reranker ${MODEL} (first run downloads it)`);
      const tokenizer = await t.AutoTokenizer.from_pretrained(MODEL);
      const model = await t.AutoModelForSequenceClassification.from_pretrained(MODEL, {
        // q8: ~3-4x faster on CPU; rerank scores are pool-relative so the
        // small quantization shift is harmless.
        dtype: (process.env.SELVAGE_RERANK_DTYPE ?? 'q8') as 'q8',
      });
      return { tokenizer, model } as unknown as Awaited<NonNullable<typeof loaded>>;
    });
  }
  return loaded;
}

/**
 * Raw relevance logits (roughly -11..+11 for this model) for each doc against
 * the query. Deliberately NOT sigmoid-squashed: sigmoid saturates at both ends
 * and erases real differences between strong (or weak) candidates. The
 * pipeline normalizes logits within the candidate pool instead.
 */
export async function rerank(query: string, docs: string[]): Promise<number[]> {
  if (docs.length === 0) return [];
  const { tokenizer, model } = await load();
  // 256-token cap: attention cost is quadratic in length, and the head of a
  // chunk (which starts with its heading breadcrumb) carries the topic signal.
  // ~3-4x faster than the model's native 512 on plain CPUs.
  const inputs = tokenizer(new Array<string>(docs.length).fill(query), {
    text_pair: docs.map((d) => d.slice(0, 1200)),
    padding: true,
    truncation: true,
    max_length: 256,
  });
  const { logits } = await model(inputs);
  return logits.tolist().map(([logit]) => logit);
}
