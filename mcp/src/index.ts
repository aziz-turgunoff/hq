#!/usr/bin/env node
// HQ360 MCP connector (stdio). Env: HQ_SUPABASE_URL, HQ_SUPABASE_SERVICE_KEY, HQ_ACTOR (claude | aziz-si).
// stdout is the MCP channel: log nothing there, and never log the key.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createBrainSearch } from './brain';
import { STALE_MESSAGE, staleGuard } from './fresh';
import { TOOLS, configFromEnv, createHqClient, makeRateFetcher, type HqConfig, type HqContext } from './hq';

let cfg: HqConfig;
let db: ReturnType<typeof createHqClient>;
try {
  cfg = configFromEnv();
  db = createHqClient(cfg);
} catch (e) {
  process.stderr.write(`${(e as Error).message}\n`);
  process.exit(1);
}

const brain = createBrainSearch();
const ctx: HqContext = {
  db,
  viewer: { kind: 'service-owner' },
  now: () => new Date(),
  rate: makeRateFetcher(cfg),
  brainSearch: (q, n) => brain.search(q, n),
};

const isStale = staleGuard();

const server = new McpServer({ name: 'hq', version: '0.1.0' });
for (const t of TOOLS) {
  server.registerTool(
    t.name,
    {
      description: t.description,
      inputSchema: t.schema,
      annotations: { readOnlyHint: t.readOnly, destructiveHint: !!t.destructive, openWorldHint: false },
    },
    async (args: Record<string, unknown>) => {
      if (isStale()) return { isError: true, content: [{ type: 'text' as const, text: STALE_MESSAGE }] };
      try {
        const out = await t.run(ctx, args);
        return { content: [{ type: 'text' as const, text: typeof out === 'string' ? out : JSON.stringify(out, null, 2) }] };
      } catch (e) {
        return { isError: true, content: [{ type: 'text' as const, text: (e as Error).message }] };
      }
    },
  );
}

const shutdown = () => void brain.close().finally(() => process.exit(0));
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.stdin.on('close', shutdown);

await server.connect(new StdioServerTransport());
