import { hold } from "./hold.js";
import { inTime } from "./in-time.js";
import { refusalReason } from "./pay.js";
import { readShortBody } from "./payment.js";

/** Refusals that don't use the payment up and often pass by themselves. */
const TEMPORARY = ["transaction_not_finalized", "mainnet_unavailable", "payment_store_unavailable", "rate_limited"];

/**
 * Whether the same payment may still be accepted, or already was. `resendable` means that sending it again is harmless
 * after any answer, as at a PQ402 checkout. An answer that was read here can still be read by the caller.
 */
export async function isUnclear(response: Response, resendable: boolean): Promise<boolean> {
  const { status } = response;
  if (status === 503 || (status === 402 && TEMPORARY.includes(refusalReason(response)))) return true;
  if (!resendable) return false;
  if (status >= 500 || [202, 408, 425, 429].includes(status)) return true;
  if (status < 400) return false;
  try {
    const { charged, error } = JSON.parse(await readShortBody(inTime(hold(response, response.clone())))) as { charged?: unknown; error?: unknown };
    return charged === "unknown" || (typeof error === "string" && TEMPORARY.includes(error));
  } catch (error) {
    return (error as Error).name === "TimeoutError";
  }
}
