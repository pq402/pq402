import { base58Decode } from "../base58.js";
import { canonicalJson } from "../bridge/canonical.js";
import { PAY_TO_SPLITS, SCHEME_EXACT, SCHEME_EXACT_SPLIT, U64_MAX } from "../constants.js";
import type { PaymentRequirements } from "../x402/types.js";
import type { SplitPayment, SplitShare } from "./types.js";

const FULL = 10_000;

function isShares(value: unknown): value is SplitShare[] {
  if (!Array.isArray(value) || value.length < 2 || value.length > 3) return false;
  const valid = value.every(
    (item: Partial<SplitShare> | null) => isAddress(item?.payTo) && Number.isInteger(item?.bps) && item!.bps! > 0 && item!.bps! < FULL,
  );
  const shares = value as SplitShare[];
  return valid && new Set(shares.map((item) => item.payTo)).size === shares.length && shares.reduce((sum, item) => sum + item.bps, 0) === FULL;
}

export function isAddress(value: unknown): value is string {
  if (typeof value !== "string" || value.length < 32 || value.length > 44) return false;
  try {
    return base58Decode(value).length === 32;
  } catch {
    return false;
  }
}

/** A positive whole number that fits in 64 bits, in its only spelling. */
export function isPaymentAmount(value: unknown): value is string {
  return typeof value === "string" && /^[1-9][0-9]{0,19}$/.test(value) && BigInt(value) <= U64_MAX;
}

/**
 * What each recipient of a split gets. Shares are basis points that add up to 10,000. Each amount is rounded down,
 * and the first recipient gets what is left over. Throws if the shares are malformed, or if one would be zero.
 */
export function splitAmounts(total: bigint | string, shares: SplitShare[]): SplitPayment[] {
  if (!isPaymentAmount(String(total))) throw new Error("The total must be a positive whole number");
  if (!isShares(shares)) {
    throw new Error("A split needs two or three different addresses, with whole shares above zero that add up to 10,000 basis points");
  }
  const whole = BigInt(total);
  const amounts = shares.map(({ bps }) => (whole * BigInt(bps)) / BigInt(FULL));
  amounts[0]! += whole - amounts.reduce((sum, amount) => sum + amount, 0n);
  if (amounts.some((amount) => amount === 0n)) throw new Error("The total is too small for this split: a share would be zero");
  return shares.map(({ payTo, bps }, index) => ({ payTo, bps, amount: String(amounts[index]) }));
}

/** Whether this is exactly the split of `total` that `splitAmounts` gives, with no other fields. */
export function isSplitOf(value: unknown, total: unknown): value is SplitPayment[] {
  try {
    return isPaymentAmount(total) && canonicalJson(splitAmounts(total, value as SplitPayment[])) === canonicalJson(value);
  } catch {
    return false;
  }
}

/** Who payment terms pay. `payTo` is an address: the only recipient, or the first of `splits`. */
export interface PaymentRecipients {
  payTo: string;
  splits?: SplitPayment[];
}

/** Reads the recipients from terms with the scheme `exact` or `exact-split`. Throws on any other, and on terms that contradict themselves. */
export function paymentRecipients(terms: PaymentRequirements): PaymentRecipients {
  const splits = terms.extra?.splits;
  if (terms.scheme === SCHEME_EXACT) {
    if (splits !== undefined || terms.payTo === PAY_TO_SPLITS) throw new Error("The payment terms name splits, but not the scheme for them");
    return { payTo: terms.payTo };
  }
  if (terms.scheme !== SCHEME_EXACT_SPLIT) throw new Error(`Unsupported payment scheme ${String(terms.scheme)}`);
  if (terms.payTo !== PAY_TO_SPLITS || !isSplitOf(splits, terms.amount)) throw new Error("The payment terms have a malformed split");
  return { payTo: splits[0]!.payTo, splits };
}
