import { sha256 } from "@noble/hashes/sha2.js";
import { ml_dsa44, ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { concatBytes, randomBytes, utf8ToBytes } from "../bytes.js";
import {
  KEY_DERIVE_PREFIX_MLDSA44,
  ML_DSA44_PUBLIC_KEY_LEN,
  ML_DSA44_SECRET_KEY_LEN,
  ML_DSA44_SIGNATURE_LEN,
  ML_DSA65_PUBLIC_KEY_LEN,
  ML_DSA65_SECRET_KEY_LEN,
  ML_DSA65_SIGNATURE_LEN,
} from "../constants.js";

export interface MlDsaKeypair {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
  seed?: Uint8Array;
}

export interface SignOptions {
  context?: Uint8Array;
  deterministic?: boolean;
}

function signOpts(options?: SignOptions): { context?: Uint8Array; extraEntropy?: false } {
  const opts: { context?: Uint8Array; extraEntropy?: false } = {};
  if (options?.context) opts.context = options.context;
  if (options?.deterministic) opts.extraEntropy = false;
  return opts;
}

export function generateMlDsa44Keypair(seed?: Uint8Array): MlDsaKeypair {
  const keys = seed ? ml_dsa44.keygen(seed) : ml_dsa44.keygen();
  return { publicKey: keys.publicKey, secretKey: keys.secretKey, seed };
}

/**
 * SIMD-0759 wallet derivation:
 * xi = sha256("solana-ml-dsa-44-key-derive-v1" || seed)
 * keys = ML-DSA.KeyGen_internal(xi)
 */
export function deriveMlDsa44Keypair(seed: Uint8Array): MlDsaKeypair & { xi: Uint8Array; seed: Uint8Array } {
  if (seed.length !== 32) throw new Error("ML-DSA-44 wallet seed must be 32 bytes");
  const xi = sha256(concatBytes(utf8ToBytes(KEY_DERIVE_PREFIX_MLDSA44), seed));
  const keys = ml_dsa44.keygen(xi);
  if (keys.publicKey.length !== ML_DSA44_PUBLIC_KEY_LEN || keys.secretKey.length !== ML_DSA44_SECRET_KEY_LEN) {
    throw new Error("Unexpected ML-DSA-44 key length");
  }
  return { seed, xi, publicKey: keys.publicKey, secretKey: keys.secretKey };
}

export function mlDsa44PublicKeyFromSecret(secretKey: Uint8Array): Uint8Array {
  if (secretKey.length !== ML_DSA44_SECRET_KEY_LEN) {
    throw new Error(`ML-DSA-44 secret key must be ${ML_DSA44_SECRET_KEY_LEN} bytes`);
  }
  return ml_dsa44.getPublicKey(secretKey);
}

export function signMlDsa44(
  message: Uint8Array,
  secretKey: Uint8Array,
  options?: SignOptions,
): Uint8Array {
  const signature = ml_dsa44.sign(message, secretKey, signOpts(options));
  if (signature.length !== ML_DSA44_SIGNATURE_LEN) {
    throw new Error("Unexpected ML-DSA-44 signature length");
  }
  return signature;
}

export function verifyMlDsa44(
  signature: Uint8Array,
  message: Uint8Array,
  publicKey: Uint8Array,
  options?: SignOptions,
): boolean {
  if (signature.length !== ML_DSA44_SIGNATURE_LEN) return false;
  if (publicKey.length !== ML_DSA44_PUBLIC_KEY_LEN) return false;
  return ml_dsa44.verify(signature, message, publicKey, options?.context ? { context: options.context } : {});
}

export function generateMlDsa65Keypair(seed?: Uint8Array): MlDsaKeypair {
  const keys = seed ? ml_dsa65.keygen(seed) : ml_dsa65.keygen();
  return { publicKey: keys.publicKey, secretKey: keys.secretKey, seed };
}

export function deriveMlDsa65Keypair(seed: Uint8Array): MlDsaKeypair {
  if (seed.length !== 32) throw new Error("ML-DSA-65 seed must be 32 bytes");
  const keys = ml_dsa65.keygen(seed);
  if (keys.publicKey.length !== ML_DSA65_PUBLIC_KEY_LEN || keys.secretKey.length !== ML_DSA65_SECRET_KEY_LEN) {
    throw new Error("Unexpected ML-DSA-65 key length");
  }
  return { seed, publicKey: keys.publicKey, secretKey: keys.secretKey };
}

export function mlDsa65PublicKeyFromSecret(secretKey: Uint8Array): Uint8Array {
  if (secretKey.length !== ML_DSA65_SECRET_KEY_LEN) {
    throw new Error(`ML-DSA-65 secret key must be ${ML_DSA65_SECRET_KEY_LEN} bytes`);
  }
  return ml_dsa65.getPublicKey(secretKey);
}

export function signMlDsa65(
  message: Uint8Array,
  secretKey: Uint8Array,
  options?: SignOptions,
): Uint8Array {
  const signature = ml_dsa65.sign(message, secretKey, signOpts(options));
  if (signature.length !== ML_DSA65_SIGNATURE_LEN) {
    throw new Error("Unexpected ML-DSA-65 signature length");
  }
  return signature;
}

export function verifyMlDsa65(
  signature: Uint8Array,
  message: Uint8Array,
  publicKey: Uint8Array,
  options?: SignOptions,
): boolean {
  if (signature.length !== ML_DSA65_SIGNATURE_LEN) return false;
  if (publicKey.length !== ML_DSA65_PUBLIC_KEY_LEN) return false;
  return ml_dsa65.verify(signature, message, publicKey, options?.context ? { context: options.context } : {});
}

export function randomWalletSeed(): Uint8Array {
  return randomBytes(32);
}
