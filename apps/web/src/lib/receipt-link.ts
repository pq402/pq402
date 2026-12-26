import type { CheckoutOrder, SignedDeliveryReceipt } from '@pq402xyz/sdk';

/**
 * Links that open /verify. No SDK code is imported, so a page can build a link without loading the cryptography.
 *
 *   /verify?receipt=<base64url>   the receipt's JSON as UTF-8, without padding. Our host sees it, as part of the address.
 *   /verify#receipt=<base64url>   the same, but browsers never send this part to a server.
 *   /verify?tx=<64 hex>           a transaction ID, looked up on Edgenet.
 */
export const VERIFY_PATH = '/verify';
/** Hosts refuse very long addresses. A receipt from PQ402 encodes to about 10,000 characters. */
export const MAX_LINK_CHARS = 13_900;
/** For pasted text and files, which may be a whole API response with a receipt inside. */
export const MAX_INPUT_CHARS = 100_000;

const TOO_LARGE = 'That is too large to be a PQ402 receipt.';
const FIELDS = ['mode', 'network', 'transaction', 'payer', 'payTo', 'amount', 'asset', 'resource', 'settledAt'] as const;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
export const isTransactionId = (value: string) => /^[0-9a-f]{64}$/i.test(value.trim());

/** Checks the shape only, so nothing later has to guess at types. The signature is checked elsewhere. */
export function toReceipt(value: unknown): SignedDeliveryReceipt {
  const receipt = isObject(value) && value.receipt ? value.receipt : value;
  if (!isObject(receipt) || !isObject(receipt.fields) || ['signature', 'publicKey', 'hash'].some((key) => typeof receipt[key] !== 'string')) {
    throw new Error('That JSON is not a PQ402 receipt. It needs fields, signature, publicKey and hash.');
  }
  const { fields } = receipt;
  const missing = FIELDS.filter((key) => typeof fields[key] !== 'string');
  if (missing.length) throw new Error(`That is not a complete PQ402 receipt. Missing or not text: ${missing.join(', ')}.`);
  return { fields, signature: receipt.signature, publicKey: receipt.publicKey, hash: receipt.hash } as unknown as SignedDeliveryReceipt;
}

/** Reads base64 or base64url, with or without padding. Throws if it is not valid base64, UTF-8 and JSON. */
export function decodeBase64Json(text: string): unknown {
  const binary = atob(text.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, ''));
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, (c) => c.charCodeAt(0))));
}

/** Base64url of the receipt's JSON. Throws if the result is too long for a link. */
export function encodeReceipt(receipt: SignedDeliveryReceipt): string {
  let binary = '';
  for (const byte of new TextEncoder().encode(JSON.stringify(toReceipt(receipt)))) binary += String.fromCharCode(byte);
  const text = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  if (text.length > MAX_LINK_CHARS) throw new Error('This receipt is too long for a link. Share it as a file instead.');
  return text;
}

export function decodeReceipt(text: string): SignedDeliveryReceipt {
  if (text.length > MAX_LINK_CHARS) throw new Error(TOO_LARGE);
  let value: unknown;
  try { value = decodeBase64Json(text); } catch { throw new Error('The receipt in this link can’t be read. The link may have been cut short.'); }
  return toReceipt(value);
}

/** A receipt, and the order it was given with if it is from a PQ402 Pay checkout. The order still has to be compared with it. */
export type ReceiptInput = { receipt: SignedDeliveryReceipt; order?: CheckoutOrder };

/** Pasted text or a file: a receipt, an API response that contains one, or the X-PQ402-RECEIPT header value. */
export const parseReceipt = (input: string): SignedDeliveryReceipt => parseReceiptInput(input).receipt;
export function parseReceiptInput(input: string): ReceiptInput {
  if (input.length > MAX_INPUT_CHARS) throw new Error(TOO_LARGE);
  let value: unknown;
  try { value = JSON.parse(input); } catch {
    try { value = decodeBase64Json(input); } catch { throw new Error('That is not a receipt. Use its JSON, its header value or a 64-character transaction ID.'); }
  }
  const order = isObject(value) && isObject(value.receipt) && isObject(value.order) ? value.order : undefined;
  return { receipt: toReceipt(value), ...(order && { order: order as unknown as CheckoutOrder }) };
}

/** Throws if the receipt is too long for a link. */
export const receiptPath = (receipt: SignedDeliveryReceipt): string => `${VERIFY_PATH}?receipt=${encodeReceipt(receipt)}`;

/** Opens the online check of an Edgenet transaction. */
export function transactionPath(id: string): string {
  if (!isTransactionId(id)) throw new Error('A transaction ID is 64 hex characters.');
  return `${VERIFY_PATH}?tx=${id.trim().toLowerCase()}`;
}

export type VerifyLink = { kind: 'receipt' | 'transaction'; value: string };

/** What the address asks for. The query comes before the hash, and a receipt before a transaction. */
export function readVerifyLink(search: string, hash: string): VerifyLink | null {
  for (const part of [search, hash.replace(/^#/, '')]) {
    const params = new URLSearchParams(part);
    const receipt = params.get('receipt'), tx = params.get('tx');
    // Plain base64 has "+", which a query turns into a space.
    if (receipt !== null) return { kind: 'receipt', value: receipt.replace(/ /g, '+') };
    if (tx !== null) return { kind: 'transaction', value: tx };
  }
  return null;
}
