import { hold } from "../client/hold.js";
import { follow } from "../client/in-time.js";
import {
  ASSET_SOL,
  ASSET_USDC,
  bridgeFetch,
  BridgePaymentError,
  isLoopback,
  isSecureUrl,
  paymentRecipients,
  NETWORK_EDGENET_PQ,
  NETWORK_LOCAL_SIM,
  NETWORK_MAINNET_BRIDGE,
  PaymentLimitError,
  preparePayment,
  readTerms,
  sendPayment,
  usableOffers,
  type BridgePaymentOptions,
  type BridgeSignRequest,
  type EdgenetSignRequest,
  type PaymentRequired,
  type PaymentRequirements,
  type PaymentResponse,
  type PreparedPayment,
  type SignedDeliveryReceipt,
  type SplitPayment,
  type TxV2Signer,
  USDC_MINT,
} from "../index.js";
import { isExactOffer, NETWORK_SOLANA_MAINNET, prepareExactPayment, sendExactPayment, type ExactSignRequest, type PreparedExactPayment } from "../exact/index.js";
import type { PolicyHold, PolicyStatus, SpendingPolicy } from "./policy.js";

export interface MainnetSpending {
  lamports?: bigint;
  usdc?: bigint;
}

/**
 * Real money. Mainnet transfers settle with Ed25519 today; ML-DSA-65 signs the payment authorization and archival
 * receipt. An asset without both limits is refused. Network fees come on top.
 */
export interface Pq402MainnetOptions extends Omit<BridgePaymentOptions, "maxLamports" | "maxUsdc" | "fetch"> {
  /** The most to pay for one request. USDC is in its smallest unit. */
  maxPerCall: MainnetSpending;
  /** The most to pay in total. */
  budget: MainnetSpending;
  /**
   * Off by default. Also pays sellers of standard x402 in USDC, if they make no PQ402 offer. It counts against the same limits.
   * Such a payment is signed with Ed25519 alone: it has no ML-DSA authorization and no receipt. Needs `rpc`. Can't be combined
   * with `review`, `beforeSign` or `onSigned`, which don't see these payments. Use `beforeExactSign`.
   */
  standardExact?: boolean;
}

export interface Pq402FetchOptions {
  /** The only origins that may be requested, such as `https://api.example.com`. HTTPS, or HTTP to this computer. */
  allowedOrigins: string[];
  /** The most to pay for one request, in lamports of test SOL. */
  maxPerCall: bigint;
  /** The most to pay in total, in lamports of test SOL, for as long as this object lives. */
  budget: bigint;
  /** The ML-DSA-44 wallet that pays on Edgenet. Without it, each payment uses a temporary wallet with free test SOL. */
  signer?: TxV2Signer;
  /** API base of the facilitator to trust. Defaults to PQ402's own, and for a `local-sim` payment to the seller's own origin. */
  api?: string;
  /** Methods that may be requested. */
  allowedMethods?: Array<"GET" | "HEAD" | "POST">;
  /** Allows payments with real money, which are refused without it. */
  mainnet?: Pq402MainnetOptions;
  /** Called when a payment was sent, whatever became of it. Keep the receipt. */
  onPayment?: (payment: AgentPayment) => void;
  /** Called with the exact Edgenet transaction before it is signed. If it throws, nothing is signed or sent. For Mainnet, use `mainnet.review`. */
  beforeEdgenetSign?: (request: EdgenetSignRequest) => Promise<void> | void;
  /** Called with the exact transaction of a standard x402 payment before it is signed. If it throws, nothing is signed or sent. */
  beforeExactSign?: (request: ExactSignRequest) => Promise<void> | void;
  /**
   * Daily limits, an end date, a stop and a freeze, from `createSpendingPolicy`. They come on top of the limits here. This
   * program applies them, not the blockchain: whoever has the wallet's key can ignore them.
   */
  policy?: SpendingPolicy;
  fetch?: typeof fetch;
}

export interface AgentPayment {
  url: string;
  network: string;
  /** In the asset's smallest unit. */
  amount: string;
  asset: string;
  /** With `splits`, the first recipient. */
  payTo: string;
  /** Everyone who is paid, if there are several. `amount` is the total. */
  splits?: SplitPayment[];
  payer: string;
  transaction: string;
  /** "unknown" if nothing proves that it settled. It may have, so look it up before paying again. */
  paid: "yes" | "unknown";
  receipt: SignedDeliveryReceipt | null;
  /** Why the receipt doesn't prove this payment, or null if it does. */
  receiptProblem: string | null;
  httpStatus?: number;
  /** What the seller answered: true for 2xx, false for 4xx and 5xx, otherwise unknown. Not proof that the content is right. */
  delivered?: boolean;
}

/** `reserved` includes payments whose outcome is unknown. Amounts are in the asset's smallest unit. */
export interface BudgetLine {
  asset: string;
  network: "test" | "mainnet";
  limit: string;
  reserved: string;
  remaining: string;
}

/** A model may read it. */
export const REFUSED = "Don't request it again, and tell the user. Nothing was paid.";

// Not `as const`, which would put every text into the type declarations.
const MESSAGES = {
  invalid_arguments: "The arguments are not valid. Nothing was requested.",
  invalid_url: "The URL is not valid. Nothing was requested.",
  origin_not_allowed: "This origin is not on the allowlist. Nothing was requested.",
  method_not_allowed: "This method is not allowed. Nothing was requested.",
  redirect_refused: "The server redirects to an address that isn't allowed. Nothing was paid.",
  request_failed: "The server didn't answer. Nothing was paid.",
  body_not_supported: "A paid request carries the payment as its body, so it can't have another. Nothing was paid.",
  unsupported_terms: "The server asks for a kind of payment that isn't supported, or its offer for the test network can't be used. Nothing was paid.",
  checkout_needs_more: "This checkout needs more than a payment: buyer details, a delivery key, a credit session or a review. Nothing was paid. A person can pay it on its page, or code with payCheckout.",
  mainnet_not_enabled: "The server asks for real money, which isn't enabled. Nothing was paid.",
  over_call_limit: "The price is above the limit for one request. Nothing was paid.",
  over_budget: "The price is more than what is left of the budget. Nothing was paid.",
  review_failed: "The review didn't pass, so this payment wasn't signed.",
  policy_stopped: `Payments were stopped, and only a person can allow them again. ${REFUSED}`,
  policy_frozen: `Payments are frozen after too many blocked ones in a row, and only a person can allow them again. ${REFUSED}`,
  policy_expired: `The spending policy has expired. ${REFUSED}`,
  policy_unavailable: `The spending policy couldn't check this payment. ${REFUSED}`,
  over_day_limit: `The price is more than what is left of the limit for 24 hours. ${REFUSED}`,
  over_seller_limit: `The price is more than what is left of this seller's limit for 24 hours. ${REFUSED}`,
  payment_not_made: "The payment couldn't be made. Nothing was paid.",
  payment_outcome_unknown: "The payment was sent, but its outcome is unknown. It may have gone through. Don't pay again.",
  paid_without_answer: "The payment went through, but the server didn't answer. Don't pay again.",
};

export type AgentErrorCode = keyof typeof MESSAGES;

/** `message` never quotes a server or an RPC client. The original error is in `cause`. */
export class Pq402AgentError extends Error {
  readonly code: AgentErrorCode;
  readonly paid: "no" | "yes" | "unknown";
  readonly payment: AgentPayment | null;
  constructor(code: AgentErrorCode, options: { cause?: unknown; payment?: AgentPayment; paid?: "yes" | "unknown"; message?: string } = {}) {
    super(options.message ?? MESSAGES[code], { cause: options.cause });
    this.code = code;
    this.paid = options.paid ?? "no";
    this.payment = options.payment ?? null;
    this.name = "Pq402AgentError";
  }
}

/**
 * The app's own code, a hook, a review or its `fetch`, may have paid for something itself. Its error must not look like
 * "nothing was paid", also if the app wrapped it. An abort reason can be such an error too, but says nothing about this payment.
 */
function ownPayment(cause: unknown, signal: AbortSignal | undefined): Pq402AgentError | null {
  // An `AggregateError`, such as that of `Promise.any`, has several. The set grows while it is read, and has each error once.
  const errors = new Set<unknown>([cause]);
  for (const error of errors) {
    if (!(error instanceof Error) || (signal?.aborted && error === signal.reason)) continue;
    try {
      const { paid, cause: inner, errors: several } = error as { paid?: unknown; cause?: unknown; errors?: unknown };
      if (paid === "yes" || paid === "unknown") {
        return error instanceof Pq402AgentError ? error : new Pq402AgentError(paid === "yes" ? "paid_without_answer" : "payment_outcome_unknown", { cause, paid });
      }
      if (errors.size > 10_000) continue;
      errors.add(inner);
      if (Array.isArray(several)) for (const one of several) errors.add(one);
    } catch {
      // An error that can't be read says nothing.
    }
  }
  return null;
}

/** Whether an answer has to be reported as an error, because it would look like any failed request, and trying again would pay again. */
export const isOutcomeUnknown = (response: Response, payment: AgentPayment | null): payment is AgentPayment => payment?.paid === "unknown" && !response.ok;

/** Checked and changed without waiting in between, so requests that run in parallel can't share the same money. */
class Budget {
  private reserved = 0n;
  private readonly asset: string;
  private readonly network: BudgetLine["network"];
  private readonly limit: bigint;
  constructor(asset: string, network: BudgetLine["network"], limit: bigint) {
    if (typeof limit !== "bigint" || limit < 0n) throw new Error("A budget must be a bigint of zero or more");
    this.asset = asset;
    this.network = network;
    this.limit = limit;
  }
  /** Returns a function that gives the money back. Call it only if nothing was paid. */
  reserve(amount: bigint): () => void {
    if (this.reserved + amount > this.limit) throw new Pq402AgentError("over_budget");
    this.reserved += amount;
    let held = true;
    return () => {
      if (held) this.reserved -= amount;
      held = false;
    };
  }
  line(): BudgetLine {
    const { asset, network, limit, reserved } = this;
    return { asset, network, limit: String(limit), reserved: String(reserved), remaining: String(limit - reserved) };
  }
}

/** How long a payment's result may wait for the policy to write down what happened. */
const POLICY_WAIT_MS = 5_000;

/** For what the policy is told afterwards. Neither an error nor a store that hangs may hide the payment's result. */
async function settle(step: () => Promise<void> | undefined): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((resolve) => (timer = setTimeout(resolve, POLICY_WAIT_MS)));
  await Promise.race([(async () => step())().catch(() => undefined), late]);
  clearTimeout(timer);
}

/** A policy that fails in any other way refuses too. */
const policyError = (cause: unknown) => (cause instanceof Pq402AgentError ? cause : new Pq402AgentError("policy_unavailable", { cause }));

/** The money that one payment holds, in the budget and in the policy. */
class Hold {
  private giveBack: (() => void) | undefined;
  private held: PolicyHold | undefined;
  private readonly policy: SpendingPolicy | undefined;
  private readonly seller: string;
  private readonly network: BudgetLine["network"];
  private readonly signal: AbortSignal | undefined;
  constructor(policy: SpendingPolicy | undefined, seller: string, network: BudgetLine["network"], signal: AbortSignal | undefined) {
    this.signal = signal;
    this.policy = policy;
    this.seller = seller;
    this.network = network;
  }
  /** Before anyone reviews or signs the payment. A second call does nothing. */
  async reserve(budget: Budget, asset: string, amount: bigint): Promise<void> {
    if (this.giveBack) return;
    try {
      this.giveBack = budget.reserve(amount);
    } catch (error) {
      await this.refused("over_budget", asset, amount);
      throw error;
    }
    const { policy, seller, network, signal } = this;
    if (!policy) return;
    signal?.throwIfAborted();
    const asked = (async () => policy.reserve({ seller, network, asset, amount }))().catch((cause: unknown) => {
      throw policyError(cause);
    });
    let stop!: () => void;
    const aborted = new Promise<never>((_, reject) => signal?.addEventListener("abort", (stop = () => reject(signal.reason))));
    try {
      // The policy's store may never answer.
      this.held = await Promise.race([asked, aborted]);
    } catch (error) {
      // If it still answers after the caller gave up, nothing will be paid.
      void asked.then((held) => held.release()).catch(() => undefined);
      throw error;
    } finally {
      signal?.removeEventListener("abort", stop);
    }
  }
  confirm(): void {
    try {
      this.held?.confirm();
    } catch (cause) {
      throw policyError(cause);
    }
  }
  /** Only if nothing was paid. `cause` is why: the policy also counts a price above the limit for one request. */
  async release(cause: unknown): Promise<void> {
    if (this.giveBack) {
      this.giveBack();
      const { held } = this;
      if (held) await settle(() => held.release());
    } else if (cause instanceof PaymentLimitError) {
      await this.refused("over_call_limit", cause.unit === "lamports" ? ASSET_SOL : ASSET_USDC, cause.amount);
    }
  }
  async sent(): Promise<void> {
    const { held } = this;
    if (held) await settle(() => held.sent());
  }
  private async refused(reason: "over_call_limit" | "over_budget", asset: string, amount: bigint): Promise<void> {
    const { policy, seller, network } = this;
    if (policy) await settle(() => policy.refused({ seller, network, asset, amount }, reason));
  }
}

const REVIEW_REQUIRED = "qavvi_review_required";
const CHECKOUT_NEEDS = ["customer_required", "fulfillment_key_required", "credit_required", REVIEW_REQUIRED];

/** Why a PQ402 checkout can't be paid with a payment alone, or undefined. It would refuse one after it was signed and sent. */
function checkoutNeeds({ accepts, error }: PaymentRequired, canReview: boolean): string | undefined {
  const [offer] = accepts;
  const { checkoutId, orderDigest, requireQavviCapsule } = offer?.extra ?? {};
  if (offer && (accepts.length > 1 || typeof checkoutId !== "string")) return undefined;
  // It makes no offer if an older client could lose real money. Another seller may have a checkoutId too, but not these codes.
  if (orderDigest === undefined && CHECKOUT_NEEDS.includes(error!)) return error;
  // With splits, it offers its final terms although it needs a review.
  return requireQavviCapsule === true && !canReview ? REVIEW_REQUIRED : undefined;
}

const MAX_REDIRECTS = 3;
const METHODS = ["GET", "HEAD", "POST"];
const OWN_NETWORKS: string[] = [NETWORK_EDGENET_PQ, NETWORK_LOCAL_SIM, NETWORK_MAINNET_BRIDGE];

interface AgentRequest {
  url: string;
  method: string;
  headers: Headers;
  body?: ArrayBuffer;
  signal?: AbortSignal;
  /** Limits only the first request, which is free. Giving up on a payment would leave its outcome unknown. */
  timeoutMs?: number;
  redirect?: RequestRedirect;
}

export interface Payer {
  request(request: AgentRequest): Promise<{ response: Response; payment: AgentPayment | null }>;
  budget(): BudgetLine[];
  policy(): Promise<PolicyStatus | null>;
}

export function createPayer(options: Pq402FetchOptions): Payer {
  const origins = new Set(options.allowedOrigins);
  if (origins.size === 0) throw new Error("allowedOrigins needs at least one origin");
  for (const origin of origins) {
    const url = new URL(origin);
    if (url.origin !== origin || !isSecureUrl(url)) throw new Error(`${origin} must be only a scheme and a host, with https unless it is localhost`);
  }
  const methods = options.allowedMethods ?? ["GET"];
  if (methods.length === 0 || methods.some((method) => !METHODS.includes(method))) throw new Error("allowedMethods can be GET, HEAD and POST");
  const { maxPerCall, mainnet, policy } = options;
  // Plain rules would limit nothing.
  if ("policy" in options && (["reserve", "refused", "status"] as const).some((name) => typeof policy?.[name] !== "function")) {
    throw new Error("policy must come from createSpendingPolicy");
  }
  if (typeof maxPerCall !== "bigint" || maxPerCall < 0n) throw new Error("maxPerCall must be a bigint of zero or more");
  const test = new Budget(ASSET_SOL, "test", options.budget);
  const real: Record<string, Budget> = {
    [ASSET_SOL]: new Budget(ASSET_SOL, "mainnet", mainnet?.budget.lamports ?? 0n),
    [ASSET_USDC]: new Budget(ASSET_USDC, "mainnet", mainnet?.budget.usdc ?? 0n),
  };
  if (mainnet?.standardExact) {
    if (!mainnet.rpc) throw new Error("standardExact needs mainnet.rpc, your own Mainnet RPC server");
    if (mainnet.review || mainnet.beforeSign || mainnet.onSigned) throw new Error("review, beforeSign and onSigned don't see standard payments. Use beforeExactSign, or leave standardExact off");
  }
  const fetchImpl = options.fetch ?? fetch;

  function allowed(address: string, base?: string): URL {
    let url: URL;
    try {
      url = new URL(address, base);
    } catch {
      throw new Pq402AgentError("invalid_url");
    }
    if (!origins.has(url.origin)) throw new Pq402AgentError("origin_not_allowed");
    if (url.username || url.password) throw new Pq402AgentError("invalid_url");
    url.hash = "";
    return url;
  }

  /** Follows redirects itself, so that every address is checked before it is requested. */
  async function ask(request: AgentRequest): Promise<{ url: URL; headers: Headers; answer: Response }> {
    let url = allowed(request.url);
    let headers = request.headers;
    const timeout = request.timeoutMs === undefined ? [] : [AbortSignal.timeout(request.timeoutMs)];
    const signals = [...(request.signal ? [request.signal] : []), ...timeout];
    for (let hops = 0; ; hops += 1) {
      let answer: Response;
      try {
        answer = await fetchImpl(url.href, {
          method: request.method,
          headers,
          body: request.body,
          redirect: "manual",
          signal: signals.length > 0 ? follow(signals) : undefined,
        });
      } catch (cause) {
        throw ownPayment(cause, request.signal) ?? new Pq402AgentError("request_failed", { cause });
      }
      const location = [301, 302, 303, 307, 308].includes(answer.status) ? answer.headers.get("location") : null;
      // A browser hides where a redirect leads.
      if (answer.redirected || answer.type === "opaqueredirect") throw new Pq402AgentError("redirect_refused", { message: "The server redirects, and a browser doesn't show where to. Nothing was paid." });
      if (location === null || request.redirect === "manual") return { url, headers, answer };
      void answer.body?.cancel().catch(() => undefined);
      if (request.redirect === "error" || hops === MAX_REDIRECTS || request.method === "POST") throw new Pq402AgentError("redirect_refused");
      let next: URL;
      try {
        next = allowed(location, url.href);
      } catch (cause) {
        throw new Pq402AgentError("redirect_refused", { cause });
      }
      // One seller's credentials are not for another.
      if (next.origin !== url.origin) headers = new Headers();
      url = next;
    }
  }

  function report(payment: PreparedPayment, result: PaymentResponse | null, paid: AgentPayment["paid"]): AgentPayment {
    const { network, amount, asset } = payment.terms;
    const { payTo, splits } = paymentRecipients(payment.terms);
    return announce({
      url: payment.url,
      network,
      amount,
      asset,
      payTo,
      ...(splits !== undefined && { splits }),
      payer: payment.payer,
      transaction: payment.transaction,
      paid,
      receipt: result?.receipt ?? null,
      receiptProblem: result ? result.receiptProblem : "missing or unreadable",
    }, result?.response);
  }

  /** Adds what the seller answered, and tells `onPayment`. */
  function announce(payment: AgentPayment, response?: Response): AgentPayment {
    const status = response?.status;
    const summary = { ...payment, ...(status && { httpStatus: status, delivered: status < 300 || (status < 400 ? undefined : false) }) };
    // The payment was sent, so its result has to reach the caller. Also catches the rejection of an async function.
    new Promise<void>((resolve) => resolve(options.onPayment?.(summary))).catch(() => undefined);
    return summary;
  }

  type Asked = Awaited<ReturnType<typeof ask>> & { request: AgentRequest };

  async function payTest({ url, headers, answer, request }: Asked) {
    const hold = new Hold(policy, url.origin, "test", request.signal);
    let payment: PreparedPayment;
    try {
      // Signs, but sends nothing to the seller.
      payment = await preparePayment(url, answer, {
        signer: options.signer, maxLamports: maxPerCall, api: options.api, fetch: fetchImpl,
        beforeEdgenetSign: async (asked) => {
          if (policy) await hold.reserve(test, ASSET_SOL, BigInt(asked.amount));
          await options.beforeEdgenetSign?.(asked);
        },
      });
      request.signal?.throwIfAborted();
      // Sending comes next, without waiting for anything in between.
      hold.confirm();
    } catch (cause) {
      await hold.release(cause);
      const own = ownPayment(cause, request.signal);
      if (own) throw own;
      if (policy && cause instanceof Pq402AgentError && cause.paid === "no") throw cause;
      throw new Pq402AgentError(cause instanceof PaymentLimitError ? "over_call_limit" : "payment_not_made", { cause });
    }
    // From here on the seller has a payment it could still settle, so the money stays reserved whatever it says.
    if (!policy) test.reserve(BigInt(payment.terms.amount));
    let result: PaymentResponse;
    try {
      result = await sendPayment(payment, { method: request.method, headers, fetch: fetchImpl, signal: request.signal });
    } catch (cause) {
      const unknown = report(payment, null, "unknown");
      await hold.sent();
      throw new Pq402AgentError("payment_outcome_unknown", { cause, paid: "unknown", payment: unknown });
    }
    const paid = report(payment, result, result.receiptProblem === null ? "yes" : "unknown");
    await hold.sent();
    return { response: result.response, payment: paid };
  }

  async function payMainnet({ url, headers, answer, request }: Asked, { maxPerCall: most, budget: _, standardExact: __, ...bridge }: Pq402MainnetOptions) {
    let first: Response | null = answer;
    const hold = new Hold(policy, url.origin, "mainnet", request.signal);
    const reserve = ({ terms }: Pick<BridgeSignRequest, "terms">) => hold.reserve(real[terms.asset]!, terms.asset, BigInt(terms.amount));
    let signed: PreparedPayment | undefined;
    const { signal } = request;
    const bridged: typeof fetch = async (input, init) => {
      // The price is already here.
      const given = first;
      first = null;
      return given ?? fetchImpl(input, init);
    };
    try {
      const result = await bridgeFetch(url, { method: request.method, headers, signal }, {
        ...bridge,
        maxLamports: most.lamports,
        maxUsdc: most.usdc,
        fetch: bridged,
        review: bridge.review && (async (asked) => {
          // First, so nobody reviews a payment above a limit.
          await reserve(asked);
          let stop!: () => void;
          try {
            signal?.throwIfAborted();
            return await new Promise((resolve, reject) => {
              signal?.addEventListener("abort", (stop = () => reject(signal.reason)));
              void Promise.resolve(bridge.review!(asked)).then(resolve, reject);
            });
          } catch (cause) {
            throw ownPayment(cause, signal) ?? new Pq402AgentError("review_failed", { cause });
          } finally {
            signal?.removeEventListener("abort", stop);
          }
        }),
        beforeSign: async (asked) => {
          await reserve(asked);
          await bridge.beforeSign?.(asked);
          hold.confirm();
        },
        onSigned: async (payment) => {
          await bridge.onSigned?.(payment);
          signal?.throwIfAborted();
          // Again, because the wallet may have taken its time.
          hold.confirm();
          // Broadcast comes next, here or by the seller.
          signed = payment;
        },
      });
      // After its own broadcast the money has moved. If the seller sends the transfer, only the receipt shows that.
      const paid = result.payment!.terms.extra?.submit === "server" && result.receiptProblem !== null ? "unknown" : "yes";
      const payment = report(result.payment!, result, paid);
      await hold.sent();
      return { response: result.response, payment };
    } catch (cause) {
      const paid = !signed ? "no" : cause instanceof BridgePaymentError ? cause.paid : "unknown";
      if (paid === "no") {
        await hold.release(cause);
        const own = ownPayment(cause, signal);
        if (own) throw own;
        if (cause instanceof Pq402AgentError && cause.paid === "no") throw cause;
        throw new Pq402AgentError(cause instanceof PaymentLimitError ? "over_call_limit" : "payment_not_made", { cause });
      }
      const code = paid === "yes" ? "paid_without_answer" : "payment_outcome_unknown";
      const payment = report(signed!, null, paid);
      await hold.sent();
      throw new Pq402AgentError(code, { cause, paid, payment });
    }
  }

  /** Standard x402, in USDC on Mainnet. The payment travels in a header, so the request keeps its method and body. */
  async function payExact({ url, headers, answer, request }: Asked, { wallet, rpc, maxPerCall: most }: Pq402MainnetOptions) {
    const { signal } = request;
    const hold = new Hold(policy, url.origin, "mainnet", signal);
    let payment: PreparedExactPayment;
    try {
      payment = await prepareExactPayment(url, answer, {
        wallet, rpc: rpc!, network: NETWORK_SOLANA_MAINNET, maxAmount: most.usdc ?? 0n, fetch: fetchImpl, signal,
        beforeSign: async (asked) => {
          await hold.reserve(real[ASSET_USDC]!, ASSET_USDC, BigInt(asked.terms.amount));
          await options.beforeExactSign?.(asked);
          // An aborted call has given its money back, and this may end long after it.
          signal?.throwIfAborted();
          hold.confirm();
        },
      });
      signal?.throwIfAborted();
      // Again, because the wallet may have taken its time.
      hold.confirm();
    } catch (cause) {
      await hold.release(cause);
      const own = ownPayment(cause, signal);
      if (own) throw own;
      if (cause instanceof Pq402AgentError && cause.paid === "no") throw cause;
      throw new Pq402AgentError(cause instanceof PaymentLimitError ? "over_call_limit" : "payment_not_made", { cause });
    }
    const { terms, payer } = payment;
    const tell = (paid: AgentPayment["paid"], transaction = "", response?: Response): AgentPayment => {
      const { network, amount, payTo } = terms;
      return announce({ url: payment.url, network, amount, asset: ASSET_USDC, payTo, payer, transaction, paid, receipt: null, receiptProblem: "a standard x402 payment has no ML-DSA receipt" }, response);
    };
    // From here on the seller can have it settled, so the money stays reserved whatever it says.
    try {
      const { response, transaction, paid } = await sendExactPayment(payment, { method: request.method, headers, body: request.body, signal }, { rpc: rpc!, fetch: fetchImpl });
      const summary = tell(paid, transaction, response);
      await hold.sent();
      return { response, payment: summary };
    } catch (cause) {
      const unknown = tell("unknown");
      await hold.sent();
      throw new Pq402AgentError("payment_outcome_unknown", { cause, paid: "unknown", payment: unknown });
    }
  }

  return {
    async request(request) {
      if (!(methods as string[]).includes(request.method)) throw new Pq402AgentError("method_not_allowed");
      // Only this code decides what is paid.
      for (const name of ["payment-signature", "x-payment"]) request.headers.delete(name);
      const asked = { ...(await ask(request)), request };
      if (asked.answer.status !== 402) return { response: asked.answer, payment: null };
      if (request.body && !mainnet?.standardExact) throw new Pq402AgentError("body_not_supported");
      const [required, networks, standard] = await readTerms(hold(asked.answer, asked.answer.clone())).then((terms) => {
        // PQ402's own offers are the same in both versions, but a standard one of version 1 is paid in another way.
        const isOld = (terms.x402Version as number) === 1;
        if (isOld && !terms.accepts.some((item) => OWN_NETWORKS.includes(item?.network))) throw new Error("Standard x402 version 1 isn't supported, only version 2");
        const isStandard = (item: PaymentRequirements) => !isOld && isExactOffer(item, NETWORK_SOLANA_MAINNET, USDC_MINT);
        // A standard offer was checked by the rules of its own scheme.
        const offers = usableOffers(terms.accepts.map((item) => (isStandard(item) ? { ...item, extra: {} } : item)));
        return [terms, offers.map((item) => item.network), terms.accepts.some(isStandard)] as const;
      }).catch((cause: unknown) => {
        throw new Pq402AgentError("unsupported_terms", { cause });
      });
      const needs = checkoutNeeds(required, Boolean(mainnet?.review));
      if (needs) throw new Pq402AgentError("checkout_needs_more", { cause: needs });
      const isTest = (network: unknown) => network === NETWORK_EDGENET_PQ || (network === NETWORK_LOCAL_SIM && isLoopback(asked.url));
      if (request.body && networks.some((network) => isTest(network) || network === NETWORK_MAINNET_BRIDGE)) throw new Pq402AgentError("body_not_supported");
      if (networks.some(isTest)) return payTest(asked);
      // A broken offer of test money is no reason to pay with real money.
      if (required.accepts.some((item) => isTest(item?.network))) {
        throw new Pq402AgentError("unsupported_terms", { cause: new Error("The offer for the test network is malformed, or has an unsupported payment flow or asset transfer method. Mainnet wasn't tried instead") });
      }
      if (standard && !networks.includes(NETWORK_MAINNET_BRIDGE)) {
        if (!mainnet?.standardExact) throw new Pq402AgentError("mainnet_not_enabled", { message: "The server asks for real money through standard x402, which isn't enabled. Nothing was paid." });
        return payExact(asked, mainnet);
      }
      if (!networks.includes(NETWORK_MAINNET_BRIDGE)) throw new Pq402AgentError("unsupported_terms");
      if (!mainnet) throw new Pq402AgentError("mainnet_not_enabled");
      return payMainnet(asked, mainnet);
    },
    budget: () => [test.line(), ...(mainnet ? [real[ASSET_SOL]!.line(), real[ASSET_USDC]!.line()] : [])],
    policy: async () => (await policy?.status()) ?? null,
  };
}
