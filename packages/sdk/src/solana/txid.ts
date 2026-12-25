import { base58Encode } from "../base58.js";
import { bytesToHex, concatBytes, hexToBytes } from "../bytes.js";
import { hashTransactionMessage } from "../crypto/hash.js";

export function transactionIdBytes(message: Uint8Array): Uint8Array {
  return hashTransactionMessage(message);
}

export function transactionIdHex(message: Uint8Array): string {
  return bytesToHex(transactionIdBytes(message));
}

/** Edgenet block index key: base58(transactionId || 32 bytes of 0xff). */
export function transactionIndexKey(txIdHex: string): string {
  const id = hexToBytes(txIdHex);
  if (id.length !== 32) throw new Error("Transaction id must be 32 bytes");
  return base58Encode(concatBytes(id, new Uint8Array(32).fill(0xff)));
}

export function transactionIdFromWire(wire: Uint8Array, messageLength: number): string {
  return transactionIdHex(wire.subarray(0, messageLength));
}
