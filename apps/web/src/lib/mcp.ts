import type { PaymentRequired } from '@pq402xyz/sdk';
import { resolveAllowOrigin, withCors } from './cors';
import { ERRORS, LEGACY_VERSIONS, MCP_MAX_BYTES, MCP_TOOLS, MCP_VERSION, META, type McpTool } from './mcp-rules';
import { publicUrl } from './public-origin';
import { clientIp, sessionCallRateLimiter, sessionOpenRateLimiter, type RateLimitResult, type SlidingWindowRateLimiter } from './rate-limit';
import { SessionRefusal } from './session';
import { isObject, readText, sessionCall, type Fields } from './session-http';
import { depositTerms } from './session-terms';

/*
 * A stateless MCP server over Streamable HTTP: one POST, one JSON answer, nothing kept between requests. It follows revision
 * 2026-07-28, and also answers clients that open with `initialize`. Two servers use it: the paid tools below, and the free
 * checks in `mcp-check.ts`. The paid one has no rules about money of its own: a paid call is a session call, with the voucher
 * in `_meta`.
 */
type Id = string | number;
const SUPPORTED: string[] = [MCP_VERSION, ...LEGACY_VERSIONS];
const INSTRUCTIONS = 'Every tool costs Solana Edgenet test SOL. Call one without a payment to get the x402 terms. Then open a session with one deposit, and send a signed voucher with each call. Close the session to get the rest back.';
/** The list changes only with a deploy. */
const CACHE = { ttlMs: 300_000, cacheScope: 'public' };

export type McpServer = {
  info: { name: string; title: string; version: string };
  instructions: string;
  tools: readonly { name: string }[];
  maxBytes: number;
  limiter: SlidingWindowRateLimiter;
  /** A free server has nothing that a page on another site could spend, so it answers every origin. */
  free: boolean;
  call: (request: Request, message: Message) => Promise<Fields>;
};

/** The request is refused before any tool runs, so nothing is charged. */
export class RpcProblem extends Error {
  constructor(readonly status: number, readonly code: number, message: string, readonly data?: object, readonly headers: Record<string, string> = {}) { super(message); }
}

export const handleMcp = (request: Request): Promise<Response> => serveMcp(request, PAID);

export async function serveMcp(request: Request, server: McpServer): Promise<Response> {
  const started = performance.now();
  let id: Id | undefined;
  const reply = (status: number, body: object | null, headers: Record<string, string> = {}) =>
    withCors(new Response(body && JSON.stringify(body), { status, headers: { 'Cache-Control': 'no-store', ...(body && { 'Content-Type': 'application/json' }), ...headers } }), request);
  try {
    checkCaller(request, server.free);
    allow(server.limiter.check(clientIp(request)));
    const message = parseMessage(await readText(request, server.maxBytes));
    if (message.id === undefined) return reply(202, null);
    id = message.id;
    const modern = checkVersion(request, message);
    const { _meta, ...result } = await answer(request, message, modern, server);
    const serverMs = Math.round((performance.now() - started) * 10) / 10;
    return reply(200, { jsonrpc: '2.0', id, result: { ...(modern && { resultType: 'complete' }), ...result, _meta: { ...(modern && { 'io.modelcontextprotocol/serverInfo': server.info }), ...(_meta as object | undefined), [META.serverMs]: serverMs } } });
  } catch (error) {
    const problem = error instanceof RpcProblem ? error
      : error instanceof SessionRefusal ? new RpcProblem(error.status, ERRORS.invalidRequest, error.message, { error: error.code, charged: error.charged })
      // The cause may name an RPC server, so it isn't shown.
      : new RpcProblem(503, ERRORS.internal, 'PQ402 could not handle the request. Send the identical request again.', { error: 'service_unavailable', charged: server.free ? false : 'unknown' }, { 'Retry-After': '5' });
    if (problem.code === ERRORS.internal) console.error('[pq402] An MCP request failed unexpectedly.');
    return reply(problem.status, { jsonrpc: '2.0', ...(id !== undefined && { id }), error: { code: problem.code, message: problem.message, ...(problem.data && { data: problem.data }) } }, problem.headers);
  }
}

/** A page on another site may not use a visitor's browser to call the tools. Programs send no Origin. */
function checkCaller(request: Request, anyOrigin: boolean): void {
  const origin = request.headers.get('origin');
  const preview = [process.env.VERCEL_URL, process.env.VERCEL_BRANCH_URL].some((host) => host && origin === `https://${host}`);
  if (!anyOrigin && origin !== null && !preview && resolveAllowOrigin(request) !== origin) throw new RpcProblem(403, ERRORS.invalidRequest, 'This origin may not call the MCP endpoint.');
  if (!/^application\/json\s*(;|$)/i.test(request.headers.get('content-type') ?? '')) throw new RpcProblem(415, ERRORS.invalidRequest, 'Content-Type must be application/json.');
  const accept = request.headers.get('accept');
  if (accept && !/(application\/(json|\*)|\*\/\*)/i.test(accept)) throw new RpcProblem(406, ERRORS.invalidRequest, 'Accept must include application/json.');
}

export function allow({ allowed, retryAfterSeconds }: RateLimitResult): void {
  if (!allowed) throw new RpcProblem(429, ERRORS.rateLimited, `Too many requests. Try again in ${retryAfterSeconds} seconds.`, { error: 'rate_limited', charged: false, retryAfterSeconds }, { 'Retry-After': String(retryAfterSeconds) });
}

export type Message = { id?: Id; method: string; params: Fields };
function parseMessage(text: string): Message {
  let body: unknown;
  try { body = JSON.parse(text); } catch { throw new RpcProblem(400, ERRORS.parse, 'The body is not JSON.'); }
  if (Array.isArray(body)) throw new RpcProblem(400, ERRORS.invalidRequest, 'Send one message at a time. Batches are not supported.');
  if (!isObject(body) || body.jsonrpc !== '2.0' || typeof body.method !== 'string' || (body.params !== undefined && !isObject(body.params))) throw new RpcProblem(400, ERRORS.invalidRequest, 'The body is not a JSON-RPC 2.0 request.');
  const { id, method, params = {} } = body;
  if (Object.hasOwn(body, 'id') ? !(typeof id === 'string' && id.length <= 128) && !Number.isSafeInteger(id) : !method.startsWith('notifications/')) {
    throw new RpcProblem(400, ERRORS.invalidRequest, 'A request needs an id: a string of up to 128 characters, or a whole number.');
  }
  return { id: id as Id | undefined, method, params: params as Fields };
}

const metaOf = ({ params }: Message): Fields => (isObject(params._meta) ? params._meta : {});

/** True for the stateless revision, whose headers have to repeat what the body says. */
function checkVersion({ headers }: Request, message: Message): boolean {
  const meta = metaOf(message), named = meta[META.version], header = headers.get('mcp-protocol-version');
  // `initialize` comes before a version is agreed, so it has no header.
  if (message.method === 'initialize' && named === undefined) return false;
  const mismatch = (name: string) => new RpcProblem(400, ERRORS.headerMismatch, `Header mismatch: ${name} is missing or doesn’t match the body.`);
  if (header === null || (named !== undefined && named !== header)) throw mismatch('MCP-Protocol-Version');
  if (!SUPPORTED.includes(header)) throw new RpcProblem(400, ERRORS.unsupportedVersion, 'Unsupported protocol version', { supported: SUPPORTED, requested: header.slice(0, 64) });
  if (header !== MCP_VERSION) return false;
  if (headers.get('mcp-method') !== message.method) throw mismatch('Mcp-Method');
  if (message.method === 'tools/call' && plain(headers.get('mcp-name')) !== message.params.name) throw mismatch('Mcp-Name');
  if (named === undefined || !isObject(meta[META.capabilities])) throw new RpcProblem(400, ERRORS.invalidParams, `_meta needs ${META.version} and ${META.capabilities}.`);
  return true;
}
/** Undoes the encoding that the transport defines for values that don't fit a header. */
function plain(value: string | null): string | null {
  const encoded = /^=\?base64\?(.*)\?=$/.exec(value ?? '')?.[1];
  return encoded === undefined ? value : Buffer.from(encoded, 'base64').toString('utf8');
}

async function answer(request: Request, message: Message, modern: boolean, { info, instructions, tools, call }: McpServer): Promise<Fields> {
  const { method, params } = message;
  if (method === 'tools/call') {
    if (!tools.some(({ name }) => name === params.name)) throw new RpcProblem(200, ERRORS.invalidParams, 'Unknown tool');
    return call(request, message);
  }
  if (method === 'tools/list') {
    if (params.cursor !== undefined) throw new RpcProblem(400, ERRORS.invalidParams, 'There is only one page of tools, so no cursor is valid.');
    return { tools, ...(modern && CACHE) };
  }
  if (modern && method === 'server/discover') return { supportedVersions: SUPPORTED, capabilities: { tools: {} }, instructions, ...CACHE };
  if (!modern && method === 'ping') return {};
  if (!modern && method === 'initialize') {
    const asked = LEGACY_VERSIONS.find((version) => version === params.protocolVersion);
    return { protocolVersion: asked ?? LEGACY_VERSIONS[0], capabilities: { tools: {} }, serverInfo: info, instructions };
  }
  throw new RpcProblem(modern ? 404 : 200, ERRORS.noMethod, 'Method not found');
}

/** MCP clients read `structuredContent`, and older ones the same JSON as text. */
const content = (value: object, isError: boolean) => ({ content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value, isError });

async function callTool(request: Request, message: Message): Promise<Fields> {
  const tool = MCP_TOOLS.find(({ name }) => name === message.params.name)!;
  const { endpoint } = tool._meta[META.price]!, meta = metaOf(message);
  if (meta[META.voucher] === undefined) {
    // The same terms as `/sessions/open`, so the same limit.
    allow(sessionOpenRateLimiter.check(clientIp(request)));
    return content(await terms(request, tool, meta[META.x402] !== undefined), true);
  }
  try {
    const { session, charged, repeated, ...bought } = await sessionCall({ endpoint, input: message.params.arguments, voucher: meta[META.voucher], kemPublicKey: meta[META.kem] });
    const value = 'encrypted' in bought ? bought.encrypted : bought.result;
    return { ...content(value!, false), _meta: { [META.session]: { charged, repeated, ...session } } };
  } catch (error) {
    if (!(error instanceof SessionRefusal)) throw error;
    const { code, message: text, charged, more } = error;
    return content({ ok: false, error: code, message: text, charged, ...more }, true);
  }
}

/**
 * x402's answer for an unpaid MCP tool. The deposit is paid at `openUrl`, never here: a payment without the session key's
 * signature would have nobody who can ask for the rest back. So a payment sent in x402's own field isn't settled.
 */
async function terms(request: Request, tool: McpTool, paidHere: boolean): Promise<PaymentRequired> {
  const { origin } = new URL(publicUrl(request)), { endpoint, lamports } = tool._meta[META.price]!;
  const [openUrl, closeUrl] = ['open', 'close'].map((step) => `${origin}/api/v1/sessions/${step}`) as [string, string];
  const required = await depositTerms(openUrl);
  return {
    ...required,
    error: paidHere ? `The payment in ${META.x402} was not taken. Open a session at openUrl, then send a voucher.` : 'Payment required. Open a session at openUrl, then send a voucher with each call.',
    resource: { url: `mcp://tool/${tool.name}`, description: tool.description, mimeType: 'application/json' },
    accepts: required.accepts.map((item) => ({ ...item, extra: { ...item.extra, mcp: { endpoint, price: lamports, openUrl, closeUrl, voucher: META.voucher, kemPublicKey: META.kem } } })),
  };
}

const PAID: McpServer = { info: { name: 'pq402', title: 'PQ402 paid tools', version: '1' }, instructions: INSTRUCTIONS, tools: MCP_TOOLS, maxBytes: MCP_MAX_BYTES, limiter: sessionCallRateLimiter, free: false, call: callTool };
