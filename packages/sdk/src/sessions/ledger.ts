import { sessionVoucherHash, type SessionVoucherFields } from "./messages.js";

/** What a server keeps about a session's spending. Plain JSON, so it can be stored and compared as text. */
export interface SessionLedger {
  /** `closing` means that no call is accepted any more, but the refund isn't confirmed yet. */
  status: "open" | "closing" | "closed";
  /** Lamports. */
  cap: string;
  expiresAt: string;
  nonce: number;
  /** Lamports: the amount of the last accepted voucher. */
  spent: string;
  calls: number;
  lastVoucherHash: string | null;
  /** Starts of the last accepted voucher hashes, only to name a replay as one. Older replays fail on the nonce. */
  recent: string[];
}

export type VoucherRefusal =
  | "session_closed"
  | "session_expired"
  | "voucher_replayed"
  | "nonce_not_increasing"
  | "cap_exceeded"
  | "amount_not_increasing"
  | "amount_mismatch";

export type VoucherDecision =
  /** Store `ledger` in place of the one passed in, atomically, before you hand over the result. */
  | { outcome: "accept"; ledger: SessionLedger }
  /** The last accepted voucher again. It is already paid, so send the same result without charging. */
  | { outcome: "repeat" }
  | { outcome: "refuse"; code: VoucherRefusal };

const RECENT = 32;
const short = (hash: string): string => hash.slice(0, 16);

export const newSessionLedger = (cap: string, expiresAt: string): SessionLedger => ({
  status: "open",
  cap,
  expiresAt,
  nonce: 0,
  spent: "0",
  calls: 0,
  lastVoucherHash: null,
  recent: [],
});

/**
 * Decides whether a voucher is next in line. Pure: it changes nothing, and the caller must write the new ledger only if
 * the stored one is still the one it passed in. Check the signature with `verifySessionVoucher` first.
 */
export function applySessionVoucher(
  ledger: SessionLedger,
  voucher: SessionVoucherFields,
  price: bigint | number | string,
  now = Date.now(),
): VoucherDecision {
  const refuse = (code: VoucherRefusal): VoucherDecision => ({ outcome: "refuse", code });
  const cost = BigInt(price);
  if (cost <= 0n) throw new Error("A call needs a positive price");
  if (ledger.status !== "open") return refuse("session_closed");
  const hash = sessionVoucherHash(voucher);
  // Before the expiry check: an answer that was paid for and lost is still owed.
  if (hash === ledger.lastVoucherHash) return { outcome: "repeat" };
  if (!(Date.parse(ledger.expiresAt) > now)) return refuse("session_expired");
  if (voucher.nonce <= ledger.nonce) return refuse(ledger.recent.includes(short(hash)) ? "voucher_replayed" : "nonce_not_increasing");
  const amount = BigInt(voucher.amount);
  const spent = BigInt(ledger.spent);
  if (amount > BigInt(ledger.cap)) return refuse("cap_exceeded");
  if (amount <= spent) return refuse("amount_not_increasing");
  if (amount !== spent + cost) return refuse("amount_mismatch");
  return {
    outcome: "accept",
    ledger: {
      ...ledger,
      nonce: voucher.nonce,
      spent: voucher.amount,
      calls: ledger.calls + 1,
      lastVoucherHash: hash,
      recent: [...ledger.recent, short(hash)].slice(-RECENT),
    },
  };
}
