// Second Brain search: spawns the local brain MCP server (stdio) as an MCP client, lazily, and
// reuses it. A dead child is respawned once per call. Secrets are never forwarded: the child gets
// only a minimal allowlist of environment variables, never HQ_* keys.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

export const BRAIN_CMD = 'C:\\Users\\azizbek\\Desktop\\claude\\2nd-brain\\openai-tunnel\\brain-mcp.cmd';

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
  const transport = new StdioClientTransport({ command: 'cmd.exe', args: ['/c', BRAIN_CMD], env: safeEnv(), stderr: 'ignore' });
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

export function createBrainSearch(connect: BrainConnect = defaultConnect) {
  let child: Promise<BrainClientLike> | null = null;
  const get = () => (child ??= connect());
  const drop = async () => {
    const c = child;
    child = null;
    try {
      await (await c)?.close();
    } catch {
      /* already dead */
    }
  };
  const call = async (query: string, limit: number) => textOf(await (await get()).callTool({ name: 'search', arguments: { query, limit } }));
  return {
    async search(query: string, limit: number): Promise<string> {
      try {
        return await call(query, limit);
      } catch (e) {
        if (e instanceof ToolFailed) throw e; // the search itself failed; the child is alive
        await drop();
        return await call(query, limit); // dead child: respawn once
      }
    },
    close: drop,
  };
}
