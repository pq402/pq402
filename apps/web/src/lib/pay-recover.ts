import { bytesToBase64, canonicalJson, NETWORK_MAINNET_BRIDGE, verifyCheckoutReceipt, type CheckoutOrder, type CheckoutReceipt, type FacilitatorRequest, type RecoverResult } from '@pq402xyz/sdk';
import { getFacilitator } from './facilitator';
import { requirementsFor } from './pay-chain';
import { parse, type AttemptRecord } from './pay-records';
import { payKeys, read } from './pay-store';

/**
 * The receipt of a payment that a checkout took. Checkouts keep whole receipts in records of their own, where the facilitator's
 * `recoverReceipt` can't find them. Only for a request that it has checked and answered with `receipt_not_found`: `missing` is that
 * answer, and names the transaction that was really signed. It is also the answer to every request with another term.
 *
 * Reads only. It settles, sends and claims nothing, and hands out the receipt alone: no order, content or details of the buyer.
 */
export async function recoverCheckoutReceipt(request: FacilitatorRequest, missing: RecoverResult & { recovered: false }): Promise<RecoverResult> {
  const { transaction, network } = missing;
  const failed = (errorReason: string, errorMessage?: string): RecoverResult => ({ recovered: false, errorReason, ...(errorMessage && { errorMessage }), transaction, network });
  try {
    const attempt = parse<AttemptRecord>((await read([payKeys.attempt(transaction)]))[0])?.value;
    // The authorization is what only a Mainnet payer has. Without it, the public transaction would be enough.
    if (!attempt || attempt.state === 'dead' || attempt.authorizationHash !== authorizationOf(request)) return missing;
    // Compared before anything else is read, so that trouble with the receipt says nothing to someone who doesn't know the order.
    if (attempt.digest !== request.paymentRequirements.extra?.orderDigest) return missing;
    if (attempt.state === 'sent') {
      return sameTerms(request, attempt.order, attempt.digest, attempt.resource)
        ? failed('settlement_unknown', 'The payment is sent, but not final yet. Ask again later, or send the identical request to the checkout again. Don\'t pay again')
        : missing;
    }
    const kept = parse<CheckoutReceipt>((await read([payKeys.receipt(attempt.receiptId!)]))[0])?.value;
    if (!kept) return failed('payment_store_unavailable');
    if (!sameTerms(request, kept.order, attempt.digest, kept.receipt.fields.resource)) return missing;
    const { fields } = kept.receipt;
    const genuine = verifyCheckoutReceipt(kept, bytesToBase64(getFacilitator().keys.mldsa65.publicKey)).valid
      && fields.transaction === transaction && fields.order === attempt.digest && (fields.authorizationHash ?? null) === attempt.authorizationHash;
    if (!genuine) return failed('receipt_unreadable', 'The payment was settled here, but its saved receipt isn\'t signed with this facilitator\'s receipt key, perhaps because the key has changed. Don\'t pay again');
    return { recovered: true, reissued: false, receipt: kept.receipt, transaction, network };
  } catch {
    return failed('payment_store_unavailable');
  }
}

const authorizationOf = ({ paymentPayload, paymentRequirements }: FacilitatorRequest): string | null =>
  paymentRequirements.network === NETWORK_MAINNET_BRIDGE ? (paymentPayload.payload as { authorization: { hash: string } }).authorization.hash : null;

/** Every term, as the facilitator compares them for other payments. The order's digest is one of them. */
function sameTerms({ paymentPayload, paymentRequirements: asked }: FacilitatorRequest, order: CheckoutOrder, digest: string, resource: string): boolean {
  const { splits, orderDigest } = asked.extra ?? {};
  const pick = ({ scheme, network, amount, asset, payTo }: typeof asked, extra: object) => canonicalJson({ scheme, network, amount, asset, payTo, extra });
  const own = requirementsFor(order, digest);
  return paymentPayload.resource?.url === resource && pick(asked, { splits, orderDigest }) === pick(own, own.extra!);
}
