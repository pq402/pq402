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
  type EdgenetSignRequest,
  type PaymentRequired,
  type PaymentResponse,
  type PreparedPayment,
  type SignedDeliveryReceipt,
  type SplitPayment,
  type TxV2Signer,
} from "../index.js";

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
  /** API base of the facilitator to trust. Defaults to PQ402's own. */
  api?: string;
  /** Methods that may be requested. */
  allowedMethods?: Array<"GET" | "HEAD" | "POST">;
  /** Allows payments with real money, which are refused without it. */
  mainnet?: Pq402MainnetOptions;
  /** Called when a payment was sent, whatever became of it. Keep the receipt. */
  onPayment?: (payment: AgentPayment) => void;
  /** Called with the exact Edgenet transaction before it is signed. If it throws, nothing is signed or sent. For Mainnet, use `mainnet.review`. */
  beforeEdgenetSign?: (request: EdgenetSignRequest) => Promise<void> | void;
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
}

/** `reserved` includes payments whose outcome is unknown. Amounts are in the asset's smallest unit. */
export interface BudgetLine {
  asset: string;
  network: "test" | "mainnet";
  limit: string;
  reserved: string;
  remaining: string;
}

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
  payment_not_made: "The payment couldn't be made. Nothing was paid.",
  payment_outcome_unknown: "The payment was sent, but its outcome is unknown. It may have gone through. Don't pay again.",
  paid_without_answer: "The payment went through, but the server didn't answer. Don't pay again.",
} as const;

export type AgentErrorCode = keyof typeof MESSAGES;

/** `message` never quotes a server or an RPC client. The original error is in `cause`. */
export class Pq402AgentError extends Error {
  readonly code: AgentErrorCode;
  readonly paid: "no" | "yes" | "unknown";
  readonly payment: AgentPayment | null;
  constructor(code: AgentErrorCode, options: { cause?: unknown; payment?: AgentPayment; paid?: "yes" | "unknown" } = {}) {
    super(MESSAGES[code], { cause: options.cause });
    this.code = code;
    this.paid = options.paid ?? "no";
    this.payment = options.payment ?? null;
    this.name = "Pq402AgentError";
  }
}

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
  const { maxPerCall, mainnet } = options;
  if (typeof maxPerCall !== "bigint" || maxPerCall < 0n) throw new Error("maxPerCall must be a bigint of zero or more");
  const test = new Budget(ASSET_SOL, "test", options.budget);
  const real: Record<string, Budget> = {
    [ASSET_SOL]: new Budget(ASSET_SOL, "mainnet", mainnet?.budget.lamports ?? 0n),
    [ASSET_USDC]: new Budget(ASSET_USDC, "mainnet", mainnet?.budget.usdc ?? 0n),
  };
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
          signal: signals.length > 0 ? AbortSignal.any(signals) : undefined,
        });
      } catch (cause) {
        throw new Pq402AgentError("request_failed", { cause });
      }
      const location = [301, 302, 303, 307, 308].includes(answer.status) ? answer.headers.get("location") : null;
      // A browser hides where a redirect leads.
      if (answer.redirected || answer.type === "opaqueredirect") throw new Pq402AgentError("redirect_refused");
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

  function report(payment: PreparedPayment, result: Omit<PaymentResponse, "response"> | null, paid: AgentPayment["paid"]): AgentPayment {
    const { network, amount, asset } = payment.terms;
    const { payTo, splits } = paymentRecipients(payment.terms);
    const summary: AgentPayment = {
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
    };
    try {
      options.onPayment?.(summary);
    } catch {
      // The payment was sent, so its result has to reach the caller.
    }
    return summary;
  }

  type Asked = Awaited<ReturnType<typeof ask>> & { request: AgentRequest };

  async function payTest({ url, headers, answer, request }: Asked) {
    let payment: PreparedPayment;
    try {
      // Signs, but sends nothing to the seller.
      payment = await preparePayment(url, answer, { signer: options.signer, maxLamports: maxPerCall, api: options.api, fetch: fetchImpl, beforeEdgenetSign: options.beforeEdgenetSign });
      request.signal?.throwIfAborted();
    } catch (cause) {
      throw new Pq402AgentError(cause instanceof PaymentLimitError ? "over_call_limit" : "payment_not_made", { cause });
    }
    // From here on the seller has a payment it could still settle, so the money stays reserved whatever it says.
    test.reserve(BigInt(payment.terms.amount));
    let result: PaymentResponse;
    try {
      result = await sendPayment(payment, { method: request.method, headers, fetch: fetchImpl, signal: request.signal });
    } catch (cause) {
      throw new Pq402AgentError("payment_outcome_unknown", { cause, paid: "unknown", payment: report(payment, null, "unknown") });
    }
    return { response: result.response, payment: report(payment, result, result.receiptProblem === null ? "yes" : "unknown") };
  }

  async function payMainnet({ url, headers, answer, request }: Asked, { maxPerCall: most, budget: _, ...bridge }: Pq402MainnetOptions) {
    let first: Response | null = answer;
    let release: (() => void) | undefined;
    let signed: PreparedPayment | undefined;
    const bridged: typeof fetch = async (input, init) => {
      // The price is already here.
      const given = first;
      first = null;
      return given ?? fetchImpl(input, init);
    };
    try {
      const result = await bridgeFetch(url, { method: request.method, headers, signal: request.signal }, {
        ...bridge,
        maxLamports: most.lamports,
        maxUsdc: most.usdc,
        fetch: bridged,
        beforeSign: async (asked) => {
          release = real[asked.terms.asset]!.reserve(BigInt(asked.terms.amount));
          await bridge.beforeSign?.(asked);
        },
        onSigned: async (payment) => {
          await bridge.onSigned?.(payment);
          request.signal?.throwIfAborted();
          // Broadcast comes next, here or by the seller.
          signed = payment;
        },
      });
      // After its own broadcast the money has moved. If the seller sends the transfer, only the receipt shows that.
      const paid = result.payment!.terms.extra?.submit === "server" && result.receiptProblem !== null ? "unknown" : "yes";
      return { response: result.response, payment: report(result.payment!, result, paid) };
    } catch (cause) {
      const paid = !signed ? "no" : cause instanceof BridgePaymentError ? cause.paid : "unknown";
      if (paid === "no") {
        release?.();
        if (cause instanceof Pq402AgentError) throw cause;
        throw new Pq402AgentError(cause instanceof PaymentLimitError ? "over_call_limit" : "payment_not_made", { cause });
      }
      const code = paid === "yes" ? "paid_without_answer" : "payment_outcome_unknown";
      throw new Pq402AgentError(code, { cause, paid, payment: report(signed!, null, paid) });
    }
  }

  return {
    async request(request) {
      if (!(methods as string[]).includes(request.method)) throw new Pq402AgentError("method_not_allowed");
      // Only this code decides what is paid.
      for (const name of ["payment-signature", "x-payment"]) request.headers.delete(name);
      const asked = { ...(await ask(request)), request };
      if (asked.answer.status !== 402) return { response: asked.answer, payment: null };
      if (request.body) throw new Pq402AgentError("body_not_supported");
      const [required, networks] = await readTerms(asked.answer.clone()).then((terms) => [terms, usableOffers(terms.accepts).map((item) => item.network)] as const).catch((cause: unknown) => {
        throw new Pq402AgentError("unsupported_terms", { cause });
      });
      const needs = checkoutNeeds(required, Boolean(mainnet?.review));
      if (needs) throw new Pq402AgentError("checkout_needs_more", { cause: needs });
      const isTest = (network: unknown) => network === NETWORK_EDGENET_PQ || (network === NETWORK_LOCAL_SIM && isLoopback(asked.url));
      if (networks.some(isTest)) return payTest(asked);
      // A broken offer of test money is no reason to pay with real money.
      if (required.accepts.some((item) => isTest(item?.network))) {
        throw new Pq402AgentError("unsupported_terms", { cause: new Error("The offer for the test network is malformed, or has an unsupported payment flow or asset transfer method. Mainnet wasn't tried instead") });
      }
      if (!networks.includes(NETWORK_MAINNET_BRIDGE)) throw new Pq402AgentError("unsupported_terms");
      if (!mainnet) throw new Pq402AgentError("mainnet_not_enabled");
      return payMainnet(asked, mainnet);
    },
    budget: () => [test.line(), ...(mainnet ? [real[ASSET_SOL]!.line(), real[ASSET_USDC]!.line()] : [])],
  };
}
