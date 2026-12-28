import type { CheckoutOrder, CheckoutReceipt, EncryptedResponse, PaymentPayload, PaymentRequirements, SignedBridgeAuthorization, SignedSessionOpen, UnlockKey } from '@pq402xyz/sdk';

/**
 * What a checkout tab keeps in sessionStorage, so that a reload in the middle of a payment can never lead to a second one.
 * It is written before a payment is sent. It stays in this tab, and closing the tab deletes it.
 */
export interface CreditKey {
  /** 32 bytes as hex, from which the ML-DSA-65 key that signs the vouchers is made. A secret. */
  seed: string;
  open: SignedSessionOpen;
}
/** The signed payment, exactly as it was sent. Sending it again gives the same receipt and never charges twice. */
export interface SentPayment {
  url: string;
  payload: PaymentPayload;
  terms: PaymentRequirements;
  payer: string;
  transaction: string;
  /** Base64. */
  receiptKey: string;
  /** Edgenet, with instant access: the wallet's signature that says which order it pays. */
  fulfillmentClaim?: string;
}
/** The evidence of an optional Qavvi review, which only this buyer has. With the authorization, it can be checked on /verify. */
export interface ReviewProof { evidence: unknown; authorization: SignedBridgeAuthorization }
/** What only the buyer and the seller know. The receipt holds a hash of it. */
export interface PrivateDetails { details: { email?: string; reference?: string }; salt: string }
export type SavedPayment =
  | { v: 1; state: 'sent'; at: number; payment: SentPayment; order: CheckoutOrder; credit: CreditKey | null; details: PrivateDetails | null; unlockKey?: UnlockKey; review?: ReviewProof }
  | { v: 1; state: 'qr'; at: number; attemptId: string; order: CheckoutOrder; details: PrivateDetails | null; unlockKey?: UnlockKey }
  | { v: 1; state: 'paid'; at: number; receipt: CheckoutReceipt; redirectUrl: string | null; credit: CreditKey | null; details: PrivateDetails | null; unlockKey?: UnlockKey; envelope?: EncryptedResponse; review?: ReviewProof };

const key = (checkoutId: string) => `pq402:pay:${checkoutId}`;
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
/** Reading the property itself throws where a browser blocks storage, such as in some frames. */
function tab(): Store | null { try { return window.sessionStorage; } catch { return null; } }

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

/** Null if there is nothing, or if what is there isn't a payment for this checkout. */
export function readSaved(checkoutId: string, store: Store | null = tab()): SavedPayment | null {
  try {
    const value: unknown = JSON.parse(store?.getItem(key(checkoutId)) ?? 'null');
    if (!isObject(value) || value.v !== 1 || typeof value.at !== 'number') return null;
    if (value.state === 'paid') {
      const { receipt } = value;
      return isObject(receipt) && isText(receipt.id) && isObject(receipt.order) && receipt.order.checkoutId === checkoutId && isObject(receipt.receipt) ? (value as unknown as SavedPayment) : null;
    }
    if (!isObject(value.order) || value.order.checkoutId !== checkoutId) return null;
    if (value.state === 'qr') return isText(value.attemptId) ? (value as unknown as SavedPayment) : null;
    const { payment } = value;
    const whole = value.state === 'sent' && isObject(payment) && isObject(payment.payload) && isObject(payment.terms) && ['url', 'payer', 'transaction', 'receiptKey'].every((name) => isText(payment[name]));
    return whole ? (value as unknown as SavedPayment) : null;
  } catch { return null; }
}
/** False if this browser keeps nothing. The payment can still go on, but a reload would lose it. */
export function save(checkoutId: string, value: SavedPayment, store: Store | null = tab()): boolean {
  try { store!.setItem(key(checkoutId), JSON.stringify(value)); return true; } catch { return false; }
}
/** Whether a payment could be kept here. Asked before anything is signed, with as much text as a large payment has. */
export function canSave(store: Store | null = tab()): boolean {
  const probe = 'pq402:pay:probe';
  try { store!.setItem(probe, 'x'.repeat(65_536)); store!.removeItem(probe); return true; } catch { return false; }
}
export function forget(checkoutId: string, store: Store | null = tab()): void {
  try { store?.removeItem(key(checkoutId)); } catch { /* Nothing was kept. */ }
}

/**
 * Unlock keys stay in this browser after the tab has closed, so that the receipt page can open the purchase again. Each is under
 * the hash that its order names, and is a secret that is never sent anywhere.
 */
const unlockAt = (fulfillmentKey: string) => `pq402:unlock:${fulfillmentKey}`;
function device(): Store | null { try { return window.localStorage; } catch { return null; } }
/** False if this browser keeps nothing. */
export function keepUnlockKey(unlockKey: UnlockKey, store: Store | null = device()): boolean {
  try { store!.setItem(unlockAt(unlockKey.fulfillmentKey), JSON.stringify(unlockKey)); return true; } catch { return false; }
}
export function keptUnlockKey(fulfillmentKey: string, store: Store | null = device()): UnlockKey | null {
  try {
    const value: unknown = JSON.parse(store?.getItem(unlockAt(fulfillmentKey)) ?? 'null');
    return isObject(value) && value.fulfillmentKey === fulfillmentKey && isText(value.seed) ? (value as unknown as UnlockKey) : null;
  } catch { return null; }
}
/** Only for a payment that certainly didn't happen. */
export function dropUnlockKey(unlockKey: UnlockKey, store: Store | null = device()): void {
  try { store?.removeItem(unlockAt(unlockKey.fulfillmentKey)); } catch { /* Nothing was kept. */ }
}
