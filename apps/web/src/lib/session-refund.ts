import {
  base58Decode, base64ToBytes, bytesToBase64, computeTransactionId, concatBytes, serializeMessageV2, signTransactionV2Message, utf8ToBytes,
  type EdgenetRpc, type Facilitator,
} from '@pq402xyz/sdk';
import { findTransaction, isConfirmed } from './session-deposit';
import type { Refund } from './session-store';

const SYSTEM_PROGRAM = new Uint8Array(32);
const MEMO_PROGRAM = base58Decode('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
/** Blocks past the last one that could include a refund before it counts as lost. Leaves room for RPC servers that lag. */
const EXPIRY_MARGIN_BLOCKS = 150;

export const refundMemo = (sessionId: string) => `pq402-session-refund:${sessionId}`;

/** The payer's account would be left with less than Solana lets an account hold, so the refund can't land. */
export class RefundBlocked extends Error {
  constructor(readonly missingLamports: bigint) { super('refund_blocked'); }
}

/**
 * Signs, but doesn't send, the refund. It has one signer, the facilitator, while every PQ402 payment needs two, so no
 * facilitator accepts it as a payment. The memo names the session, so two refunds of the same amount to the same payer are
 * still two transactions.
 */
export async function buildRefund(facilitator: Facilitator, sessionId: string, payer: string, lamports: bigint): Promise<Refund> {
  const { rpc, keys } = facilitator;
  const [{ blockhash, lastValidBlockHeight }, balance, rentMinimum] = await Promise.all([
    rpc.getLatestBlockhash(), rpc.getBalance(payer), rpc.call<number>('getMinimumBalanceForRentExemption', [0]).then(BigInt),
  ]);
  if (balance + lamports < rentMinimum) throw new RefundBlocked(rentMinimum - balance - lamports);
  const amount = new DataView(new ArrayBuffer(12));
  amount.setUint32(0, 2, true);
  amount.setBigUint64(4, lamports, true);
  const message = serializeMessageV2({
    numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 2, lifetimeSpecifier: base58Decode(blockhash),
    addresses: [keys.mldsa44.address, base58Decode(payer), SYSTEM_PROGRAM, MEMO_PROGRAM],
    instructions: [
      { programIndex: 2, accountIndexes: [0, 1], data: concatBytes(new Uint8Array(amount.buffer)) },
      { programIndex: 3, accountIndexes: [], data: utf8ToBytes(refundMemo(sessionId)) },
    ],
  });
  const wire = signTransactionV2Message(message, [keys.mldsa44]);
  return { transaction: computeTransactionId(wire), wire: bytesToBase64(wire), lamports: lamports.toString(), lastValidBlockHeight };
}

/**
 * Sends a stored refund and waits for it. Sending it again is safe, because the chain accepts one transaction once.
 * `lost` means that this transaction certainly never paid and never will, which is the one case where a new one may be signed.
 */
export async function deliverRefund(rpc: EdgenetRpc, { transaction, wire, lastValidBlockHeight }: Refund): Promise<'landed' | 'lost' | 'unknown'> {
  try {
    const before = await findTransaction(rpc, transaction);
    // One that failed on-chain is recorded there, so it can't be processed again.
    if (isConfirmed(before)) return before!.err ? 'lost' : 'landed';
    let sent = true;
    if (!before) await rpc.sendTransaction(base64ToBytes(wire)).catch(() => { sent = false; });
    // A refused send may still follow an earlier one that worked, so look either way, only not as long.
    for (let i = 0; i < (sent ? 40 : 4); i += 1) {
      const status = await findTransaction(rpc, transaction);
      if (isConfirmed(status)) return status!.err ? 'lost' : 'landed';
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    // The height comes first: once it is past the limit, nothing can change what the lookup after it finds.
    const height = await rpc.call<number>('getBlockHeight', [{ commitment: 'finalized' }]);
    if (!Number.isSafeInteger(height) || height <= lastValidBlockHeight + EXPIRY_MARGIN_BLOCKS) return 'unknown';
    return (await findTransaction(rpc, transaction)) === null ? 'lost' : 'unknown';
  } catch {
    return 'unknown';
  }
}

