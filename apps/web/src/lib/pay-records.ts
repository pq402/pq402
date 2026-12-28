import type {
  BridgeTransactionDigests, CheckoutAsset, CheckoutLineItem, CheckoutMode, CheckoutNetwork, CheckoutOrder, CustomerDetails, CustomerFieldRules, PromoCodeInput, QavviVerdict, SignedBridgeAuthorization, SignedSessionOpen, SplitShare, WebhookDelivery,
} from '@pq402xyz/sdk';
import type { OrderedFulfillment, SealedFulfillment } from './pay-vault';

/** What a seller asked for, after it was checked. Never changed afterwards. */
export interface CheckoutTerms {
  mode: CheckoutMode;
  merchantName: string;
  title: string;
  description: string | null;
  network: CheckoutNetwork;
  asset: CheckoutAsset;
  payTo: string;
  lineItems: CheckoutLineItem[];
  subtotal: string;
  splits: SplitShare[] | null;
  invoiceNumber: string | null;
  promoCodes: PromoCodeInput[];
  customerFields: CustomerFieldRules;
  webhookUrl: string | null;
  requireQavviCapsule: boolean;
  creditLifetimeSeconds: number | null;
  redirectUrl: string | null;
  successUrl: string | null;
  cancelUrl: string | null;
}

/** The payment that a single-use session is waiting for: a transaction, or a QR code whose transaction isn't known yet. */
export type LiveAttempt = { kind: 'transaction' | 'qr'; id: string };

/** A link or a session, with its state. */
export interface CheckoutRecord {
  v: 1;
  id: string;
  kind: 'link' | 'session';
  /** SHA-256 of the merchant token. */
  account: string;
  createdAt: string;
  expiresAt: string | null;
  terms: CheckoutTerms;
  /** What a purchase unlocks, encrypted. The seller can replace or remove it, so it isn't one of the terms. */
  fulfillment?: SealedFulfillment;
  /** Links only. */
  paused: boolean;
  /** Sessions only, all of the rest. */
  orderId: string | null;
  /** Salt of the commitment to `orderId`, 64 hex characters. Fixed, so that the order without customer details is always the same one. */
  salt: string | null;
  live: LiveAttempt | null;
  /** How often a phone got a transaction and so held this session. */
  qrHolds?: number;
  /** Receipt ID. */
  paid: string | null;
  replacedBy: string | null;
}

export interface StoredCustomer { details: CustomerDetails; salt: string }

/** An order as it was priced. What is paid is this, whatever happens to the promo code in between. */
export interface PricedOrder {
  checkoutId: string;
  order: CheckoutOrder;
  customer: StoredCustomer | null;
  credit: SignedSessionOpen | null;
  fulfillment?: OrderedFulfillment;
  pricedAt: string;
}

/** Everything that is needed to finish a payment without its payer. */
export interface SentAttempt {
  v: 1;
  state: 'sent';
  transaction: string;
  checkoutId: string;
  account: string;
  orderId: string | null;
  digest: string;
  order: CheckoutOrder;
  customer: StoredCustomer | null;
  credit: SignedSessionOpen | null;
  fulfillment?: OrderedFulfillment;
  resource: string;
  payer: string;
  /** The signed transaction, base64. Sending it again is safe: the chain accepts it once. */
  wire: string;
  authorizationHash: string | null;
  review: string | null;
  /** The verdict of that review, if the authorization carries one. Not in records from before it was added. */
  verdict?: QavviVerdict;
  /** Digests of the exact Mainnet transaction, if the authorization names one. Not in records from before 0.8.0. */
  bound?: BridgeTransactionDigests;
  /** The transaction can't land in a block after this one. */
  lastValidHeight: number;
  startedAt: string;
  /** How often sending has begun. Counted before each time. */
  tries: number;
}
/** What is left of it once the outcome is known. */
export interface FinishedAttempt {
  v: 1;
  state: 'settled' | 'dead';
  transaction: string;
  checkoutId: string;
  digest: string;
  authorizationHash: string | null;
  receiptId: string | null;
  problem: string | null;
}
export type AttemptRecord = SentAttempt | FinishedAttempt;

export interface QrRecord {
  v: 1;
  id: string;
  checkoutId: string;
  account: string;
  orderId: string | null;
  digest: string;
  order: CheckoutOrder;
  customer: StoredCustomer | null;
  fulfillment?: OrderedFulfillment;
  resource: string;
  authorization: SignedBridgeAuthorization;
  /** An address in the transaction by which it is found on Mainnet. */
  reference: string;
  createdAt: string;
  expiresAt: string;
  /** What the phone got. */
  handed: { account: string; transaction: string; lastValidHeight: number; at: string } | null;
  receiptId: string | null; /** Its transactions that are done with: they have a receipt, more than one if a wallet paid twice, or they paid for something else. */ settled?: string[];
  problem: string | null;
}

/** Private. The amounts, the payer and the transaction are in the receipt. */
export interface PaymentRecord {
  v: 1;
  id: string;
  account: string;
  checkoutId: string;
  orderId: string | null;
  duplicate: boolean;
  settledAt: string;
  credit: SignedSessionOpen | null;
  webhook: WebhookDelivery | null;
}

export interface OrderLock { session: string; paid: string | null }
export interface IdempotencyRecord { request: string; checkoutId: string }

/** A record and the exact text it was read as, for the comparison when it is changed. */
export interface Stored<T> { value: T; text: string }
export const parse = <T>(text: string | null | undefined): Stored<T> | null => (text ? { value: JSON.parse(text) as T, text } : null);
