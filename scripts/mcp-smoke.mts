/**
 * Smoke test: drives the Selvage MCP server over stdio exactly like a real
 * client would. Run from the repo root: npx tsx scripts/mcp-smoke.mts
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const transport = new StdioClientTransport({
  command: 'npx',
  args: ['tsx', 'mcp-server/index.ts'],
  cwd: process.cwd(),
});
const client = new Client({ name: 'smoke', version: '0.0.0' });
await client.connect(transport);

const tools = await client.listTools();
console.log('TOOLS:', tools.tools.map((t) => t.name).join(', '));

const search = await client.callTool({
  name: 'selvage_search',
  arguments: { query: 'what watchdog change caused the gripper incident', limit: 2 },
});
const text = (search.content as Array<{ type: string; text: string }>)[0].text;
const parsed = JSON.parse(text) as Array<{ title: string; uri?: string; score: number }>;
console.log('SEARCH TOP:', parsed[0]?.title, '| score', parsed[0]?.score);

const projects = await client.callTool({ name: 'selvage_list_projects', arguments: {} });
console.log('PROJECTS:', (projects.content as Array<{ text: string }>)[0].text.replace(/\s+/g, ' ').slice(0, 160));

const scoped = await client.callTool({
  name: 'selvage_search',
  arguments: { query: 'stuck at charge dock', project: 'handbook', limit: 1 },
});
const scopedParsed = JSON.parse((scoped.content as Array<{ text: string }>)[0].text) as Array<{ source: string }>;
console.log('SCOPED (handbook — must not be "tickets"):', scopedParsed[0]?.source ?? '(none)');

const bad = await client.callTool({ name: 'selvage_search', arguments: { query: 'x', project: 'nope' } });
console.log('BAD PROJECT isError:', bad.isError, '|', (bad.content as Array<{ text: string }>)[0].text.slice(0, 80));

await client.close();
