import { base64ToBytes } from "../bytes.js";
import { encodeHeaderJson } from "../x402/codec.js";
import { HEADER_PAYMENT_SIGNATURE } from "../x402/types.js";
import { EdgenetRpc } from "../solana/rpc.js";
import { computeTransactionId } from "../solana/txv2.js";
import { NETWORK_LOCAL_SIM } from "../constants.js";
import { assertWithinLimit, createPaymentPayload, readTerms, selectRequirement, type ClientKeys, type EdgenetSignRequest } from "./payment.js";
import { callerSignal } from "./in-time.js";
import { isLoopback, isSecureUrl } from "./url.js";

export interface Pq402ClientOptions {
  keys: ClientKeys;
  fetch?: typeof fetch;
  rpc?: EdgenetRpc;
  preferredNetwork?: string;
  /**
   * The most this client will pay for one request. Defaults to 0.01 SOL. A higher
   * price throws `PaymentLimitError` before anything is signed. It caps each
   * request, not the total spent.
   */
  maxLamports?: bigint;
  /** Called with the exact Edgenet transaction before it is signed. If it throws, nothing is signed or sent. */
  beforeEdgenetSign?: (request: EdgenetSignRequest) => Promise<void> | void;
}

export interface Pq402Client {
  /**
   * Pays at most once. If the request with the payment fails, it throws an error that names the transaction. It has the
   * `name` of the original error, which is its `cause`. The payment may have gone through: look the transaction up before you try again.
   */
  fetch: typeof fetch;
  keys: ClientKeys;
}

/** Whoever reads a payment in transit can claim what it buys. */
function assertPayable(url: string, redirected: boolean): void {
  if (redirected) throw new Error(`The URL redirects. If you trust the new address, request it directly: ${url}`);
  if (/^http:/i.test(url) && !isSecureUrl(new URL(url))) {
    throw new Error("Payments need https, except on localhost");
  }
}

export function createPq402Client(options: Pq402ClientOptions): Pq402Client {
  const fetchImpl = options.fetch ?? fetch;

  const pqFetch: typeof fetch = async (input, init) => {
    const signal = callerSignal(input, init);
    const request = signal ? { ...init, signal } : init;
    const first = await fetchImpl(input, request);
    if (first.status !== 402) return first;

    const resourceUrl =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    assertPayable(first.url || resourceUrl, first.redirected);
    const required = await readTerms(first);
    const requirements = selectRequirement(required, options.preferredNetwork);
    // Nothing but the simulator on this computer has a reason to ask for simulated money.
    if (requirements.network === NETWORK_LOCAL_SIM && !isLoopback(new URL(first.url || resourceUrl))) {
      throw new Error(`${NETWORK_LOCAL_SIM} payments are only for localhost`);
    }
    assertWithinLimit(requirements, options.maxLamports);
    const payload = await createPaymentPayload({
      required,
      requirements,
      keys: options.keys,
      rpc: options.rpc,
      resourceUrl,
      async beforeEdgenetSign(request) {
        await options.beforeEdgenetSign?.(request);
        signal?.throwIfAborted();
      },
    });

    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    const encoded = encodeHeaderJson(payload);
    const paid: RequestInit = { ...request, headers, redirect: "manual" };
    // Dual ML-DSA-44 TransactionV2 payloads exceed common 16 KiB header limits.
    // Send the payment in the JSON body and mark the transport with PAYMENT-SIGNATURE: body.
    const inBody = encoded.length > 6000;
    headers.set(HEADER_PAYMENT_SIGNATURE, inBody ? "body" : encoded);
    if (inBody) {
      headers.set("content-type", "application/json");
      const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
      paid.method = method === "GET" || method === "HEAD" ? "POST" : method;
      paid.body = JSON.stringify({ paymentPayload: payload });
    }
    try {
      return await fetchImpl(input, paid);
    } catch (cause) {
      const id = computeTransactionId(base64ToBytes((payload.payload as { transaction: string }).transaction));
      const { name = "Error", message } = Object(cause) as Partial<Error>;
      throw Object.assign(new Error(`The payment may have gone through. Look up ${id} before paying again: ${message}`, { cause }), { name, paid: "unknown" });
    }
  };

  return { fetch: pqFetch, keys: options.keys };
}

export async function pq402Fetch(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  options: Pq402ClientOptions,
): Promise<Response> {
  return createPq402Client(options).fetch(input, init);
}
