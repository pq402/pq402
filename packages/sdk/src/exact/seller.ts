import { base64ToBytes, isSecureUrl, type ExactSeller, type ExactSettler, type FacilitatorRequest, type PaymentRequirements, type SettleResult } from "../index.js";
import { isObject } from "../checks.js";
import { EXACT_USDC, isAddress, isOnCurveAddress, isPq402Memo, NETWORK_SOLANA_MAINNET, parseExactTransaction, takesVersion0, type ExactNetwork } from "./transaction.js";

const OFFER_CACHE_MS = 60_000;
const OFFER_TIMEOUT_MS = 10_000;
/** Longer than a facilitator waits for a payment to be confirmed. */
const SETTLE_TIMEOUT_MS = 90_000;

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
      if (!cached || Date.now() - cached.at > OFFER_CACHE_MS) {
        const entry = { at: Date.now(), kind: readKind().catch(() => null) };
        cached = entry;
        // "Not now" isn't kept, so the offer comes back as soon as the facilitator does.
        void entry.kind.then((kind) => kind === null && cached === entry && (cached = null));
      }
      const kind = await cached.kind;
      if (!kind) return null;
      return terms({ feePayer: kind.feePayer });
    },
    async settle(payload, resource) {
      const { accepted } = payload;
      const refuse = (errorReason: string) => ({ settle: { success: false, errorReason, transaction: "", network }, requirements: terms({}) });
      // The price is this seller's own, and only the fee payer comes from the buyer: the facilitator may have changed it since.
      const feePayer = isObject(accepted.extra) ? accepted.extra.feePayer : undefined;
      const requirements = terms({ feePayer });
      if (accepted.scheme !== "exact" || accepted.amount !== amount || accepted.asset !== asset || accepted.payTo !== payTo) return refuse("invalid_payment_requirements");
      if (!isAddress(feePayer)) return refuse("invalid_exact_svm_payload_missing_fee_payer");
      const { transaction } = (payload.payload ?? {}) as { transaction?: unknown };
      // Other facilitators don't know this: Bridge Mode takes a transfer with such a memo as its own, so the money would count twice.
      if (typeof transaction !== "string" || !isOwnTransfer(transaction)) return refuse("invalid_exact_svm_payload_memo_mismatch");

      const request: FacilitatorRequest = { x402Version: 2, paymentPayload: { ...payload, accepted: requirements, resource }, paymentRequirements: requirements };
      let settle: SettleResult;
      if (facilitator) settle = await facilitator.settle(request);
      else {
        const response = await ask("settle", SETTLE_TIMEOUT_MS, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request) });
        settle = (await response.json()) as SettleResult;
      }
      if (settle?.success === true) return settle.network === network && typeof settle.transaction === "string" && settle.transaction ? { settle, requirements } : null;
      // Only a refusal with a reason is one. Anything else is unknown.
      return settle?.success === false && typeof settle.errorReason === "string" ? { settle, requirements } : null;
    },
  };
}

/** Whether no memo ties the transaction to a Bridge Mode authorization. One that can't be read here can't be vouched for. */
function isOwnTransfer(transaction: string): boolean {
  try {
    const { instructions } = parseExactTransaction(base64ToBytes(transaction));
    return !instructions.some(isPq402Memo);
  } catch {
    return false;
  }
}
