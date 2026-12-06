// Second Brain search: spawns the local brain MCP server (stdio) as an MCP client, lazily, and
// reuses it. A dead child is respawned once per call. Secrets are never forwarded: the child gets
// only a minimal allowlist of environment variables, never HQ_* keys.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';

// Same launch as openai-tunnel/brain-mcp.cmd (cwd, loader, entry), but node is spawned directly so that
// closing the transport ends the real server and no cmd.exe wrapper leaves a node grandchild behind.
export const BRAIN_CWD = 'C:/Users/azizbek/Desktop/claude/2nd-brain/second-brain';
export const BRAIN_ARGS = [
  '--import',
  'file:///C:/Users/azizbek/Desktop/claude/2nd-brain/second-brain/node_modules/tsx/dist/loader.mjs',
  'C:/Users/azizbek/Desktop/claude/2nd-brain/second-brain/apps/mcp-server/src/stdio.ts',
];

const ENV_ALLOW = ['SystemRoot', 'SYSTEMROOT', 'ComSpec', 'COMSPEC', 'PATH', 'Path', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'windir'];

export function safeEnv(src: Record<string, string | undefined> = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of ENV_ALLOW) if (src[k] !== undefined) out[k] = src[k]!;
  return out;
}

export interface BrainClientLike {
  callTool(req: { name: string; arguments: Record<string, unknown> }): Promise<unknown>;
  close(): Promise<void>;
}

export type BrainConnect = () => Promise<BrainClientLike>;

const defaultConnect: BrainConnect = async () => {
  const transport = new StdioClientTransport({ command: process.execPath, args: BRAIN_ARGS, cwd: BRAIN_CWD, env: safeEnv(), stderr: 'ignore' });
  const client = new Client({ name: 'hq-mcp', version: '0.1.0' });
  await client.connect(transport);
  return client as unknown as BrainClientLike;
};

class ToolFailed extends Error {}

function textOf(result: unknown): string {
  const r = result as { content?: { type: string; text?: string }[]; isError?: boolean };
  const text = (r.content ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '').join('\n');
  if (r.isError) throw new ToolFailed(`brain search failed: ${text.slice(0, 300)}`);
  return text;
}

/** Only a closed or unreachable child is worth a respawn; a protocol error or timeout from a live child is not. */
function childIsDead(e: unknown): boolean {
  if (e instanceof ToolFailed) return false;
  if (e instanceof McpError) return e.code === ErrorCode.ConnectionClosed;
  return true; // spawn failure, EPIPE, "Not connected", ...
}

export function createBrainSearch(connect: BrainConnect = defaultConnect) {
  let child: Promise<BrainClientLike> | null = null;
  const get = () => (child ??= connect());
  /** Closes the target only if it is still the current child (a concurrent call may already have replaced it). */
  const drop = async (target: Promise<BrainClientLike> | null) => {
    if (!target) return;
    if (child === target) child = null;
    try {
      await (await target).close();
    } catch {
      /* already dead */
    }
  };
  const call = async (c: Promise<BrainClientLike>, query: string, limit: number) => textOf(await (await c).callTool({ name: 'search', arguments: { query, limit } }));
  return {
    async search(query: string, limit: number): Promise<string> {
      const first = get();
      try {
        return await call(first, query, limit);
      } catch (e) {
        if (!childIsDead(e)) throw e;
        await drop(first);
        return await call(get(), query, limit); // dead child: respawn once
      }
    },
    close: () => drop(child),
  };
}
