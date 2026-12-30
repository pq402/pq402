import type { SignedDeliveryReceipt } from "../bridge/receipt.js";
import { bridgeFetch, BridgePaymentError, type BridgePaymentOptions, type PreparedBridgePayment } from "../client/bridge.js";
import { claimed, prepareWithSigner, sendPayment, type PaymentResponse, type PreparedPayment, type PreparePaymentOptions } from "../client/pay.js";
import { isUsable, readJson, readTerms } from "../client/payment.js";
import { hold } from "../client/hold.js";
import { inTime } from "../client/in-time.js";
import { isUnclear } from "../client/unclear.js";
import { isSecureUrl } from "../client/url.js";
import { NETWORK_EDGENET_PQ, NETWORK_MAINNET_BRIDGE, PQ402_API_BASE } from "../constants.js";
import { bytesToBase64, trimEndChar } from "../bytes.js";
import { deriveMlDsa65Keypair, randomWalletSeed, type MlDsaKeypair } from "../crypto/mldsa.js";
import { sessionIdOf, signSessionOpen, type SignedSessionOpen } from "../sessions/messages.js";
import { sleep } from "../solana/rpc.js";
import { createUnlockKey, unlockFulfillment, unlockKeyPair, type UnlockProblem } from "./fulfillment.js";
import { assertOwnFulfillment, orderFromTerms } from "./order.js";
import { isMerchantToken } from "./token.js";
import type { CheckoutOrder, CheckoutSessionInput, CustomerDetails, Fulfillment, FulfillmentInput, PaymentLinkInput, PublicCheckout, UnlockKey } from "./types.js";

const CHECKOUT_ID = /^(?:pl|cs)_[1-9A-HJ-NP-Za-km-z]{16}$/;
const RESEND_MS = 180_000;
const RESEND_PAUSE_MS = 2_000;

/** A refusal by the checkout API, or a payment that didn't end with a valid receipt. */
export class CheckoutError extends Error {
  /** Such as `checkout_expired`. PROTOCOL.md explains each one. */
  readonly code: string;
  /** HTTP status, or null if there was no answer. */
  readonly status: number | null;
  /** Whether money moved. If "unknown", send `payment` again with `sendPayment`, or look up its transaction, before you pay anew. */
  readonly paid: "no" | "unknown";
  readonly payment: PreparedPayment | null;
  /** For a checkout with instant access, once a payment was signed. Keep it unless `paid` is "no". */
  unlockKey: UnlockKey | null = null;
  /** For `agent-credits`, once a payment was signed: its `key` spends the credit. Keep it secret, and keep it unless `paid` is "no". */
  credit: PaidCheckout["credit"] | null = null;
  constructor(code: string, message: string, more: { status?: number; paid?: "no" | "unknown"; payment?: PreparedPayment; cause?: unknown } = {}) {
    super(message, { cause: more.cause });
    this.code = code;
    this.status = more.status ?? null;
    this.paid = more.paid ?? "no";
    this.payment = more.payment ?? null;
    this.name = "CheckoutError";
    // Loggers copy what is enumerable, and these hold secrets.
    Object.defineProperties(this, { unlockKey: { enumerable: false }, credit: { enumerable: false } });
  }
}

export interface CheckoutApiOptions {
  /** API base. Defaults to PQ402's own. */
  api?: string;
  fetch?: typeof fetch;
}
export interface MerchantOptions extends CheckoutApiOptions {
  /** Adds the checkout to this merchant account. Without it a new account is made, and its token is in the answer. Keep it on your server. */
  merchantToken?: string;
}
export interface CreateSessionOptions extends MerchantOptions {
  /** The same key and input give the same session again for 24 hours. Needs `merchantToken`. */
  idempotencyKey?: string;
}

export interface CreatedCheckout {
  /** Hosted page. */
  url: string;
  /** HTTP 402 endpoint for agents. */
  endpoint: string;
  /** Only when a new merchant account was made. It is shown once, so store it as you would a password. */
  merchantToken?: string;
}

function apiBase({ api = PQ402_API_BASE }: CheckoutApiOptions): string {
  const base = trimEndChar(api, "/");
  if (!isSecureUrl(new URL(base))) throw new Error("The checkout API needs https, except on localhost");
  return base;
}

async function answered(response: Response): Promise<Record<string, unknown>> {
  const body: unknown = await readJson(response).catch(() => null);
  if (typeof body === "object" && body !== null && response.ok) return body as Record<string, unknown>;
  throw refusal(response.status, body);
}

function refusal(status: number, body: unknown, payment?: PreparedPayment, paid?: "no" | "unknown"): CheckoutError {
  const { error, message } = (typeof body === "object" && body !== null ? body : {}) as { error?: unknown; message?: unknown };
  const code = typeof error === "string" ? error : "invalid_answer";
  return new CheckoutError(code, typeof message === "string" ? message : `The checkout answered HTTP ${status}: ${code}`, { status, payment, paid });
}

async function create(path: string, input: object, options: CreateSessionOptions): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (options.merchantToken !== undefined) {
    if (!isMerchantToken(options.merchantToken)) throw new Error("merchantToken is malformed");
    headers.authorization = `Bearer ${options.merchantToken}`;
  }
  if (options.idempotencyKey !== undefined) headers["idempotency-key"] = options.idempotencyKey;
  const response = await (options.fetch ?? fetch)(`${apiBase(options)}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(input),
    // The merchant token is only for this address.
    redirect: "error",
    signal: AbortSignal.timeout(60_000),
  });
  return answered(response);
}

/** Creates a reusable payment link. The money goes straight to `payTo`; PQ402 never holds it. */
export async function createPaymentLink(input: PaymentLinkInput, options: MerchantOptions = {}): Promise<CreatedCheckout & { link: PublicCheckout }> {
  return (await create("/pay/links", input, options)) as unknown as CreatedCheckout & { link: PublicCheckout };
}

/** Creates a checkout that can be paid once and expires. Call it on your server, with your price. */
export async function createCheckoutSession(
  input: CheckoutSessionInput,
  options: CreateSessionOptions = {},
): Promise<CreatedCheckout & { session: PublicCheckout }> {
  return (await create("/checkout/sessions", input, options)) as unknown as CreatedCheckout & { session: PublicCheckout };
}

/** The public part of a payment link or checkout session. Takes its ID, its page or its endpoint. */
export async function getCheckout(checkout: string, options: CheckoutApiOptions = {}): Promise<PublicCheckout> {
  const api = apiBase(options);
  const id = checkoutId(checkout, api);
  const response = await (options.fetch ?? fetch)(`${api}${id.startsWith("pl_") ? "/pay/links/" : "/checkout/sessions/"}${id}`, {
    signal: AbortSignal.timeout(60_000),
  });
  const { link, session } = await answered(response);
  return (link ?? session) as PublicCheckout;
}

/** An ID, or an address on the same site as the API. Any other site could name a facilitator of its own. */
function checkoutId(checkout: string, api: string): string {
  if (CHECKOUT_ID.test(checkout)) return checkout;
  const url = URL.canParse(checkout) ? new URL(checkout) : null;
  const id = url?.pathname.replace(/\/$/, "").split("/").pop() ?? "";
  if (!url || !CHECKOUT_ID.test(id)) throw new Error("That is not a PQ402 payment link or checkout session");
  if (url.origin !== new URL(api).origin) throw new Error(`That checkout isn't on ${new URL(api).origin}. If you trust it, pass its API base as \`api\``);
  return id;
}

/** On Edgenet, everything is optional. On Mainnet, `wallet`, `authorizationKey` and a limit for the asset are required. */
export interface PayCheckoutOptions extends PreparePaymentOptions, Partial<Omit<BridgePaymentOptions, "onSigned" | "maxLamports" | "api" | "fetch">> {
  promoCode?: string;
  /** What the seller asks for. Only the seller sees it. The public receipt holds a salted hash. */
  customer?: CustomerDetails;
  /** For `agent-credits` only: the ML-DSA-65 key that will sign the vouchers. A new one is made without it. */
  creditKey?: MlDsaKeypair;
  /** For a checkout with instant access: opens what you buy. A new one is made without it, and the result has it. */
  unlockKey?: UnlockKey;
  /** Called with the signed payment before it is sent. Save it, and the unlock key and credit if there are any, and a crash can't cost you what you paid for. */
  onSigned?: (payment: PreparedPayment | PreparedBridgePayment, unlockKey?: UnlockKey, credit?: PaidCheckout["credit"]) => Promise<void> | void;
}

export interface PaidCheckout {
  /** Receipt ID. The public page is `/receipt/<id>`. */
  id: string;
  order: CheckoutOrder;
  /** Its signature and contents were checked against the facilitator's own key and this payment. */
  receipt: SignedDeliveryReceipt;
  payment: PreparedPayment;
  /** Opens the order's commitment to the customer's details. */
  customerSalt?: string;
  redirectUrl?: string;
  /** For `agent-credits`: sign vouchers for the seller's API with `key`. Keep it secret. */
  credit?: { open: SignedSessionOpen; key: MlDsaKeypair };
  /** What the purchase unlocked. It is the seller's own text, which PQ402 hasn't checked. */
  fulfillment?: Fulfillment;
  /** Why it couldn't be opened, although the payment went through. Try `getFulfillment` with `unlockKey` later. */
  fulfillmentProblem?: UnlockProblem | "fulfillment_unavailable";
  /** Opens the same purchase again, on any device. Keep it secret. */
  unlockKey?: UnlockKey;
}

/**
 * Pays a payment link or checkout session once and checks the receipt. The price, the order and the recipients are
 * checked before anything is signed. After a lost answer it sends the identical payment again, never a second one.
 *
 * Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival receipt.
 */
export async function payCheckout(checkout: string, options: PayCheckoutOptions = {}): Promise<PaidCheckout> {
  const api = apiBase(options);
  const fetchImpl = options.fetch ?? fetch;
  const id = checkoutId(checkout, api);
  const endpoint = `${api}/pay/${id}`;
  const { promoCode, customer } = options;

  let { unlockKey } = options;
  let credit: PaidCheckout["credit"];

  const quote = async (credit?: SignedSessionOpen): Promise<Quote> => {
    const answer = await fetchImpl(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ promoCode, customer, credit, kemPublicKey: unlockKey && bytesToBase64(unlockKeyPair(unlockKey).publicKey) }),
      redirect: "error",
      signal: AbortSignal.timeout(60_000),
    });
    return readQuote(answer, id);
  };
  const first = await quote().catch((error: unknown) => {
    if (unlockKey || !(error instanceof CheckoutError) || error.code !== "fulfillment_key_required") throw error;
    unlockKey = createUnlockKey(id);
    return quote();
  });
  const ready: Ready = {
    ...options,
    unlockKey,
    api,
    fetch: fetchImpl,
    onSigned: (payment, _, made) => {
      credit = made;
      return options.onSigned?.(payment, unlockKey, made);
    },
  };
  const paying = first.terms.network === NETWORK_MAINNET_BRIDGE ? payMainnet(endpoint, first, ready) : payEdgenet(endpoint, first, quote, ready);
  const { result, payment } = await paying.catch((error: unknown) => {
    if (error instanceof CheckoutError && error.payment) {
      error.unlockKey = unlockKey ?? null;
      error.credit = credit ?? null;
    }
    throw error;
  });
  const body = (await paidBody(result.response)) as { redirectUrl?: unknown; fulfillment?: unknown } | null;
  const { customerSalt, order } = payment.terms.extra!;
  return {
    ...(unlockKey && { unlockKey, ...(await opened(body?.fulfillment, { order: order as CheckoutOrder, receipt: result.receipt! }, unlockKey, payment.receiptKey, options)) }),
    id: result.receipt!.hash,
    order: order as CheckoutOrder,
    receipt: result.receipt!,
    payment,
    ...(typeof customerSalt === "string" && { customerSalt }),
    ...(typeof body?.redirectUrl === "string" && { redirectUrl: body.redirectUrl }),
    ...(credit && { credit }),
  };
}

/**
 * Opens a purchase again, with the unlock key from when it was paid. The receipt has to be PQ402's own, or signed with
 * `receiptKey`. The encrypted value is public, and only this key opens it.
 */
export async function getFulfillment(
  purchase: { order: CheckoutOrder; receipt: SignedDeliveryReceipt },
  unlockKey: UnlockKey,
  options: CheckoutApiOptions & { receiptKey?: Uint8Array | string } = {},
): Promise<Fulfillment> {
  const response = await (options.fetch ?? fetch)(`${apiBase(options)}/pay/receipts/${purchase.receipt.hash}/fulfillment`, { signal: AbortSignal.timeout(60_000) });
  const { envelope } = await answered(response);
  const result = await unlockFulfillment({ ...purchase, envelope, unlockKey }, options.receiptKey);
  if (!result.unlocked) throw new CheckoutError(result.reason, `The purchase can't be opened: ${result.reason}`);
  return result.fulfillment;
}

/** The money has moved by now, so whatever fails here is reported and not thrown. */
async function opened(
  envelope: unknown,
  purchase: { order: CheckoutOrder; receipt: SignedDeliveryReceipt },
  unlockKey: UnlockKey,
  receiptKey: Uint8Array,
  options: CheckoutApiOptions,
): Promise<Pick<PaidCheckout, "fulfillment" | "fulfillmentProblem">> {
  try {
    if (envelope === undefined) return { fulfillment: await getFulfillment(purchase, unlockKey, { ...options, receiptKey }) };
    const result = await unlockFulfillment({ ...purchase, envelope, unlockKey }, receiptKey);
    return result.unlocked ? { fulfillment: result.fulfillment } : { fulfillmentProblem: result.reason };
  } catch {
    return { fulfillmentProblem: "fulfillment_unavailable" };
  }
}

/**
 * Replaces what a link or session unlocks, or removes it with null. Whoever has paid, or has an order that is still good for
 * 15 minutes, keeps what they were sold. A checkout that was made without instant access can't get it later.
 */
export async function setFulfillment(checkout: string, fulfillment: FulfillmentInput | null, options: MerchantOptions & { merchantToken: string }): Promise<PublicCheckout> {
  const id = checkoutId(checkout, apiBase(options));
  const { link, session } = await create(`${id.startsWith("pl_") ? "/pay/links/" : "/checkout/sessions/"}${id}`, { fulfillment }, options);
  return (link ?? session) as PublicCheckout;
}

interface Quote {
  answer: Response;
  terms: Awaited<ReturnType<typeof readTerms>>["accepts"][0];
  order?: CheckoutOrder;
}
interface Paid {
  result: PaymentResponse;
  payment: PreparedPayment;
}
type Ready = PayCheckoutOptions & { api: string; fetch: typeof fetch };

const invalidAnswer = (message: string) => new CheckoutError("invalid_answer", message);

async function readQuote(answer: Response, id: string): Promise<Quote> {
  if (answer.status !== 402) throw refusal(answer.status, await readJson(answer).catch(() => null));
  const { accepts } = await readTerms(hold(answer, answer.clone()));
  const terms = accepts[0];
  if (accepts.length !== 1 || !terms || !isUsable(terms)) throw invalidAnswer("The checkout offers no terms that this client can pay, so nothing was paid");
  const order = orderFromTerms(terms) === undefined ? undefined : (terms.extra!.order as CheckoutOrder);
  if (order && order.checkoutId !== id) throw invalidAnswer("The order is for another checkout, so nothing was signed");
  return { answer, terms, order };
}

async function payMainnet(endpoint: string, { answer, order }: Quote, options: Ready): Promise<Paid> {
  if (!order) throw invalidAnswer("The checkout names no order, so nothing was signed");
  // Not `options.fetch(…)`, because browsers refuse to call their own fetch as a method.
  const { wallet, authorizationKey, fetch: fetchImpl } = options;
  if (!wallet || !authorizationKey) throw new Error("This checkout takes real money. Pass `wallet`, `authorizationKey` and a limit such as `maxUsdc`");
  let first: Response | null = answer;
  try {
    const result = await bridgeFetch(endpoint, { method: "POST" }, {
      ...options,
      wallet,
      authorizationKey,
      // The price is already here.
      fetch: async (input, init) => {
        const given = first;
        first = null;
        return given ?? fetchImpl(input, init);
      },
    });
    return { result: await proven(result, result.payment!), payment: result.payment! };
  } catch (cause) {
    if (!(cause instanceof BridgePaymentError)) throw cause;
    if (cause.paid === "no") throw new CheckoutError("not_paid", cause.message, { payment: cause.payment, cause });
    throw new CheckoutError("outcome_unknown", cause.message, { paid: "unknown", payment: cause.payment, cause });
  }
}

async function payEdgenet(endpoint: string, quoted: Quote, quote: (credit: SignedSessionOpen) => Promise<Quote>, options: Ready): Promise<Paid> {
  const { terms: asked, order } = quoted;
  const prepared = await prepareWithSigner(endpoint, quoted.answer, options);
  let { payment } = prepared;
  let credit: PaidCheckout["credit"];
  // Without a session open there is no order for credit yet, only its price and lifetime.
  const offer = asked.extra?.credit as { lifetimeSeconds?: unknown } | undefined;
  if (offer) {
    const seconds = offer.lifetimeSeconds;
    if (typeof seconds !== "number" || !Number.isSafeInteger(seconds) || seconds < 1 || seconds > 366 * 86_400) {
      throw invalidAnswer("The checkout doesn't say how long the credit lasts, so nothing was sent");
    }
    const key = options.creditKey ?? deriveMlDsa65Keypair(randomWalletSeed());
    // The seller holds the money and honors the credit, so the seller is the session's facilitator.
    const open = signSessionOpen(
      {
        network: NETWORK_EDGENET_PQ,
        facilitator: asked.payTo,
        depositTransaction: payment.transaction,
        cap: asked.amount,
        expiresAt: new Date(Date.now() + seconds * 1000).toISOString(),
      },
      key,
    );
    credit = { open, key };
    const { terms, order: named } = await quote(open);
    // The transaction is signed already, so its terms have to be the same.
    const same = (["scheme", "network", "amount", "asset", "payTo"] as const).every((name) => terms[name] === asked[name]);
    if (!same || terms.extra?.feePayer !== asked.extra!.feePayer || named?.creditSessionId !== sessionIdOf(open.fields)) {
      throw invalidAnswer("The checkout changed its terms after the payment was signed, so nothing was sent");
    }
    assertOwnFulfillment(terms, options.unlockKey?.fulfillmentKey);
    payment = claimed({ ...payment, terms, payload: { ...payment.payload, accepted: terms } }, prepared.signer);
  } else if (!order) {
    throw invalidAnswer("The checkout names no order, so nothing was sent");
  }
  await options.onSigned?.(payment, undefined, credit);

  const deadline = Date.now() + RESEND_MS;
  for (;;) {
    let result: PaymentResponse | null = null;
    let cause: unknown;
    try {
      result = await sendPayment(payment, { method: "POST", fetch: options.fetch });
    } catch (error) {
      cause = error;
    }
    if (result && (result.receipt || !(await isUnclear(result.response, true)))) return { result: await proven(result, payment), payment };
    // Not awaited: the payment is sent, so a body that won't close must not stop this.
    void result?.response.body?.cancel().catch(() => undefined);
    if (Date.now() > deadline) {
      throw new CheckoutError("outcome_unknown", "The checkout gave no clear answer. Send the same payment again before you pay anew", { paid: "unknown", payment, cause });
    }
    await sleep(RESEND_PAUSE_MS);
  }
}

/** Null if it isn't JSON or doesn't end in time. */
async function paidBody(response: Response): Promise<unknown> {
  try {
    return await inTime(response).json();
  } catch {
    return null;
  }
}

/** Only a receipt that proves this payment counts. PQ402 says in `charged` whether a refused one can still land. */
async function proven(result: PaymentResponse, payment: PreparedPayment): Promise<PaymentResponse> {
  if (result.receiptProblem === null) return result;
  const { response } = result;
  if (result.receipt || response.ok) {
    throw new CheckoutError("invalid_receipt", `The receipt is ${result.receiptProblem}. Look up ${payment.transaction} before you pay anew`, { status: response.status, paid: "unknown", payment });
  }
  const body: unknown = await readJson(inTime(response)).catch(() => null);
  throw refusal(response.status, body, payment, (body as { charged?: unknown } | null)?.charged === false ? "no" : "unknown");
}

