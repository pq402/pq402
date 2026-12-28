import { randomUUID } from 'node:crypto';
import { base58Encode, base64ToBytes, computeTransactionId, NETWORK_EDGENET_PQ, NETWORK_MAINNET_BRIDGE, type CheckoutNetwork } from '@pq402xyz/sdk';
import { currentSlot, isMainnet, isSignature, MAX_WIRE_BASE64, rpcFor, statusOf } from './pay-chain';
import { isObject } from './pay-input';
import { parse, type AttemptRecord } from './pay-records';
import { outcomeUnknown, PayRefusal } from './pay-refusal';
import { ANY, commit, payKeys, read } from './pay-store';

/** Stands for a body or header that couldn't be read, so nobody knows whether a payment was in it. */
export const UNREADABLE = Symbol('unreadable');

/** Once PQ402's store is down, `payRoute` answers `unknown` already. */
const DECIDED_LATER = 'pay_store_unavailable';
const WARNING = 'If you already sent a transfer, don’t pay again: look it up on Mainnet, then correct this request or ask the seller.';

/**
 * The one place that decides whether a refused payment may be called free. A buyer can send a Mainnet transfer without PQ402, before
 * or after asking here, so what is wrong with the request says nothing about the money. Only the chain does. `network` is null when
 * the checkout isn't known, and `offered` is undefined when the request had no payment.
 */
export async function withTrueCharge(error: unknown, network: CheckoutNetwork | null, offered: unknown): Promise<unknown> {
  if (!(error instanceof PayRefusal) || error.charged !== false || error.code === DECIDED_LATER || offered === undefined) return error;
  if (await costNothing(network, offered)) return error;
  return new PayRefusal(error.status, error.code, `${error.message} ${WARNING}`, 'unknown', error.more);
}

/** Much longer than a blockhash lives. Afterwards nobody can send the payment anyway. */
const KEEP_REFUSED = 3_600;
/** What may pass by itself, so the same signed payment may be sent again later. */
const PASSING = ['payment_processing', 'link_paused', 'fulfillment_unavailable'];
/** Whether a request that finds this refusal when it starts may still pay. One that was under way already may not. */
export const mayPass = (refused: string | null) => refused !== null && PASSING.includes(refused.split(' ')[0]!);
const OUTAGES = ['mainnet_unavailable', 'edgenet_unavailable'];

/**
 * The same for a checkout, where another request may have sent this payment, or be about to. `sendable` is its transaction once all
 * signatures were right, so that PQ402 could have sent it. Then the refusal is written down first, in a step that counts only while
 * the payment isn't being sent, and `begin` counts only without a refusal. Whichever is first wins, and the other one knows. A
 * request that isn't right leaves no mark, or whoever sees a payment could stop it. A transfer that lands all the same still counts.
 */
export async function finalRefusal(error: unknown, network: CheckoutNetwork | null, offered: unknown, sendable: string | null): Promise<unknown> {
  const told = await withTrueCharge(error, network, offered);
  if (offered === undefined || !(told instanceof PayRefusal) || told.charged !== false || told.code === DECIDED_LATER) return told;
  const { status, code, message, more } = told;
  // It says nothing about the payment, and the identical request can still pay. So it isn't final.
  if (OUTAGES.includes(code)) return outcomeUnknown(code, 'The network isn’t answering. Send the identical request again. It can’t be paid twice.', more);
  try {
    if (sendable !== null && (await commit([{ key: payKeys.attempt(sendable), from: null, to: null }, { key: payKeys.refused(sendable), from: ANY, to: `${code} ${randomUUID()}`, ttl: KEEP_REFUSED }]))) return told;
    const attempts = await read(transactionsIn(offered).map(payKeys.attempt));
    // Only a payment that was given up can't land any more.
    if (attempts.every((text) => (text === null ? sendable === null : parse<AttemptRecord>(text)!.value.state === 'dead'))) return told;
  } catch { return outcomeUnknown(); }
  return new PayRefusal(status, code, `${message} PQ402 may have sent this payment already, so don’t pay again.`, 'unknown', more);
}
/** What the payment calls its transaction, and what the signed bytes say. */
function transactionsIn(offered: unknown): string[] {
  const { mode, transaction, signedTransaction } = isObject(offered) && isObject(offered.payload) ? offered.payload : {};
  if (mode !== NETWORK_EDGENET_PQ) return [...new Set([transaction, signedId(signedTransaction)])].filter((id): id is string => typeof id === 'string' && isSignature(id));
  try { return typeof transaction === 'string' && transaction.length <= 12_000 ? [computeTransactionId(base64ToBytes(transaction))] : []; } catch { return []; }
}

async function costNothing(network: CheckoutNetwork | null, offered: unknown): Promise<boolean> {
  const payload = isObject(offered) && isObject(offered.payload) ? offered.payload : {};
  const { mode, transaction, signedTransaction } = payload;
  const ids = new Set([transaction, signedId(signedTransaction)].filter((id): id is string => typeof id === 'string' && isSignature(id)));
  // Edgenet payments need PQ402's own signature, so one that was refused can't have landed. They aren't named by a Mainnet signature.
  if (ids.size === 0) return mode === NETWORK_EDGENET_PQ || (network === NETWORK_EDGENET_PQ && mode !== NETWORK_MAINNET_BRIDGE);
  // Mainnet is asked only for checkouts that take it. Those requests count towards its shared allowance.
  if (network === null || !isMainnet(network)) return false;
  try {
    const rpc = await rpcFor(network, 'unknown');
    // Without the signed bytes the buyer has sent it already, and this server may just not see it yet.
    // With them, a server that lags may still not know a transfer that landed. Asked first, so that the server that answers next is no older.
    const current = typeof signedTransaction === 'string' ? await currentSlot(rpc) : null;
    const found = await Promise.all([...ids].map((id) => statusOf(rpc, network, id)));
    return found.every(({ status, slot }) => (status ? status.confirmationStatus === 'finalized' && Boolean(status.err) : current !== null && slot >= current));
  } catch { return false; }
}

/** The ID of the transaction that was really signed, whatever the payment calls it: its first signature. */
export function signedId(wire: unknown): string | null {
  if (typeof wire !== 'string' || wire.length > MAX_WIRE_BASE64) return null;
  try { const bytes = base64ToBytes(wire); return bytes.length > 65 ? base58Encode(bytes.subarray(1, 65)) : null; } catch { return null; }
}
