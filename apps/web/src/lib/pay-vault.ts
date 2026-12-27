import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import {
  base64ToBytes, bytesToBase64, canonicalJson, decodeKemPublicKey, encryptPaidResponse, fulfillmentCommitment, fulfillmentKeyHash,
  type CheckoutOrder, type EncryptedResponse, type FulfillmentDocument, type FulfillmentInput, type PublicFulfillment,
} from '@pq402xyz/sdk';
import { PayRefusal } from './pay-refusal';
import { redisConfig } from './redis';

/**
 * What a purchase unlocks, on its way from the seller to the buyer. It is stored under AES-256-GCM with a key that is only in
 * this server's environment, and leaves the server only encrypted to the ML-KEM-768 key that the paid order names.
 */
export interface SealedFulfillment extends PublicFulfillment {
  /** `fulfillmentCommitment` of every order for it. */
  commitment: string;
  keyId: string;
  /** Base64, both. The ciphertext ends with its 16-byte tag. */
  iv: string;
  ciphertext: string;
}
/** What one order buys: the value as it was when the order was priced, and the only key that it may be released to. */
export interface OrderedFulfillment { sealed: SealedFulfillment; kemPublicKey: string }
/** What a settled payment keeps. `held` waits until this server can open it. */
export type Delivery = { v: 1; envelope: EncryptedResponse } | { v: 1; held: OrderedFulfillment };

export const vaultDown = (charged: false | 'unknown' = false) => new PayRefusal(503, 'fulfillment_unavailable', 'What this checkout unlocks can’t be opened by this server now. Try again later.', charged);

type VaultKey = { id: string; key: Buffer };
const shared = globalThis as typeof globalThis & { __pq402Vault?: Buffer };
const named = (key: Buffer): VaultKey => ({ key, id: createHash('sha256').update('pq402-vault-key-id-v1\0').update(key).digest('hex').slice(0, 16) });
/** Undefined unless it is exactly 32 bytes in standard base64. */
function readKey(text: string | undefined): VaultKey | undefined {
  const key = Buffer.from(text?.trim() ?? '', 'base64');
  return key.length === 32 && key.toString('base64') === text!.trim() ? named(key) : undefined;
}
/** The key for new values first. Without any, a local server that also keeps its records in memory makes one that ends with it. */
function vaultKeys(): VaultKey[] {
  const { PQ402_VAULT_KEY: current, PQ402_VAULT_KEY_PREVIOUS: previous } = process.env;
  if (!current && !process.env.VERCEL && !redisConfig()) return [named((shared.__pq402Vault ??= randomBytes(32)))];
  const key = readKey(current);
  // A malformed key is a mistake. Nothing is sealed with another one in its place.
  return key ? [key, readKey(previous)].filter((one) => one !== undefined) : [];
}

/** Ties a ciphertext to its checkout, so that a copy in another record can't be opened. */
const boundTo = (checkoutId: string, kind: string) => Buffer.from(`pq402-vault-v1\0${checkoutId}\0${kind}`);

export function assertVault(): void { if (vaultKeys().length === 0) throw new PayRefusal(503, 'fulfillment_unavailable', 'This server has no key to store instant access with. Create the checkout without fulfillment.'); }

export function seal(checkoutId: string, { kind, label, value }: FulfillmentInput): SealedFulfillment {
  assertVault();
  const [{ id: keyId, key }] = vaultKeys() as [VaultKey];
  const document: FulfillmentDocument = { v: 1, kind, label: label ?? null, value, salt: randomBytes(32).toString('hex') };
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(boundTo(checkoutId, kind));
  const ciphertext = Buffer.concat([cipher.update(canonicalJson(document), 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return { kind, label: document.label, commitment: fulfillmentCommitment(document), keyId, iv: bytesToBase64(iv), ciphertext: bytesToBase64(ciphertext) };
}

/** The document's canonical JSON. Throws if any part of the record was changed, or its key isn't here. The cause says nothing about the value. */
function open(checkoutId: string, { kind, label, commitment, keyId, iv, ciphertext }: SealedFulfillment): string {
  const key = vaultKeys().find(({ id }) => id === keyId)?.key;
  if (!key) throw new Error('No such vault key');
  const bytes = base64ToBytes(ciphertext);
  const decipher = createDecipheriv('aes-256-gcm', key, base64ToBytes(iv), { authTagLength: 16 }).setAAD(boundTo(checkoutId, kind)).setAuthTag(bytes.subarray(-16));
  const text = Buffer.concat([decipher.update(bytes.subarray(0, -16)), decipher.final()]).toString('utf8');
  const document = JSON.parse(text) as FulfillmentDocument;
  if (document.kind !== kind || document.label !== label || fulfillmentCommitment(document) !== commitment) throw new Error('The record was changed');
  return text;
}

/** Before any money moves: what is sold here can be delivered. */
export function assertOpens(checkoutId: string, sealed: SealedFulfillment): void { try { open(checkoutId, sealed); } catch { throw vaultDown(); } }

/** With the current key, for a record that was sealed with the previous one. Null if there is nothing to do. */
export function reseal(checkoutId: string, sealed: SealedFulfillment): SealedFulfillment | null {
  const [current] = vaultKeys();
  if (!current || current.id === sealed.keyId) return null;
  const { kind } = sealed;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', current.key, iv).setAAD(boundTo(checkoutId, kind));
  return { ...sealed, keyId: current.id, iv: bytesToBase64(iv), ciphertext: bytesToBase64(Buffer.concat([cipher.update(open(checkoutId, sealed), 'utf8'), cipher.final(), cipher.getAuthTag()])) };
}

/** Spaces after the JSON, up to a multiple of 1,024 bytes, because anyone with the receipt ID can see how long the ciphertext is. */
const PAD = 1_024;
const padded = (text: string) => text + ' '.repeat((PAD - (Buffer.byteLength(text) % PAD)) % PAD);

/**
 * Only for a payment that has settled. The value goes to the key whose hash is in the paid order, or nowhere. It never throws,
 * because the money has moved: what can't be opened now is kept as it is, for the next time someone asks.
 */
export async function deliver(ordered: OrderedFulfillment, order: CheckoutOrder, receiptId: string): Promise<Delivery> {
  try {
    const publicKey = decodeKemPublicKey(ordered.kemPublicKey);
    if (fulfillmentKeyHash(publicKey) !== order.fulfillmentKey || ordered.sealed.commitment !== order.fulfillmentCommitment) throw new Error('This isn’t what the order names');
    return { v: 1, envelope: await encryptPaidResponse({ publicKey, receiptId, body: padded(open(order.checkoutId, ordered.sealed)) }) };
  } catch {
    console.warn('[pq402] A purchase could not be opened for its buyer. It is kept, and tried again when the buyer asks.');
    return { v: 1, held: ordered };
  }
}
