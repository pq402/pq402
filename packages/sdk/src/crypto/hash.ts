import { blake3 } from "@noble/hashes/blake3.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes, utf8ToBytes } from "../bytes.js";
import { TXID_PREFIX } from "../constants.js";

export function sha256Hash(data: Uint8Array): Uint8Array {
  return sha256(data);
}

export function blake3Hash(data: Uint8Array): Uint8Array {
  return blake3(data);
}

/** SIMD / Edgenet transaction id: BLAKE3("solana-tx-message-v1" || message). */
export function hashTransactionMessage(message: Uint8Array): Uint8Array {
  return blake3(concatBytes(utf8ToBytes(TXID_PREFIX), message));
}
