import type { PaymentRequired, SignedDeliveryReceipt, TxV2Signer } from '@pq402xyz/sdk';
import { AGENT_POLICY_PATH, formatSol, LAMPORTS, type Certificate, type Endpoint, type PolicyCheck, type Session } from './agent-policy-rules';
import { loadSdk, requestFaucet } from './live-payment';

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
    const time = Date.parse((await fetch('/api/v1/supported', { cache: 'no-store' })).headers.get('date') ?? '');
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

type Order = { endpoint: Endpoint; amount: number };

/** The first request carries no payment, so the server answers 402 with its terms. */
export async function askPrice({ endpoint, amount }: Order): Promise<PaymentRequired> {
  const response = await send({ endpoint, amount: String(amount) });
  if (response.status !== 402) throw await problem(response);
  return (await response.json()) as PaymentRequired;
}

/** Signs the payment the terms ask for and sends it with the certificate. The server decides what happens. */
export async function payWithCertificate({ endpoint, amount }: Order, required: PaymentRequired, agent: TxV2Signer, certificate: Certificate): Promise<Reply> {
  const sdk = await loadSdk();
  const requirements = required.accepts?.find((item) => item.network === sdk.NETWORK_EDGENET_PQ);
  if (!requirements || requirements.amount !== String(amount)) throw new Error('The terms don’t match the request.');
  const paymentPayload = await sdk.createPaymentPayload({ required, requirements, keys: { agent } });
  const wire = sdk.base64ToBytes((paymentPayload.payload as { transaction: string }).transaction);
  const transaction = sdk.computeTransactionId(wire);

  const started = performance.now();
  const response = await send({ endpoint, amount: String(amount), certificate, paymentPayload });
  const totalMs = performance.now() - started;
  if (response.status === 403) {
    const body = (await response.json()) as { error: string; message: string; checks: PolicyCheck[]; policyMs: number; session?: Session };
    const feePayerSigned = sdk.parseTransactionV2(wire).signatures[0]!.signature.some((byte) => byte !== 0);
    return { outcome: { kind: 'blocked', transaction, code: body.error, message: body.message, feePayerSigned }, checks: body.checks, policyMs: body.policyMs, settleMs: 0, session: body.session };
  }
  if (!response.ok) throw await problem(response);
  const body = (await response.json()) as Omit<Bought, 'receiptValid'> & { checks: PolicyCheck[]; policyMs: number; session: Session };
  const { fields } = body.receipt;
  const receiptKey = sdk.decodeReceiptKey(requirements.extra?.receiptPublicKey);
  const receiptValid = receiptKey !== null && sdk.verifyDeliveryReceipt(body.receipt, receiptKey).valid && fields.transaction === transaction && fields.amount === String(amount);
  if (body.transaction !== transaction) throw new Error('The answer names a different transaction.');
  return {
    outcome: { kind: 'settled', transaction, data: body.data, receipt: body.receipt, receiptValid },
    checks: body.checks, policyMs: body.policyMs, settleMs: Math.max(0, totalMs - body.policyMs), session: body.session,
  };
}

const send = (body: unknown) => fetch(AGENT_POLICY_PATH, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

/** Carries the budget when the server reported one, because a payment with an unknown outcome still uses it. */
export class RunError extends Error {
  constructor(message: string, readonly checks?: PolicyCheck[], readonly session?: Session) { super(message); }
}
async function problem(response: Response): Promise<RunError> {
  const body = (await response.json().catch(() => ({}))) as { error?: string; retryAfterSeconds?: number; reservationHeld?: boolean; checks?: PolicyCheck[]; session?: Session };
  const text = {
    rate_limited: `Too many requests. Try again in ${body.retryAfterSeconds ?? 60} seconds.`,
    resource_unavailable: 'Edgenet did not answer the lookup, so no payment was taken. Try again.',
    policy_store_unavailable: 'The session budget could not be read, so nothing was co-signed. Try again.',
  }[body.error ?? ''];
  if (text) return new RunError(text, body.checks, body.session);
  if (response.status === 402 && body.reservationHeld) return new RunError('Edgenet did not confirm the payment. It may still land, so its amount stays reserved.', body.checks, body.session);
  if (response.status === 402) return new RunError('The payment was not sent to Edgenet. Its amount is back in the budget. Try again.', body.checks, body.session);
  return new RunError(`PQ402 could not handle the request (HTTP ${response.status}). Try again.`);
}

/** One line about what the agent bought. */
export function summarize(data: Record<string, unknown>): string {
  const n = (value: unknown) => Number(value).toLocaleString('en-US');
  if ('epoch' in data) return `Slot ${n(data.slot)}, epoch ${n(data.epoch)}`;
  if ('blockhash' in data) return `Blockhash ${String(data.blockhash).slice(0, 12)}…, valid to block ${n(data.lastValidBlockHeight)}`;
  const [latest] = (data.samples ?? []) as { transactions: number; seconds: number; averageSlotMs: number | null }[];
  return latest ? `${n(latest.transactions)} transactions in ${latest.seconds} s, ${n(latest.averageSlotMs)} ms a slot` : 'No samples yet';
}
export const testSol = (lamports: number | string) => `${formatSol(lamports)} test SOL`;
