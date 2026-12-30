import { sha256 } from "@noble/hashes/sha2.js";
import {
  base64ToBytes, bytesToHex, concatBytes, encodeHeaderJson, HEADER_PAYMENT_REQUIRED, HEADER_PAYMENT_RESPONSE, isMainnetWallet, isSecureUrl, randomBytes,
  type ExactSeller, type ExactSettler, type FacilitatorRequest, type PaymentPayload, type PaymentRequirements, type ResourceInfo, type SettleResult,
} from "../index.js";
import { isAddress } from "../base58.js";
import { isObject } from "../checks.js";
import { hold } from "../client/hold.js";
import { EXACT_USDC, isPq402Memo, NETWORK_SOLANA_MAINNET, parseExactTransaction, takesVersion0, type ExactNetwork } from "./transaction.js";

const OFFER_CACHE_MS = 60_000;
/** How long an offer stays while the facilitator is too slow to confirm it. */
const LAST_GOOD_MS = 600_000;
const OFFER_TIMEOUT_MS = 10_000;
/** Longer than a facilitator waits for a payment to be confirmed. */
const SETTLE_TIMEOUT_MS = 90_000;
/** A lost answer is asked for again only while the buyer is likely to wait. */
const RETRY_WITHIN_MS = 30_000;
/** Longer than a facilitator remembers a payment. */
const DELIVERED_MS = 2 * 86_400_000;
/** After "pending", what says no more about the payment than that did. */
const STILL_OPEN = new Set(["payment_store_unavailable", "rate_limited", "settlement_pending", "solana_unavailable", "unexpected_settle_error"]);

const FAILED = "invalid_exact_svm_transaction_failed";
/**
 * What the payment's own bytes and the seller's terms decide, whoever says it. For the same terms it can't have been otherwise
 * before. Others that look like these depend on the chain, such as `..._payload_transaction_simulation_failed`, or on settings,
 * such as `..._compute_price_instruction_too_high`, so a facilitator can say them of a payment that has landed.
 */
const FROM_BYTES = new Set([
  "amount_mismatch", "invalid_lighthouse_instruction", "memo_count", "memo_mismatch", "mint_mismatch", "missing_fee_payer",
  "recipient_mismatch", "signature_invalid", "transaction_amount_mismatch", "transaction_could_not_be_decoded",
  "transaction_fee_payer_included_in_instruction_accounts", "transaction_fee_payer_transferring_funds", "transaction_instructions_length", "transaction_size_exceeded",
  "transaction_transfer_to_incorrect_ata",
].map((name) => `invalid_exact_svm_payload_${name}`));
/**
 * `createExactFacilitator` says these only after it looked for a record of the payment and, where it matters, at the chain. That
 * counts only for payments that name its own fee payer: another facilitator may have sent the others. After the two about guards, six can be a
 * setting elsewhere: x402's reference code can take smart wallets, whose transactions look different.
 */
const FROM_OURS = new Set([
  "invalid_exact_svm_payload_guard_count_exceeded", "invalid_exact_svm_payload_guard_not_allowed",
  "invalid_exact_svm_payload_excessive_signers", "invalid_exact_svm_payload_no_transfer_instruction",
  "invalid_exact_svm_payload_transaction_instructions_order", "invalid_exact_svm_payload_unknown_instruction",
  "invalid_exact_svm_payload_transaction_instructions_compute_limit_instruction", "invalid_exact_svm_payload_transaction_instructions_compute_price_instruction",
  "amount_below_minimum", "invalid_exact_svm_fee_payer_mismatch", "invalid_exact_svm_fee_payer_not_managed_by_facilitator", "invalid_exact_svm_network_mismatch",
  "invalid_exact_svm_payload_transaction_instructions_compute_limit_instruction_too_high", "invalid_exact_svm_payload_transaction_instructions_compute_price_instruction_too_high",
  "invalid_exact_svm_recipient_ata_missing", "invalid_exact_svm_smart_wallet_alt_resolution_not_available", "invalid_exact_svm_transaction_simulation_failed",
  "invalid_exact_svm_unsupported_scheme", "invalid_payload", "invalid_payment_requirements", "invalid_x402_version", "pay_to_not_allowed", "unsupported_transaction_version",
]);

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
  /**
   * How long a request may take in all, from its arrival, while it keeps asking a PQ402 facilitator about a payment that isn't confirmed
   * yet. Defaults to 115 seconds: a payment has usually landed or expired by then, and PQ402's buyers wait for 120. It asks again only
   * if a question as long as the longest so far still fits. Set less if your host ends requests earlier. The first question can take
   * its full 90 seconds even so.
   */
  pendingTimeoutMs?: number;
  fetch?: typeof fetch;
}

/**
 * `settle` is null if nothing says what became of the payment. `unsent` only if it can't have moved money, and never will.
 * `isWaiting` if nothing was sent, but the same payment can still go through. `isOver` if it was asked for as long as a request may.
 */
interface Settled { settle: SettleResult | null; unsent?: boolean; isWaiting?: boolean; isOver?: boolean }

/** For the `exact` option of a paywall: takes payments from any client of standard x402, next to PQ402's own. */
export function standardExact(options: StandardExactOptions): ExactSeller {
  const { network, payTo, facilitator, facilitatorUrl, maxTimeoutSeconds = 60, pendingTimeoutMs = 115_000, fetch: fetchImpl = fetch } = options;
  if (!Object.hasOwn(EXACT_USDC, network)) throw new Error(`Unknown network ${String(network)}`);
  const asset = options.asset ?? EXACT_USDC[network];
  const amount = String(options.amount);
  if (!/^[1-9][0-9]{0,19}$/.test(amount) || BigInt(amount) >= 1n << 64n) throw new Error("amount must be a positive whole number of the token's smallest unit");
  if (!isAddress(asset)) throw new Error("asset must be a token mint address");
  // An ML-DSA-44 address is off the curve, and nobody could spend what arrives there.
  if (!isMainnetWallet(payTo)) throw new Error("payTo must be an ordinary Solana wallet");
  if (Boolean(facilitator) === Boolean(facilitatorUrl)) throw new Error("Set either facilitator or facilitatorUrl");
  if (facilitator && facilitator.network !== network) throw new Error(`This facilitator settles only ${facilitator.network}`);
  if (facilitatorUrl && !isSecureUrl(new URL(facilitatorUrl))) throw new Error("facilitatorUrl needs https, unless it is localhost");
  const secret = randomBytes(32);
  /** Whether the facilitator last said that it keeps records and knows `attempt`, as `createExactFacilitator` does. */
  let isOurs = facilitator !== undefined;
  /** The fee payer that it offered last. */
  let ownFeePayer: unknown = facilitator?.feePayer;
  /** The payments that a request here was served for, oldest first. */
  const delivered = new Map<string, number>();
  /** The first request with each payment that is being settled. */
  const settling = new Map<string, Promise<Settled>>();
  /** The last answer that listed the network. */
  let lastGood: { at: number; kind: Record<string, unknown> } | null = null;
  let cached: { at: number; kind: Promise<Record<string, unknown> | null> } | null = null;

  /** What the facilitator says about itself, or null if it doesn't settle this. */
  async function readKind(): Promise<Record<string, unknown> | null> {
    if (facilitator) return (await facilitator.isReady()) ? facilitator.supported().extra : null;
    const response = await ask("supported", OFFER_TIMEOUT_MS);
    if (!response.ok) throw new Error(`The facilitator answered HTTP ${response.status}`);
    const { kinds } = (await response.json()) as { kinds?: unknown };
    const kind = (Array.isArray(kinds) ? kinds : []).find((item) => item?.x402Version === 2 && item.scheme === "exact" && item.network === network);
    if (isObject(kind?.extra)) {
      isOurs = kind.extra.attempts === true;
      ownFeePayer = kind.extra.feePayer;
    }
    return isObject(kind?.extra) && isMainnetWallet(kind.extra.feePayer) && takesVersion0(kind.extra.transactionVersions) ? kind.extra : null;
  }

  function currentKind(): Promise<Record<string, unknown> | null> {
    if (!cached || Date.now() - cached.at > OFFER_CACHE_MS) {
      const note = (kind: Record<string, unknown> | null) => {
        lastGood = kind && { at: Date.now(), kind };
        return kind;
      };
      // Only a clear answer changes what was known before.
      const entry = { at: Date.now(), kind: readKind().then(note).catch(() => null) };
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
    async offer(limitMs) {
      const asked = currentKind();
      // Counted from the question, so that only the first requests wait for a facilitator that hangs.
      let kind = limitMs === undefined ? await asked : await within(asked, Math.max(0, cached!.at + limitMs - Date.now()));
      // No answer yet, which isn't a "no". A facilitator that is slow for a moment stays on the list.
      if (kind === undefined && lastGood && Date.now() - lastGood.at < LAST_GOOD_MS) kind = lastGood.kind;
      if (!kind) return null;
      return terms({ feePayer: kind.feePayer });
    },
    async respond(payload, required, handler, signal, arrivedAt = Date.now()) {
      const { settle, requirements, unsent, isWaiting } = await settlePayment(payload, required.resource, arrivedAt, signal);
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
      if (isWaiting) {
        const message = "Nothing was sent, because other payments from this account are still open. Send the same payment again shortly, and don't make a new one.";
        return answer(503, { error, message });
      }
      // A client that sees a 402 may pay again, so it only gets one if nothing can have been sent.
      if (!unsent) {
        return answer(502, { error, message: `The payment may have gone through. ${DONT_PAY_AGAIN} The same payment can be sent again.`, ...transaction });
      }
      if (!required.accepts[0]) return answer(503, { error, message: "This payment was refused, and no other can be made for now." });
      const again = { ...required, error };
      return withResult(Response.json(again, { status: 402, headers: { "cache-control": "no-store", [HEADER_PAYMENT_REQUIRED]: encodeHeaderJson(again) } }), settle);
    },
  };

  async function settlePayment({ accepted, ...payload }: PaymentPayload, resource: ResourceInfo, arrivedAt: number, signal?: AbortSignal): Promise<Settled & { requirements: PaymentRequirements }> {
    // The price is this seller's own, and only the fee payer comes from the buyer: the facilitator may have changed it since.
    const feePayer = isObject(accepted.extra) ? accepted.extra.feePayer : undefined;
    const requirements = terms({ feePayer });
    const refuse = (errorReason: string, transaction = "", unsent = true) => ({ settle: { success: false, errorReason, transaction, network }, requirements, unsent });
    if (accepted.scheme !== "exact") return refuse("invalid_payment_requirements");
    if (!isMainnetWallet(feePayer)) return refuse("invalid_exact_svm_payload_missing_fee_payer");
    const { transaction } = (payload.payload ?? {}) as { transaction?: unknown };
    const transfer = typeof transaction === "string" ? readOwnTransfer(transaction) : null;
    // Other facilitators don't know this: Bridge Mode takes a transfer with such a memo as its own, so the money would count twice.
    if (!transfer) return refuse("invalid_exact_svm_payload_memo_mismatch");
    const { message } = transfer;

    const id = bytesToHex(sha256(message));
    if (!facilitator) await currentKind();
    const ours = isOurs;
    // The buyer may have paid for these terms before the seller changed them. Ours then says so, and settles nothing for other
    // terms than its own. Another one could say of any payment that it doesn't match.
    const isChanged = accepted.amount !== amount || accepted.asset !== asset || accepted.payTo !== payTo;
    if (isChanged && !ours) return refuse("invalid_payment_requirements", "", false);
    const request: FacilitatorRequest = {
      x402Version: 2,
      paymentPayload: { ...payload, accepted: isChanged ? accepted : requirements, resource },
      paymentRequirements: requirements,
      // The same for the same payment, so this process can ask again after a lost answer. The buyer can't guess it.
      // Only for a facilitator that says it knows the field: another could refuse the whole request.
      ...(ours && { attempt: bytesToHex(sha256(concatBytes(secret, message))) }),
    };
    // The facilitator can't tell the requests of one process apart. Whoever sees the payment on the chain can send a copy, and must
    // not be served before the buyer. All copies go on together after this, so none of them can hold up the others.
    for (let earlier = settling.get(id); earlier; earlier = settling.get(id)) {
      const last = await within(earlier, latest(arrivedAt) - Date.now());
      if (!last) return { requirements, settle: null, unsent: false };
      if (!last.isOver) break;
      // It has just asked for as long as a request may. One that came at about the same time would only ask the same again. One that
      // came much later goes on, as the new first one, and the others wait for it.
      if (arrivedAt + (pendingTimeoutMs * 3) / 4 < Date.now()) return { requirements, ...last };
    }
    const mine = settleOnce(request, id, ours, transfer.feePayer, arrivedAt, signal);
    if (!settling.has(id)) {
      settling.set(id, mine);
      const done = () => void (settling.get(id) === mine && settling.delete(id));
      mine.then(done, done);
    }
    return { requirements, ...(await mine) };
  }

  async function settleOnce(request: FacilitatorRequest, id: string, ours: boolean, feePayer: string, arrivedAt: number, signal?: AbortSignal): Promise<Settled> {
    const startedAt = Date.now();
    let askedAt = startedAt;
    let longest = 0;
    let settle = await callSettle(request, latest(arrivedAt));
    const wasLost = settle === "lost";
    // Whoever sees the payment on the chain can send a copy, so the buyer mustn't have to come back for it. Only ours keeps the place.
    // After a lost answer it may have been sent as well.
    let pending: SettleResult | null = null;
    for (let tries = 1; ; tries += 1) {
      if (typeof settle !== "string" && settle.errorReason === "settlement_pending") pending = settle;
      const isOpen: boolean = typeof settle === "string" || (!settle.success && STILL_OPEN.has(settle.errorReason!));
      const now = Date.now();
      longest = Math.max(longest, now - askedAt);
      const isLost = settle === "lost";
      const pause = isLost ? Math.min(500 * tries, 4_000) : Math.min(500 * 2 ** tries, 4_000);
      // A short outage, whoever's facilitator it is.
      const isShort = isLost && tries <= 2 && now - startedAt < RETRY_WITHIN_MS;
      if (!isShort && (!ours || !isOpen || !(pending || wasLost))) break;
      const until = isShort ? latest(arrivedAt) : arrivedAt + pendingTimeoutMs;
      // The next question can take as long as the longest so far.
      if (now + pause + longest > until) return { settle: pending, unsent: false, isOver: true };
      await new Promise((resolve) => setTimeout(resolve, pause));
      // Whoever hung up may be asking at another server, which gets the success only if this one stops. Copies here go on without it.
      if (signal?.aborted) return { settle: null };
      askedAt = Date.now();
      settle = await callSettle(request, until);
    }
    if (settle === "lost" || settle === "unclear") return { settle: null };
    if (settle.success) {
      // The buyer has hung up, and may be asking again already. Nothing was served for this payment here, because that starts below.
      if (signal?.aborted) return { settle: null };
      // The facilitator tells this process as often as it asks, so this is what lets one request have it. Nothing waits in between.
      const now = Date.now();
      for (const [old, at] of delivered) {
        if (now - at < DELIVERED_MS) break;
        delivered.delete(old);
      }
      if (delivered.has(id)) return { settle: { success: false, errorReason: "duplicate_settlement", transaction: settle.transaction, network }, unsent: false };
      delivered.set(id, now);
    }
    const isOwnFeePayer = ours && feePayer === ownFeePayer;
    return {
      settle,
      unsent: !settle.success && isUnsent(settle, ours, isOwnFeePayer, wasLost),
      isWaiting: isOwnFeePayer && !wasLost && settle.errorReason === "other_payments_open" && !settle.transaction,
    };
  }

  /** When a request ends, whatever it waits for. A first question gets its full time, also if `pendingTimeoutMs` is lower. */
  function latest(arrivedAt: number): number {
    return arrivedAt + Math.max(pendingTimeoutMs, OFFER_TIMEOUT_MS + SETTLE_TIMEOUT_MS);
  }

  /** "lost" can be asked again, and "unclear" says nothing about the payment. */
  async function callSettle(request: FacilitatorRequest, until: number): Promise<SettleResult | "lost" | "unclear"> {
    const timeoutMs = Math.min(SETTLE_TIMEOUT_MS, Math.max(until - Date.now(), 1_000));
    let settle: SettleResult;
    try {
      if (facilitator) {
        const own = await within(facilitator.settle(request), timeoutMs);
        // It goes on, and tells the next question of this process.
        if (!own) return "lost";
        settle = own;
      } else {
        const response = await ask("settle", timeoutMs, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request) });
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

function isUnsent({ errorReason = "", transaction }: SettleResult, ours: boolean, isOwnFeePayer: boolean, wasLost: boolean): boolean {
  // It was sent, and ours has made sure that it failed.
  if (ours && errorReason === FAILED) return true;
  if (transaction) return false;
  // The first call may have settled it, or still be about to.
  if (wasLost) return ours && FROM_BYTES.has(errorReason);
  return FROM_BYTES.has(errorReason) || (isOwnFeePayer && FROM_OURS.has(errorReason));
}

/** What `work` gives, or undefined if it fails or takes longer than `ms`. */
async function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), ms)));
  const result = await Promise.race([work.catch(() => undefined), late]);
  clearTimeout(timer);
  return result;
}

const DONT_PAY_AGAIN = "Don't make a new payment. Look up the transaction, and contact the seller.";

function withResult(response: Response, settle: SettleResult | null): Response {
  const headers = new Headers(response.headers);
  if (settle) headers.set(HEADER_PAYMENT_RESPONSE, encodeHeaderJson(settle));
  return new Response(hold(response, response).body, { status: response.status, statusText: response.statusText, headers });
}

/** What is signed and who pays the fee, or null if a memo ties it to a Bridge Mode authorization. One that can't be read here can't be vouched for. */
function readOwnTransfer(transaction: string): { message: Uint8Array; feePayer: string } | null {
  try {
    const { accountKeys, instructions, message } = parseExactTransaction(base64ToBytes(transaction));
    return instructions.some(isPq402Memo) ? null : { message, feePayer: accountKeys[0]! };
  } catch {
    return null;
  }
}
