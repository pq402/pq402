import { base58Encode, decodeFixedBase58 } from "../base58.js";
import { base64ToBytes, bytesToBase64 } from "../bytes.js";
import {
  ASSET_SOL,
  ASSET_USDC,
  BRIDGE_NOTICE,
  HEADER_PAYMENT_REQUIRED,
  HEADER_PAYMENT_RESPONSE,
  HEADER_PAYMENT_SIGNATURE,
  HEADER_PQ402_RECEIPT,
  HEADER_PQ402_TRANSACTION,
  NETWORK_EDGENET_PQ,
  NETWORK_LOCAL_SIM,
  NETWORK_MAINNET_BRIDGE,
  SCHEME_EXACT,
  USDC_DECIMALS,
  USDC_MINT,
  X402_VERSION,
} from "../constants.js";
import { isDigest } from "../checks.js";
import { isPaymentAmount } from "../checkout/splits.js";
import { createFacilitator, type Facilitator, type FacilitatorStatus } from "../facilitator/core.js";
import { isMainnetSignature, isMainnetWallet } from "../bridge/mainnet.js";
import { hold } from "../client/hold.js";
import { readShortBody } from "../client/payment.js";
import { checkBasePath, requestUrl, withBasePath } from "./request-url.js";
import { isLoopback, isSecureUrl } from "../client/url.js";
import { EdgenetRpc } from "../solana/rpc.js";
import { transactionIdHex } from "../solana/txid.js";
import { parseTransactionV2 } from "../solana/txv2.js";
import { decodeHeaderJson, encodeHeaderJson } from "../x402/codec.js";
import type {
  FacilitatorRequest,
  PaymentPayload,
  PaymentRequired,
  PaymentRequirements,
  ResourceInfo,
  SettleResult,
} from "../x402/types.js";

type Price = bigint | number | string;

/**
 * The longest URL that can be sold, in characters as it is sent, so percent-encoded. A paid answer repeats it in the
 * receipt's header. From about 4,000, the headers pass the 16 KB that Node.js reads, and the buyer loses the answer.
 */
const MAX_RESOURCE_URL = 2_048;

export interface PaywallOptions {
  /** The price in lamports. Optional only with a `priceUsdc`. */
  priceLamports?: Price;
  /** The price in USDC's smallest unit, where 1 USDC is 1,000,000. Only for Bridge Mode. With both prices, the payer picks one. */
  priceUsdc?: Price;
  description?: string;
  mimeType?: string;
  /** Where the money goes. Required with `facilitatorUrl`, unless `PQ402_PAY_TO` is set. Bridge Mode needs an ordinary Mainnet wallet here. */
  payTo?: string;
  facilitator?: Facilitator;
  facilitatorUrl?: string;
  /**
   * One network, Edgenet by default. They can't be combined, or test money would unlock what others
   * pay real money for. `solana-mainnet-bridge` takes real SOL or USDC in ordinary Ed25519 transactions.
   * `local-sim` works only with the simulator that `pq402 dev` runs on this computer.
   *
   * An empty list with `exact` leaves only the standard offer, for directories that refuse terms with networks of other names.
   */
  networks?: Array<typeof NETWORK_EDGENET_PQ | typeof NETWORK_LOCAL_SIM | typeof NETWORK_MAINNET_BRIDGE>;
  /** This server's public origin, such as `https://example.com`. Set it behind a proxy that changes the address. */
  origin?: string;
  /**
   * The start of the path, if your framework or proxy takes it out before the request gets here. In Next.js, the `basePath`
   * of `next.config`, such as `/shop`. Then the terms and the receipt name the URL that buyers call.
   */
  basePath?: string;
  maxTimeoutSeconds?: number;
  /**
   * Off by default. Also takes standard x402 `exact` payments, from clients that don't know PQ402. Comes from `standardExact`
   * in `@pq402xyz/sdk/x402`. They are signed with Ed25519 alone: no ML-DSA authorization, and no receipt.
   */
  exact?: ExactSeller;
  rpc?: EdgenetRpc;
  fetch?: typeof fetch;
}

/** A second way to pay, for clients of standard x402. */
export interface ExactSeller {
  readonly network: string;
  /** Whether it takes real money. */
  readonly mainnet: boolean;
  /** Null if it can't be paid now. */
  offer(): Promise<PaymentRequirements | null>;
  /** Null if nothing says what became of the payment. */
  settle(payload: PaymentPayload, resource: ResourceInfo): Promise<PaywallContext | null>;
}

export interface PaywallContext {
  settle: SettleResult;
  requirements: PaymentRequirements;
}

/**
 * Steps that `withPQ402` and `pq402Middleware` add. A response ends the request there.
 * @internal
 */
export interface PaywallSteps {
  /** Before the terms go out or a payment is looked at. May add to the terms. */
  terms?(required: PaymentRequired): Response | undefined;
  /** The payment is valid, and nothing has claimed or broadcast it yet. */
  beforeSettle?(payload: PaymentPayload, payer: string | undefined, accepted: PaymentRequirements): Response | undefined;
  /** Before the handler. Whether the answer proves the payment `submitted`. */
  proven?(settle: SettleResult, accepted: PaymentRequirements, resource: string, submitted: string | undefined): boolean;
}

type Networks = NonNullable<PaywallOptions["networks"]>;
type WebHandler = (request: Request, context: PaywallContext) => Promise<Response> | Response;

function envPayTo(): string | undefined {
  return (typeof process !== "undefined" && process.env?.PQ402_PAY_TO?.trim()) || undefined;
}

/** The address that payers see. A Bridge Mode authorization has to name exactly this. */
function resourceUrl(request: Request, origin: string | undefined, basePath: string): string {
  const url = new URL(request.url);
  url.hash = "";
  if (origin) {
    const { protocol, hostname, port } = new URL(origin);
    Object.assign(url, { protocol, hostname, port });
  }
  if (basePath) url.pathname = withBasePath(basePath, url.pathname);
  return url.href;
}

/** Null when the facilitator can't check Mainnet now, so that nobody is asked to pay for nothing. */
async function buildBridgeRequirements(options: PaywallOptions, facilitator: Facilitator | null): Promise<PaymentRequirements[] | null> {
  let receiptPublicKey: string;
  if (options.facilitatorUrl) {
    // A 503 also has a body. It means that Edgenet is down, which doesn't matter here.
    const status = (await ask(options, "status")
      .then((response) => response.json())
      .catch(() => null)) as Partial<FacilitatorStatus> | null;
    if (!status?.modes?.includes(NETWORK_MAINNET_BRIDGE) || !status.receiptPublicKey) return null;
    receiptPublicKey = status.receiptPublicKey;
  } else {
    if (!(await facilitator!.mainnetRpc!.isReady())) return null;
    receiptPublicKey = bytesToBase64(facilitator!.keys.mldsa65.publicKey);
  }
  const prices = [
    [ASSET_SOL, options.priceLamports],
    [ASSET_USDC, options.priceUsdc],
  ] as const;
  return prices.flatMap(([asset, price]) =>
    price === undefined
      ? []
      : [
          {
            scheme: SCHEME_EXACT,
            network: NETWORK_MAINNET_BRIDGE,
            amount: String(price),
            asset,
            payTo: options.payTo!,
            maxTimeoutSeconds: options.maxTimeoutSeconds ?? 300,
            extra: {
              notice: BRIDGE_NOTICE,
              ...(asset === ASSET_USDC && { mint: USDC_MINT, decimals: USDC_DECIMALS }),
              authorizationScheme: "ml-dsa-65",
              transferScheme: "ed25519",
              commitment: "finalized",
              receiptPublicKey,
            },
          },
        ],
  );
}

async function buildRequirements(
  options: PaywallOptions,
  facilitator: Facilitator | null,
  networks: Networks,
): Promise<PaymentRequirements[]> {
  const payTo = options.payTo ?? facilitator?.payTo ?? envPayTo();
  let feePayer = facilitator ? base58Encode(facilitator.keys.mldsa44.address) : undefined;
  let feePayerPublicKey = facilitator ? bytesToBase64(facilitator.keys.mldsa44.publicKey) : undefined;
  let feePayerBump = facilitator?.keys.mldsa44.bump;
  let receiptPublicKey = facilitator ? bytesToBase64(facilitator.keys.mldsa65.publicKey) : undefined;
  const resolvedPayTo = payTo || feePayer || "";
  let rpc = options.rpc ?? facilitator?.rpc;

  if (!facilitator && options.facilitatorUrl) {
    try {
      const statusResponse = await ask(options, "status");
      if (statusResponse.ok) {
        const status = (await statusResponse.json()) as {
          facilitator?: { address?: string; publicKey?: string; bump?: number };
          receiptPublicKey?: string;
          rpcUrl?: string;
        };
        feePayer = status.facilitator?.address ?? feePayer;
        feePayerPublicKey = status.facilitator?.publicKey ?? feePayerPublicKey;
        feePayerBump = status.facilitator?.bump ?? feePayerBump;
        receiptPublicKey = status.receiptPublicKey ?? receiptPublicKey;
        if (networks.includes(NETWORK_LOCAL_SIM) && isLoopback(new URL(status.rpcUrl ?? ""))) {
          rpc ??= new EdgenetRpc({ url: status.rpcUrl, fetch: options.fetch });
        }
      }
    } catch {
      // Requirements still go out; the client can refresh from /status.
    }
  }

  // A blockhash from Edgenet is no use to the simulator, so without one from its own chain there is none.
  if (!networks.includes(NETWORK_LOCAL_SIM)) rpc ??= new EdgenetRpc();
  const recentBlockhash = await rpc?.getLatestBlockhash().then(
    ({ blockhash }) => blockhash,
    () => undefined,
  );

  return networks.map((network) => ({
    scheme: SCHEME_EXACT,
    network,
    amount: String(options.priceLamports!),
    asset: ASSET_SOL,
    payTo: resolvedPayTo,
    maxTimeoutSeconds: options.maxTimeoutSeconds ?? 60,
    extra: {
      asset: ASSET_SOL,
      feePayer,
      feePayerPublicKey,
      feePayerBump,
      recentBlockhash,
      transactionVersion: 2,
      signatureScheme: "ml-dsa-44",
      receiptPublicKey,
    },
  }));
}

function paymentRequiredResponse(required: PaymentRequired, transaction?: string): Response {
  return Response.json(required, {
    status: 402,
    headers: {
      [HEADER_PAYMENT_REQUIRED]: encodeHeaderJson(required),
      ...(transaction && { [HEADER_PQ402_TRANSACTION]: transaction }),
    },
  });
}

/** Shorter than `sendPayment` waits. A settlement on a slow RPC server can take longer, and is then unknown. */
function ask({ facilitatorUrl, fetch: fetchImpl = fetch }: PaywallOptions, path: string, init?: RequestInit): Promise<Response> {
  return fetchImpl(`${facilitatorUrl!.replace(/\/$/, "")}/${path}`, { ...init, signal: AbortSignal.timeout(90_000) });
}

async function callFacilitator(
  path: "verify" | "settle",
  body: FacilitatorRequest,
  options: PaywallOptions,
  facilitator: Facilitator | null,
): Promise<unknown> {
  if (!options.facilitatorUrl) return facilitator![path](body);
  const response = await ask(options, path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return response.json();
}

async function readPaymentPayload(request: Request): Promise<PaymentPayload | null> {
  const header =
    request.headers.get(HEADER_PAYMENT_SIGNATURE) ?? request.headers.get("X-PAYMENT");
  if (header && header !== "body") {
    try {
      return decodeHeaderJson<PaymentPayload>(header);
    } catch {
      return null;
    }
  }

  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return null;
  try {
    const body = JSON.parse(await readShortBody(hold(request, request.clone()))) as PaymentPayload | { paymentPayload?: PaymentPayload };
    if (body && typeof body === "object" && "paymentPayload" in body && body.paymentPayload) {
      return body.paymentPayload;
    }
    if (body && typeof body === "object" && "payload" in body && "accepted" in body) {
      return body as PaymentPayload;
    }
  } catch {
    return null;
  }
  return null;
}

/** Worked out from what the buyer sent, never from the facilitator's answer. */
function submittedTransaction({ payload }: PaymentPayload, bridge: boolean): string | undefined {
  try {
    const transaction = payload.transaction!;
    if (bridge) return isMainnetSignature(transaction) ? transaction : undefined;
    return transactionIdHex(parseTransactionV2(base64ToBytes(transaction)).message);
  } catch {
    return undefined;
  }
}

/** Simulated money costs nothing, so a paywall that takes it has to be meant to. */
function assertNotSimulatedByAccident(networks: Networks, { facilitator, facilitatorUrl }: PaywallOptions): void {
  const simulated = networks.includes(NETWORK_LOCAL_SIM);
  if (facilitator && simulated !== (facilitator.network === NETWORK_LOCAL_SIM)) {
    throw new Error(`This facilitator settles only ${facilitator.network}`);
  }
  if (!simulated) return;
  if (networks.length > 1) throw new Error(`${NETWORK_LOCAL_SIM} can't be combined with another network`);
  if (facilitatorUrl ? !isLoopback(new URL(facilitatorUrl)) : !facilitator) {
    throw new Error(`${NETWORK_LOCAL_SIM} needs the facilitatorUrl of a simulator on localhost`);
  }
}

/** Real money: anything unclear is an error when the server starts, not when someone has paid. */
function assertBridgeSetup(networks: Networks, { payTo, priceLamports, priceUsdc, facilitator, facilitatorUrl }: PaywallOptions): void {
  if (networks.length > 1) throw new Error(`${NETWORK_MAINNET_BRIDGE} can't be combined with another network`);
  if (!isMainnetWallet(payTo)) {
    throw new Error("Bridge Mode needs payTo to be an ordinary Mainnet wallet. Money sent to an ML-DSA-44 address can't be spent on Mainnet");
  }
  if (priceLamports === undefined && priceUsdc === undefined) throw new Error("Bridge Mode needs priceLamports, priceUsdc or both");
  if (facilitatorUrl ? !isSecureUrl(new URL(facilitatorUrl)) : !facilitator?.mainnetRpc) {
    throw new Error("Bridge Mode needs a facilitatorUrl with https, or a facilitator with a mainnetRpc");
  }
}

function assertPrice(name: string, price: Price): void {
  if (!isPaymentAmount(String(price))) {
    throw new Error(`${name} must be a positive whole number of ${name === "priceUsdc" ? "millionths of a USDC" : "lamports"}`);
  }
}

export function createPaywall(options: PaywallOptions, steps: PaywallSteps = {}) {
  const known: string[] = [NETWORK_EDGENET_PQ, NETWORK_LOCAL_SIM, NETWORK_MAINNET_BRIDGE];
  const unknown = options.networks?.find((network) => !known.includes(network));
  if (unknown) throw new Error(`Unknown network ${unknown}`);
  const bridge = options.networks?.includes(NETWORK_MAINNET_BRIDGE) ?? false;
  // Without this, a hosted facilitator's own address would be used, and the seller would never be paid.
  if (options.facilitatorUrl && !options.facilitator && !options.payTo && !envPayTo()) {
    throw new Error("payTo is required with facilitatorUrl: set it to the address that should be paid");
  }
  if (!bridge && options.priceUsdc !== undefined) throw new Error(`priceUsdc works only with ${NETWORK_MAINNET_BRIDGE}`);
  const { exact } = options;
  const only = options.networks?.length === 0;
  if (only && (!exact || options.priceLamports !== undefined || options.facilitator || options.facilitatorUrl)) {
    throw new Error("Without a network, a paywall needs exact, whose price and facilitator are its own");
  }
  if ((!bridge && !only) || options.priceLamports !== undefined) assertPrice("priceLamports", options.priceLamports ?? "");
  if (options.priceUsdc !== undefined) assertPrice("priceUsdc", options.priceUsdc);
  if (options.origin !== undefined && new URL(options.origin).origin !== options.origin) {
    throw new Error("origin must be only a scheme and a host, such as https://example.com");
  }
  const basePath = checkBasePath(options.basePath);
  const networks = options.networks ?? [options.facilitator?.network ?? NETWORK_EDGENET_PQ];
  if (bridge) assertBridgeSetup(networks, options);
  else {
    assertNotSimulatedByAccident(networks, options);
    // If it is empty, a facilitator in this process is paid itself.
    const payTo = options.payTo ?? options.facilitator?.payTo ?? envPayTo();
    try {
      if (payTo) decodeFixedBase58(payTo, 32, "payTo");
    } catch {
      throw new Error("payTo must be the Solana address to pay");
    }
  }
  // Test money must never unlock what others pay real money for.
  if (exact && !only && exact.mainnet !== bridge) throw new Error(`exact on Mainnet needs ${NETWORK_MAINNET_BRIDGE}, and exact on devnet needs a test network`);
  const facilitator = options.facilitator ?? (options.facilitatorUrl || only ? null : createFacilitator());

  return async function paywall(request: Request, handler: WebHandler): Promise<Response> {
    const url = bridge || options.origin || basePath ? resourceUrl(request, options.origin, basePath) : request.url;
    // Without the quotes. A backslash counts twice, as it does in the receipt. Nothing is settled here, but a Mainnet buyer can
    // have paid already, if the terms came from a version without this limit.
    if (JSON.stringify(url).length - 2 > MAX_RESOURCE_URL) {
      const message = `The URL is longer than ${MAX_RESOURCE_URL} characters. No payment was read. If you already paid for it, contact the seller.`;
      return Response.json({ error: "url_too_long", message }, { status: 414, headers: { "cache-control": "no-store" } });
    }
    const accepts = only ? [] : await (bridge ? buildBridgeRequirements(options, facilitator) : buildRequirements(options, facilitator, networks));
    const offer = accepts && (await exact?.offer().catch(() => null));
    if (offer) accepts.push(offer);
    if (!accepts?.[0]) {
      // Whoever has already paid keeps the proof and can send it again.
      return Response.json({ error: only ? "facilitator_unreachable" : "mainnet_unavailable" }, { status: 503, headers: { "retry-after": "15" } });
    }
    const required: PaymentRequired = {
      x402Version: X402_VERSION,
      error: "PAYMENT-SIGNATURE header is required",
      resource: { url, description: options.description ?? "PQ402 protected resource", mimeType: options.mimeType ?? "application/json" },
      accepts,
    };
    const stopped = steps.terms?.(required);
    if (stopped) return stopped;
    const payload = await readPaymentPayload(request);
    if (!payload) return paymentRequiredResponse(required);
    if (exact && payload.accepted?.network === exact.network) return payExact(exact, payload, required, (context) => handler(request, context));

    const submitted = submittedTransaction(payload, bridge);
    // On Mainnet the buyer has usually paid by now. On Edgenet nothing is sent before `settle`.
    const paid = bridge ? submitted : undefined;
    // A custom facilitator may leave the ID out, or write it its own way. Only a real one can be compared.
    const isId = (id: unknown): id is string => (bridge ? isMainnetSignature(id) : isDigest(id));
    const unproven = (id: unknown, error = "facilitator_unreachable", message = "The facilitator gave no clear answer.") =>
      Response.json({ error, message: `${message} Don't pay again. Look up the transaction, and contact the seller.` }, { status: 502, headers: isId(id) ? { [HEADER_PQ402_TRANSACTION]: id } : {} });
    // Only a refusal with a reason is one. Anything else is unknown, never "not paid".
    const reasonOf = (ok: unknown, reason: unknown) => ok === false && typeof reason === "string" && reason;

    const accepted = required.accepts.find(
      // Bridge Mode can have two prices, and the amount means nothing without its asset.
      (item) => item.network === payload.accepted?.network && (!bridge || item.asset === payload.accepted.asset),
    );
    if (!accepted) return paymentRequiredResponse({ ...required, error: "unsupported_network" }, paid);

    const envelope: FacilitatorRequest = {
      x402Version: X402_VERSION,
      // The receipt names the resource this paywall serves, not whatever the payer wrote.
      paymentPayload: { ...payload, resource: required.resource },
      paymentRequirements: accepted,
    };

    const verified = (await callFacilitator("verify", envelope, options, facilitator).catch((error) => {
      if (!bridge) throw error;
    })) as { isValid?: boolean; invalidReason?: string; payer?: string } | undefined;
    if (verified?.isValid !== true) {
      const error = reasonOf(verified?.isValid, verified?.invalidReason);
      if (bridge && !error) return unproven(paid);
      return paymentRequiredResponse({ ...required, error: error || "payment verification failed" }, paid);
    }

    const refused = steps.beforeSettle?.(payload, verified.payer, accepted);
    if (refused) {
      if (paid) refused.headers.set(HEADER_PQ402_TRANSACTION, paid);
      return refused;
    }

    // Nothing could prove it later. On Mainnet the buyer may have paid already.
    if (steps.proven && !bridge && !submitted) return paymentRequiredResponse({ ...required, error: "invalid_payload" });

    const settled = (await callFacilitator("settle", envelope, options, facilitator).catch(() => null)) as SettleResult | null;
    const transaction = submitted ?? settled?.transaction;
    if (settled?.success !== true) {
      const error = reasonOf(settled?.success, settled?.errorReason);
      if (!error) return unproven(transaction);
      // The payment may still land, so the payer needs the ID to look it up.
      return paymentRequiredResponse({ ...required, error }, isId(transaction) ? transaction : undefined);
    }

    if ((settled.transaction !== transaction && isId(settled.transaction)) || steps.proven?.(settled, accepted, required.resource!.url, submitted) === false) {
      return unproven(transaction, "receipt_not_verified", "The facilitator took the payment, but its answer doesn't prove it.");
    }

    const response = await handler(request, { settle: settled, requirements: accepted });
    const headers = new Headers(response.headers);
    // Keep response headers under Node/undici's 16 KiB limit. The ML-DSA-65
    // receipt is large, so PAYMENT-RESPONSE carries a compact settlement
    // summary and X-PQ402-RECEIPT carries the verifiable receipt once.
    const compactSettle = {
      success: settled.success,
      payer: settled.payer,
      transaction: settled.transaction,
      network: settled.network,
      amount: settled.amount,
      indexKey: settled.indexKey,
      receiptHash: settled.receipt?.hash,
    };
    headers.set(HEADER_PAYMENT_RESPONSE, encodeHeaderJson(compactSettle));
    if (settled.receipt) headers.set(HEADER_PQ402_RECEIPT, encodeHeaderJson(settled.receipt));
    if (isId(transaction)) headers.set(HEADER_PQ402_TRANSACTION, transaction);
    return new Response(hold(response, response).body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };
}

/** A standard payment settles before the handler, which its offer says with `paymentFlow: "upfront"`. */
async function payExact(exact: ExactSeller, payload: PaymentPayload, required: PaymentRequired, handler: (context: PaywallContext) => Promise<Response> | Response): Promise<Response> {
  const context = await exact.settle(payload, required.resource).catch(() => null);
  const settled = context?.settle;
  const error = settled ? settled.errorReason : "facilitator_unreachable";
  let response: Response;
  if (settled?.success === true) response = await handler(context!);
  // It may still land, and a buyer who sees a 402 would pay again.
  else if (!settled || error === "settlement_pending") {
    response = Response.json({ error, message: "The payment may have gone through. Don't make a new one: send the same one again, or contact the seller." }, { status: 502 });
  } else response = paymentRequiredResponse({ ...required, error });
  const headers = new Headers(response.headers);
  if (settled) headers.set(HEADER_PAYMENT_RESPONSE, encodeHeaderJson(settled));
  return new Response(hold(response, response).body, { status: response.status, statusText: response.statusText, headers });
}

/** Web Standard adapter: wrap a Request handler behind HTTP 402. */
export function withPq402Paywall(handler: WebHandler, options: PaywallOptions) {
  const paywall = createPaywall(options);
  return (request: Request) => paywall(request, handler);
}

/** Next.js App Router adapter. */
export function nextPaywall(handler: WebHandler, options: PaywallOptions) {
  return withPq402Paywall(handler, options);
}

export interface ExpressLikeRequest {
  method: string;
  url?: string;
  originalUrl?: string;
  protocol?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
}

export interface ExpressLikeResponse {
  status(code: number): ExpressLikeResponse;
  setHeader(name: string, value: string | string[]): void;
  json(body: unknown): void;
  send(body: unknown): void;
  /** Whether the answer has started, as Node.js says. */
  readonly headersSent?: boolean;
}

type ExpressHandler = (
  req: ExpressLikeRequest,
  res: ExpressLikeResponse,
) => Promise<unknown> | unknown;

/**
 * Express adapter. Unpaid requests receive HTTP 402; paid requests invoke `handler`. What it returns is the answer: a
 * `Response`, or a value that is sent as JSON. It can also answer through `res` before it returns. For new code, use
 * `paywall` from `@pq402xyz/sdk/express`.
 */
export function expressPaywall(handler: ExpressHandler, options: PaywallOptions) {
  const paywall = createPaywall(options);
  return async function pq402Express(
    req: ExpressLikeRequest,
    res: ExpressLikeResponse,
    next: (error?: unknown) => void,
  ): Promise<void> {
    try {
      let url: string;
      try {
        url = requestUrl(req.protocol, headerValue(req.headers.host), req.originalUrl ?? req.url ?? "/");
      } catch {
        res.status(400).json({ error: "invalid_request", message: "The request has an invalid address." });
        return;
      }
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (typeof value === "string") headers.set(key, value);
        else if (Array.isArray(value)) headers.set(key, value.join(","));
      }
      // v2 payments are too large for a header, so they arrive in the JSON body.
      const hasBody = !/^(GET|HEAD)$/i.test(req.method) && req.body !== undefined && req.body !== null;
      if (hasBody) headers.delete("content-length");
      const body = !hasBody
        ? undefined
        : typeof req.body === "string" || req.body instanceof Uint8Array
          ? (req.body as BodyInit)
          : JSON.stringify(req.body);
      const request = new Request(url, { method: req.method, headers, body });
      const paid: { context?: PaywallContext } = {};
      let answer = await paywall(request, (_request, context) => {
        paid.context = context;
        return new Response(null);
      });
      const settlement = answer.headers;
      // Before the handler runs, so that an answer or an error page of its own has them too.
      settlement.forEach((value, name) => res.setHeader(name, value));
      if (paid.context) {
        const result = await handler(req, res);
        if (res.headersSent) return;
        answer = result instanceof Response ? result : Response.json(result ?? { ok: true, transaction: paid.context.settle.transaction });
      }
      res.status(answer.status);
      const { headers: added } = answer;
      added.forEach((value, name) => {
        if (!settlement.has(name)) res.setHeader(name, name === "set-cookie" ? added.getSetCookie() : value);
      });
      const bytes = Buffer.from(await answer.arrayBuffer());
      const text = bytes.toString();
      // Express adds a charset to text, so only what isn't UTF-8 is sent as bytes.
      res.send(bytes.equals(Buffer.from(text)) ? text : bytes);
    } catch (error) {
      next(error);
    }
  };
}

function headerValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}
