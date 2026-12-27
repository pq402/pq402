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

/** Reads base64 or base64url, with or without padding. Throws if it is not valid base64 and UTF-8. */
function decodeBase64Text(text: string): string {
  const binary = atob(text.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, ''));
  return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
}
export const decodeBase64Json = (text: string): unknown => JSON.parse(decodeBase64Text(text));
/** The JSON that pasted text holds: the text itself, or what its base64 stands for. */
export function jsonOf(input: string): string {
  try { JSON.parse(input); return input; } catch { return decodeBase64Text(input); }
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
  try { value = JSON.parse(jsonOf(input)); } catch { throw new Error('That is not a receipt. Use its JSON, its header value, its pq402.com link or a 64-character ID.'); }
  const order = isObject(value) && isObject(value.receipt) && isObject(value.order) ? value.order : undefined;
  return { receipt: toReceipt(value), ...(order && { order: order as unknown as CheckoutOrder }) };
}

/** What someone typed or pasted. An `id` can be a receipt's or a transaction's: both are 64 hex characters. */
export type VerifyRequest = { kind: 'id' | 'receipt-id' | 'transaction' | 'link' | 'text'; value: string };

/** Never makes a request to the address it reads: only the ID or the receipt in it is used. `host` is this site's own. */
export function readVerifyRequest(input: string, host: string): VerifyRequest {
  const value = input.trim();
  if (isTransactionId(value)) return { kind: 'id', value: value.toLowerCase() };
  if (value.length > MAX_LINK_CHARS + 200 || !/^https?:\/\/\S+$/i.test(value)) return { kind: 'text', value: input };
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('That is not a web address.'); }
  if (![host, 'pq402.com', 'www.pq402.com'].includes(url.host)) throw new Error('Only links from pq402.com can be opened here. Paste the receipt itself instead.');
  const id = /^(?:\/receipt|\/api\/v1\/pay\/receipts)\/([0-9a-f]{64})\/?$/.exec(url.pathname)?.[1];
  if (id) return { kind: 'receipt-id', value: id };
  const link = url.pathname === VERIFY_PATH ? readVerifyLink(url.search, url.hash) : null;
  if (!link) throw new Error('That pq402.com link has no receipt in it. It should look like https://pq402.com/receipt/ and 64 characters.');
  return { kind: link.kind === 'receipt' ? 'link' : 'transaction', value: link.value };
}

export const receiptApiPath = (id: string): string => `/api/v1/pay/receipts/${id}`;

/** The one request that a receipt's ID needs, to this site's own API. What comes back is not trusted: it is checked like a pasted receipt. */
export async function fetchReceipt(id: string): Promise<string> {
  let response: Response;
  try { response = await fetch(receiptApiPath(id), { cache: 'no-store', credentials: 'omit', redirect: 'error' }); } catch { throw new Error('The receipt couldn’t be fetched. Check your connection, or paste the receipt itself.'); }
  if (response.status === 404) throw new Error('PQ402 Pay has no receipt with this ID. A receipt from another endpoint isn’t stored here, so paste its JSON.');
  if (response.status === 429) throw new Error('Too many requests. Wait a minute, then try again.');
  if (!response.ok) throw new Error('The receipt couldn’t be fetched now. Try again later, or paste the receipt itself.');
  const text = await response.text();
  if (parseReceipt(text).hash !== id) throw new Error('The server sent another receipt than the one with this ID, so it wasn’t used.');
  return text;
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
