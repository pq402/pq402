import type { SignedDeliveryReceipt } from "../bridge/receipt.js";
import { trimEndChar } from "../bytes.js";
import { NETWORK_LOCAL_SIM, NETWORK_MAINNET_BRIDGE, PQ402_API_BASE, X402_VERSION } from "../constants.js";
import type { FacilitatorRequest, PaymentPayload } from "../x402/types.js";
import { receiptProblem, type PreparedPayment } from "./pay.js";
import { readShortBody } from "./payment.js";
import { isSecureUrl } from "./url.js";

const RECOVER_TIMEOUT_MS = 60_000;

export interface RecoveredReceipt {
  /** Checked against the payment and its `receiptKey`, or null. */
  receipt: SignedDeliveryReceipt | null;
  /** True if the first receipt wasn't saved, so that the facilitator asked the chain and signed another. */
  reissued: boolean;
  /**
   * Why there is no receipt, or null if there is one. `settlement_unknown`, `payment_store_unavailable` and `rate_limited` can
   * pass, so ask again later. None of them says that the payment failed, except `transaction_failed`.
   */
  reason: string | null;
}

/**
 * Asks the facilitator for the receipt of a payment whose answer was lost. It never pays, and it doesn't fetch what was bought.
 * Without `api`, it asks the facilitator that the payment was prepared with.
 * Throws if the facilitator can't be reached, or doesn't answer within a minute or by your own `signal`.
 */
export async function recoverReceipt(payment: PreparedPayment, options: { api?: string; fetch?: typeof fetch; signal?: AbortSignal } = {}): Promise<RecoveredReceipt> {
  const { terms, payload } = payment;
  const api = trimEndChar(options.api ?? payment.api ?? (terms.network === NETWORK_LOCAL_SIM ? `${new URL(payment.url).origin}/api/v1` : PQ402_API_BASE), "/");
  // Whoever has the whole payment can ask for its receipt.
  if (!isSecureUrl(new URL(api))) throw new Error("The facilitator needs https, except on localhost");
  const response = await (options.fetch ?? fetch)(`${api}/settle/recover`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(recoveryRequest(payment)),
    redirect: "manual",
    signal: options.signal ?? AbortSignal.timeout(RECOVER_TIMEOUT_MS),
  });
  const none = (reason: string): RecoveredReceipt => ({ receipt: null, reissued: false, reason });
  let answer: { recovered?: unknown; reissued?: unknown; receipt?: SignedDeliveryReceipt; errorReason?: unknown };
  try {
    answer = (JSON.parse(await readShortBody(response)) ?? {}) as typeof answer;
  } catch {
    throw new Error(`${api}/settle/recover did not answer with JSON (HTTP ${response.status})`);
  }
  if (answer.recovered === true && answer.receipt) {
    let problem: string | null;
    try {
      problem = receiptProblem(answer.receipt, payment);
    } catch {
      problem = "malformed";
    }
    if (problem) return none(`the receipt is ${problem}`);
    // The transaction doesn't name the URL on Edgenet, so the receipt has to.
    if (answer.receipt.fields.resource !== (payload.resource?.url ?? "")) return none("the receipt is for another URL");
    return { receipt: answer.receipt, reissued: answer.reissued === true, reason: null };
  }
  if (typeof answer.errorReason === "string") return none(answer.errorReason);
  // Facilitators older than 0.10.0 don't have this route.
  return none(response.status === 404 ? "recovery_unavailable" : `HTTP ${response.status}`);
}

/** Only what identifies the payment. The order's text and a signed transaction that the facilitator could still send stay here. */
function recoveryRequest({ terms, payload }: PreparedPayment): FacilitatorRequest {
  const { scheme, network, amount, asset, payTo, maxTimeoutSeconds, extra } = terms;
  const { splits, orderDigest } = extra ?? {};
  const requirements = { scheme, network, amount, asset, payTo, maxTimeoutSeconds, extra: { splits, orderDigest } };
  const body = payload.payload;
  const { mode, transaction, authorization } = body as Extract<PaymentPayload["payload"], { mode: typeof NETWORK_MAINNET_BRIDGE }>;
  return {
    x402Version: X402_VERSION,
    paymentPayload: {
      x402Version: X402_VERSION,
      ...(payload.resource && { resource: { url: payload.resource.url } }),
      accepted: requirements,
      payload: body.mode === NETWORK_MAINNET_BRIDGE ? { mode, transaction, authorization } : body,
    },
    paymentRequirements: requirements,
  };
}
