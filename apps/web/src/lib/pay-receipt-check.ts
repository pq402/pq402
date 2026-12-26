import { base64ToBytes, canonicalJson, orderDigest, receiptKeyFingerprint, verifyDeliveryReceipt, type CheckoutOrder, type CheckoutReceipt, type SignedDeliveryReceipt } from '@pq402xyz/sdk';
import { isAmount } from './pay-money';
import { PQ402_RECEIPT_KEY } from './receipt-key';

/** `note` is neither: the signature is by a local server's own key, which says nothing about PQ402. */
export type ReceiptCheck = { id: 'signature' | 'hash' | 'signer' | 'order' | 'amounts'; label: string; state: 'pass' | 'fail' | 'note'; detail: string };
export type CheckoutProof = {
  /** `genuine` only if every check passed. `local` if only the signer is another one, and it is this local server. */
  status: 'genuine' | 'local' | 'foreign' | 'invalid';
  checks: ReceiptCheck[];
  /** BLAKE3 of the signing key, or null if the key can't be read. */
  fingerprint: string | null;
};
export type CheckOptions = {
  /** The ID that was asked for, if there is one. */
  id?: string;
  issuerKey?: string;
  /** The key of the server that sent the page. Pass it only when that server runs on the visitor's own computer. */
  localKey?: string | null;
};

const attempt = <T>(work: () => T): T | null => { try { return work(); } catch { return null; } };

/** Computes everything from what it is given. No request, and no result that wasn't computed. */
export function checkCheckoutReceipt({ id, order, receipt }: CheckoutReceipt, options: CheckOptions = {}): CheckoutProof {
  const { issuerKey = PQ402_RECEIPT_KEY, localKey } = options;
  const { valid, reason } = verifyDeliveryReceipt(receipt);
  // The SDK compares the hash only after the signature has passed.
  const signed = valid || reason === 'receipt_hash_mismatch';
  const hashed = valid && id === receipt.hash && (options.id === undefined || options.id === id);
  const signedWith = (key: string) => valid && attempt(() => verifyDeliveryReceipt(receipt, base64ToBytes(key)).valid) === true;
  const ours = signedWith(issuerKey);
  const local = !ours && Boolean(localKey) && signedWith(localKey!);
  const bound = orderCheck(order, receipt);
  const adds = amountsCheck(order, receipt);

  const checks: ReceiptCheck[] = [
    { id: 'signature', label: 'ML-DSA-65 signature', state: signed ? 'pass' : 'fail', detail: signed ? 'Valid for these exact contents.' : 'Not valid. The receipt was changed or damaged.' },
    { id: 'hash', label: 'Receipt ID', state: hashed ? 'pass' : 'fail', detail: hashed ? 'It is the BLAKE3 hash of the signed contents, computed again here.' : signed ? 'It isn’t the hash of the signed contents.' : 'Not trusted, because the signature failed.' },
    ours ? { id: 'signer', label: 'Signer', state: 'pass', detail: 'PQ402’s published receipt key, which is built into this page.' }
      : local ? { id: 'signer', label: 'Signer', state: 'note', detail: 'This local server’s own key, not the one PQ402 publishes. It proves nothing outside this computer.' }
        : { id: 'signer', label: 'Signer', state: 'fail', detail: signed ? 'Not the key PQ402 publishes. Anyone can sign a receipt with a key of their own.' : 'Unknown, because the signature failed.' },
    bound, adds,
  ];
  const failed = checks.filter((check) => check.state === 'fail');
  return {
    checks,
    status: !failed.length ? (ours ? 'genuine' : 'local') : failed.length === 1 && failed[0]!.id === 'signer' ? 'foreign' : 'invalid',
    fingerprint: attempt(() => receiptKeyFingerprint(receipt.publicKey)),
  };
}

/** The receipt signs only the digest of the order, so this is what protects every line of it. */
export function orderCheck(order: CheckoutOrder, receipt: SignedDeliveryReceipt): ReceiptCheck {
  const named: unknown = receipt.fields?.order;
  const matches = typeof named === 'string' && /^[0-9a-f]{64}$/.test(named) && attempt(() => orderDigest(order)) === named;
  return {
    id: 'order', label: 'Order', state: matches ? 'pass' : 'fail',
    detail: matches ? 'The seller, every line, the discount and the total match the signed SHA-256 digest.' : 'The order shown isn’t the one that was signed for. Don’t rely on its lines.',
  };
}

function amountsCheck(order: CheckoutOrder, { fields }: SignedDeliveryReceipt): ReceiptCheck {
  const ok = attempt(() => {
    const { lineItems, subtotal, discount, total, splits } = order;
    if (![subtotal, discount, total, ...lineItems.map((line) => line.unitAmount), ...(splits ?? []).map((split) => split.amount)].every(isAmount)) return false;
    const sum = lineItems.reduce((all, line) => all + BigInt(line.quantity) * BigInt(line.unitAmount), 0n);
    return sum === BigInt(subtotal) && BigInt(subtotal) - BigInt(discount) === BigInt(total)
      && (!splits || (splits[0]?.payTo === order.payTo && splits.reduce((all, split) => all + BigInt(split.amount), 0n) === BigInt(total)))
      && fields.amount === total && fields.asset === order.asset && fields.network === order.network && fields.payTo === order.payTo
      && canonicalJson(fields.splits ?? null) === canonicalJson(splits ?? null);
  }) === true;
  return {
    id: 'amounts', label: 'Amounts', state: ok ? 'pass' : 'fail',
    detail: ok ? 'The lines add up to the total, and the signed payment has the same amount, asset, network and recipients.' : 'The order and the signed payment don’t agree.',
  };
}
