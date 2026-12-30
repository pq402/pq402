import type { EdgenetSignRequest, PaymentRequired, SessionCallResult, SessionClient } from '@pq402xyz/sdk';
import type { QavviEdgenetReview, QavviPolicyError } from '@pq402xyz/sdk/qavvi';
import { readBack, type Readback } from './agent-policy-client';
import { formatSol } from './agent-policy-rules';
import { fetchInTime, inTime } from './in-time';
import { loadSdk, newAgent } from './live-payment';
import { MCP_PATH, MCP_VERSION, META, toolName, type McpTool } from './mcp-rules';
import { closeMessage, forget, hold, recover, save, type Recovery, type Refunded, type Saved, type Send } from './sandbox-recovery';
import { SESSION_LIMITS, type SessionEndpoint } from './session-rules';

/** Browser side of /sandbox: the buyer agent. It is an ordinary program, and its keys are made in the tab. */
export const STEPS = ['list', 'ask', 'fund', 'open', 'call', 'decrypt', 'close'] as const;
export type SandboxStep = (typeof STEPS)[number];
/** One real HTTP request with its answer. */
export type Exchange = {
  n: number; step: SandboxStep; path: string; label: string; headers: Record<string, string>; request: unknown;
  status: number | null; response: unknown; roundTripMs: number | null; serverMs: number | null;
};
/** Only what this run measured. `serverMs` is null when the server didn't report one, and `ms` of `decrypt` is time in this tab. */
export type Timing = { ms: number; serverMs: number | null };
/** Which deposit the optional Qavvi guard is tried on. */
export type GuardCase = 'within' | 'over';
/** What the guard did in this run. `ms` is time in this tab, with Qavvi's answer in it. */
export type GuardRun = {
  kind: GuardCase; limit: number; deposit: number; state: 'waiting' | 'reviewing' | 'passed' | 'blocked' | 'failed'; ms: number | null;
  review: QavviEdgenetReview | null; refused: { reason: string; amount: string; maxLamports: string; /** Read from the test network afterwards. */ balance: string | null } | null;
};
export type SandboxRun = {
  guard: GuardRun | null;
  step: SandboxStep | 'idle' | 'done' | 'blocked'; failedAt: SandboxStep | null; error: string;
  exchanges: Exchange[]; times: Partial<Record<SandboxStep, Timing>>; checks: Partial<Record<SandboxStep, string[]>>;
  endpoint: SessionEndpoint; payer: string | null; seller: string | null; deposit: { transaction: string; bytes: number; sessionId: string } | null;
  answer: object | null; refund: 'none' | 'working' | 'done' | 'later'; refunded: Refunded | null; back: Readback | null;
};
export const idleRun = (endpoint: SessionEndpoint, guard: GuardCase | null = null): SandboxRun => ({
  guard: guard && { kind: guard, limit: GUARD_LIMIT, deposit: GUARD_DEPOSITS[guard], state: 'waiting', ms: null, review: null, refused: null },
  step: 'idle', failedAt: null, error: '', exchanges: [], times: {}, checks: {}, endpoint, payer: null, seller: null, deposit: null, answer: null, refund: 'none', refunded: null, back: null,
});
export const SANDBOX_CAP = SESSION_LIMITS.minCap;
/** The most that the guard lets one deposit move, in lamports. */
export const GUARD_LIMIT = 2 * SANDBOX_CAP;
/** The second one is a deposit that the server would take. Only the guard stops it. */
export const GUARD_DEPOSITS: Record<GuardCase, number> = { within: SANDBOX_CAP, over: 5 * SANDBOX_CAP };
const API = '/api/v1';
const testSol = (lamports: number | string) => `${formatSol(lamports)} test SOL`;

type Change = Partial<SandboxRun> | ((now: SandboxRun) => Partial<SandboxRun>);
export type Update = (change: Change) => void;
/** A run whose deposit isn't back yet, for the button that tries again. */
export type Open = { run: Saved; release: () => void; /** The signed close, ready for a page that is going away. */ close: string };
export type Controls = { update: Update; stopped: () => boolean; keep: (open: Open | null) => void };

class Stopped extends Error {}
/** Something the buyer checks was not as it should be. */
class Failed extends Error {}
function must(ok: unknown, problem: string): asserts ok { if (!ok) throw new Failed(problem); }

/** Sends real requests and writes down each one as it happens. */
export function recorder(update: Update) {
  let n = 0, last: Timing | null = null;
  async function send(step: SandboxStep, path: string, label: string, body: object, headers: Record<string, string> = {}, signal?: AbortSignal | null) {
    const sent = { 'content-type': 'application/json', ...headers };
    const base: Exchange = { n: (n += 1), step, path, label, headers: sent, request: body, status: null, response: null, roundTripMs: null, serverMs: null };
    const put = (change: Partial<Exchange>) => update((now) => ({ exchanges: [...now.exchanges.filter((one) => one.n !== base.n), { ...base, ...change }] }));
    put({});
    const text = JSON.stringify(body), started = performance.now();
    try {
      const response = await fetchInTime(path, { method: 'POST', headers: sent, body: text, signal });
      const raw = await response.text(), roundTripMs = performance.now() - started;
      let parsed: unknown = raw;
      try { parsed = JSON.parse(raw); } catch { /* Shown as it came. */ }
      const serverMs = serverTime(parsed);
      last = { ms: roundTripMs, serverMs };
      put({ status: response.status, response: parsed, roundTripMs, serverMs });
      return { status: response.status, body: (typeof parsed === 'object' && parsed !== null ? parsed : {}) as Record<string, unknown>, time: { ms: roundTripMs, serverMs } };
    } catch (error) {
      put({ response: 'No answer', roundTripMs: performance.now() - started });
      throw error;
    }
  }
  /** `last` is the server's time for the newest answer. */
  return { send, lastServerMs: () => last?.serverMs ?? null };
}
type Recorder = ReturnType<typeof recorder>['send'];
function serverTime(body: unknown): number | null {
  const { serverMs, result } = (body ?? {}) as { serverMs?: unknown; result?: { _meta?: Record<string, unknown> } };
  const value = serverMs ?? result?._meta?.[META.serverMs];
  return typeof value === 'number' ? value : null;
}

type ToolResult = { isError?: boolean; structuredContent?: Record<string, unknown>; tools?: McpTool[]; _meta?: Record<string, unknown> };
type RpcAnswer = { result?: ToolResult; error?: { code: number; message: string; data?: Record<string, unknown> } };
let nextId = 0;
/** One MCP request of the stateless revision: the version and the client's name travel with each. */
async function rpc(send: Recorder, step: SandboxStep, method: string, label: string, params: Record<string, unknown> = {}, meta: Record<string, unknown> = {}, signal?: AbortSignal | null) {
  const body = {
    jsonrpc: '2.0', id: (nextId += 1), method,
    params: { ...params, _meta: { [META.version]: MCP_VERSION, [META.client]: { name: 'pq402-sandbox-buyer', version: '1' }, [META.capabilities]: {}, ...meta } },
  };
  const headers = { accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': MCP_VERSION, 'Mcp-Method': method, ...(typeof params.name === 'string' && { 'Mcp-Name': params.name }) };
  const answer = await send(step, MCP_PATH, label, body, headers, signal);
  return { ...answer, ...(answer.body as RpcAnswer) };
}
function resultOf({ status, result, error }: { status: number } & RpcAnswer): ToolResult {
  if (result) return result;
  throw new Failed(error?.message ?? `The MCP server answered with HTTP ${status}.`);
}

/**
 * Carries the SDK's session client over MCP. A voucher call becomes `tools/call`, and its answer goes back in the form of
 * `/sessions/call`. So the SDK's rules for vouchers, lost answers and refunds hold here unchanged.
 */
export function overMcp(send: Recorder, beforeDeposit: (body: Saved['body']) => Promise<void>): typeof fetch {
  return (async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname.slice(API.length), body = JSON.parse(String(init.body)) as Record<string, unknown>;
    const json = (status: number, answer: object) => Response.json(answer, { status });
    if (path === '/sessions/call') {
      const { status, result, error, time } = await rpc(send, 'call', 'tools/call', 'tools/call, paid', { name: toolName(body.endpoint as SessionEndpoint), arguments: body.input }, { [META.voucher]: body.voucher, [META.kem]: body.kemPublicKey }, init.signal);
      if (!result) return json(status === 200 ? 400 : status, { ok: false, error: 'mcp_error', message: error?.message, ...error?.data });
      const value = result.structuredContent ?? {};
      if (result.isError) return json(value.charged === 'unknown' ? 503 : 409, value);
      return json(200, { ok: true, encrypted: value, ...(result._meta?.[META.session] as object | undefined), serverMs: time.serverMs });
    }
    if (body.open) await beforeDeposit(body as unknown as Saved['body']);
    const label = path === '/sessions/close' ? 'Close the session' : body.open ? 'Pay the deposit' : 'Terms of the deposit';
    const answer = await send(path === '/sessions/close' ? 'close' : 'open', API + path, label, body, {}, init.signal);
    return json(answer.status, answer.body);
  }) as typeof fetch;
}

/**
 * The optional guard, as a hook that runs before the buyer's wallet signs the deposit. Its code is loaded only here. Whatever
 * goes wrong in it, the hook throws, and the SDK then signs and sends nothing.
 */
function guardHook({ update, stopped }: Pick<Controls, 'update' | 'stopped'>, onPass: (review: QavviEdgenetReview) => void) {
  const put = (change: Partial<GuardRun>) => update((now) => ({ guard: now.guard && { ...now.guard, ...change } }));
  return async (request: EdgenetSignRequest): Promise<void> => {
    if (stopped()) throw new Stopped();
    put({ state: 'reviewing' });
    let started = performance.now();
    const passed: QavviEdgenetReview[] = [];
    try {
      const { createQavviEdgenetGuard } = await import('@pq402xyz/sdk/qavvi');
      started = performance.now();
      await inTime(createQavviEdgenetGuard({ maxLamports: BigInt(GUARD_LIMIT), onReview: (review) => void passed.push(review) })(request));
    } catch (error) {
      const ms = performance.now() - started, { code, reason, amount, maxLamports, message } = error as QavviPolicyError;
      if (code === 'qavvi_policy_refused') { put({ state: 'blocked', ms, refused: { reason, amount, maxLamports, balance: null } }); throw error; }
      put({ state: 'failed', ms });
      throw new Failed(`The review didn’t finish, so nothing was signed. ${error instanceof TypeError ? 'Qavvi or the test network couldn’t be reached.' : message}`);
    }
    const [review] = passed;
    must(review, 'No review came back, so nothing was signed. Try again.');
    onPass(review);
    put({ state: 'passed', ms: performance.now() - started, review });
    if (stopped()) throw new Stopped();
  };
}

/** The whole flow. Whatever stops it, a deposit that may have been paid is claimed back before this returns, or `keep` still holds it. */
export async function runSandbox(endpoint: SessionEndpoint, { update, stopped, keep }: Controls, guard: GuardCase | null = null): Promise<void> {
  const { send, lastServerMs } = recorder(update);
  let step: SandboxStep = 'list';
  const held: { open: Open | null } = { open: null };
  let reviewed: string | null = null, payer = '';
  const guarded = guard && guardHook({ update, stopped }, (review) => { reviewed = review.transaction; });
  // Closing is what a stop leads to anyway.
  const begin = (next: SandboxStep) => { step = next; if (stopped() && next !== 'close') throw new Stopped(); update({ step }); };
  const pass = (time: Timing, checks: string[]) => {
    const at = step;
    update((now) => ({ times: { ...now.times, [at]: time }, checks: { ...now.checks, [at]: checks } }));
  };
  /** The browser delivers this without the page. The saved run is checked on the next visit. */
  const closeOnLeave = () => { if (held.open) void fetch(`${API}/sessions/close`, { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' }, body: held.open.close }).catch(() => {}); };
  const settled = () => { if (held.open) { forget(held.open.run.id); held.open.release(); } held.open = null; keep(null); };
  try {
    update({ step });
    const sdk = await loadSdk();

    const listed = await rpc(send, step, 'tools/list', 'tools/list');
    const { tools } = resultOf(listed), name = toolName(endpoint);
    const tool = tools?.find((one) => one.name === name), price = tool?._meta?.[META.price];
    must(tool && price && /^[1-9]\d{0,8}$/.test(price.lamports), 'The server’s list has no price for this tool.');
    pass(listed.time, [`${tools!.length} tools, each with an input schema and a price`]);

    begin('ask');
    const wallet = newAgent(sdk);
    payer = wallet.address;
    update({ payer });
    const input = inputFor(endpoint, sdk.bytesToBase64(wallet.agent.publicKey));
    const asked = await rpc(send, step, 'tools/call', 'tools/call, unpaid', { name, arguments: input });
    const { isError, structuredContent } = resultOf(asked), required = structuredContent as unknown as PaymentRequired | undefined;
    const offer = sdk.usableOffers(required?.accepts ?? []).find((item) => item.network === sdk.NETWORK_EDGENET_PQ), extra = offer?.extra as { feePayer?: string; mcp?: { price?: string } } | undefined;
    must(isError && offer, 'The server didn’t answer with payment terms.');
    must(extra?.mcp?.price === price.lamports, 'The price in the terms isn’t the listed one.');
    must(offer.payTo === extra.feePayer && Number(offer.amount) === SANDBOX_CAP, 'The terms ask for another deposit.');
    update({ seller: offer.payTo });
    pass(asked.time, [`Same price as listed: ${testSol(price.lamports)}`, `Deposit of ${testSol(offer.amount)}, to the address that signs refunds`]);

    begin('fund');
    const from = performance.now();
    await funded(send, wallet.address);
    const fundMs = performance.now() - from;
    const rpcServer = new sdk.EdgenetRpc();
    let balance: bigint | null = null;
    for (let i = 0; i < 8 && (balance === null || balance < BigInt(offer.amount)); i += 1) {
      if (i) await new Promise((resolve) => setTimeout(resolve, 400));
      balance = await rpcServer.getBalance(wallet.address).catch(() => null);
    }
    must(balance === null || balance >= BigInt(offer.amount), 'The test SOL hasn’t arrived yet. Run it again in a moment.');
    pass({ ms: fundMs, serverMs: null }, [balance === null ? 'Test SOL sent. The balance couldn’t be read' : `Balance read from the test network: ${testSol(balance.toString())}`]);

    begin('open');
    const seed = crypto.getRandomValues(new Uint8Array(32));
    const beforeDeposit = async (body: Saved['body']) => {
      if (held.open) return;
      const run: Saved = { v: 1, id: sdk.sessionIdOf(body.open.fields), at: Date.now(), body, seed: sdk.bytesToBase64(seed), price: price.lamports };
      held.open = { run, release: await hold(run.id), close: JSON.stringify(await closeMessage(run)) };
      save(run);
      keep(held.open);
      addEventListener('pagehide', closeOnLeave);
    };
    const client: SessionClient = sdk.createSessionClient({ wallet: wallet.agent, sessionKey: sdk.deriveMlDsa65Keypair(seed), api: location.origin + API, fetch: overMcp(send, beforeDeposit), ...(guarded && { beforeEdgenetSign: guarded }) });
    const opened = await client.open({ cap: guard ? GUARD_DEPOSITS[guard] : SANDBOX_CAP }).catch((error: unknown) => {
      // A clear refusal means that nothing was paid, so there is nothing to claim back. One that was "already used" was paid.
      const code = (error as { code?: string }).code;
      if (code && code !== 'outcome_unknown' && code !== 'deposit_already_used' && !client.state) settled();
      throw error;
    });
    update({ deposit: { transaction: opened.depositTransaction, bytes: opened.depositBytes, sessionId: opened.session.id } });
    must(opened.session.facilitator === offer.payTo, 'The session is with another facilitator.');
    must(!guard || reviewed === opened.depositTransaction, 'The deposit isn’t the transaction that was reviewed.');
    pass({ ms: opened.roundTripMs, serverMs: lastServerMs() }, [...(guard ? ['The optional Qavvi review passed before the wallet signed, for this transaction ID'] : []), 'ML-DSA-65 receipt valid, for this deposit and wallet', 'Transaction ID is the BLAKE3 hash of the message signed here']);

    begin('call');
    const paid: SessionCallResult = await client.call(endpoint, input, { encrypt: true });
    must(paid.lamports === price.lamports, 'The call cost more than the listed price.');
    pass({ ms: paid.roundTripMs, serverMs: paid.serverMs }, ['Voucher signed for this tool, input and ML-KEM-768 key', `Charged ${testSol(paid.lamports)}, off-chain`, 'Result arrived encrypted, with nothing readable next to it']);

    step = 'decrypt';
    update({ step, answer: paid.result });
    must(endpoint !== 'mldsa44/address' || paid.result.address === wallet.address, 'The seller’s answer differs from the address this tab computed.');
    const own = endpoint === 'mldsa44/address' ? ['The address is the one this tab computed'] : [];
    pass({ ms: paid.decryptMs!, serverMs: null }, ['Opened with the key made in this tab, authenticated by AES-256-GCM', 'Bound to the hash of this call’s voucher', ...own]);

    begin('close');
    update({ refund: 'working' });
    const closed = await client.close();
    settled();
    update({ refunded: closed, refund: 'done' });
    pass({ ms: closed.roundTripMs, serverMs: lastServerMs() }, ['ML-DSA-65 statement valid', `${testSol(closed.statement.fields.spent)} spent and ${testSol(closed.refunded)} refunded: together, the deposit`]);
    update({ step: 'done' });
    if (closed.refundTransaction) update({ back: await readBack(wallet.address, closed.refundTransaction) });
  } catch (error) {
    if ((error as { code?: string } | null)?.code === 'qavvi_policy_refused' && !held.open) {
      // What the guard is for, so it isn't shown as an error. The wallet's balance shows that nothing left it.
      update({ failedAt: step, step: 'blocked' });
      const balance = await loadSdk().then((sdk) => new sdk.EdgenetRpc().getBalance(payer)).then(String, () => null);
      update((now) => ({ guard: now.guard?.refused ? { ...now.guard, refused: { ...now.guard.refused, balance } } : now.guard }));
      return;
    }
    update({ failedAt: step, error: explain(error, step) });
    if (held.open) await claimBack(held.open, { update, keep, send });
  } finally {
    removeEventListener('pagehide', closeOnLeave);
  }
}

/** Asks for the deposit back. Safe to repeat: the server refunds a session once. */
export async function claimBack(open: Open, { update, keep, send = recorder(update).send }: Pick<Controls, 'update' | 'keep'> & { send?: Recorder }): Promise<void> {
  update({ refund: 'working' });
  const through: Send = (path, body) => send('close', API + path, path === '/sessions/close' ? 'Close the session' : 'Finish the deposit', body);
  const result: Recovery = await recover(open.run, through).catch(() => ({ outcome: 'later', message: 'PQ402 did not answer.' }));
  if (result.outcome === 'later') { update({ refund: 'later' }); return; }
  open.release();
  keep(null);
  update(result.outcome === 'nothing' ? { refund: 'none' } : { refund: 'done', refunded: result });
}

async function funded(send: Recorder, address: string): Promise<void> {
  const { status, body } = await send('fund', `${API}/demo/faucet`, 'Test SOL from the faucet', { address, lamports: 1_000_000_000 });
  if (status === 429) throw new Failed('Too many requests for test SOL. Try again in a minute.');
  if (status !== 200 || typeof body.signature !== 'string') throw new Failed('The test network’s faucet didn’t send test SOL. Try again in a few minutes.');
}

function inputFor(endpoint: SessionEndpoint, publicKey: string): object {
  return { 'edgenet/slot': {}, 'txv2/size': { signers: 2, otherAccounts: 1, instructions: 1, accountRefs: 2, dataBytes: 12 }, 'mldsa44/address': { publicKey } }[endpoint];
}

function explain(error: unknown, step: SandboxStep): string {
  if (error instanceof Stopped) return 'You stopped the run.';
  if ((error as { code?: string } | null)?.code === 'outcome_unknown') return step === 'open' ? 'The test network didn’t confirm the deposit in time.' : 'PQ402 didn’t confirm the last request. It can’t be charged twice.';
  if ((error as { code?: string } | null)?.code === 'deposit_already_used') return 'PQ402 can’t tell what the deposit was used for.';
  if (error instanceof TypeError) return 'PQ402 couldn’t be reached. Check your connection.';
  return error instanceof Error ? error.message : 'The run stopped. Try again.';
}
