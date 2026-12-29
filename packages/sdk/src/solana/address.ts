import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { base58Encode } from "../base58.js";
import { concatBytes, utf8ToBytes } from "../bytes.js";
import {
  ML_DSA44_PUBLIC_KEY_LEN,
  PDA_MARKER,
  SCHEME_ML_DSA_44,
  SYSTEM_PROGRAM,
  TYPED_SIGNER_SEED,
} from "../constants.js";

/**
 * RFC 8032 Edwards decompression. Solana's create_program_address counts 26 more encodings as on the curve: those with a y
 * that isn't reduced, or a sign on a zero x. Nobody can find seeds that hash to one of them.
 */
export function isOnCurve(bytes: Uint8Array): boolean {
  try {
    ed25519.Point.fromBytes(bytes, false);
    return true;
  } catch {
    return false;
  }
}

export function createProgramAddress(seeds: Uint8Array[], programId: Uint8Array): Uint8Array {
  for (const seed of seeds) {
    if (seed.length > 32) throw new Error("PDA seed exceeds 32 bytes");
  }
  const hash = sha256(concatBytes(...seeds, programId, utf8ToBytes(PDA_MARKER)));
  if (isOnCurve(hash)) throw new Error("Derived address is on the Ed25519 curve");
  return hash;
}

export function typedSignerAddressAtBump(publicKey: Uint8Array, bump: number, scheme = SCHEME_ML_DSA_44): Uint8Array {
  if (publicKey.length !== ML_DSA44_PUBLIC_KEY_LEN) {
    throw new Error(`ML-DSA-44 public key must be ${ML_DSA44_PUBLIC_KEY_LEN} bytes`);
  }
  if (bump < 0 || bump > 255) throw new Error("Bump must be in [0, 255]");
  return createProgramAddress(
    [utf8ToBytes(TYPED_SIGNER_SEED), Uint8Array.of(scheme), sha256(publicKey), Uint8Array.of(bump)],
    SYSTEM_PROGRAM,
  );
}

/** Canonical bump: largest value in [0, 255] that yields an off-curve address. */
export function findTypedSignerAddress(publicKey: Uint8Array): { address: Uint8Array; bump: number; addressBase58: string } {
  if (publicKey.length !== ML_DSA44_PUBLIC_KEY_LEN) {
    throw new Error(`ML-DSA-44 public key must be ${ML_DSA44_PUBLIC_KEY_LEN} bytes`);
  }
  const head = [utf8ToBytes(TYPED_SIGNER_SEED), Uint8Array.of(SCHEME_ML_DSA_44), sha256(publicKey)];
  for (let bump = 255; bump >= 0; bump -= 1) {
    try {
      const address = createProgramAddress([...head, Uint8Array.of(bump)], SYSTEM_PROGRAM);
      return { address, bump, addressBase58: base58Encode(address) };
    } catch {
      continue;
    }
  }
  throw new Error("No off-curve typed-signer bump");
}
