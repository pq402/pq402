import { blake3 } from "@noble/hashes/blake3.js";
import { canonicalBytes, canonicalHashHex } from "../bridge/canonical.js";
import { verifyDeliveryReceipt, type DeliveryReceiptFields, type SignedDeliveryReceipt } from "../bridge/receipt.js";
import { base64ToBytes, bytesToBase64 } from "../bytes.js";
import { BRIDGE_RECEIPT_DOMAIN } from "../constants.js";
import type { SettlementStore } from "./store.js";

const TERMS_DOMAIN = "pq402-settlement-terms-v1";
const MASK_DOMAIN = "pq402-settlement-mask-v1";
/** The money has moved by the time a receipt is saved, so a store that hangs must not hold up the answer. */
const STORE_TIMEOUT_MS = 3_000;

/** What of a receipt the request itself doesn't say. On Mainnet, `payer` and the rest are public on the chain. */
type KnownFields = Partial<Pick<DeliveryReceiptFields, "payer" | "amount" | "messageSha256" | "messageBlake3">>;

/**
 * What a facilitator keeps about one settlement. The URL, the order and the recipient are only in `terms`, a hash: whoever
 * asks for the receipt has to bring them. `sealed` is missing until the payment is confirmed.
 */
export interface SettlementRecord {
  v: 1;
  terms: string;
  /** When the facilitator took the payment, before anything was sent. */
  at: string;
  /** On Edgenet, the claim that this record belongs to. Once that claim is gone, the record proves nothing. */
  holder?: string;
  sealed?: { settledAt: string; signature: string; known: KnownFields };
}

/** Everything that the payment was for. A request with any other value finds nothing. */
export interface SettledTerms {
  network: string;
  transaction: string;
  scheme: string;
  payTo: string;
  amount: string;
  asset: string;
  resource: string;
  splits?: unknown;
  order?: string;
  authorizationHash?: string;
  /** Of the authorization, and secret, so the hash can't be used to check guesses of the URL. */
  nonce?: string;
}
export const hashTerms = (terms: SettledTerms): string => canonicalHashHex(TERMS_DOMAIN, terms);

export function parseRecord(text: string | null): SettlementRecord | null {
  if (text === null) return null;
  try {
    const record = JSON.parse(text) as SettlementRecord | null;
    return record?.v === 1 && typeof record.terms === "string" && typeof record.at === "string" ? record : null;
  } catch {
    return null;
  }
}

/** Hides a Mainnet signature with the secret nonce, or shows it again, because anyone could check guesses of the URL against it. */
function mask(signature: string, { transaction, settledAt }: DeliveryReceiptFields, nonce?: string): string {
  if (nonce === undefined) return signature;
  const bytes = base64ToBytes(signature);
  const stream = blake3(canonicalBytes(MASK_DOMAIN, { nonce, transaction, settledAt }), { dkLen: bytes.length });
  return bytesToBase64(bytes.map((byte, i) => byte ^ stream[i]!));
}

export function sealRecord(record: SettlementRecord, { fields, signature }: SignedDeliveryReceipt, nonce?: string): SettlementRecord {
  const { payer, amount, messageSha256, messageBlake3 } = fields;
  // Edgenet's payer and amount are in the request.
  const known = fields.authorizationHash === undefined ? {} : { payer, amount, messageSha256, messageBlake3 };
  return { ...record, sealed: { settledAt: fields.settledAt, signature: mask(signature, fields, nonce), known } };
}

/** The receipt as it was signed, or null if these aren't its fields or `publicKey`, the facilitator's own, didn't sign it. */
export function openRecord({ sealed }: SettlementRecord, asked: Omit<DeliveryReceiptFields, "settledAt">, publicKey: string, nonce?: string): SignedDeliveryReceipt | null {
  if (!sealed) return null;
  const fields = { ...asked, ...sealed.known, settledAt: sealed.settledAt };
  try {
    const receipt = { fields, signature: mask(sealed.signature, fields, nonce), publicKey, hash: canonicalHashHex(BRIDGE_RECEIPT_DOMAIN, fields) };
    return verifyDeliveryReceipt(receipt).valid ? receipt : null;
  } catch {
    return null;
  }
}

/**
 * Writes down that a payment is about to be sent. Only for whoever holds its claim, so an unfinished record is out of date.
 * False if a receipt is there: the payment was already settled. Throws if the store can't say.
 */
export async function startRecord(store: SettlementStore, id: string, record: SettlementRecord, ttlSeconds: number): Promise<boolean> {
  const text = JSON.stringify(record);
  if (await inTime(store.replaceRecord(id, null, text, ttlSeconds))) return true;
  const old = await inTime(store.readRecord(id));
  if (parseRecord(old)?.sealed) return false;
  if (!(await inTime(store.replaceRecord(id, old, text, ttlSeconds)))) throw new Error("The settlement record changed");
  return true;
}

/** Only `record` itself, never one that somebody wrote since. */
export async function dropRecord(store: SettlementStore, id: string, record: SettlementRecord): Promise<void> {
  await inTime(store.replaceRecord(id, JSON.stringify(record), null, 1)).catch(() => undefined);
}

/**
 * Saves a finished record, only in place of exactly `before`, and returns the one that counts: the first, if a settlement and a
 * recovery finish at once. Null if the record of another settlement is there. Throws if the store can't say.
 */
export async function finishRecord(store: SettlementStore, id: string, before: string | null, record: SettlementRecord, ttlSeconds: number): Promise<SettlementRecord | null> {
  if (await inTime(store.replaceRecord(id, before, JSON.stringify(record), ttlSeconds))) return record;
  const found = parseRecord(await inTime(store.readRecord(id)));
  return found?.sealed && found.terms === record.terms && found.holder === record.holder ? found : null;
}

export function inTime<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("The payment store didn't answer in time")), STORE_TIMEOUT_MS);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}
