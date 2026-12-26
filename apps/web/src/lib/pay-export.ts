import { canonicalJson, receiptKeyFingerprint, type CheckoutReceipt, type MerchantPayment } from '@pq402xyz/sdk';
import { csvCell } from './check-export';
import { plainAmount } from './pay-money';
import type { CheckoutProof } from './pay-receipt-check';

/** The accounting files that the dashboard makes in the browser. They never hold the merchant token. */

/** A payment and its receipt. `proof` is null if the receipt couldn't be loaded, and the files say so. */
export type ExportRow = { payment: MerchantPayment; proof: { receipt: CheckoutReceipt; status: CheckoutProof['status'] } | null };
export type ExportInfo = { exportedAt: string; origin: string };

const HEAD = [
  'settled_at', 'receipt_id', 'checkout_id', 'order_id', 'invoice_number', 'title', 'amount', 'asset', 'amount_smallest_unit', 'subtotal', 'discount',
  'network', 'payer', 'paid_to', 'splits', 'transaction', 'duplicate', 'customer_email', 'customer_reference', 'webhook_status', 'webhook_http_status',
  'receipt_url', 'proof_check', 'proof_algorithm', 'proof_order_digest', 'proof_key_fingerprint', 'proof_signed_fields', 'proof_signature', 'proof_public_key',
];
const CHECKED: Record<CheckoutProof['status'], string> = {
  genuine: 'valid, signed by PQ402', local: 'valid, signed by a local server', foreign: 'signed with another key', invalid: 'not valid',
};
const url = (origin: string, id: string) => `${origin}/receipt/${id}`;
const fingerprint = (key: string) => { try { return receiptKeyFingerprint(key); } catch { return null; } };

function row({ payment, proof }: ExportRow, origin: string): (string | null)[] {
  const { customer, webhook, asset } = payment;
  const order = proof?.receipt.order, signed = proof?.receipt.receipt;
  return [
    payment.settledAt, payment.id, payment.checkoutId, payment.orderId, order?.invoiceNumber ?? null, order?.title ?? null,
    plainAmount(payment.amount, asset), asset, payment.amount, order ? plainAmount(order.subtotal, asset) : null, order ? plainAmount(order.discount, asset) : null,
    payment.network, payment.payer, order?.payTo ?? null, order?.splits?.map((s) => `${s.payTo} ${plainAmount(s.amount, asset)}`).join('; ') ?? null,
    payment.transaction, payment.duplicate ? 'yes' : 'no', customer?.email ?? null, customer?.reference ?? null,
    webhook?.status ?? null, webhook?.httpStatus?.toString() ?? null, url(origin, payment.id),
    proof ? CHECKED[proof.status] : 'receipt not loaded', signed ? 'ML-DSA-65' : null, signed?.fields.order ?? null, signed ? fingerprint(signed.publicKey) : null,
    signed ? canonicalJson(signed.fields) : null,
    // Base64 can start with "+", which a cell can't. The prefix keeps the value exact, with no apostrophe in it.
    signed ? `base64:${signed.signature}` : null, signed ? `base64:${signed.publicKey}` : null,
  ];
}

/** With a byte order mark, so spreadsheets read names in every script. */
export const paymentsCsv = (rows: ExportRow[], { origin }: ExportInfo): string =>
  `\uFEFF${[HEAD, ...rows.map((entry) => row(entry, origin))].map((cells) => cells.map(csvCell).join(',')).join('\r\n')}\r\n`;

/** Each `proof` is what "Download JSON receipt" gives, so /verify and the SDK can check it on its own. */
export const paymentsJson = (rows: ExportRow[], { exportedAt, origin }: ExportInfo): string => `${JSON.stringify({
  exportedAt, source: origin, proofAlgorithm: 'ML-DSA-65',
  payments: rows.map(({ payment, proof }) => ({
    ...payment, amountDecimal: plainAmount(payment.amount, payment.asset), receiptUrl: url(origin, payment.id),
    proofCheck: proof ? CHECKED[proof.status] : 'receipt not loaded', proof: proof?.receipt ?? null,
  })),
}, null, 2)}\n`;

export const exportFileName = (exportedAt: string, type: 'csv' | 'json') => `pq402-payments-${exportedAt.slice(0, 16).replaceAll(':', '')}Z.${type}`;

/** Offers a file that was made here. */
export function saveFile(name: string, text: string): void {
  const address = URL.createObjectURL(new Blob([text], { type: name.endsWith('.csv') ? 'text/csv;charset=utf-8' : 'application/json' }));
  const link = document.createElement('a');
  link.href = address;
  link.download = name;
  link.click();
  // Safari starts the download a moment after the click.
  setTimeout(() => URL.revokeObjectURL(address), 10_000);
}
