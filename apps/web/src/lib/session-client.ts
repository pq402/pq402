import type { SessionCallResult, SessionClient, SessionOpenResult, SignedSessionOpen, SignedSessionStatement } from '@pq402xyz/sdk';
import { readBack, type Readback } from './agent-policy-client';
import { fetchInTime } from './in-time';
import { loadSdk, newAgent, requestFaucet } from './live-payment';
import { SESSION_ENDPOINTS, SESSION_LIMITS, type SessionEndpoint } from './session-rules';

/** Browser side of the session tab. The wallet and the session key are made in the tab and stay there. */
export type CallRow = { n: number; endpoint: SessionEndpoint; lamports: string; spent: string; roundTripMs: number; serverMs: number; bytes: number; answer: string };
export type Refused = { status: number; code: string; message: string; ms: number };
export type Closed = { statement: SignedSessionStatement; refunded: string; refundTransaction: string | null; roundTripMs: number };
export type SessionStep = 'fund' | 'open' | 'calls' | 'refusals' | 'close';
/** Everything here is what this run measured or received. */
export type SessionRun = {
  step: SessionStep | 'idle' | 'done'; error: string; failedAt: SessionStep | null; planned: number;
  fundMs: number | null; payer: string | null; /** The deposit's transaction, from before it is sent. */ deposit: string | null; opened: SessionOpenResult | null; calls: CallRow[]; overCap: Refused | null; replay: Refused | null; closed: Closed | null; back: Readback | null;
};
export const IDLE_SESSION: SessionRun = { step: 'idle', error: '', failedAt: null, planned: 0, fundMs: null, payer: null, deposit: null, opened: null, calls: [], overCap: null, replay: null, closed: null, back: null };
export const SESSION_CAP = SESSION_LIMITS.minCap;
const API = '/api/v1';

export type Update = (change: Partial<SessionRun>) => void;
export type OpenSession = { client: SessionClient; payer: string };

/** A new wallet with test SOL, and one real deposit. `keep` gets the client before the deposit is sent, so that it can be finished or refunded. */
export async function startSession(update: Update, keep: (session: OpenSession) => void): Promise<OpenSession> {
  update({ step: 'fund' });
  const sdk = await loadSdk();
  const { agent, address } = newAgent(sdk);
  update({ payer: address });
  const from = performance.now();
  await requestFaucet(address);
  update({ fundMs: performance.now() - from, step: 'open' });
  const session = { client: sdk.createSessionClient({
    wallet: agent, api: location.origin + API,
    fetch: (input, init) => {
      const { open } = JSON.parse(String(init?.body)) as { open?: SignedSessionOpen };
      if (open) update({ deposit: open.fields.depositTransaction });
      return fetch(input, init);
    },
  }), payer: address };
  keep(session);
  update({ opened: await session.client.open({ cap: SESSION_CAP }) });
  return session;
}

/** One call after another. Then two vouchers that must be refused: one above the cap, and one that was already used. */
export async function spendSession({ client }: OpenSession, count: number, update: Update): Promise<void> {
  const sdk = await loadSdk();
  update({ step: 'calls' });
  const publicKey = sdk.bytesToBase64(newAgent(sdk).agent.publicKey);
  const orders: [SessionEndpoint, object][] = [
    ['edgenet/slot', {}],
    ['txv2/size', { signers: 2, otherAccounts: 1, instructions: 1, accountRefs: 2, dataBytes: 12 }],
    ['mldsa44/address', { publicKey }],
  ];
  const results: SessionCallResult[] = [];
  const rows: CallRow[] = [];
  for (let i = 0; i < count; i += 1) {
    const [endpoint, input] = orders[i % orders.length]!;
    const result = await client.call(endpoint, input);
    results.push(result);
    rows.push({
      n: i + 1, endpoint, lamports: result.lamports, spent: result.voucher.fields.amount, roundTripMs: result.roundTripMs, serverMs: result.serverMs,
      bytes: new TextEncoder().encode(JSON.stringify(result.voucher)).length, answer: describe(result.result),
    });
    update({ calls: [...rows] });
  }

  update({ step: 'refusals' });
  const state = client.state!;
  const slot = { endpoint: 'edgenet/slot', input: {} };
  // The SDK's client refuses to sign this, so it is signed here by hand.
  const greedy = sdk.signSessionVoucher({
    network: sdk.NETWORK_EDGENET_PQ, sessionId: state.sessionId, facilitator: state.facilitator, nonce: state.nonce + 1,
    amount: String(state.cap + BigInt(SESSION_ENDPOINTS['edgenet/slot'].lamports)), endpoint: slot.endpoint, requestHash: sdk.sessionRequestHash(slot.endpoint),
  }, client.sessionKey);
  update({ overCap: await expectRefusal({ ...slot, voucher: greedy }) });
  const at = results.length - 2;
  update({ replay: await expectRefusal({ endpoint: orders[at % orders.length]![0], input: orders[at % orders.length]![1], voucher: results[at]!.voucher }) });
}

export async function finishSession({ client, payer }: OpenSession, update: Update): Promise<void> {
  update({ step: 'close' });
  const closed = await client.close();
  update({ closed, step: 'done' });
  if (closed.refundTransaction) update({ back: await readBack(payer, closed.refundTransaction) });
}

async function expectRefusal(body: unknown): Promise<Refused> {
  const from = performance.now();
  const response = await fetchInTime(`${API}/sessions/call`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const answer = (await response.json()) as { error?: string; message?: string };
  if (response.ok) throw new Error('PQ402 accepted an invalid voucher, so the run stopped. Close the session to refund the rest.');
  return { status: response.status, code: answer.error ?? '', message: answer.message ?? '', ms: performance.now() - from };
}

const n = (value: unknown) => Number(value).toLocaleString('en-US');
function describe(result: Record<string, unknown>): string {
  if ('slot' in result) return `Slot ${n(result.slot)}, read ${n(result.ageMs)} ms before`;
  if ('bytes' in result) return `${n(result.bytes)} of ${n(result.maxBytes)} bytes`;
  return `${String(result.address).slice(0, 8)}…${String(result.address).slice(-8)}, bump ${String(result.bump)}`;
}

/** The middle value, so one slow request doesn't decide it. */
export function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b), half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half]! : (sorted[half - 1]! + sorted[half]!) / 2;
}
