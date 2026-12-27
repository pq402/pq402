import { PACKET_DATA_SIZE, type VersionedTransaction } from "@solana/web3.js";

export const MAX_TX_SIZE = 1_232;
export const MTU_LIMIT = 1280 - 40 - 8;
export const MAX_BASE64_SIZE = 1644;

export function fits(tx: VersionedTransaction): boolean {
  return tx.serialize().length <= PACKET_DATA_SIZE;
}
