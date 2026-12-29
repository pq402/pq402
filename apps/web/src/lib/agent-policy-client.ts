import type { PaymentRequired, SignedDeliveryReceipt, TxV2Signer } from '@pq402xyz/sdk';
import { AGENT_POLICY_PATH, formatSol, LAMPORTS, type Certificate, type Endpoint, type EndpointInput, type PolicyCheck, type Session } from './agent-policy-rules';
import type { Signed } from './agent-chat-rules';
import { fetchInTime } from './in-time';
import { loadSdk, requestFaucet } from './live-payment';
import { paymentSigned } from './quantum-proof';

/** Browser side of /agent. The agent's key is made in the tab and stays there. */
const FUNDING = LAMPORTS;
/** Above every amount this page can ask for, so a refusal is never about the balance. */
const LOW_BALANCE = 0.3 * LAMPORTS;

export type Bought = { transaction: string; data: Record<string, unknown>; receipt: SignedDeliveryReceipt; receiptValid: boolean };
export type Outcome =
  | ({ kind: 'settled' } & Bought)
  | { kind: 'blocked'; transaction: string; code: string; message: string; feePayerSigned: boolean };
export type Reply = { outcome: Outcome; checks: PolicyCheck[]; policyMs: number; settleMs: number; session?: Session };
/** What Edgenet says afterwards. Null means the read failed, so nothing is claimed. */
export type Readback = { after: string | null; found: boolean | null };

/** Tells the server's clock from an answer's Date header, so a wrong clock on this computer doesn't spoil a certificate. */
export async function serverNow(): Promise<number> {
  try {
    const time = Date.parse((await fetchInTime('/api/v1/supported', { cache: 'no-store' }, 10_000)).headers.get('date') ?? '');
    return Number.isFinite(time) ? time : Date.now();
  } catch { return Date.now(); }
}

/** Reads the agent's balance and tops it up only when it is low. */
export async function ensureFunds(address: string): Promise<string | null> {
  const balance = await readBalance(address);
  if (balance !== null && Number(balance) >= LOW_BALANCE) return balance;
  await requestFaucet(address, FUNDING);
  return readBalance(address);
}
async function readBalance(address: string): Promise<string | null> {
  const { EdgenetRpc } = await loadSdk();
  return new EdgenetRpc().getBalance(address).then(String, () => null);
}
export async function readBack(address: string, transaction: string): Promise<Readback> {
  const { EdgenetRpc, transactionIndexKey } = await loadSdk();
  const rpc = new EdgenetRpc();
  const [after, found] = await Promise.all([
    readBalance(address),
    Promise.all([transaction, transactionIndexKey(transaction)].map((id) => rpc.getSignatureStatus(id))).then((statuses) => statuses.some(Boolean), () => null),
  ]);
  return { after, found };
}

type Order = { endpoint: Endpoint; amount: number; input?: EndpointInput };

/** The first request carries no payment, so the server answers 402 with its terms. Offers that the SDK can't pay are left out. */
export async function askPrice({ endpoint, amount, input }: Order): Promise<PaymentRequired> {
  const response = await send({ endpoint, amount: String(amount), input });
  if (response.status !== 402) throw await problem(response);
  const [required, sdk] = await Promise.all([response.json() as Promise<PaymentRequired>, loadSdk()]);
  return { ...required, accepts: sdk.usableOffers(required.accepts ?? []) };
}

/**
 * Signs the payment the terms ask for and sends it with the certificate. The server decides what happens. `signal` stops it only until it is sent.
 * `onSigned` gets the agent's signature and the transaction's ID just before that.
 */
export async function payWithCertificate({ endpoint, amount, input }: Order, required: PaymentRequired, agent: TxV2Signer, certificate: Certificate, signal?: AbortSignal, onSigned?: (signed: Signed, transaction: string) => void): Promise<Reply> {
  const sdk = await loadSdk();
  const requirements = required.accepts?.find((item) => item.network === sdk.NETWORK_EDGENET_PQ);
  if (!requirements || requirements.amount !== String(amount)) throw new RunError('The terms don’t match the request, so nothing was paid.', 'not_paid');
  // The SDK calls the hook right before it signs, and only encodes the result after that.
  let signing = 0;
  const paymentPayload = await sdk.createPaymentPayload({ required, requirements, keys: { agent }, beforeEdgenetSign: () => { signing = performance.now(); } });
  const signMs = performance.now() - signing;
  const wire = sdk.base64ToBytes((paymentPayload.payload as { transaction: string }).transaction);
  const transaction = sdk.computeTransactionId(wire);

  signal?.throwIfAborted();
  // Showing the signature must never decide whether the payment goes out. Only a reset does, and the page can do that from here.
  try { onSigned?.(paymentSigned(sdk, wire, agent.publicKey, signMs), transaction); } catch { /* It isn't shown. */ }
  signal?.throwIfAborted();
  // From here the payment has left the page, so an error is `unknown` unless the server's own answer proves that nothing moved.
  const started = performance.now();
  const response = await send({ endpoint, amount: String(amount), input, certificate, paymentPayload }).catch(() => { throw unknown(); });
  const totalMs = performance.now() - started;
  if (response.status === 403) {
    const body = (await response.json().catch(() => null)) as { error: string; message: string; checks: PolicyCheck[]; policyMs: number; session?: Session } | null;
    // A proxy can answer 403 too. Only the policy lists its checks.
    if (typeof body?.error !== 'string' || !Array.isArray(body.checks)) throw unknown();
    const feePayerSigned = sdk.parseTransactionV2(wire).signatures[0]!.signature.some((byte) => byte !== 0);
    return { outcome: { kind: 'blocked', transaction, code: body.error, message: body.message, feePayerSigned }, checks: body.checks, policyMs: body.policyMs, settleMs: 0, session: body.session };
  }
  if (!response.ok) throw await problem(response, true);
  try {
    const body = (await response.json()) as Omit<Bought, 'receiptValid'> & { checks: PolicyCheck[]; policyMs: number; session: Session };
    if (body.transaction !== transaction) throw unknown();
    const { fields } = body.receipt;
    const receiptKey = sdk.decodeReceiptKey(requirements.extra?.receiptPublicKey);
    const receiptValid = receiptKey !== null && sdk.verifyDeliveryReceipt(body.receipt, receiptKey).valid && fields.transaction === transaction && fields.amount === String(amount)
      && fields.resource === required.resource?.url;
    return {
      outcome: { kind: 'settled', transaction, data: body.data, receipt: body.receipt, receiptValid },
      checks: body.checks, policyMs: body.policyMs, settleMs: Math.max(0, totalMs - body.policyMs), session: body.session,
    };
  } catch { throw unknown(); }
}

const send = (body: unknown) => fetchInTime(AGENT_POLICY_PATH, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

/**
 * `outcome` says whether money may have moved. `unknown` means that a signed payment was sent and nothing proves it stopped,
 * so it must not be sent again. It carries the budget when the server reported one, because such a payment still uses it.
 */
export class RunError extends Error {
  constructor(message: string, readonly outcome: 'not_paid' | 'unknown', readonly checks?: PolicyCheck[], readonly session?: Session) { super(message); }
}
const unknown = (checks?: PolicyCheck[], session?: Session) =>
  new RunError('The payment was sent, but its result isn’t known. It may still settle, so don’t send it again.', 'unknown', checks, session);
/** The route's refusals from before it co-signs. A 402 says for itself, in `reservationHeld`. */
const BEFORE_PAYMENT = new Set([
  'rate_limited', 'body_too_large', 'invalid_json', 'invalid_request', 'unknown_endpoint', 'invalid_amount', 'address_required', 'invalid_address', 'invalid_payment',
  'resource_mismatch', 'resource_unavailable', 'policy_store_unavailable',
]);
/** `sent` is true once a signed payment was in the request. */
async function problem(response: Response, sent = false): Promise<RunError> {
  const body = (await response.json().catch(() => null) ?? {}) as { error?: string; retryAfterSeconds?: number; reservationHeld?: boolean; checks?: PolicyCheck[]; session?: Session };
  const text = {
    rate_limited: `Too many requests. Try again in ${body.retryAfterSeconds ?? 60} seconds.`,
    resource_unavailable: 'The lookup didn’t answer, so nothing was paid. Try again.',
    address_required: 'Enter a Solana address. Nothing was paid.',
    invalid_address: 'That isn’t a Solana address, so nothing was paid.',
    policy_store_unavailable: 'The budget couldn’t be read, so nothing was paid. Try again.',
  }[body.error ?? ''];
  const released = response.status === 402 && body.reservationHeld === false;
  if (sent && !released && !BEFORE_PAYMENT.has(body.error ?? '')) {
    if (response.status === 402 && body.reservationHeld) return new RunError('The test network hasn’t confirmed the payment. It may still settle, so its amount stays reserved in the budget.', 'unknown', body.checks, body.session);
    return unknown(body.checks, body.session);
  }
  if (text) return new RunError(text, 'not_paid', body.checks, body.session);
  if (released) return new RunError('The payment wasn’t sent, and its amount is back in the budget. Try again.', 'not_paid', body.checks, body.session);
  return new RunError(`PQ402 couldn’t complete the request (HTTP ${response.status}), so nothing was paid. Try again.`, 'not_paid');
}

const KEY = { exposed: 'public key on Mainnet', unused: 'public key not on Mainnet yet', no_key: 'no Ed25519 key', not_wallet: 'not an ordinary wallet', unconfirmed: 'exposure not confirmed' };
/** One line about what the agent bought. */
export function summarize(data: Record<string, unknown>): string {
  const n = (value: unknown) => Number(value).toLocaleString('en-US');
  if ('exposure' in data) {
    const { address, exposure: { status }, account: { sol } } = data as { address: string; exposure: { status: keyof typeof KEY }; account: { sol: string } };
    return `${address.slice(0, 4)}…${address.slice(-4)}: ${KEY[status]}, ${sol} SOL`;
  }
  if ('mainnet' in data) {
    const { slot, epoch } = data.mainnet as { slot: number; epoch: { number: number; percentComplete: number } };
    return `Mainnet slot ${n(slot)}, epoch ${n(epoch.number)}, ${epoch.percentComplete}% complete`;
  }
  if ('epoch' in data) return `Slot ${n(data.slot)}, epoch ${n(data.epoch)}`;
  if ('blockhash' in data) return `Blockhash ${String(data.blockhash).slice(0, 12)}…, valid to block ${n(data.lastValidBlockHeight)}`;
  const [latest] = (data.samples ?? []) as { transactions: number; seconds: number; averageSlotMs: number | null }[];
  return latest ? `${n(latest.transactions)} transactions in ${latest.seconds} s, ${n(latest.averageSlotMs)} ms a slot` : 'No samples yet';
}
export const testSol = (lamports: number | string) => `${formatSol(lamports)} test SOL`;
