import { base58Encode } from "../base58.js";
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
  U64_MAX,
  USDC_DECIMALS,
  USDC_MINT,
  X402_VERSION,
} from "../constants.js";
import { createFacilitator, type Facilitator, type FacilitatorStatus } from "../facilitator/core.js";
import { isMainnetSignature, isMainnetWallet } from "../bridge/mainnet.js";
import { readShortBody } from "../client/payment.js";
import { requestUrl } from "./request-url.js";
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
  SettleResult,
} from "../x402/types.js";

type Price = bigint | number | string;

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
   */
  networks?: Array<typeof NETWORK_EDGENET_PQ | typeof NETWORK_LOCAL_SIM | typeof NETWORK_MAINNET_BRIDGE>;
  /** This server's public origin, such as `https://example.com`. Set it behind a proxy that changes the address. */
  origin?: string;
  maxTimeoutSeconds?: number;
  rpc?: EdgenetRpc;
  fetch?: typeof fetch;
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

function priceString(value: bigint | number | string): string {
  return typeof value === "bigint" ? value.toString() : String(value);
}

function envPayTo(): string | undefined {
  return (typeof process !== "undefined" && process.env?.PQ402_PAY_TO?.trim()) || undefined;
}

/** The address that payers see. A Bridge Mode authorization has to name exactly this. */
function resourceUrl(request: Request, origin?: string): string {
  const url = new URL(request.url);
  url.hash = "";
  if (origin) {
    const { protocol, hostname, port } = new URL(origin);
    Object.assign(url, { protocol, hostname, port });
  }
  return url.href;
}

/** Null when the facilitator can't check Mainnet now, so that nobody is asked to pay for nothing. */
async function buildBridgeRequirements(request: Request, options: PaywallOptions, facilitator: Facilitator | null): Promise<PaymentRequired | null> {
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
  return {
    x402Version: X402_VERSION,
    error: "PAYMENT-SIGNATURE header is required",
    resource: {
      url: resourceUrl(request, options.origin),
      description: options.description ?? "PQ402 protected resource",
      mimeType: options.mimeType ?? "application/json",
    },
    accepts: prices.flatMap(([asset, price]) =>
      price === undefined
        ? []
        : [
            {
              scheme: SCHEME_EXACT,
              network: NETWORK_MAINNET_BRIDGE,
              amount: priceString(price),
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
    ),
  };
}

async function buildRequirements(
  request: Request,
  options: PaywallOptions,
  facilitator: Facilitator | null,
  networks: Networks,
): Promise<PaymentRequired> {
  const payTo =
    options.payTo ??
    facilitator?.payTo ??
    envPayTo() ??
    "";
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

  const accepts: PaymentRequirements[] = [];
  for (const network of networks) {
    const extra: Record<string, unknown> = {
      asset: ASSET_SOL,
    };
    extra.feePayer = feePayer;
    extra.feePayerPublicKey = feePayerPublicKey;
    extra.feePayerBump = feePayerBump;
    extra.recentBlockhash = recentBlockhash;
    extra.transactionVersion = 2;
    extra.signatureScheme = "ml-dsa-44";
    extra.receiptPublicKey = receiptPublicKey;
    accepts.push({
      scheme: SCHEME_EXACT,
      network,
      amount: priceString(options.priceLamports!),
      asset: ASSET_SOL,
      payTo: resolvedPayTo,
      maxTimeoutSeconds: options.maxTimeoutSeconds ?? 60,
      extra,
    });
  }

  return {
    x402Version: X402_VERSION,
    error: "PAYMENT-SIGNATURE header is required",
    resource: {
      url: options.origin ? resourceUrl(request, options.origin) : request.url,
      description: options.description ?? "PQ402 protected resource",
      mimeType: options.mimeType ?? "application/json",
    },
    accepts,
  };
}

function paymentRequiredResponse(required: PaymentRequired, transaction?: string): Response {
  return new Response(JSON.stringify(required), {
    status: 402,
    headers: {
      "content-type": "application/json",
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
    const body = JSON.parse(await readShortBody(request.clone())) as PaymentPayload | { paymentPayload?: PaymentPayload };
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
  if (!/^[1-9][0-9]{0,19}$/.test(priceString(price)) || BigInt(price) > U64_MAX) {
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
  if (!bridge || options.priceLamports !== undefined) assertPrice("priceLamports", options.priceLamports ?? "");
  if (options.priceUsdc !== undefined) assertPrice("priceUsdc", options.priceUsdc);
  if (options.origin !== undefined && new URL(options.origin).origin !== options.origin) {
    throw new Error("origin must be only a scheme and a host, such as https://example.com");
  }
  const networks = options.networks ?? [options.facilitator?.network ?? NETWORK_EDGENET_PQ];
  if (bridge) assertBridgeSetup(networks, options);
  else assertNotSimulatedByAccident(networks, options);
  const facilitator = options.facilitator ?? (options.facilitatorUrl ? null : createFacilitator());

  return async function paywall(request: Request, handler: WebHandler): Promise<Response> {
    const required = bridge
      ? await buildBridgeRequirements(request, options, facilitator)
      : await buildRequirements(request, options, facilitator, networks);
    if (!required) {
      // Whoever has already paid keeps the proof and can send it again.
      return Response.json({ error: "mainnet_unavailable" }, { status: 503, headers: { "retry-after": "15" } });
    }
    const stopped = steps.terms?.(required);
    if (stopped) return stopped;
    const payload = await readPaymentPayload(request);
    if (!payload) return paymentRequiredResponse(required);

    const submitted = submittedTransaction(payload, bridge);
    // On Mainnet the buyer has usually paid by now. On Edgenet nothing is sent before `settle`.
    const paid = bridge ? submitted : undefined;
    // A custom facilitator may leave the ID out, or write it its own way. Only a real one can be compared.
    const isId = (id: unknown): id is string => (bridge ? isMainnetSignature(id) : typeof id === "string" && /^[0-9a-f]{64}$/.test(id));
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
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };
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
  setHeader(name: string, value: string): void;
  json(body: unknown): void;
  send(body: unknown): void;
}

type ExpressHandler = (
  req: ExpressLikeRequest,
  res: ExpressLikeResponse,
) => Promise<unknown> | unknown;

/** Express adapter. Unpaid requests receive HTTP 402; paid requests invoke `handler`. */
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
      const response = await paywall(request, async (_request, context) => {
        const result = await handler(req, res);
        if (result instanceof Response) return result;
        return Response.json(result ?? { ok: true, transaction: context.settle.transaction });
      });
      res.status(response.status);
      response.headers.forEach((value, key) => res.setHeader(key, value));
      res.send(await response.text());
    } catch (error) {
      next(error);
    }
  };
}

function headerValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}
