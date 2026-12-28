import { base58Encode, base64ToBytes, NETWORK_EDGENET_PQ, NETWORK_MAINNET_BRIDGE, type CheckoutNetwork } from '@pq402xyz/sdk';
import { isMainnet, isSignature, look, MAX_WIRE_BASE64, rpcFor } from './pay-chain';
import { isObject } from './pay-input';
import { PayRefusal } from './pay-refusal';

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
    const states = await Promise.all([...ids].map((id) => look(rpc, network, id, Infinity)));
    // Without the signed bytes the buyer has sent it already, and this server may just not see it yet.
    return states.every((state) => state === 'failed' || (state === 'absent' && typeof signedTransaction === 'string'));
  } catch { return false; }
}

/** The ID of the transaction that was really signed, whatever the payment calls it: its first signature. */
function signedId(wire: unknown): string | null {
  if (typeof wire !== 'string' || wire.length > MAX_WIRE_BASE64) return null;
  try { const bytes = base64ToBytes(wire); return bytes.length > 65 ? base58Encode(bytes.subarray(1, 65)) : null; } catch { return null; }
}
