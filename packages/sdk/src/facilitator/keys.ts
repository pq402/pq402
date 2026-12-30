import { base64ToBytes, bytesToBase64 } from "../bytes.js";
import {
  ML_DSA44_SECRET_KEY_LEN,
  ML_DSA65_SECRET_KEY_LEN,
} from "../constants.js";
import {
  deriveMlDsa44Keypair,
  deriveMlDsa65Keypair,
  generateMlDsa44Keypair,
  generateMlDsa65Keypair,
  mlDsa44PublicKeyFromSecret,
  mlDsa65PublicKeyFromSecret,
  randomWalletSeed,
  type MlDsaKeypair,
} from "../crypto/mldsa.js";
import { findTypedSignerAddress } from "../solana/address.js";
import { signerFromKeypair, type TxV2Signer } from "../solana/txv2.js";

export interface FacilitatorKeys {
  mldsa44: TxV2Signer & { keypair: MlDsaKeypair };
  mldsa65: MlDsaKeypair;
  ephemeral: boolean;
}

interface GlobalKeys {
  __pq402EphemeralKeys?: FacilitatorKeys;
}

/** An environment variable without the spaces around it. Undefined if it is empty, or if there is no environment. */
function env(name: string): string | undefined {
  if (typeof process === "undefined" || !process.env) return undefined;
  const value = process.env[name];
  return value && value.trim() ? value.trim() : undefined;
}

/** The name is written out, because a bundler that sets variables at build time only finds it like that. Without it, money would go to the facilitator's own address. */
export function envPayTo(): string | undefined {
  return (typeof process !== "undefined" && process.env?.PQ402_PAY_TO?.trim()) || undefined;
}

/** The bytes that an environment variable holds in base64, or undefined if it isn't set. */
function envBytes(name: string, length: number): Uint8Array | undefined {
  const value = env(name);
  if (value === undefined) return undefined;
  const bytes = base64ToBytes(value);
  if (bytes.length !== length) throw new Error(`${name} must be base64 of ${length} bytes`);
  return bytes;
}

/** From a seed or else a secret key in the environment. Undefined if neither is set. */
function envKeypair(
  name: string,
  secretKeyLength: number,
  derive: (seed: Uint8Array) => MlDsaKeypair,
  publicKeyOf: (secretKey: Uint8Array) => Uint8Array,
): MlDsaKeypair | undefined {
  const seed = envBytes(`${name}_SEED`, 32);
  if (seed) return derive(seed);
  const secretKey = envBytes(`${name}_SECRET_KEY`, secretKeyLength);
  return secretKey && { secretKey, publicKey: publicKeyOf(secretKey) };
}

export function loadFacilitatorKeys(): FacilitatorKeys {
  const mldsa44 = envKeypair("PQ402_MLDSA44", ML_DSA44_SECRET_KEY_LEN, deriveMlDsa44Keypair, mlDsa44PublicKeyFromSecret);
  const mldsa65 = envKeypair("PQ402_MLDSA65", ML_DSA65_SECRET_KEY_LEN, deriveMlDsa65Keypair, mlDsa65PublicKeyFromSecret);
  if (mldsa44 && mldsa65) return pack(mldsa44, mldsa65, false);

  const globalState = globalThis as typeof globalThis & GlobalKeys;
  if (!globalState.__pq402EphemeralKeys) {
    globalState.__pq402EphemeralKeys = pack(
      mldsa44 ?? deriveMlDsa44Keypair(randomWalletSeed()),
      mldsa65 ?? generateMlDsa65Keypair(randomWalletSeed()),
      true,
    );
    console.warn(
      "[pq402] Facilitator key env vars are unset; using an ephemeral in-process keypair. Set PQ402_MLDSA44_SEED and PQ402_MLDSA65_SEED for a stable hosted facilitator.",
    );
  }
  return globalState.__pq402EphemeralKeys;
}

function pack(mldsa44: MlDsaKeypair, mldsa65: MlDsaKeypair, ephemeral: boolean): FacilitatorKeys {
  const signer = signerFromKeypair(mldsa44);
  return {
    mldsa44: { ...signer, keypair: mldsa44 },
    mldsa65,
    ephemeral,
  };
}

export function exportKeyMaterial(keys: FacilitatorKeys): {
  mldsa44Address: string;
  mldsa44PublicKey: string;
  mldsa65PublicKey: string;
  bump: number;
} {
  const derived = findTypedSignerAddress(keys.mldsa44.publicKey);
  return {
    mldsa44Address: derived.addressBase58,
    mldsa44PublicKey: bytesToBase64(keys.mldsa44.publicKey),
    mldsa65PublicKey: bytesToBase64(keys.mldsa65.publicKey),
    bump: derived.bump,
  };
}

export { generateMlDsa44Keypair };
