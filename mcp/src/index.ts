#!/usr/bin/env node
// HQ360 MCP connector (stdio). Env: HQ_SUPABASE_URL, HQ_SUPABASE_SERVICE_KEY, HQ_ACTOR (claude | aziz-si).
// stdout is the MCP channel: log nothing there, and never log the key.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createBrainSearch, probeBrainExclusion } from './brain';
import { STALE_MESSAGE, staleGuard } from './fresh';
import { TOOLS, configFromEnv, createHqClient, makeRateFetcher, type HqConfig } from './hq';
import { FINANCE_TOOLS } from './financeTools';
import { QUESTION_TOOLS } from './questionTools';
import { LOCAL_TOOLS, buildIntakeDeps, loadRepoAllowlist, type LocalContext } from './localTools';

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
// intake/repos.json sits at the repo root, two levels above this file both as source (mcp/src) and as the build (mcp/dist).
const reposPath = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'intake', 'repos.json');
const intake = buildIntakeDeps({ brain: { getDocument: (id, hint) => brain.getDocument(id, hint) }, repos: loadRepoAllowlist(reposPath) });
const ctx: LocalContext = {
  db,
  viewer: { kind: 'service-owner' },
  now: () => new Date(),
  rate: makeRateFetcher(cfg),
  brainSearch: (q, n) => brain.search(q, n),
  verify: intake.verify,
  github: intake.github,
  actor: cfg.actor, // recorded on every intake run (intake_runs.actor); the intake tools refuse without it
  // hq_intake_start starts the brain the way the run will (Home Alliance excluded) and opens no run unless it proves the exclusion
  checkBrainExclusion: () => probeBrainExclusion(),
};

const isStale = staleGuard();

const server = new McpServer({ name: 'hq', version: '0.1.0' });
for (const t of [...TOOLS, ...LOCAL_TOOLS, ...QUESTION_TOOLS, ...FINANCE_TOOLS]) {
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
