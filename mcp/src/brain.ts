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

function textOf(result: unknown, tool = 'search'): string {
  const r = result as { content?: { type: string; text?: string }[]; isError?: boolean };
  const text = (r.content ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '').join('\n');
  if (r.isError) throw new ToolFailed(`brain ${tool} failed: ${text.slice(0, 300)}`);
  return text;
}

export interface BrainDocument {
  text: string;
  meta: { client_ids?: string[]; source_uri?: string };
}

const MAX_DOC_PAGES = 8;
const TRUNCATED = /\n\n\[truncated [^\]]*call again with from_line: (\d+)\]\s*$/;
const BODY_SEPARATOR = '\n\n---\n';

type DocumentPage =
  | { kind: 'missing' }
  | { kind: 'empty' }
  | { kind: 'page'; meta: BrainDocument['meta']; body: string; next: number | null };

/**
 * One page of the brain's get_document answer. Its shape (apps/mcp-server/src/server.ts) is either
 * "No document <id>.", or "<title> (<status>) has no text yet.", or
 *   "# title\n<type> · <source_uri> · created … · N chunks · M lines · lang[\nbelongs to: <client> / <project>][\nsummary: …]"
 *   + [outline] + "\n\n---\n" + body + [truncation note].
 * The brain has no structured answer for this tool, so the scope facts are read from that header. An
 * answer that is none of the known shapes throws, so the caller fails closed rather than guesses.
 */
function parseDocumentPage(raw: string, docId: string): DocumentPage {
  const t = raw.trim();
  if (t === `No document ${docId}.`) return { kind: 'missing' };
  if (!t.startsWith('# ')) {
    if (!t.includes('\n') && / \([^()]*\) has no text yet\.$/.test(t)) return { kind: 'empty' };
    throw new Error('brain get_document: unrecognised answer');
  }
  const lines = raw.split('\n');
  const parts = (lines[1] ?? '').split(' · ');
  if (parts.length < 6) throw new Error('brain get_document: header has no source');
  const meta: BrainDocument['meta'] = { source_uri: parts.slice(1, parts.length - 4).join(' · ') };
  const belongs = lines[2]?.startsWith('belongs to: ') ? lines[2].slice('belongs to: '.length) : '';
  if (belongs) meta.client_ids = belongs.split(' / ').map((x) => x.trim()).filter(Boolean);
  const sep = raw.indexOf(BODY_SEPARATOR);
  if (sep < 0) throw new Error('brain get_document: no body separator');
  let body = raw.slice(sep + BODY_SEPARATOR.length);
  const more = TRUNCATED.exec(body);
  if (more) body = body.slice(0, more.index);
  return { kind: 'page', meta, body, next: more ? Number(more[1]) : null };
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
  const call = async (c: Promise<BrainClientLike>, name: string, args: Record<string, unknown>) => textOf(await (await c).callTool({ name, arguments: args }), name);
  const callWithRespawn = async (name: string, args: Record<string, unknown>): Promise<string> => {
    const first = get();
    try {
      return await call(first, name, args);
    } catch (e) {
      if (!childIsDead(e)) throw e;
      await drop(first);
      return await call(get(), name, args); // dead child: respawn once
    }
  };
  return {
    search: (query: string, limit: number): Promise<string> => callWithRespawn('search', { query, limit }),
    /**
     * The whole text of one brain document plus the facts that decide its scope, or null when the brain
     * says there is no such document. A brain failure throws (never null): "could not ask" must not look
     * like "no such document".
     */
    async getDocument(docId: string): Promise<BrainDocument | null> {
      let meta: BrainDocument['meta'] | null = null;
      let text = '';
      let from = 1;
      for (let page = 0; page < MAX_DOC_PAGES; page++) {
        const r = parseDocumentPage(await callWithRespawn('get_document', { doc_id: docId, from_line: from, max_chars: 60000 }), docId);
        if (r.kind === 'missing') return null;
        if (r.kind === 'empty') return { text: '', meta: {} };
        meta ??= r.meta;
        text += r.body;
        if (r.next === null || r.next <= from) break;
        from = r.next;
      }
      return { text, meta: meta ?? {} };
    },
    close: () => drop(child),
  };
}
