// Second Brain search: spawns the local brain MCP server (stdio) as an MCP client, lazily, and
// reuses it. A dead child is respawned once per call. Secrets are never forwarded: the child gets
// only a minimal allowlist of environment variables, never HQ_* keys.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { HOME_ALLIANCE_CLIENT_IDS, isOutOfScope } from '../../shared/intake';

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

const connectBrain = async (env: Record<string, string>): Promise<BrainClientLike> => {
  const transport = new StdioClientTransport({ command: process.execPath, args: BRAIN_ARGS, cwd: BRAIN_CWD, env, stderr: 'ignore' });
  const client = new Client({ name: 'hq-mcp', version: '0.1.0' });
  await client.connect(transport);
  return client as unknown as BrainClientLike;
};

/** The verification child: no exclusion (safeEnv never carries BRAIN_EXCLUDE_CLIENTS), because its Home Alliance checks must see that client. */
const defaultConnect: BrainConnect = () => connectBrain(safeEnv());

// ---------------------------------------------------------------- the run's brain: Home Alliance excluded, and proven before a run

/**
 * What the intake run's brain server is started with: intake/mcp.intake.json sets exactly this on its `brain` server (a test pins
 * the two together) and the start-of-run probe below starts the brain with it. The brain leaves these clients out of search,
 * timeline, get_context and get_document (apps/mcp-server, BRAIN_EXCLUDE_CLIENTS).
 */
export const INTAKE_BRAIN_ENV: Readonly<Record<string, string>> = Object.freeze({ BRAIN_EXCLUDE_CLIENTS: HOME_ALLIANCE_CLIENT_IDS.join(',') });

/** The probe child's environment: the same minimal allowlist as the verification child (never an HQ key), plus the exclusion. */
export function intakeBrainEnv(src: Record<string, string | undefined> = process.env): Record<string, string> {
  return { ...safeEnv(src), ...INTAKE_BRAIN_ENV };
}

const connectIntakeBrain: BrainConnect = () => connectBrain(intakeBrainEnv());

/**
 * Fixed text, no brain data in it: an older brain (without BRAIN_EXCLUDE_CLIENTS and applied_filters.exclude_clients) ignores the
 * environment variable and answers searches with Home Alliance material, so the run must not start. The owner reads this.
 */
export const BRAIN_EXCLUSION_NOT_HONOURED_REASON =
  'the brain does not honour the Home Alliance exclusion; deploy the brain branch feat/search-doc-ids-filter (it adds BRAIN_EXCLUDE_CLIENTS and applied_filters.exclude_clients) into the brain checkout, restart the connector, then run again';

class BrainExclusionNotHonoured extends Error {
  constructor(detail: string) {
    super(`${BRAIN_EXCLUSION_NOT_HONOURED_REASON} (${detail})`);
  }
}

const PROBE_TIMEOUT_MS = 90_000; // a cold tsx start of the brain plus one Qdrant query
const PROBE_QUERY = 'hq360 intake probe';

/**
 * Once per run start (hq_intake_start calls it before opening a run row): start the brain the way the run's brain server will start,
 * ask it one tiny search (limit 1, keyword mode: no embedding call) and require structuredContent.applied_filters.exclude_clients to
 * contain `cli_home_alliance` exactly. A brain that does not report it (an older one), reports another list, answers text only,
 * errors, cannot be started or does not answer in time makes the run fail to start. The probe child is always closed.
 */
export async function probeBrainExclusion(connect: BrainConnect = connectIntakeBrain, timeoutMs = PROBE_TIMEOUT_MS): Promise<void> {
  let client: BrainClientLike | null = null;
  let finished = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`the brain did not answer within ${Math.round(timeoutMs / 1000)}s`)), timeoutMs);
  });
  const ask = (async () => {
    const c = await connect();
    if (finished) {
      await c.close().catch(() => {}); // the probe gave up while the brain was still starting: do not leave the child behind
      throw new Error('the probe was abandoned');
    }
    client = c;
    return c.callTool({ name: 'search', arguments: { query: PROBE_QUERY, limit: 1, mode: 'keyword' } });
  })();
  ask.catch(() => {}); // when the timeout wins, a late failure of the call is not an unhandled rejection
  try {
    const result = await Promise.race([ask, timeout]);
    const answerText = textOf(result); // throws when the tool reports an error
    const sc = (result as { structuredContent?: unknown }).structuredContent;
    if (!sc || typeof sc !== 'object') throw new BrainExclusionNotHonoured(`the answer has no structured result: "${answerText.replace(/\s+/g, ' ').slice(0, 160)}"`);
    const applied = (sc as { applied_filters?: unknown }).applied_filters;
    const excluded = applied && typeof applied === 'object' ? (applied as { exclude_clients?: unknown }).exclude_clients : undefined;
    if (!Array.isArray(excluded) || !HOME_ALLIANCE_CLIENT_IDS.every((id) => excluded.includes(id))) {
      throw new BrainExclusionNotHonoured('applied_filters.exclude_clients does not list the Home Alliance client');
    }
    const results = (sc as { results?: unknown }).results;
    if (Array.isArray(results) && results.some((r) => HOME_ALLIANCE_CLIENT_IDS.some((id) => Array.isArray((r as { client_ids?: unknown })?.client_ids) && (r as { client_ids: unknown[] }).client_ids.includes(id)))) {
      throw new BrainExclusionNotHonoured('a result carries the Home Alliance client although it was reported as excluded');
    }
  } catch (e) {
    if (e instanceof BrainExclusionNotHonoured) throw e;
    throw new Error(`could not check that the brain honours the Home Alliance exclusion (${String((e as Error)?.message ?? e).slice(0, 200)})`);
  } finally {
    finished = true;
    clearTimeout(timer);
    if (client) await (client as BrainClientLike).close().catch(() => {});
  }
}

class ToolFailed extends Error {}

/**
 * The brain answered, but not in a way that proves its doc_ids filter was applied (an older brain ignores the
 * argument and searches everything). `safeReason` is fixed text with no brain data in it: the caller may show it to the
 * model that called hq_propose, so the rejection says what to do instead of "try again later". It is used ONLY for that
 * case; a brain that does have the filter but answers inconsistently throws a plain Error (nothing to deploy).
 */
export const BRAIN_NEEDS_UPGRADE_REASON = 'the brain does not have the search doc_ids filter yet; the owner must deploy the brain branch feat/search-doc-ids-filter (commit 2b0b734)';
export class BrainNeedsUpgrade extends Error {
  readonly safeReason = BRAIN_NEEDS_UPGRADE_REASON;
  constructor(detail: string) {
    super(`brain search: ${detail} (the brain needs the doc_ids filter: deploy the brain branch feat/search-doc-ids-filter, commit 2b0b734, first)`);
  }
}

function textOf(result: unknown, tool = 'search'): string {
  const r = result as { content?: { type: string; text?: string }[]; isError?: boolean };
  const text = (r.content ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '').join('\n');
  if (r.isError) throw new ToolFailed(`brain ${tool} failed: ${text.slice(0, 300)}`);
  return text;
}

export interface BrainDocument {
  text: string;
  meta: { client_ids?: string[]; source_uri?: string; source_type?: string };
}

const MAX_DOC_PAGES = 8;
const MAX_ENTITY_HOPS = 4;
const TRUNCATED = /\n\n\[truncated [^\]]*call again with from_line: (\d+)\]\s*$/;
const BODY_SEPARATOR = '\n\n---\n';
// "<source_type> · <source_uri> · created <date> · N chunks · M lines · <lang>"
const SOURCE_LINE = /^(\S+) · (.*) · created \S+ · \d+ chunks · \d+ lines · .*$/;
const BELONGS = 'belongs to: ';
/** How the brain names the Home Alliance client (the search filter takes a name or an id). */
const HOME_ALLIANCE_NAME = 'Home Alliance';
/** the filters of the brain's search besides doc_ids and clients, as it reports them in applied_filters (apps/mcp-server/src/server.ts) */
const OTHER_APPLIED_FILTERS = ['projects', 'people', 'source_types', 'tags'] as const;

type DocumentPage =
  | { kind: 'missing' }
  | { kind: 'empty' }
  | { kind: 'page'; title: string; meta: BrainDocument['meta']; body: string; next: number | null };

/**
 * One page of the brain's get_document answer. Its shape (apps/mcp-server/src/server.ts, tool get_document) is either
 * "No document <id>.", or "<title> (<status>) has no text yet.", or
 *   "# title\n<type> · <source_uri> · created … · N chunks · M lines · lang[\nbelongs to: <client_id> / <project_id>][\nsummary: …]"
 *   + [outline] + "\n\n---\n" + body + [truncation note].
 * The brain has no structured answer for this tool, so the scope facts are read from that header: the
 * source line is searched for in the whole header region and every "belongs to: " line in it is read
 * (union of all ids found; over-matching only adds ids, which can only exclude more); the source type
 * (its first word) is kept too, because Slack documents are out of scope. A header region
 * that cannot be located, or has no source line, throws, so the caller fails closed instead of guessing.
 */
function parseDocumentPage(raw: string, docId: string): DocumentPage {
  const t = raw.trim();
  if (t === `No document ${docId}.`) return { kind: 'missing' };
  if (!raw.startsWith('# ')) {
    if (!t.includes('\n') && / \([^()]*\) has no text yet\.$/.test(t)) return { kind: 'empty' };
    throw new Error('brain get_document: unrecognised answer');
  }
  const sep = raw.indexOf(BODY_SEPARATOR);
  if (sep < 0) throw new Error('brain get_document: header region not found');
  const header = raw.slice(0, sep).split('\n');
  let uri: string | null = null;
  let type = '';
  const ids: string[] = [];
  for (const line of header.slice(1)) {
    const m: RegExpExecArray | null = uri === null ? SOURCE_LINE.exec(line) : null;
    if (m) {
      type = m[1]!;
      uri = m[2]!;
    }
    else if (line.startsWith(BELONGS)) ids.push(...line.slice(BELONGS.length).split(' / ').map((x) => x.trim()).filter(Boolean));
  }
  if (uri === null) throw new Error('brain get_document: header has no source line');
  const meta: BrainDocument['meta'] = { source_uri: uri, source_type: type };
  if (ids.length) meta.client_ids = ids;
  let body = raw.slice(sep + BODY_SEPARATOR.length);
  const more = TRUNCATED.exec(body);
  if (more) body = body.slice(0, more.index);
  return { kind: 'page', title: header[0]!.slice(2), meta, body, next: more ? Number(more[1]) : null };
}

const asStrings = (v: unknown, what: string): string[] => {
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new Error(`brain ${what}: unexpected shape`);
  return v as string[];
};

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
  const call = async (c: Promise<BrainClientLike>, name: string, args: Record<string, unknown>) => {
    const result = await (await c).callTool({ name, arguments: args });
    textOf(result, name); // throws when the tool reports an error
    return result;
  };
  const callResult = async (name: string, args: Record<string, unknown>): Promise<unknown> => {
    const first = get();
    try {
      return await call(first, name, args);
    } catch (e) {
      if (!childIsDead(e)) throw e;
      await drop(first);
      return await call(get(), name, args); // dead child: respawn once
    }
  };
  const callWithRespawn = async (name: string, args: Record<string, unknown>): Promise<string> => textOf(await callResult(name, args), name);
  const structured = (result: unknown, what: string): Record<string, unknown> => {
    const sc = (result as { structuredContent?: unknown }).structuredContent;
    if (!sc || typeof sc !== 'object') throw new Error(`brain ${what}: no structured answer`);
    return sc as Record<string, unknown>;
  };
  /**
   * The checks below look for Home Alliance chunks. A brain child that applied a client exclusion would hide exactly those, and "no
   * hit" would pass a Home Alliance document, so such an answer proves nothing. This child is started without BRAIN_EXCLUDE_CLIENTS
   * (safeEnv); the report in applied_filters catches an exclusion that came from elsewhere (the brain's own .env). An older brain
   * reports none (absent): it cannot exclude, so absent is fine.
   */
  const noExclusion = (answer: Record<string, unknown>): void => {
    const applied = answer.applied_filters && typeof answer.applied_filters === 'object' ? (answer.applied_filters as Record<string, unknown>) : undefined;
    const excluded = applied?.exclude_clients;
    if (excluded === undefined) return;
    if (!Array.isArray(excluded) || excluded.length > 0) {
      throw new Error('brain search: the brain applied a client exclusion, so a Home Alliance check proves nothing (the verification brain must run without BRAIN_EXCLUDE_CLIENTS)');
    }
  };

  /** The client ids the brain links a project to (its client, then its parent project's, a few hops up); throws when the project cannot be resolved. */
  async function clientsOfProject(projectId: string, seen = new Set<string>(), hops = 0): Promise<string[]> {
    if (seen.has(projectId)) return [];
    seen.add(projectId);
    if (hops >= MAX_ENTITY_HOPS) throw new Error(`brain get_entity: project chain of ${projectId} is too deep`);
    const entity = structured(await callResult('get_entity', { ref: projectId, recent: 0 }), 'get_entity').entity as
      | { id?: unknown; client?: { id?: unknown } | null; parent?: { id?: unknown } | null }
      | undefined;
    if (!entity || entity.id !== projectId) throw new Error(`brain get_entity: could not resolve ${projectId}`);
    const out: string[] = [];
    if (entity.client) {
      if (typeof entity.client.id !== 'string') throw new Error('brain get_entity: unexpected client shape');
      out.push(entity.client.id);
    }
    if (entity.parent) {
      if (typeof entity.parent.id !== 'string') throw new Error('brain get_entity: unexpected parent shape');
      out.push(...(await clientsOfProject(entity.parent.id, seen, hops + 1)));
    }
    return out;
  }

  /**
   * The chunk-level scope of the CITED chunk, read from a plain search for the given words (the snippet being
   * verified, else the title), keeping the hits that belong to this document: every hit carries its chunk's
   * client_ids and project_ids. It is not exhaustive (it sees only this document's chunks within the top 30 for the
   * words; the doc_ids-filtered check inHomeAllianceByDocument below covers the other chunks of the document). No hit
   * for this document at all is "cannot check", not "clean".
   */
  async function chunkScope(docId: string, query: string): Promise<string[]> {
    const scoped = structured(await callResult('search', { query: query.slice(0, 500), limit: 30 }), 'search');
    noExclusion(scoped);
    const results = scoped.results;
    if (!Array.isArray(results)) throw new Error('brain search: unexpected shape');
    const ids: string[] = [];
    let hits = 0;
    for (const r of results as { doc_id?: unknown; client_ids?: unknown; project_ids?: unknown }[]) {
      if (r?.doc_id !== docId) continue;
      hits++;
      ids.push(...asStrings(r.client_ids, 'search client_ids'), ...asStrings(r.project_ids, 'search project_ids'));
    }
    if (hits === 0) throw new Error(`brain search: no chunk of ${docId} came back, so its scope cannot be cross-checked`);
    return ids;
  }

  /**
   * One more read-only search, filtered to the Home Alliance client, for the same words: when this document
   * is among the hits it is Home Alliance material, whatever its header and the chunk the snippet was found
   * in say (a chunk-level tag on another chunk of the same document is the gap this narrows). The client is
   * given by its name and by its id: the brain checks a name against its clients (a name that matches none
   * is reported back as unresolved) but lets an id through unchecked, so the name is what proves the filter
   * is real. No structured answer, an error, or a name that did not resolve throws: "could not ask" is not
   * "clean". This one sees only a hit of this document within the top 30 for the words: the exhaustive
   * answer for one document is inHomeAllianceByDocument below.
   */
  async function inHomeAllianceSearch(docId: string, query: string): Promise<boolean> {
    const answer = structured(
      await callResult('search', { query: query.slice(0, 500), limit: 30, clients: [HOME_ALLIANCE_NAME, ...HOME_ALLIANCE_CLIENT_IDS] }),
      'search',
    );
    noExclusion(answer);
    if (!Array.isArray(answer.results) || !Array.isArray(answer.unresolved)) throw new Error('brain search: unexpected shape');
    if (answer.unresolved.length > 0) {
      throw new Error(`brain search: the Home Alliance client did not resolve (${answer.unresolved.map(String).join(', ').slice(0, 100)}), so its documents cannot be told apart`);
    }
    return (answer.results as { doc_id?: unknown }[]).some((r) => r?.doc_id === docId);
  }

  /**
   * Does ANY chunk of this one document carry the Home Alliance client? One read-only search, restricted to the
   * document (doc_ids) and to the Home Alliance client, limit 1: any hit is a chunk of this document tagged Home
   * Alliance, wherever in the document it sits and whatever the cited words are. Dense mode, so every chunk of that
   * filtered set is a candidate (no keyword overlap needed). Fails closed unless the answer PROVES the filters were
   * applied: the brain reports them in structuredContent.applied_filters (doc_ids, and the resolved client ids), and an
   * older brain without the doc_ids filter drops the argument and searches everything, so an answer without that
   * report (or with a hit of another document) throws instead of passing as "no Home Alliance chunk".
   */
  async function inHomeAllianceByDocument(docId: string, query: string): Promise<boolean> {
    const answer = structured(
      await callResult('search', { query: query.slice(0, 500), limit: 1, mode: 'dense', clients: [HOME_ALLIANCE_NAME, ...HOME_ALLIANCE_CLIENT_IDS], doc_ids: [docId] }),
      'search',
    );
    noExclusion(answer);
    if (!Array.isArray(answer.results) || !Array.isArray(answer.unresolved)) throw new Error('brain search: unexpected shape');
    if (answer.unresolved.length > 0) {
      throw new Error(`brain search: the Home Alliance client did not resolve (${answer.unresolved.map(String).join(', ').slice(0, 100)}), so its chunks cannot be told apart`);
    }
    const applied = answer.applied_filters && typeof answer.applied_filters === 'object' ? (answer.applied_filters as Record<string, unknown>) : undefined;
    if (!applied || !Array.isArray(applied.doc_ids) || applied.doc_ids.length !== 1 || applied.doc_ids[0] !== docId) {
      throw new BrainNeedsUpgrade('the answer does not report the doc_ids filter as applied to this document');
    }
    const clients = Array.isArray(applied.clients) ? applied.clients.map((c) => String(c).toLowerCase()) : [];
    if (!HOME_ALLIANCE_CLIENT_IDS.every((id) => clients.includes(id))) {
      throw new Error('brain search: the Home Alliance client is not among the filters the brain applied, so the check proves nothing');
    }
    // Only the document and the Home Alliance client were asked for. The brain reports every filter as a list (empty when
    // not asked); a non-empty (or missing) other one means the answer comes from a narrower search than asked, and "no hit"
    // would then not mean "no Home Alliance chunk".
    for (const key of OTHER_APPLIED_FILTERS) {
      const v = applied[key];
      if (!Array.isArray(v) || v.length > 0) {
        throw new Error(`brain search: the brain answer was inconsistent: its applied ${key} filter is not the empty list that was asked for, so "no hit" proves nothing`);
      }
    }
    const hits = answer.results as { doc_id?: unknown }[];
    if (hits.some((r) => r?.doc_id !== docId)) throw new Error('brain search: the brain answer was inconsistent: it holds hits of other documents although doc_ids was given');
    return hits.length > 0;
  }

  return {
    search: (query: string, limit: number): Promise<string> => callWithRespawn('search', { query, limit }),
    /**
     * The whole text of one brain document plus the facts that decide its scope, or null when the brain
     * says there is no such document. A brain failure throws (never null): "could not ask" must not look
     * like "no such document". meta.client_ids is the union of: the document's own client and project
     * (get_document header), the client and project ids of its chunks (a search for `hint`, else the
     * title, restricted to this document's hits), and the client of every project among those ids
     * (get_entity); plus the Home Alliance client itself when the Home-Alliance-filtered search returns this
     * document, or when the one-document check (doc_ids + Home Alliance, any chunk) finds a chunk of it.
     * meta.source_type is the document's source type. Any of those lookups failing, a project that cannot be
     * resolved, or an answer that does not prove the doc_ids filter was applied (an older brain) throws.
     */
    async getDocument(docId: string, hint?: string): Promise<BrainDocument | null> {
      let meta: BrainDocument['meta'] | null = null;
      let title = '';
      let text = '';
      let from = 1;
      for (let page = 0; page < MAX_DOC_PAGES; page++) {
        const r = parseDocumentPage(await callWithRespawn('get_document', { doc_id: docId, from_line: from, max_chars: 60000 }), docId);
        if (r.kind === 'missing') return null;
        if (r.kind === 'empty') return { text: '', meta: {} };
        if (!meta) {
          meta = r.meta;
          title = r.title;
        } else if (r.meta.client_ids) {
          meta.client_ids = [...(meta.client_ids ?? []), ...r.meta.client_ids];
        }
        text += r.body;
        if (r.next === null || r.next <= from) break;
        from = r.next;
      }
      if (!meta) return { text, meta: {} };
      const words = hint?.trim() || title || docId;
      const ids = new Set<string>([...(meta.client_ids ?? []), ...(await chunkScope(docId, words))]);
      for (const id of [...ids]) if (id.startsWith('prj_')) for (const c of await clientsOfProject(id)) ids.add(c);
      // The extra searches run only for a document nothing else has put out of scope yet (they would change nothing then).
      const { source_uri, source_type } = meta;
      const known = () => isOutOfScope({ client_ids: [...ids], source_uri, source_type });
      if (!known() && (await inHomeAllianceSearch(docId, words))) ids.add(HOME_ALLIANCE_CLIENT_IDS[0]);
      if (!known() && (await inHomeAllianceByDocument(docId, words))) ids.add(HOME_ALLIANCE_CLIENT_IDS[0]);
      return { text, meta: { source_uri: meta.source_uri, source_type: meta.source_type, client_ids: [...ids] } };
    },
    close: () => drop(child),
  };
}
