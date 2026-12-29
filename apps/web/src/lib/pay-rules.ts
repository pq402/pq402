/** Limits of PQ402 Pay. Plain numbers and patterns, so the browser can use them too. */
const DAY = 86_400;

export const PAY_LIMITS = {
  merchantName: 60, title: 80, description: 280, lineItem: 100, lineItems: 20, invoiceNumber: 40, orderId: 100, email: 254, reference: 100, url: 500,
  promoCodes: 20, promoCode: 32, idempotencyKey: 128, fulfillmentUrl: 2_048, fulfillmentText: 4_000, fulfillmentLabel: 80,
  maxQuantity: 1_000_000,
  /** In the smallest unit: a million SOL, or a billion USDC. */
  maxSubtotal: 1_000_000_000_000_000n,
  sessionSeconds: { min: 300, max: DAY, default: 1_800 },
  creditSeconds: { min: 3_600, max: 365 * DAY, default: 30 * DAY },
  /** Bytes of a request. */
  createBody: 32_768, payBody: 65_536,
  page: 25, linksPerAccount: 1_000,
} as const;

/** In seconds. Receipts, payments and whatever they need are kept for good. */
export const PAY_KEEP = {
  unpaidLink: 365 * DAY, unpaidSession: 30 * DAY, customer: 90 * DAY, idempotency: DAY,
  /** A new payment has to name an order that was priced at most this long ago. */
  orderValid: 900,
  /** How long that order stays readable, for a payment that the payer sent to Mainnet and that reached PQ402 late. */
  order: 3_600,
  /** A payment that can't land any more. Its blockhash has expired long before this. */
  deadAttempt: 7 * DAY,
  paymentClaim: 2 * DAY,
  /** Longer than any route still accepts a Mainnet transfer. A QR code's is looked for as long as `qrRecord` is kept. */
  mainnetClaim: 7 * DAY,
  qr: 600,
  /** A QR code that no phone has asked about, and one that a phone may still pay late. */
  unusedQr: 3_600, qrRecord: 3 * DAY,
} as const;

/** Per hour, counted in the store. */
export const PAY_CREATE_LIMITS = { newAccountsPerVisitor: 20, perVisitor: 600, perAccount: 600, total: 5_000 } as const;
/** Orders with a promo code or customer details, and QR codes, for each visitor and hour. They are stored before anyone pays. */
export const PAY_ORDERS_PER_VISITOR = 200;
/** Wrong promo codes, for each checkout, visitor and hour. */
export const PAY_WRONG_CODES = 20;

const ID = '[1-9A-HJ-NP-Za-km-z]{16}';
export const LINK_ID = new RegExp(`^pl_${ID}$`);
export const SESSION_ID = new RegExp(`^cs_${ID}$`);
export const CHECKOUT_ID = new RegExp(`^(pl|cs)_${ID}$`);
export const QR_ID = new RegExp(`^qa_${ID}$`);
export const DIGEST = /^[0-9a-f]{64}$/;
export const MERCHANT_TOKEN = /^pqm_[A-Za-z0-9_-]{43}$/;
