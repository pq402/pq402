import { sha256 } from "@noble/hashes/sha2.js";
import {
  base64ToBytes, bytesToHex, concatBytes, encodeHeaderJson, HEADER_PAYMENT_REQUIRED, HEADER_PAYMENT_RESPONSE, isSecureUrl, randomBytes,
  type ExactSeller, type ExactSettler, type FacilitatorRequest, type PaymentPayload, type PaymentRequirements, type ResourceInfo, type SettleResult,
} from "../index.js";
import { isObject } from "../checks.js";
import { hold } from "../client/hold.js";
import { EXACT_USDC, isAddress, isOnCurveAddress, isPq402Memo, NETWORK_SOLANA_MAINNET, parseExactTransaction, takesVersion0, type ExactNetwork } from "./transaction.js";

const OFFER_CACHE_MS = 60_000;
const OFFER_TIMEOUT_MS = 10_000;
/** Longer than a facilitator waits for a payment to be confirmed. */
const SETTLE_TIMEOUT_MS = 90_000;
/** A lost answer is asked for again only while the buyer is likely to wait. */
const RETRY_WITHIN_MS = 30_000;
/** Longer than a facilitator remembers a payment. */
const DELIVERED_MS = 2 * 86_400_000;

/** Refusals that come from the payment's own bytes and terms, whoever says them. */
const STATIC = "invalid_exact_svm_payload_.+|invalid_exact_svm_(unsupported_scheme|network_mismatch|fee_payer_mismatch|fee_payer_not_managed_by_facilitator|splits_invalid|smart_wallet_alt_resolution_not_available)|unsupported_transaction_version|split_.+|invalid_payment_requirements|invalid_x402_version|pay_to_not_allowed|amount_below_minimum";
const UNSENT_ANYWHERE = new RegExp(`^(${STATIC})$`);
/** `createExactFacilitator` says these only after it looked at its records and the chain. Others say them of a payment that has landed, too. */
const UNSENT = new RegExp(`^(${STATIC}|invalid_payload|invalid_exact_svm_(recipient_ata_missing|transaction_simulation_failed|transaction_failed))$`);

export interface StandardExactOptions {
  network: ExactNetwork;
  /** The price in the token's smallest unit. For USDC, 1 USDC is 1,000,000. */
  amount: bigint | number | string;
  /** The wallet to pay. It needs an account for the token already. */
  payTo: string;
  /** The token's mint. Defaults to USDC. */
  asset?: string;
  /** Any x402 facilitator that settles `exact` on this network. */
  facilitatorUrl?: string;
  /** Instead of `facilitatorUrl`: one in this process, from `createExactFacilitator`. */
  facilitator?: ExactSettler;
  maxTimeoutSeconds?: number;
  fetch?: typeof fetch;
}

/** For the `exact` option of a paywall: takes payments from any client of standard x402, next to PQ402's own. */
export function standardExact(options: StandardExactOptions): ExactSeller {
  const { network, payTo, facilitator, facilitatorUrl, maxTimeoutSeconds = 60, fetch: fetchImpl = fetch } = options;
  if (!Object.hasOwn(EXACT_USDC, network)) throw new Error(`Unknown network ${String(network)}`);
  const asset = options.asset ?? EXACT_USDC[network];
  const amount = String(options.amount);
  if (!/^[1-9][0-9]{0,19}$/.test(amount) || BigInt(amount) >= 1n << 64n) throw new Error("amount must be a positive whole number of the token's smallest unit");
  if (!isAddress(asset)) throw new Error("asset must be a token mint address");
  // An ML-DSA-44 address is off the curve, and nobody could spend what arrives there.
  if (!isOnCurveAddress(payTo)) throw new Error("payTo must be an ordinary Solana wallet");
  if (Boolean(facilitator) === Boolean(facilitatorUrl)) throw new Error("Set either facilitator or facilitatorUrl");
  if (facilitator && facilitator.network !== network) throw new Error(`This facilitator settles only ${facilitator.network}`);
  if (facilitatorUrl && !isSecureUrl(new URL(facilitatorUrl))) throw new Error("facilitatorUrl needs https, unless it is localhost");
  const secret = randomBytes(32);
  /** The payments that a request here was served for, oldest first. */
  const delivered = new Map<string, number>();
  let cached: { at: number; kind: Promise<Record<string, unknown> | null> } | null = null;

  /** What the facilitator says about itself, or null if it doesn't settle this. */
  async function readKind(): Promise<Record<string, unknown> | null> {
    if (facilitator) return (await facilitator.isReady()) ? facilitator.supported().extra : null;
    const response = await ask("supported", OFFER_TIMEOUT_MS);
    if (!response.ok) return null;
    const { kinds } = (await response.json()) as { kinds?: unknown };
    const kind = (Array.isArray(kinds) ? kinds : []).find((item) => item?.x402Version === 2 && item.scheme === "exact" && item.network === network);
    return isObject(kind?.extra) && isAddress(kind.extra.feePayer) && takesVersion0(kind.extra.transactionVersions) ? kind.extra : null;
  }

  function currentKind(): Promise<Record<string, unknown> | null> {
    if (!cached || Date.now() - cached.at > OFFER_CACHE_MS) {
      const entry = { at: Date.now(), kind: readKind().catch(() => null) };
      cached = entry;
      // "Not now" isn't kept, so the offer comes back as soon as the facilitator does.
      void entry.kind.then((kind) => kind === null && cached === entry && (cached = null));
    }
    return cached.kind;
  }

  const ask = (path: string, timeoutMs: number, init?: RequestInit) =>
    fetchImpl(`${facilitatorUrl!.replace(/\/+$/, "")}/${path}`, { ...init, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });

  const terms = (extra: Record<string, unknown>): PaymentRequirements => ({
    scheme: "exact",
    network,
    amount,
    asset,
    payTo,
    maxTimeoutSeconds,
    // Only version 0, which `settle` can read.
    extra: { ...extra, transactionVersions: [0], paymentFlow: "upfront" },
  });

  return {
    network,
    mainnet: network === NETWORK_SOLANA_MAINNET,
    async offer() {
      const kind = await currentKind();
      if (!kind) return null;
      return terms({ feePayer: kind.feePayer });
    },
    async respond(payload, required, handler) {
      const { settle, requirements } = await settlePayment(payload, required.resource);
      const answer = (status: number, body: object) => withResult(Response.json(body, { status, headers: { "cache-control": "no-store" } }), settle);
      if (settle?.success === true) {
        try {
          return withResult(await handler({ settle, requirements }), settle);
        } catch (error) {
          // The buyer has paid, and an answer without the result would hide that.
          console.error("[pq402] The handler of a paid request failed:", error);
          return answer(500, { error: "handler_failed", message: `The payment settled, but the answer failed. ${DONT_PAY_AGAIN}`, transaction: settle.transaction });
        }
      }
      const error = settle?.errorReason ?? "facilitator_unreachable";
      const transaction = settle?.transaction ? { transaction: settle.transaction } : {};
      if (error === "duplicate_settlement") {
        return answer(409, { error, message: `This payment was used already. ${DONT_PAY_AGAIN}`, ...transaction });
      }
      // A client that sees a 402 may pay again, so it only gets one if nothing can have been sent.
      if (!settle || settle.transaction || !(facilitator ? UNSENT : UNSENT_ANYWHERE).test(error)) {
        return answer(502, { error, message: `The payment may have gone through. ${DONT_PAY_AGAIN} The same payment can be sent again.`, ...transaction });
      }
      const again = { ...required, error };
      return withResult(Response.json(again, { status: 402, headers: { [HEADER_PAYMENT_REQUIRED]: encodeHeaderJson(again) } }), settle);
    },
  };

  /** `settle` is null if nothing says what became of the payment. */
  async function settlePayment({ accepted, ...payload }: PaymentPayload, resource: ResourceInfo): Promise<{ settle: SettleResult | null; requirements: PaymentRequirements }> {
    // The price is this seller's own, and only the fee payer comes from the buyer: the facilitator may have changed it since.
    const feePayer = isObject(accepted.extra) ? accepted.extra.feePayer : undefined;
    const requirements = terms({ feePayer });
    const refuse = (errorReason: string, transaction = "") => ({ settle: { success: false, errorReason, transaction, network }, requirements });
    if (accepted.scheme !== "exact" || accepted.amount !== amount || accepted.asset !== asset || accepted.payTo !== payTo) return refuse("invalid_payment_requirements");
    if (!isAddress(feePayer)) return refuse("invalid_exact_svm_payload_missing_fee_payer");
    const { transaction } = (payload.payload ?? {}) as { transaction?: unknown };
    const message = typeof transaction === "string" ? readOwnTransfer(transaction) : null;
    // Other facilitators don't know this: Bridge Mode takes a transfer with such a memo as its own, so the money would count twice.
    if (!message) return refuse("invalid_exact_svm_payload_memo_mismatch");

    const id = bytesToHex(sha256(message));
    const takesAttempts = facilitator !== undefined || (await currentKind())?.attempts === true;
    const request: FacilitatorRequest = {
      x402Version: 2,
      paymentPayload: { ...payload, accepted: requirements, resource },
      paymentRequirements: requirements,
      // The same for the same payment, so this process can ask again after a lost answer. The buyer can't guess it.
      // Only for a facilitator that says it knows the field: another could refuse the whole request.
      ...(takesAttempts && { attempt: bytesToHex(sha256(concatBytes(secret, message))) }),
    };
    const startedAt = Date.now();
    let settle = await callSettle(request);
    for (let tries = 1; settle === "lost" && tries < 3 && Date.now() - startedAt < RETRY_WITHIN_MS; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 500 * tries));
      settle = await callSettle(request);
    }
    if (settle === "lost" || settle === "unclear") return { settle: null, requirements };
    if (settle.success) {
      // The facilitator tells this process as often as it asks, so this is what lets one request have it. Nothing waits in between.
      const now = Date.now();
      for (const [old, at] of delivered) {
        if (now - at < DELIVERED_MS) break;
        delivered.delete(old);
      }
      if (delivered.has(id)) return refuse("duplicate_settlement", settle.transaction);
      delivered.set(id, now);
    }
    return { settle, requirements };
  }

  /** "lost" can be asked again, and "unclear" says nothing about the payment. */
  async function callSettle(request: FacilitatorRequest): Promise<SettleResult | "lost" | "unclear"> {
    let settle: SettleResult;
    try {
      if (facilitator) settle = await facilitator.settle(request);
      else {
        const response = await ask("settle", SETTLE_TIMEOUT_MS, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request) });
        if (response.status >= 500) return "lost";
        if (response.status === 429) return "unclear";
        settle = (await response.json()) as SettleResult;
      }
    } catch {
      return "lost";
    }
    if (settle?.success === true) return settle.network === network && typeof settle.transaction === "string" && settle.transaction ? settle : "unclear";
    if (settle?.success !== false || typeof settle.errorReason !== "string") return "unclear";
    return { ...settle, transaction: typeof settle.transaction === "string" ? settle.transaction : "" };
  }
}

const DONT_PAY_AGAIN = "Don't make a new payment. Look up the transaction, and contact the seller.";

function withResult(response: Response, settle: SettleResult | null): Response {
  const headers = new Headers(response.headers);
  if (settle) headers.set(HEADER_PAYMENT_RESPONSE, encodeHeaderJson(settle));
  return new Response(hold(response, response).body, { status: response.status, statusText: response.statusText, headers });
}

/** What is signed, or null if a memo ties it to a Bridge Mode authorization. One that can't be read here can't be vouched for. */
function readOwnTransfer(transaction: string): Uint8Array | null {
  try {
    const { instructions, message } = parseExactTransaction(base64ToBytes(transaction));
    return instructions.some(isPq402Memo) ? null : message;
  } catch {
    return null;
  }
}
