/**
 * The reference "ask a question, get a cited answer" loop:
 * planner → parallel tool fan-out → synthesis.
 *
 * It drives the exact same LLM-free tools the MCP server exposes (same core
 * functions); the LLM lives only up here, in the orchestration layer. Every
 * search result gets a stable ref (r1, r2, ...) and the model cites [rN];
 * we map used refs back to uris afterwards.
 */
import Anthropic from '@anthropic-ai/sdk';
import { query } from '../core/db.js';
import { hybridSearch } from '../core/retrieval/search.js';
import { whoKnows } from '../core/retrieval/whoKnows.js';

const MODEL = process.env.LOOM_ANTHROPIC_MODEL ?? 'claude-sonnet-5';
const MAX_TURNS = 6;

export interface Citation {
  n: number;
  title?: string;
  uri?: string;
  source: string;
  author?: string;
}

export interface AgentStep {
  tool: string;
  input: Record<string, unknown>;
  results: number;
}

export interface AgentAnswer {
  answer: string;
  citations: Citation[];
  steps: AgentStep[];
}

const TOOLS: Anthropic.Tool[] = [
  {
    name: 'loom_search',
    description:
      'Hybrid search over the knowledge base. Handles exact tokens (error codes, flags) and ' +
      'paraphrased questions. Fan out: issue several searches in ONE turn for multi-part questions.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        project: { type: 'string', description: 'Optional project scope' },
        limit: { type: 'number' },
      },
      required: ['query'],
    },
  },
  {
    name: 'loom_who_knows',
    description: 'Rank people by how much indexed content they authored about a topic.',
    input_schema: {
      type: 'object',
      properties: { query: { type: 'string' }, project: { type: 'string' } },
      required: ['query'],
    },
  },
  {
    name: 'loom_list_sources',
    description: 'List connected sources with document counts.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'loom_list_projects',
    description: 'List named projects (search scopes) and the sources they bundle.',
    input_schema: { type: 'object', properties: {} },
  },
];

const SYSTEM = `You answer questions from a team knowledge base using the provided search tools.

Rules:
- Plan briefly, then call tools. Fire independent searches in parallel (multiple tool_use blocks in one turn). Vary phrasings: one exact-token query, one paraphrase.
- Ground every claim in retrieved content. Cite with the result refs, e.g. [r3]. Every factual sentence needs at least one citation.
- If the knowledge base does not contain the answer, say so plainly. Never invent content.
- Answer concisely. No preamble.`;

export async function ask(question: string, project?: string): Promise<AgentAnswer> {
  if (!process.env.ANTHROPIC_API_KEY) {
    throw new Error(
      'ANTHROPIC_API_KEY is not set. Ask mode needs it for planning/synthesis; ' +
        'Search mode works without it.',
    );
  }
  const client = new Anthropic();
  const refs = new Map<string, Omit<Citation, 'n'>>();
  let refCounter = 0;
  const steps: AgentStep[] = [];

  const runTool = async (name: string, input: Record<string, unknown>): Promise<string> => {
    try {
      switch (name) {
        case 'loom_search': {
          const results = await hybridSearch(String(input.query), {
            project: (input.project as string) ?? project,
            limit: Math.min(Number(input.limit ?? 6), 12),
          });
          steps.push({ tool: name, input, results: results.length });
          return JSON.stringify(
            results.map((r) => {
              const ref = `r${++refCounter}`;
              refs.set(ref, {
                title: r.metadata.title,
                uri: r.metadata.uri,
                source: r.sourceId,
                author: r.metadata.author,
              });
              return {
                ref,
                content: r.content,
                title: r.metadata.title,
                author: r.metadata.author,
                authored_at: r.authoredAt,
              };
            }),
          );
        }
        case 'loom_who_knows': {
          const holders = await whoKnows(String(input.query), {
            project: (input.project as string) ?? project,
          });
          steps.push({ tool: name, input, results: holders.length });
          return JSON.stringify(holders);
        }
        case 'loom_list_sources': {
          const res = await query(
            `SELECT s.id, s.connector, count(d.id)::int AS documents
             FROM sources s LEFT JOIN documents d ON d.source_id = s.id
             GROUP BY s.id, s.connector ORDER BY s.id`,
          );
          steps.push({ tool: name, input, results: res.rowCount ?? 0 });
          return JSON.stringify(res.rows);
        }
        case 'loom_list_projects': {
          const res = await query(
            `SELECT p.name, p.description,
                    coalesce(array_agg(ps.source_id) FILTER (WHERE ps.source_id IS NOT NULL), '{}') AS sources
             FROM projects p LEFT JOIN project_sources ps ON ps.project = p.name
             GROUP BY p.name, p.description ORDER BY p.name`,
          );
          steps.push({ tool: name, input, results: res.rowCount ?? 0 });
          return JSON.stringify(res.rows);
        }
        default:
          return `Unknown tool ${name}`;
      }
    } catch (err) {
      return `Tool error: ${err instanceof Error ? err.message : err}`;
    }
  };

  const messages: Anthropic.MessageParam[] = [
    {
      role: 'user',
      content: project ? `[Scope: project "${project}"]\n\n${question}` : question,
    },
  ];

  let finalText = '';
  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const response = await client.messages.create({
      model: MODEL,
      max_tokens: 2000,
      system: SYSTEM,
      tools: TOOLS,
      messages,
    });

    const toolUses = response.content.filter(
      (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use',
    );
    finalText = response.content
      .filter((b): b is Anthropic.TextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('\n');

    if (response.stop_reason !== 'tool_use' || toolUses.length === 0) break;

    messages.push({ role: 'assistant', content: response.content });
    const results = await Promise.all(
      toolUses.map((tu) => runTool(tu.name, tu.input as Record<string, unknown>)),
    );
    messages.push({
      role: 'user',
      content: toolUses.map((tu, i) => ({
        type: 'tool_result' as const,
        tool_use_id: tu.id,
        content: results[i],
      })),
    });
  }

  // Map cited refs → numbered citations in order of first appearance.
  const citations: Citation[] = [];
  const seen = new Map<string, number>();
  const answer = finalText.replace(/\[(r\d+)(?:,\s*(r\d+))*\]/g, (match) => {
    const inner = match.slice(1, -1).split(/,\s*/);
    const nums = inner
      .filter((ref) => refs.has(ref))
      .map((ref) => {
        if (!seen.has(ref)) {
          seen.set(ref, citations.length + 1);
          citations.push({ n: citations.length + 1, ...refs.get(ref)!, source: refs.get(ref)!.source });
        }
        return `[${seen.get(ref)}]`;
      });
    return nums.length > 0 ? nums.join('') : match;
  });

  return { answer, citations, steps };
}
