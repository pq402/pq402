import {
  ASSET_SOL, base58Encode, base64ToBytes, computeTransactionId, createFacilitator, findSystemTransfer, parseTransactionV2, SCHEME_EXACT, transactionIndexKey, X402_VERSION,
  type EdgenetRpc, type Facilitator, type PaymentPayload, type PaymentStore, type SettleResult, type SignatureStatus,
} from '@pq402xyz/sdk';
import { getFacilitator } from './facilitator';
import { recordSettlement } from './feed';
import { claimDeposit, releaseDeposit } from './session-store';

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

export type Settlement = { result: SettleResult; /** True when this attempt sent nothing, and neither did an earlier one. */ nothingSent: boolean };

/** Settles through the same facilitator code as every payment. The deposit is reserved under the session's ID before it is sent. */
export async function settleDeposit(paymentPayload: PaymentPayload, cap: string, sessionId: string): Promise<Settlement> {
  let first = false, released = false, taken = false;
  const facilitator = depositFacilitator({
    // An earlier attempt of this same session may have claimed it. Sending the identical transaction again is safe.
    claim: async (transaction) => {
      const claim = await claimDeposit(transaction, sessionId);
      first = claim === 'claimed';
      taken = claim === 'other';
      return !taken;
    },
    release: async (transaction) => {
      if (!first) return;
      released = true;
      await releaseDeposit(transaction);
    },
  });
  const request = envelope(facilitator, paymentPayload, cap);
  const result = await facilitator.settle(request);
  await recordSettlement(request, result);
  return { result, nothingSent: released || taken || result.transaction === '' || result.errorReason === 'payment_store_unavailable' };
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
