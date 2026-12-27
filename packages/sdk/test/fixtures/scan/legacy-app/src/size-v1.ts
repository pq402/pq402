import type { VersionedTransaction } from "@solana/web3.js";

export const MAX_V1_TRANSACTION_BYTES = 4096;

export function limit(tx: VersionedTransaction): number {
  return tx.version === 1 ? MAX_V1_TRANSACTION_BYTES : 1232;
}
