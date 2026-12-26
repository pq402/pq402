import type { SignedDeliveryReceipt } from "../bridge/receipt.js";
import type { NETWORK_EDGENET_PQ, NETWORK_MAINNET_BRIDGE } from "../constants.js";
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
  /** Mainnet only. The payer's authorization has to name a review by the optional `@qavvi/capsules`. */
  requireQavviCapsule?: boolean;
  /** `agent-credits` only: how long the credit can be spent after it is bought. */
  creditLifetimeSeconds?: number;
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

/** The body of a signed webhook. Its event ID is in `PQ402-WEBHOOK-ID` too, and stays the same when it is sent again. */
export type CheckoutEvent =
  | { id: string; type: "webhook.test"; createdAt: string; data: { checkoutId: string } }
  | {
      id: string;
      type: "payment.settled";
      createdAt: string;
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
    };
