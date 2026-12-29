import {
  ASSET_SOL, base58Encode, base64ToBytes, computeTransactionId, createFacilitator, findSystemTransfer, parseTransactionV2, RpcError, SCHEME_EXACT, transactionIndexKey, X402_VERSION,
  type EdgenetRpc, type Facilitator, type PaymentPayload, type PaymentStore, type SettleResult, type SignatureStatus,
} from '@pq402xyz/sdk';
import { getFacilitator } from './facilitator';
import { recordSettlement } from './feed';
import { claimDeposit, type DepositHolder } from './session-store';

/** The address that receives deposits is the one whose key signs refunds, whatever `payTo` the other routes use. */
export const holderAddress = (facilitator: Facilitator) => base58Encode(facilitator.keys.mldsa44.address);

/** The hosted facilitator's keys and RPC, paid at its own address. `store` decides who has reserved a payment. */
export function depositFacilitator(store?: PaymentStore): Facilitator {
  const { keys, rpc, autoAirdrop, network } = getFacilitator();
  return createFacilitator({ keys, rpc, autoAirdrop, network, payTo: base58Encode(keys.mldsa44.address), store });
}

export type CheckedDeposit = { transaction: string; payer: string; lamports: bigint; blockhash: string };

/** Everything that the signed transaction itself says. It signs and stores nothing. */
export async function checkDeposit(paymentPayload: PaymentPayload, cap: string): Promise<CheckedDeposit | { problem: string }> {
  const facilitator = depositFacilitator();
  const verified = await facilitator.verify(envelope(facilitator, paymentPayload, cap));
  if (!verified.isValid) return { problem: verified.invalidReason ?? 'invalid_payload' };
  const wire = base64ToBytes((paymentPayload.payload as { transaction: string }).transaction);
  const parsed = parseTransactionV2(wire);
  const transfer = findSystemTransfer(parsed)!;
  return {
    transaction: computeTransactionId(wire), payer: base58Encode(parsed.addresses[transfer.fromIndex]!), lamports: transfer.lamports,
    blockhash: base58Encode(parsed.lifetimeSpecifier),
  };
}

const envelope = (facilitator: Facilitator, paymentPayload: PaymentPayload, amount: string) => ({
  x402Version: X402_VERSION, paymentPayload,
  paymentRequirements: { scheme: SCHEME_EXACT, network: facilitator.network, amount, asset: ASSET_SOL, payTo: facilitator.payTo, maxTimeoutSeconds: 60 },
});

/** `claim` is null when the deposit wasn't reserved, or when the store didn't say. */
export type Settlement = { result: SettleResult; claim: Awaited<ReturnType<typeof claimDeposit>> | null };

/** Settles through the same facilitator code as every payment. The deposit is reserved under the session's ID before it is sent. */
export async function settleDeposit(paymentPayload: PaymentPayload, cap: string, sessionId: string, seen: DepositHolder): Promise<Settlement> {
  let claim: Settlement['claim'] = null;
  const facilitator = depositFacilitator({
    // An earlier attempt of this same session may have claimed it. Sending the identical transaction again is safe.
    claim: async (transaction) => {
      claim = await claimDeposit(transaction, sessionId, seen);
      return claim === 'claimed' || claim === 'ours';
    },
    // The claim stays, even if this attempt sent nothing: another attempt of this session may have. See `claimDeposit`.
    release: async () => {},
  });
  const request = envelope(facilitator, paymentPayload, cap);
  const result = await facilitator.settle(request);
  await recordSettlement(request, result);
  return { result, claim };
}

/** Looks under both forms of the ID. Throws when Edgenet can't be asked, so "not found" always means that it answered. */
export async function findTransaction(rpc: EdgenetRpc, transaction: string): Promise<SignatureStatus | null> {
  const [byId, byIndex] = await Promise.all([rpc.getSignatureStatus(transaction), rpc.getSignatureStatus(transactionIndexKey(transaction))]);
  return byId ?? byIndex;
}
/** Confirmed, so it won't be undone. */
export const isConfirmed = (status: SignatureStatus | null) => status?.confirmationStatus === 'confirmed' || status?.confirmationStatus === 'finalized';

/** A transaction whose blockhash is still valid is at most a couple of minutes old. */
export async function isRecent(rpc: EdgenetRpc, blockhash: string): Promise<boolean> {
  const { value } = await rpc.call<{ value: unknown }>('isBlockhashValid', [blockhash, { commitment: 'confirmed' }]);
  if (typeof value !== 'boolean') throw new Error('Unexpected answer');
  return value;
}

/** How far the clocks of this server and the network may differ. */
const CLOCK_MARGIN_MS = 60_000;
/**
 * True only if a deposit that was reserved at `claimedAt` never landed and never will, whoever sent it.
 *
 * A server that lags doesn't know a new blockhash or a new transaction, so "invalid" and "not found" alone prove nothing. Here
 * the finalized block that no longer accepts the blockhash has to be later than the reservation, when the blockhash was valid.
 * And the server that doesn't find the transaction has to have got at least as far as that block.
 */
export async function isLost(rpc: EdgenetRpc, { transaction, blockhash }: CheckedDeposit, claimedAt: number | null): Promise<boolean> {
  if (claimedAt === null) return false;
  let method = '';
  const ask = <T>(name: string, params: unknown[]) => { method = name; return rpc.call<T>(name, params); };
  const slotOf = (answer: { context: { slot: number } }) => { if (!Number.isSafeInteger(answer.context.slot)) throw new Error('Unexpected answer'); return answer.context.slot; };
  try {
    const validity = await ask<{ context: { slot: number }; value: unknown }>('isBlockhashValid', [blockhash, { commitment: 'finalized' }]);
    if (typeof validity.value !== 'boolean') throw new Error('Unexpected answer');
    if (validity.value) return false;
    const slot = slotOf(validity), seconds = await ask<unknown>('getBlockTime', [slot]);
    if (typeof seconds !== 'number') throw new Error('Unexpected answer');
    if (seconds * 1000 < claimedAt + CLOCK_MARGIN_MS) return false;
    const found = await ask<{ context: { slot: number }; value: unknown[] }>('getSignatureStatuses', [[transaction, transactionIndexKey(transaction)], { searchTransactionHistory: true }]);
    if (found.value.length !== 2) throw new Error('Unexpected answer');
    return slotOf(found) >= slot && found.value.every((status) => status === null);
  } catch (error) {
    // The message of an error can have the address of the RPC server, with its key.
    const code = error instanceof RpcError && Number.isSafeInteger(error.code) ? ` (${error.code})` : '';
    console.warn(`[pq402] A session's deposit stays unconfirmed, because ${method} failed${code}.`);
    return false;
  }
}

/** Whether the payer's account can pay the deposit. Solana lets it keep nothing, or at least the minimum balance. */
export async function canPay(rpc: EdgenetRpc, { payer, lamports }: CheckedDeposit): Promise<boolean> {
  const left = (await rpc.getBalance(payer)) - lamports;
  if (left <= 0n) return left === 0n;
  return left >= BigInt(await rpc.call<number>('getMinimumBalanceForRentExemption', [0]));
}
