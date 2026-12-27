import type { SignedDeliveryReceipt } from "../bridge/receipt.js";
import type { NETWORK_EDGENET_PQ, NETWORK_MAINNET_BRIDGE } from "../constants.js";
import type { QavviVerdict } from "../qavvi/verdict.js";
import type { SignedSessionOpen } from "../sessions/messages.js";

/** Types of PQ402 Pay. Amounts are strings of whole numbers in the asset's smallest unit. */
export type CheckoutNetwork = typeof NETWORK_MAINNET_BRIDGE | typeof NETWORK_EDGENET_PQ;
export type CheckoutAsset = "SOL" | "USDC";
/** `agent-credits` sells prepaid credit for the seller's own API. The seller gets the money at once and honors the vouchers. */
export type CheckoutMode = "product" | "invoice" | "agent-credits";

export interface CheckoutLineItem {
  description: string;
  quantity: number;
  /** Price of one. */
  unitAmount: string;
}

/** One recipient of a split. The shares add up to 10,000 basis points. The first is the seller, who gets the rounding. */
export interface SplitShare {
  payTo: string;
  bps: number;
}
export interface SplitPayment extends SplitShare {
  amount: string;
}

export interface PromoCodeInput {
  code: string;
  /** Exactly one of the two. */
  percentBps?: number;
  amountOff?: string;
}

/** What the checkout asks the customer for. */
export interface CustomerFieldRules {
  email?: "optional" | "required";
  reference?: "optional" | "required";
}
export interface CustomerDetails {
  email?: string;
  /** An order or account ID that the customer knows. */
  reference?: string;
}

/** `url` and `invite` are HTTPS addresses. `license` is one line, and `text` can have several. */
export type FulfillmentKind = "url" | "invite" | "license" | "text";
/** What the buyer gets after paying. PQ402 stores the value encrypted, and nobody can read it back, not even the seller. */
export interface FulfillmentInput {
  kind: FulfillmentKind;
  value: string;
  /** Public: the checkout shows it before anyone has paid. */
  label?: string;
}
/** What anyone sees of it. */
export interface PublicFulfillment {
  kind: FulfillmentKind;
  label: string | null;
}
/** Unlocked. The value is the seller's own text, which PQ402 hasn't checked. */
export interface Fulfillment extends PublicFulfillment {
  value: string;
}
/** What is encrypted to the buyer. The order commits to all of it. */
export interface FulfillmentDocument extends Fulfillment {
  v: 1;
  /** 32 random bytes, as hex. */
  salt: string;
}
/** The buyer's secret for one purchase. Without it, only the seller can help. */
export interface UnlockKey {
  v: "pq402-unlock-key-v1";
  checkoutId: string;
  /** As in the order that it unlocks. */
  fulfillmentKey: string;
  /** 64 bytes, base64, from which the ML-KEM-768 key pair is made. */
  seed: string;
}

/** What a seller sends to create a link, and the part that a checkout session has in common with it. */
export interface CheckoutTermsInput {
  mode: CheckoutMode;
  merchantName: string;
  title: string;
  description?: string;
  network: CheckoutNetwork;
  asset: CheckoutAsset;
  /** The seller's own wallet. PQ402 never holds the money. */
  payTo: string;
  lineItems: CheckoutLineItem[];
  /** Two or three recipients. The first one is `payTo`. */
  splits?: SplitShare[];
  invoiceNumber?: string;
  promoCodes?: PromoCodeInput[];
  customerFields?: CustomerFieldRules;
  /** HTTPS, on a public host. */
  webhookUrl?: string;
  /**
   * Mainnet only. The payer's authorization has to name a review by the optional `@qavvi/capsules`, and the digest of the
   * exact transaction. SDKs before 0.8.0 can't pay such a checkout.
   */
  requireQavviCapsule?: boolean;
  /** `agent-credits` only: how long the credit can be spent after it is bought. */
  creditLifetimeSeconds?: number;
  /** Instant access: a private link, an invite, a license key or a text that only the buyer gets, once the payment has settled. */
  fulfillment?: FulfillmentInput;
}
export interface PaymentLinkInput extends CheckoutTermsInput {
  redirectUrl?: string;
}
export interface CheckoutSessionInput extends CheckoutTermsInput {
  /** The seller's order. It can be paid once. */
  orderId?: string;
  /** From 300 to 86,400. Defaults to 1,800. */
  expiresInSeconds?: number;
  successUrl?: string;
  cancelUrl?: string;
}

export type PaymentLinkStatus = "active" | "paused";
/** `processing` means that a payment was sent and its outcome isn't known yet. */
export type CheckoutSessionStatus = "open" | "processing" | "paid" | "expired" | "replaced";

/** What anyone with the ID can read. It never has promo codes, the webhook address, the order ID or customer details. */
export interface PublicCheckout {
  id: string;
  kind: "link" | "session";
  status: PaymentLinkStatus | CheckoutSessionStatus;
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
  acceptsPromoCodes: boolean;
  customerFields: CustomerFieldRules;
  requireQavviCapsule: boolean;
  creditLifetimeSeconds: number | null;
  /** What the buyer gets after paying, without the value. Null if there is nothing. */
  fulfillment: PublicFulfillment | null;
  redirectUrl: string | null;
  successUrl: string | null;
  cancelUrl: string | null;
  createdAt: string;
  expiresAt: string | null;
  /** Hosted page. */
  url: string;
  /** HTTP 402 endpoint. */
  endpoint: string;
  /** Only for a session that is paid. */
  receiptId: string | null;
}

/** The exact order that was paid for. Its digest is `order` in the receipt, so the receipt proves every line of it. */
export interface CheckoutOrder {
  v: 1;
  checkoutId: string;
  mode: CheckoutMode;
  merchantName: string;
  title: string;
  invoiceNumber: string | null;
  lineItems: CheckoutLineItem[];
  subtotal: string;
  discount: string;
  total: string;
  network: CheckoutNetwork;
  asset: CheckoutAsset;
  payTo: string;
  splits: SplitPayment[] | null;
  /** SHA-256 over a random salt and the customer's details, or null. The buyer and the seller get the salt. */
  customerCommitment: string | null;
  /** ID of the credit session that was bought, or null. */
  creditSessionId: string | null;
  /** Only with instant access, and then both: hash of the buyer's ML-KEM-768 key, the only one that the value is released to. */
  fulfillmentKey?: string;
  /** Salted hash of the value, so that the buyer can check that it is what was sold. */
  fulfillmentCommitment?: string;
}

/** Public and permanent. */
export interface CheckoutReceipt {
  /** `receipt.hash` */
  id: string;
  order: CheckoutOrder;
  receipt: SignedDeliveryReceipt;
}

/** Private: only whoever holds the merchant token gets it. */
export interface MerchantPayment {
  /** `receipt.hash` */
  id: string;
  checkoutId: string;
  settledAt: string;
  amount: string;
  asset: CheckoutAsset;
  network: CheckoutNetwork;
  payer: string;
  transaction: string;
  orderId: string | null;
  /** Null once it was deleted, 90 days after the payment. */
  customer: (CustomerDetails & { salt: string }) | null;
  /** A payment for an order that was already paid, or for a session that a newer one had replaced. It doesn't count, so the seller should send it back. */
  duplicate: boolean;
  webhook: WebhookDelivery | null;
}
export interface WebhookDelivery {
  eventId: string;
  status: "pending" | "delivered" | "failed";
  /** HTTP status of the last attempt, or null if there was no answer. */
  httpStatus: number | null;
  latencyMs: number | null;
  attempts: number;
  lastAttemptAt: string | null;
  /** Why the last attempt failed, as a code. */
  problem: string | null;
}

/** In every signed webhook, next to the fields that were there up to 0.8.0. */
interface CheckoutEventBase {
  /** The same as `id`, and as the `PQ402-WEBHOOK-ID` header. It stays the same when the event is sent again. */
  eventId: string;
  id: string;
  checkoutId: string;
  /** The same as `createdAt`: when the payment settled, or the test was made. When it was signed is in the headers. */
  timestamp: string;
  createdAt: string;
}

/** The body of a signed webhook. `eventId`, `checkoutId` and `timestamp`, and the summary of a payment, are there from 0.9.0. */
export type CheckoutEvent =
  | (CheckoutEventBase & { type: "webhook.test"; data: { checkoutId: string } })
  | (CheckoutEventBase & {
      type: "payment.settled";
      network: CheckoutNetwork;
      /** The transaction's ID: `receipt.fields.transaction`. */
      txId: string;
      /** What was paid, in the asset's smallest unit. With `splits`, the total. */
      amount: string;
      asset: string;
      payer: string;
      /** With `splits`, the first of them. */
      recipient: string;
      splits?: SplitPayment[];
      receipt: SignedDeliveryReceipt;
      /** Only if the receipt has one. PQ402 checked that it fits the payment, and not the review itself. */
      qavviVerdict?: QavviVerdict;
      data: {
        checkoutId: string;
        orderId: string | null;
        duplicate: boolean;
        customer: (CustomerDetails & { salt: string }) | null;
        order: CheckoutOrder;
        receipt: SignedDeliveryReceipt;
        /** `agent-credits` only: pass it to `newSessionLedger` and `verifySessionVoucher` on your server. */
        credit: SignedSessionOpen | null;
      };
    });
